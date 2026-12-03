"""
Conector de OpenAI: Responses API con el SDK oficial (`openai`).

Por qué la Responses API y no Chat Completions: `gpt-6-luna` escribe un preámbulo
(`phase: "commentary"`) antes de la respuesta (`phase: "final_answer"`). Por Chat Completions a
veces llegaban pegados en un solo `content` y el cliente recibía la respuesta duplicada; aquí
cada uno es un item aparte con su `phase` (ver docs/plans/router-proveedores-llm.md).

Cumple el contrato de `core/llm/connectors/__init__.py`:
- `store=False`: OpenAI no guarda la conversación. Se manda el historial completo y, para no
  perder el razonamiento entre las vueltas del loop de tools, se pide cifrado
  (`reasoning.encrypted_content`) y se reenvía.
- Cada respuesta guarda en `additional_kwargs[REPLAY_KEY]` sus items listos para reenviarse
  (mensajes con `phase`, razonamiento cifrado, function calls). Un `AIMessage` sin eso (historial
  de la base, otro proveedor, un mensaje limpiado por el nodo) se manda como texto visible:
  `final_answer`, o `commentary` si iba con tool calls.
- Uso con la convención de LangChain (`input_token_details.cache_read` / `cache_creation`) y
  `model_name` = el nombre del catálogo.
"""

import hashlib
import json
import logging
from functools import lru_cache
from typing import Any, AsyncIterator, Iterator, Sequence

import openai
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

PROVIDER = "openai"
# Parámetros del contrato de OpenAI (PROVIDER_PARAMS.openai en packages/types).
KNOWN_PARAMS = ("reasoning_effort", "verbosity")
# Items de la respuesta listos para reenviarse como input.
REPLAY_KEY = "openai_replay"


# ── Clientes ──────────────────────────────────────────────────────────────────
# Uno por configuración, reutilizado entre llamadas: conserva el pool de conexiones. Los
# reintentos (429, 5xx, red) los hace el SDK con backoff; nadie más reintenta encima. La llave
# sale de OPENAI_API_KEY (Secret Manager en Cloud Run).


@lru_cache(maxsize=32)
def _client(base_url: str | None, timeout: int, max_retries: int) -> openai.OpenAI:
    return openai.OpenAI(base_url=base_url, timeout=timeout, max_retries=max_retries)


@lru_cache(maxsize=32)
def _async_client(base_url: str | None, timeout: int, max_retries: int) -> openai.AsyncOpenAI:
    return openai.AsyncOpenAI(base_url=base_url, timeout=timeout, max_retries=max_retries)


def prompt_cache_key(cache_key: str | None) -> str | None:
    """Llave de caché estable y corta. Agrupa las llamadas que comparten prefijo (mismo
    workflow y agente: mismo system prompt) para que caigan en la misma caché."""
    if not cache_key:
        return None
    return "tsr-" + hashlib.sha256(cache_key.encode()).hexdigest()[:40]


# ── Mensajes → input ──────────────────────────────────────────────────────────


def to_input(messages: Sequence[BaseMessage]) -> list[dict]:
    items: list[dict] = []
    for message in messages:
        if isinstance(message, SystemMessage):
            items.append({"role": "system", "content": visible_text(message)})
        elif isinstance(message, HumanMessage):
            items.append({"role": "user", "content": visible_text(message)})
        elif isinstance(message, ToolMessage):
            items.append(
                {
                    "type": "function_call_output",
                    "call_id": message.tool_call_id,
                    "output": message.content
                    if isinstance(message.content, str)
                    else visible_text(message),
                }
            )
        elif isinstance(message, AIMessage):
            items.extend(_assistant_items(message))
        else:
            logger.warning("Mensaje de tipo %s ignorado al armar el input", type(message).__name__)
    return items


def _assistant_items(message: AIMessage) -> list[dict]:
    replay = message.additional_kwargs.get(REPLAY_KEY)
    if replay:
        return list(replay)

    # Ajeno: historial de la base, otro proveedor o un mensaje limpiado por el nodo. Solo
    # texto visible y tool calls (contrato de conectores).
    items: list[dict] = []
    text = visible_text(message)
    if text:
        items.append(
            {
                "type": "message",
                "role": "assistant",
                "content": text,
                # Texto junto a tool calls es un preámbulo; si no, es la respuesta. Sin `phase`
                # el modelo puede tomar un preámbulo como respuesta final.
                "phase": "commentary" if message.tool_calls else "final_answer",
            }
        )
    for call in message.tool_calls:
        items.append(
            {
                "type": "function_call",
                "call_id": call["id"],
                "name": call["name"],
                "arguments": json.dumps(call.get("args") or {}, ensure_ascii=False),
            }
        )
    return items


def tool_param(tool: Any) -> dict:
    """Tool de LangChain (o dict en formato Chat Completions) → tool de la Responses API."""
    if isinstance(tool, dict) and tool.get("type") == "function" and "name" in tool:
        return tool
    function = convert_to_openai_tool(tool)["function"]
    return {
        "type": "function",
        "name": function["name"],
        "description": function.get("description", ""),
        "parameters": function.get("parameters") or {"type": "object", "properties": {}},
        "strict": False,
    }


# ── Respuesta → AIMessage ─────────────────────────────────────────────────────


def to_ai_message(response: Any, configured_model: str) -> AIMessage:
    blocks: list[dict] = []
    tool_calls: list[dict] = []
    invalid_tool_calls: list[dict] = []
    replay: list[dict] = []

    for item in response.output or []:
        kind = getattr(item, "type", None)
        if kind == "message":
            text = "".join(p.text for p in item.content if getattr(p, "type", None) == "output_text")
            refusal = "".join(
                p.refusal for p in item.content if getattr(p, "type", None) == "refusal"
            )
            phase = getattr(item, "phase", None)
            if text:
                block = {"type": "text", "text": text}
                if phase:
                    block["phase"] = phase
                blocks.append(block)
                replayed = {"type": "message", "role": "assistant", "content": text}
                if phase:
                    replayed["phase"] = phase
                replay.append(replayed)
            if refusal:
                # Bloqueo de seguridad: no es texto para el cliente (ver `block_reason`).
                blocks.append({"type": "refusal", "refusal": refusal})
        elif kind == "function_call":
            replay.append(
                {
                    "type": "function_call",
                    "call_id": item.call_id,
                    "name": item.name,
                    "arguments": item.arguments or "{}",
                }
            )
            try:
                args = json.loads(item.arguments or "{}")
                tool_calls.append(
                    {"type": "tool_call", "name": item.name, "args": args, "id": item.call_id}
                )
            except json.JSONDecodeError as e:
                invalid_tool_calls.append(
                    {
                        "type": "invalid_tool_call",
                        "name": item.name,
                        "args": item.arguments,
                        "id": item.call_id,
                        "error": f"argumentos no son JSON: {e}",
                    }
                )
        elif kind == "reasoning":
            # Sin el contenido cifrado no se puede reenviar con store=False.
            if getattr(item, "encrypted_content", None):
                replay.append(
                    {
                        "type": "reasoning",
                        "id": item.id,
                        "summary": [s.model_dump() for s in item.summary or []],
                        "encrypted_content": item.encrypted_content,
                    }
                )
        else:
            logger.debug("Item de salida '%s' ignorado", kind)

    incomplete = getattr(response, "incomplete_details", None)
    refused = any(b.get("type") == "refusal" for b in blocks)
    if not refused and not tool_calls and not invalid_tool_calls:
        _promote_commentary(blocks, replay, configured_model)
    return AIMessage(
        content=blocks,
        tool_calls=tool_calls,
        invalid_tool_calls=invalid_tool_calls,
        additional_kwargs={REPLAY_KEY: replay},
        usage_metadata=_usage(getattr(response, "usage", None)),
        response_metadata={
            # La llave del costo: el nombre del catálogo, no el snapshot que reporta OpenAI.
            "model_name": configured_model,
            "provider": PROVIDER,
            "provider_model": getattr(response, "model", None),
            "id": getattr(response, "id", None),
            "status": getattr(response, "status", None),
            "incomplete_reason": getattr(incomplete, "reason", None) if incomplete else None,
            # Bloqueo de seguridad: no es un error (docs/plans/router-proveedores-llm.md, Fase 9).
            "blocked": refused,
            "block_reason": "refusal" if refused else None,
        },
    )


def _promote_commentary(blocks: list[dict], replay: list[dict], model: str) -> None:
    """Si el turno terminó sin respuesta final, el último preámbulo ES la respuesta.

    gpt-6-luna a veces escribe la respuesta completa como `commentary` y manda el `final_answer`
    vacío (visto con el prompt real de Autos: 4 de 40 respuestas). Descartar el preámbulo ahí
    dejaba al cliente sin respuesta. Con tool calls no aplica: ese texto sí es un preámbulo.
    Se cambia también en lo que se reenvía, para que el modelo lo lea como su respuesta.
    """
    texts = [b for b in blocks if b.get("type") == "text" and b["text"].strip()]
    if not texts or any(b.get("phase") != "commentary" for b in texts):
        return
    texts[-1]["phase"] = "final_answer"
    messages = [i for i in replay if i["type"] == "message" and i["content"].strip()]
    messages[-1]["phase"] = "final_answer"
    logger.info("%s respondió solo con commentary: se toma como respuesta final", model)


def _usage(usage: Any) -> dict | None:
    if usage is None:
        return None
    details = getattr(usage, "input_tokens_details", None)
    output_details = getattr(usage, "output_tokens_details", None)
    return {
        # Entrada total; el acumulador separa la caché con el desglose.
        "input_tokens": usage.input_tokens,
        "output_tokens": usage.output_tokens,
        "total_tokens": usage.total_tokens,
        "input_token_details": {
            "cache_read": getattr(details, "cached_tokens", 0) or 0,
            # gpt-5.6+ cobra la escritura en caché; los anteriores la reportan en 0.
            "cache_creation": getattr(details, "cache_write_tokens", 0) or 0,
        },
        "output_token_details": {"reasoning": getattr(output_details, "reasoning_tokens", 0) or 0},
    }


# ── Modelo ────────────────────────────────────────────────────────────────────


class ChatOpenAIResponses(BaseChatModel):
    """Modelo de chat de LangChain sobre la Responses API. Lo construye `build`."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    spec: ModelSpec

    @property
    def _llm_type(self) -> str:
        return "openai-responses"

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
        payload: dict[str, Any] = {
            "model": spec.model,
            "input": to_input(messages),
            "store": False,
            "include": ["reasoning.encrypted_content"],
        }
        if spec.temperature is not None:
            payload["temperature"] = spec.temperature
        if spec.max_tokens:
            payload["max_output_tokens"] = spec.max_tokens
        cache_key = prompt_cache_key(spec.cache_key)
        if cache_key:
            payload["prompt_cache_key"] = cache_key

        params = spec.params
        if params.get("reasoning_effort"):
            payload["reasoning"] = {"effort": params["reasoning_effort"]}
        if params.get("verbosity"):
            payload["text"] = {"verbosity": params["verbosity"]}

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
        response = client.responses.create(**self.request(messages, **kwargs))
        return ChatResult(generations=[ChatGeneration(message=to_ai_message(response, self.spec.model))])

    async def _agenerate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: AsyncCallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        client = _async_client(self.spec.api_base, self.spec.timeout, self.spec.max_retries)
        response = await client.responses.create(**self.request(messages, **kwargs))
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
    if choice in ("auto", "none", "required"):
        return choice
    if choice is True or choice == "any":
        return "required"
    if isinstance(choice, str):
        return {"type": "function", "name": choice}
    return choice


def build(spec: ModelSpec) -> BaseChatModel:
    unknown = sorted(set(spec.params) - set(KNOWN_PARAMS))
    if unknown:
        # Solo nombres: los valores vienen del config del cliente.
        logger.warning("Parámetros que OpenAI no conoce, ignorados (%s): %s", spec.model, unknown)
    return ChatOpenAIResponses(spec=spec)
