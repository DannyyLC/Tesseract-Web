"""
gRPC Servicer — implementación del contrato AgentsService.

Adapta la lógica existente de api/routes.py al transporte gRPC.
La lógica de negocio (build_context, create_pipeline_agent, tokens) no cambia.
"""

import json
import time
import logging
from typing import AsyncIterator
import grpc
from agents.v1 import agents_pb2, agents_pb2_grpc
from langchain_core.messages import HumanMessage, ToolMessage
from api.deps import AgentExecutionRequest, validate_request, build_context
from core.message_utils import (
    convert_message_history_to_langchain,
    convert_langchain_messages_to_dict,
    extract_human_handoff_from_messages,
    extract_outbound_images_from_messages,
)
from core.llm import visible_text
from core.llm_errors import LLMCallError
from core.usage import UsageAccumulator, execution_totals
from graphs.pipeline import NO_STREAM_TAG, create_pipeline_agent, get_node_catalog, initial_state

logger = logging.getLogger(__name__)


# ── Autenticación ─────────────────────────────────────────────────────────────
#
# No vive aquí. El servicio en Cloud Run está cerrado con IAM (`--invoker-iam-check`): solo la
# service account del Gateway tiene `roles/run.invoker`, y Cloud Run valida su ID token en el
# borde, antes de que la petición llegue a este proceso. Hasta la migración a OIDC había además
# un secreto compartido (`AGENTS_INTERNAL_SECRET`) que se comparaba aquí; ver
# docs/setup/deployment.md.


# ── Proto ↔ dict converters ───────────────────────────────────────────────────

def _provider_params_to_dict(cfg: agents_pb2.AgentConfig) -> dict:
    """Los parámetros del `oneof provider_params`, solo los que vienen puestos.

    Los campos son `optional`: ausente = no se manda al proveedor, así que se copian solo los
    presentes (`ListFields`) y nunca los defaults del proto. Si el oneof es de otro proveedor
    que el del modelo, el gateway mandó una config incoherente: se descarta con un WARNING
    (solo nombres, nunca valores) en lugar de pasarle a un proveedor parámetros de otro.
    """
    which = cfg.WhichOneof("provider_params")
    if which is None:
        return {}
    if cfg.provider and which != cfg.provider:
        logger.warning(
            "provider_params de %s para un modelo de %s (%s): se ignoran",
            which,
            cfg.provider,
            cfg.model,
        )
        return {}
    return {field.name: value for field, value in getattr(cfg, which).ListFields()}


def _agent_config_to_dict(cfg: agents_pb2.AgentConfig) -> dict:
    """
    Un AgentConfig proto → dict del agente.

    temperature respeta la presencia del proto (optional): omitido en el config →
    None → get_llm no lo manda al proveedor (necesario para modelos reasoning que
    rechazan temperature != 1). model_params_json (JSON object) → model_params
    (model_kwargs del LLM). signal_tools_json (JSON array) → signal_tools, que el
    motor construye y bindea vía tools.signals.load_signal_tools.

    provider, fallback_models y provider_params son el contrato de los conectores por
    proveedor. Un gateway viejo no los manda: provider queda en None y las listas vacías.
    """
    def _parse_json(raw: str, expected_type):
        if not raw:
            return expected_type()
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, expected_type) else expected_type()
        except (ValueError, TypeError):
            return expected_type()

    return {
        "model": cfg.model,
        "temperature": cfg.temperature if cfg.HasField("temperature") else None,
        "system_prompt": cfg.system_prompt,
        "max_tokens": cfg.max_tokens or None,
        "fallbacks": list(cfg.fallbacks),
        "max_retries": cfg.max_retries or None,
        "timeout": cfg.timeout or None,
        "api_base": cfg.api_base or None,
        "model_params": _parse_json(cfg.model_params_json, dict),
        "signal_tools": _parse_json(cfg.signal_tools_json, list),
        "provider": cfg.provider or None,
        "max_output_tokens": cfg.max_output_tokens or None,
        "fallback_models": [
            {
                "model": f.model,
                "provider": f.provider or None,
                "max_output_tokens": f.max_output_tokens or None,
            }
            for f in cfg.fallback_models
        ],
        "provider_params": _provider_params_to_dict(cfg),
    }


def _proto_to_pydantic_request(req: agents_pb2.AgentExecutionRequest) -> AgentExecutionRequest:
    """Convierte un proto AgentExecutionRequest al modelo Pydantic existente."""
    agents_config = {
        name: _agent_config_to_dict(cfg)
        for name, cfg in req.agents_config.items()
    }

    agent_tool_instances = {
        agent_name: {
            tool_uuid: {
                "tool_name": tool.tool_name,
                "display_name": tool.display_name,
                "config": json.loads(tool.config) if tool.config else {},
                "enabled_functions": list(tool.enabled_functions),
                "credentials": json.loads(tool.credentials) if tool.credentials else {},
            }
            for tool_uuid, tool in tool_map.tools.items()
        }
        for agent_name, tool_map in req.agent_tool_instances.items()
    }

    return AgentExecutionRequest(
        tenant_id=req.tenant_id,
        workflow_id=req.workflow_id,
        conversation_id=req.conversation_id,
        user_type=req.user_type,
        user_id=req.user_id,
        channel=req.channel,
        user_message=req.user_message,
        graph_config=json.loads(req.graph_config) if req.graph_config else {},
        agents_config=agents_config,
        agent_tool_instances=agent_tool_instances,
        message_history=[
            {"role": m.role, "content": m.content} for m in req.message_history
        ],
        user_metadata=json.loads(req.user_metadata) if req.user_metadata else {},
        timezone=req.timezone or "UTC",
    )


def _filter_persistent_variables(variables: dict, ctx) -> str:
    """
    Filtra el estado final del grafo a solo las claves que el workflow declaró persistentes
    en graph_config["persist_variables"], y lo serializa a JSON string.

    El motor es agnóstico: cada workflow elige qué persiste. Sin persist_variables → "{}".
    """
    persist_keys = ctx.graph_config.get("persist_variables", []) or []
    persisted = {k: variables[k] for k in persist_keys if k in variables}
    return json.dumps(persisted)


def _first_block(state: dict) -> dict | None:
    """El primer bloqueo de seguridad del turno ({agent, reason}), o None."""
    blocks = state.get("content_blocked") or []
    if not blocks:
        return None
    first = blocks[0]
    return {"agent": first.get("agent", ""), "reason": first.get("reason", "")}


def _build_execution_metadata(
    execution_time_ms: int,
    agents_count: int,
    usage_by_model: dict,
    human_handoff: dict | None,
    variables_json: str = "{}",
    content_blocked: dict | None = None,
    outbound_images_json: str = "[]",
) -> agents_pb2.ExecutionMetadata:
    total_input, total_output = execution_totals(usage_by_model)

    model_usage_proto = {
        name: agents_pb2.ModelUsage(
            input_tokens=v["input_tokens"],
            output_tokens=v["output_tokens"],
            total_tokens=v["total_tokens"],
            cache_read_tokens=v.get("cache_read_tokens", 0),
            cache_write_tokens=v.get("cache_write_tokens", 0),
        )
        for name, v in usage_by_model.items()
    }

    handoff_proto = agents_pb2.HumanHandoff(
        requested=human_handoff.get("requested", False) if human_handoff else False,
        reason=human_handoff.get("reason", "") if human_handoff else "",
        tool_name=human_handoff.get("tool_name", "") if human_handoff else "",
    )

    return agents_pb2.ExecutionMetadata(
        execution_time_ms=execution_time_ms,
        agents_count=agents_count,
        input_tokens=total_input,
        output_tokens=total_output,
        total_tokens=total_input + total_output,
        usage_by_model=model_usage_proto,
        human_handoff_requested=handoff_proto,
        variables_json=variables_json,
        content_blocked=(
            agents_pb2.ContentBlocked(
                blocked=True,
                reason=content_blocked.get("reason", ""),
                agent=content_blocked.get("agent", ""),
            )
            if content_blocked
            else None
        ),
        outbound_images_json=outbound_images_json,
    )


# ── Servicer ──────────────────────────────────────────────────────────────────


def _find_llm_error(exc: BaseException) -> LLMCallError | None:
    """El LLMCallError que originó `exc`, si lo hay.

    LangGraph puede envolver la excepción de un nodo (p.ej. en ramas paralelas), así que
    se recorre la cadena de causas en lugar de confiar en el tipo de la de afuera.
    """
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        if isinstance(current, LLMCallError):
            return current
        seen.add(id(current))
        current = current.__cause__ or current.__context__
    return None

class AgentsServicer(agents_pb2_grpc.AgentsServiceServicer):

    async def GetNodeCatalog(
        self,
        request: agents_pb2.NodeCatalogRequest,
        context: grpc.aio.ServicerContext,
    ) -> agents_pb2.NodeCatalogResponse:
        """Catálogo autodescriptivo de tipos de nodo (ver graphs/pipeline/catalog.py)."""
        return agents_pb2.NodeCatalogResponse(catalog_json=json.dumps(get_node_catalog()))

    async def Execute(
        self,
        request: agents_pb2.AgentExecutionRequest,
        context: grpc.aio.ServicerContext,
    ) -> agents_pb2.AgentExecutionResponse:
        conversation_id = request.conversation_id
        start_time = time.time()

        try:
            pydantic_req = _proto_to_pydantic_request(request)
            validated = validate_request(pydantic_req)
            ctx = build_context(validated)
            graph = create_pipeline_agent(ctx)

            messages = convert_message_history_to_langchain(validated.message_history)
            messages.append(HumanMessage(content=validated.user_message))
            input_count = len(messages)

            # Cargar variables persistidas de la conversación (las popula el Gateway). Las variables
            # efímeras (p.ej. reroute_count) no llegan aquí y el grafo las inicializa cuando las necesita.
            persisted_variables = validated.user_metadata.get("variables", {}) or {}
            result = graph.invoke(initial_state(messages, persisted_variables))
            execution_time_ms = int((time.time() - start_time) * 1000)

            output_messages = result.get("messages", [])

            default_model = (ctx.get_agent_config("default") or {}).get("model", "unknown")
            accumulator = UsageAccumulator(default_model)

            for msg in output_messages:
                if hasattr(msg, "usage_metadata") and msg.usage_metadata:
                    accumulator.add(
                        msg.usage_metadata,
                        msg.response_metadata if hasattr(msg, "response_metadata") else None,
                    )

            # Los especialistas ejecutados en paralelo no escriben AIMessages al
            # historial; su usage viaja en specialist_outputs.
            for output in result.get("specialist_outputs", []):
                accumulator.add(output.get("usage_metadata"), output.get("response_metadata"))

            # Nodos silent (internos): tampoco escriben al historial; su usage
            # viaja en internal_usage.
            for entry in result.get("internal_usage", []):
                accumulator.add(entry.get("usage_metadata"), entry.get("response_metadata"))

            usage_by_model = accumulator.totals()

            # Solo lo que produjo ESTE turno. El historial + mensaje del cliente quedan intactos al
            # inicio del estado porque todos los grafos usan el reducer add_messages, que solo
            # agrega. Sin el recorte, un turno que termina sin respuesta nueva (p. ej. una rama del
            # graph que no pasa por ningún agente) devolvía la última respuesta del historial y el
            # gateway se la reenviaba al cliente.
            turn_messages = convert_langchain_messages_to_dict(output_messages[input_count:])
            human_handoff = extract_human_handoff_from_messages(output_messages)
            response_messages = [m for m in turn_messages if m.get("role") == "assistant"]

            proto_messages = [
                agents_pb2.Message(role=m["role"], content=m["content"])
                for m in response_messages
            ]

            metadata = _build_execution_metadata(
                execution_time_ms=execution_time_ms,
                agents_count=len(ctx.agents_config),
                usage_by_model=usage_by_model,
                human_handoff=human_handoff,
                variables_json=_filter_persistent_variables(result.get("variables", {}), ctx),
                content_blocked=_first_block(result),
                # Solo las llamadas de ESTE turno: el historial no trae tool calls, pero el recorte
                # deja claro que una imagen pedida en otro turno nunca se reenvía.
                outbound_images_json=json.dumps(
                    extract_outbound_images_from_messages(output_messages[input_count:])
                ),
            )

            return agents_pb2.AgentExecutionResponse(
                conversation_id=conversation_id,
                messages=proto_messages,
                metadata=metadata,
            )

        except Exception as e:
            logger.error(f"[{conversation_id}] Execute failed: {e}", exc_info=True)
            # Falla del modelo (con reintentos y fallbacks agotados): código propio para que
            # el gateway la distinga de un error interno — no reintenta, marca la ejecución
            # FAILED y avisa al equipo. El mensaje ya empieza con LLM_CALL_FAILED.
            llm_error = _find_llm_error(e)
            if llm_error is not None:
                await context.abort(grpc.StatusCode.FAILED_PRECONDITION, str(llm_error))
            await context.abort(grpc.StatusCode.INTERNAL, str(e))

    async def ExecuteStream(
        self,
        request: agents_pb2.AgentExecutionRequest,
        context: grpc.aio.ServicerContext,
    ) -> AsyncIterator[agents_pb2.AgentStreamEvent]:
        conversation_id = request.conversation_id
        start_time = time.time()

        human_handoff: dict | None = None
        final_variables: dict = {}
        content_blocked: dict | None = None
        # Las salidas de `send_dataset_image` de este turno, para la misma extracción que `Execute`.
        image_tool_outputs: list[ToolMessage] = []

        try:
            pydantic_req = _proto_to_pydantic_request(request)
            validated = validate_request(pydantic_req)
            ctx = build_context(validated, streaming=True)
            graph = create_pipeline_agent(ctx)

            default_model = (ctx.get_agent_config("default") or {}).get("model", "unknown")
            accumulator = UsageAccumulator(default_model)

            messages = convert_message_history_to_langchain(validated.message_history)
            messages.append(HumanMessage(content=validated.user_message))

            # Cargar variables persistidas (ver Execute). Idéntico al path no-streaming.
            persisted_variables = validated.user_metadata.get("variables", {}) or {}

            async for event in graph.astream_events(
                initial_state(messages, persisted_variables),
                version="v2",
            ):
                event_type = event.get("event", "")

                # Capturar el estado final del grafo: SOLO el cierre del grafo raíz
                # (parent_ids vacío). Con ramas paralelas, los on_chain_end intermedios
                # traen outputs parciales de cada rama y no deben pisar el estado final.
                if event_type == "on_chain_end":
                    if not event.get("parent_ids"):
                        output = event.get("data", {}).get("output")
                        if isinstance(output, dict) and "variables" in output:
                            final_variables = output["variables"]
                        if isinstance(output, dict):
                            content_blocked = _first_block(output)

                if event_type == "on_chat_model_stream":
                    # Las llamadas LLM de especialistas en modo paralelo van marcadas
                    # con este tag: sus tokens no se streamean al usuario (solo el
                    # synthesizer / agentes en modo single emiten tokens).
                    if NO_STREAM_TAG in (event.get("tags") or []):
                        continue
                    # Solo texto visible: `content` puede ser una lista de bloques (preámbulo,
                    # razonamiento) y el proto espera texto. Con los conectores propios cada
                    # llamada llega en un solo fragmento, vacío si terminó en tool calls: el
                    # panel ya no muestra preámbulos ni respuestas duplicadas.
                    chunk = event.get("data", {}).get("chunk")
                    text = visible_text(chunk) if chunk is not None else ""
                    if text:
                        yield agents_pb2.AgentStreamEvent(type="token", content=text)

                elif event_type == "on_tool_start":
                    tool_name = event.get("name", "unknown")
                    tool_input = event.get("data", {}).get("input", {})
                    yield agents_pb2.AgentStreamEvent(
                        type="tool_start",
                        content=f"Usando herramienta: {tool_name}",
                        metadata=json.dumps({"tool_name": tool_name, "input": str(tool_input)[:200]}),
                    )

                elif event_type == "on_tool_end":
                    tool_name = event.get("name", "unknown")
                    tool_output = event.get("data", {}).get("output", "")

                    if str(tool_name).startswith("send_dataset_image"):
                        content = getattr(tool_output, "content", tool_output)
                        image_tool_outputs.append(
                            ToolMessage(content=str(content), name=str(tool_name), tool_call_id="stream")
                        )

                    if str(tool_name).startswith("request_human_handoff"):
                        reason = "Necesita atencion humana"
                        if isinstance(tool_output, str) and tool_output.strip():
                            try:
                                parsed = json.loads(tool_output)
                                if isinstance(parsed, dict):
                                    reason = str(parsed.get("reason") or reason)
                            except Exception:
                                reason = tool_output.strip()
                        human_handoff = {"requested": True, "reason": reason, "tool_name": str(tool_name)}

                    yield agents_pb2.AgentStreamEvent(
                        type="tool_end",
                        content=f"Herramienta completada: {tool_name}",
                        metadata=json.dumps({"tool_name": tool_name, "output": str(tool_output)[:200]}),
                    )

                elif event_type == "on_chat_model_end":
                    output = event.get("data", {}).get("output")
                    if not output:
                        continue
                    usage = getattr(output, "usage_metadata", None)
                    if isinstance(output, dict):
                        usage = output.get("usage_metadata")
                    if not usage:
                        continue

                    response_metadata = None
                    if hasattr(output, "response_metadata") and output.response_metadata:
                        response_metadata = output.response_metadata
                    accumulator.add(usage, response_metadata)

            usage_by_model = accumulator.totals()

            execution_time_ms = int((time.time() - start_time) * 1000)
            total_input, total_output = execution_totals(usage_by_model)

            yield agents_pb2.AgentStreamEvent(
                type="metadata",
                content="",
                metadata=json.dumps({
                    "execution_time_ms": execution_time_ms,
                    "input_tokens": total_input,
                    "output_tokens": total_output,
                    "total_tokens": total_input + total_output,
                    "usage_by_model": usage_by_model,
                    "human_handoff_requested": human_handoff,
                    "variables_json": _filter_persistent_variables(final_variables, ctx),
                    "content_blocked": content_blocked,
                    "outbound_images_json": json.dumps(
                        extract_outbound_images_from_messages(image_tool_outputs)
                    ),
                }),
            )
            yield agents_pb2.AgentStreamEvent(type="end", content="")

        except Exception as e:
            logger.error(f"[{conversation_id}] ExecuteStream failed: {e}", exc_info=True)
            # Mismo contrato que Execute: el gateway reconoce la falla del modelo por el
            # prefijo LLM_CALL_FAILED del contenido.
            llm_error = _find_llm_error(e)
            yield agents_pb2.AgentStreamEvent(
                type="error", content=str(llm_error if llm_error is not None else e)
            )
