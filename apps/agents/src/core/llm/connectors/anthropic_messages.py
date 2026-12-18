"""
Conector de Anthropic: Messages API con el SDK oficial (`anthropic`).

Cumple el contrato de `core/llm/connectors/__init__.py`:
- Caché de prompts solo si el agente la enciende (`prompt_cache`; apagada por defecto). Con ella:
  un breakpoint al final del system prompt, que reusan todas las conversaciones del mismo
  workflow y agente, y el `cache_control` de nivel de petición, que marca el último bloque y
  cachea la cola de la conversación (sirve entre vueltas del loop y entre mensajes cercanos).
- `max_tokens` es obligatorio en Anthropic: el del agente o, si no lo define, el tope del
  catálogo (`max_output_tokens`).
- Cada respuesta guarda en `additional_kwargs[REPLAY_KEY]` sus bloques tal cual (incluido el
  `thinking` con su firma, que Anthropic exige reenviar dentro del loop de tools). Un
  `AIMessage` ajeno se manda como texto visible + `tool_use`.
- Uso con la convención de LangChain: Anthropic reporta `input_tokens` SIN la caché; aquí se
  suma para que `input_tokens` sea la entrada total y el desglose vaya en
  `input_token_details`. `model_name` = el nombre del catálogo.
"""

import logging
from functools import lru_cache
from typing import Any, AsyncIterator, Iterator, Sequence

import anthropic
from langchain_core.callbacks import (
    AsyncCallbackManagerForLLMRun,
    CallbackManagerForLLMRun,
)
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult
from langchain_core.utils.function_calling import convert_to_openai_tool
from pydantic import ConfigDict

from ..spec import ModelSpec
from ..text import visible_text
from .common import as_single_chunk

logger = logging.getLogger(__name__)

PROVIDER = "anthropic"
# Parámetros del contrato de Anthropic (PROVIDER_PARAMS.anthropic en packages/types).
KNOWN_PARAMS = ("prompt_cache",)
REPLAY_KEY = "anthropic_replay"
# Solo si el gateway no mandó el tope del catálogo (gateway anterior a la Fase 4).
FALLBACK_MAX_TOKENS = 8192

EPHEMERAL = {"type": "ephemeral"}


# ── Clientes ──────────────────────────────────────────────────────────────────
# Uno por configuración (reusa conexiones). Reintentos con backoff los hace el SDK; nadie más
# reintenta encima. El timeout explícito también evita la guarda del SDK que exige streaming
# con `max_tokens` altos: el límite real es el timeout del agente. Llave: ANTHROPIC_API_KEY.


@lru_cache(maxsize=32)
def _client(base_url: str | None, timeout: int, max_retries: int) -> anthropic.Anthropic:
    return anthropic.Anthropic(base_url=base_url, timeout=timeout, max_retries=max_retries)


@lru_cache(maxsize=32)
def _async_client(
    base_url: str | None, timeout: int, max_retries: int
) -> anthropic.AsyncAnthropic:
    return anthropic.AsyncAnthropic(base_url=base_url, timeout=timeout, max_retries=max_retries)


# ── Mensajes → system + messages ──────────────────────────────────────────────


def to_request_messages(messages: Sequence[BaseMessage]) -> tuple[list[dict], list[dict]]:
    """(bloques del system, mensajes). Agrupa turnos consecutivos del mismo rol: Anthropic
    exige que los `tool_result` de una vuelta vayan juntos en el siguiente mensaje del usuario."""
    system: list[dict] = []
    turns: list[dict] = []

    def add(role: str, blocks: list[dict]) -> None:
        if not blocks:
            return
        if turns and turns[-1]["role"] == role:
            turns[-1]["content"].extend(blocks)
        else:
            turns.append({"role": role, "content": list(blocks)})

    for message in messages:
        if isinstance(message, SystemMessage):
            text = visible_text(message)
            if text:
                system.append({"type": "text", "text": text})
        elif isinstance(message, HumanMessage):
            text = visible_text(message)
            if text:
                add("user", [{"type": "text", "text": text}])
        elif isinstance(message, ToolMessage):
            add(
                "user",
                [
                    {
                        "type": "tool_result",
                        "tool_use_id": message.tool_call_id,
                        "content": message.content
                        if isinstance(message.content, str)
                        else visible_text(message),
                    }
                ],
            )
        elif isinstance(message, AIMessage):
            add("assistant", _assistant_blocks(message))
        else:
            logger.warning("Mensaje de tipo %s ignorado al armar la petición", type(message).__name__)
    return system, turns


def _assistant_blocks(message: AIMessage) -> list[dict]:
    replay = message.additional_kwargs.get(REPLAY_KEY)
    if replay:
        return [dict(block) for block in replay]

    # Ajeno (historial, otro proveedor, mensaje limpiado): texto visible + tool calls.
    blocks: list[dict] = []
    text = visible_text(message)
    if text:
        blocks.append({"type": "text", "text": text})
    for call in message.tool_calls:
        blocks.append(
            {"type": "tool_use", "id": call["id"], "name": call["name"], "input": call.get("args") or {}}
        )
    return blocks


def tool_param(tool: Any) -> dict:
    """Tool de LangChain → tool de Anthropic."""
    if isinstance(tool, dict) and "input_schema" in tool:
        return tool
    function = convert_to_openai_tool(tool)["function"]
    return {
        "name": function["name"],
        "description": function.get("description", ""),
        "input_schema": function.get("parameters") or {"type": "object", "properties": {}},
    }


# ── Respuesta → AIMessage ─────────────────────────────────────────────────────


def to_ai_message(response: Any, configured_model: str) -> AIMessage:
    blocks: list[dict] = []
    tool_calls: list[dict] = []
    replay: list[dict] = []

    for block in response.content or []:
        raw = block.model_dump(mode="json", exclude_none=True)
        replay.append(raw)
        kind = raw.get("type")
        if kind == "text":
            blocks.append({"type": "text", "text": raw.get("text", "")})
        elif kind == "tool_use":
            tool_calls.append(
                {"type": "tool_call", "name": raw["name"], "args": raw.get("input") or {}, "id": raw["id"]}
            )
        else:
            # thinking, redacted_thinking…: se conservan (no son texto visible).
            blocks.append(raw)

    stop_reason = getattr(response, "stop_reason", None)
    refused = stop_reason == "refusal"
    if refused:
        # Lo que alcanzó a escribir antes de negarse no es una respuesta para el cliente.
        blocks = [b for b in blocks if b.get("type") != "text"]
        tool_calls = []

    return AIMessage(
        content=blocks,
        tool_calls=tool_calls,
        additional_kwargs={REPLAY_KEY: replay},
        usage_metadata=_usage(getattr(response, "usage", None)),
        response_metadata={
            # La llave del costo: el nombre del catálogo.
            "model_name": configured_model,
            "provider": PROVIDER,
            "provider_model": getattr(response, "model", None),
            "id": getattr(response, "id", None),
            "stop_reason": stop_reason,
            # Bloqueo de seguridad: no es un error (docs/plans/router-proveedores-llm.md, Fase 9).
            "blocked": refused,
            "block_reason": "refusal" if refused else None,
        },
    )


def _usage(usage: Any) -> dict | None:
    if usage is None:
        return None
    cache_read = getattr(usage, "cache_read_input_tokens", None) or 0
    cache_write = getattr(usage, "cache_creation_input_tokens", None) or 0
    # Anthropic reporta la entrada SIN caché; la convención de LangChain es la total.
    input_total = usage.input_tokens + cache_read + cache_write
    return {
        "input_tokens": input_total,
        "output_tokens": usage.output_tokens,
        "total_tokens": input_total + usage.output_tokens,
        "input_token_details": {"cache_read": cache_read, "cache_creation": cache_write},
    }


# ── Modelo ────────────────────────────────────────────────────────────────────


class ChatAnthropicMessages(BaseChatModel):
    """Modelo de chat de LangChain sobre la Messages API. Lo construye `build`."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    spec: ModelSpec

    @property
    def _llm_type(self) -> str:
        return "anthropic-messages"

    @property
    def _identifying_params(self) -> dict[str, Any]:
        return {"model": self.spec.model, "provider": PROVIDER}

    def bind_tools(self, tools: Sequence[Any], *, tool_choice: Any = None, **kwargs: Any):
        formatted = [tool_param(t) for t in tools]
        if tool_choice is not None:
            kwargs["tool_choice"] = _tool_choice(tool_choice)
        return self.bind(tools=formatted, **kwargs)

    def request(self, messages: Sequence[BaseMessage], **kwargs: Any) -> dict:
        spec = self.spec
        system, turns = to_request_messages(messages)
        payload: dict[str, Any] = {
            "model": spec.model,
            "max_tokens": spec.max_tokens or spec.max_output_tokens or FALLBACK_MAX_TOKENS,
            "messages": turns,
        }
        if system:
            payload["system"] = system

        if spec.params.get("prompt_cache") is True:
            if system:
                # Breakpoint estable: herramientas + system prompt, iguales en todas las
                # conversaciones del agente.
                system[-1] = {**system[-1], "cache_control": EPHEMERAL}
            # Y la cola de la conversación (Anthropic marca el último bloque).
            payload["cache_control"] = EPHEMERAL

        if kwargs.get("tools"):
            payload["tools"] = kwargs["tools"]
            if kwargs.get("tool_choice") is not None:
                payload["tool_choice"] = kwargs["tool_choice"]
        return payload

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        client = _client(self.spec.api_base, self.spec.timeout, self.spec.max_retries)
        response = client.messages.create(**self.request(messages, **kwargs))
        return ChatResult(generations=[ChatGeneration(message=to_ai_message(response, self.spec.model))])

    async def _agenerate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: AsyncCallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        client = _async_client(self.spec.api_base, self.spec.timeout, self.spec.max_retries)
        response = await client.messages.create(**self.request(messages, **kwargs))
        return ChatResult(generations=[ChatGeneration(message=to_ai_message(response, self.spec.model))])

    # ── Streaming (solo el panel interno: ExecuteStream) ── ver `as_single_chunk`.

    def _stream(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> Iterator[ChatGenerationChunk]:
        result = self._generate(messages, stop=stop, **kwargs)
        chunk = as_single_chunk(result.generations[0].message)
        if run_manager and chunk.message.content:
            run_manager.on_llm_new_token(chunk.message.content, chunk=chunk)
        yield chunk

    async def _astream(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: AsyncCallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> AsyncIterator[ChatGenerationChunk]:
        result = await self._agenerate(messages, stop=stop, **kwargs)
        chunk = as_single_chunk(result.generations[0].message)
        if run_manager and chunk.message.content:
            await run_manager.on_llm_new_token(chunk.message.content, chunk=chunk)
        yield chunk


def _tool_choice(choice: Any) -> Any:
    if choice in ("auto", "none"):
        return {"type": choice}
    if choice in ("required", "any") or choice is True:
        return {"type": "any"}
    if isinstance(choice, str):
        return {"type": "tool", "name": choice}
    return choice


def build(spec: ModelSpec) -> BaseChatModel:
    unknown = sorted(set(spec.params) - set(KNOWN_PARAMS))
    if unknown:
        # Solo nombres: los valores vienen del config del cliente.
        logger.warning("Parámetros que Anthropic no conoce, ignorados (%s): %s", spec.model, unknown)
    if spec.temperature is not None:
        # Claude 5.5 no acepta temperature (el SDK ni la expone); el validador del gateway ya
        # la rechaza al guardar. Esto cubre un config anterior a la regla.
        logger.warning("temperature ignorada para %s: el modelo no la acepta", spec.model)
    return ChatAnthropicMessages(spec=spec)
