"""
Conector de Google: Gemini API con el SDK oficial (`google-genai`).

Cumple el contrato de `core/llm/connectors/__init__.py`:
- Cada respuesta guarda en `additional_kwargs[REPLAY_KEY]` sus partes tal cual, con su
  `thought_signature`: Gemini las exige de vuelta en el function calling multi-turno (si faltan
  responde `MISSING_THOUGHT_SIGNATURE`). Una function call ajena (otro proveedor) no tiene firma
  y lleva la firma comodín que Google documenta para llamadas no generadas por Gemini.
- Bloqueo de seguridad (prompt bloqueado o `finish_reason` de seguridad): respuesta sin texto
  visible y `blocked` en la metadata. No es un error; su tratamiento es la Fase 9.
- Uso con la convención de LangChain: `prompt_token_count` ya incluye la caché implícita
  (`cached_content_token_count`); los tokens de pensamiento se cobran como salida y Gemini los
  reporta aparte, así que se suman a `output_tokens`. `model_name` = el nombre del catálogo.
- El SDK puede ejecutar funciones de Python por su cuenta (automatic function calling): se
  desactiva, las tools las ejecuta el motor.

Llave: GEMINI_API_KEY. El cliente se crea al llamar, no al construir: un fallback de Gemini sin
llave no impide armar la cadena, solo falla si de verdad se usa.
"""

import logging
import os
import uuid
from functools import lru_cache
from typing import Any, AsyncIterator, Iterator, Sequence

from google import genai
from google.genai import types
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

PROVIDER = "google"
# Parámetros del contrato de Google (PROVIDER_PARAMS.google en packages/types).
KNOWN_PARAMS = ("thinking_level",)
REPLAY_KEY = "gemini_replay"
# Firma para function calls que no generó Gemini (fallback desde otro proveedor). Documentada
# por Google para saltar la validación de thought signatures en llamadas inyectadas.
FOREIGN_THOUGHT_SIGNATURE = b"skip_thought_signature_validator"

BLOCKING_FINISH_REASONS = {
    "SAFETY",
    "BLOCKLIST",
    "PROHIBITED_CONTENT",
    "SPII",
    "IMAGE_SAFETY",
    "IMAGE_PROHIBITED_CONTENT",
    "MODEL_ARMOR",
}


# ── Cliente ───────────────────────────────────────────────────────────────────


@lru_cache(maxsize=32)
def _client(base_url: str | None, timeout: int, max_retries: int) -> genai.Client:
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise RuntimeError("Falta GEMINI_API_KEY para llamar a un modelo de Gemini")
    return genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(
            base_url=base_url,
            timeout=timeout * 1000,  # milisegundos
            # Los reintentos los hace el SDK; nadie reintenta encima.
            retry_options=types.HttpRetryOptions(attempts=max_retries + 1),
        ),
    )


# ── Mensajes → contents ───────────────────────────────────────────────────────


def to_contents(messages: Sequence[BaseMessage]) -> tuple[str | None, list[types.Content]]:
    """(system_instruction, contents). Agrupa turnos consecutivos del mismo rol."""
    system: list[str] = []
    contents: list[types.Content] = []
    call_names: dict[str, str] = {}

    def add(role: str, parts: list[types.Part]) -> None:
        if not parts:
            return
        if contents and contents[-1].role == role:
            contents[-1].parts.extend(parts)
        else:
            contents.append(types.Content(role=role, parts=list(parts)))

    for message in messages:
        if isinstance(message, SystemMessage):
            text = visible_text(message)
            if text:
                system.append(text)
        elif isinstance(message, HumanMessage):
            text = visible_text(message)
            if text:
                add("user", [types.Part(text=text)])
        elif isinstance(message, AIMessage):
            for call in message.tool_calls:
                call_names[call["id"]] = call["name"]
            add("model", _model_parts(message))
        elif isinstance(message, ToolMessage):
            name = message.name or call_names.get(message.tool_call_id) or "tool"
            output = message.content if isinstance(message.content, str) else visible_text(message)
            add(
                "user",
                [
                    types.Part(
                        function_response=types.FunctionResponse(
                            id=message.tool_call_id, name=name, response={"result": output}
                        )
                    )
                ],
            )
        else:
            logger.warning("Mensaje de tipo %s ignorado al armar la petición", type(message).__name__)

    return ("\n\n".join(system) or None), contents


def _model_parts(message: AIMessage) -> list[types.Part]:
    replay = message.additional_kwargs.get(REPLAY_KEY)
    if replay:
        return [types.Part.model_validate(part) for part in replay]

    # Ajeno: texto visible + function calls con la firma comodín.
    parts: list[types.Part] = []
    text = visible_text(message)
    if text:
        parts.append(types.Part(text=text))
    for call in message.tool_calls:
        parts.append(
            types.Part(
                function_call=types.FunctionCall(
                    id=call["id"], name=call["name"], args=call.get("args") or {}
                ),
                thought_signature=FOREIGN_THOUGHT_SIGNATURE,
            )
        )
    return parts


def tool_declaration(tool: Any) -> types.FunctionDeclaration:
    function = convert_to_openai_tool(tool)["function"]
    return types.FunctionDeclaration(
        name=function["name"],
        description=function.get("description", ""),
        parameters_json_schema=function.get("parameters") or {"type": "object", "properties": {}},
    )


# ── Respuesta → AIMessage ─────────────────────────────────────────────────────


def to_ai_message(response: Any, configured_model: str) -> AIMessage:
    blocks: list[dict] = []
    tool_calls: list[dict] = []
    replay: list[dict] = []

    candidate = (response.candidates or [None])[0]
    finish_reason = _enum_name(getattr(candidate, "finish_reason", None))
    feedback = getattr(response, "prompt_feedback", None)
    prompt_block = _enum_name(getattr(feedback, "block_reason", None))
    blocked = bool(prompt_block) or finish_reason in BLOCKING_FINISH_REASONS

    parts = (candidate.content.parts if candidate and candidate.content else None) or []
    if not blocked:
        for part in parts:
            replay.append(part.model_dump(exclude_none=True))
            if part.function_call:
                call = part.function_call
                tool_calls.append(
                    {
                        "type": "tool_call",
                        "name": call.name,
                        "args": dict(call.args or {}),
                        # Gemini no siempre manda id; el motor lo necesita para el ToolMessage.
                        "id": call.id or f"call_{uuid.uuid4().hex[:12]}",
                    }
                )
            elif part.text and part.thought:
                blocks.append({"type": "thinking", "thinking": part.text})
            elif part.text:
                blocks.append({"type": "text", "text": part.text})

    return AIMessage(
        content=blocks,
        tool_calls=tool_calls,
        additional_kwargs={REPLAY_KEY: replay},
        usage_metadata=_usage(getattr(response, "usage_metadata", None)),
        response_metadata={
            "model_name": configured_model,
            "provider": PROVIDER,
            "provider_model": getattr(response, "model_version", None),
            "finish_reason": finish_reason,
            # Bloqueo de seguridad: no es un error (docs/plans/router-proveedores-llm.md, Fase 9).
            "blocked": blocked,
            "block_reason": prompt_block or (finish_reason if blocked else None),
        },
    )


def _enum_name(value: Any) -> str | None:
    if value is None:
        return None
    return getattr(value, "name", None) or str(value)


def _usage(usage: Any) -> dict | None:
    if usage is None:
        return None
    prompt = (getattr(usage, "prompt_token_count", None) or 0) + (
        getattr(usage, "tool_use_prompt_token_count", None) or 0
    )
    output = (getattr(usage, "candidates_token_count", None) or 0) + (
        getattr(usage, "thoughts_token_count", None) or 0
    )
    return {
        "input_tokens": prompt,
        "output_tokens": output,
        "total_tokens": prompt + output,
        "input_token_details": {
            "cache_read": getattr(usage, "cached_content_token_count", None) or 0,
            # Caché implícita: no hay escritura cobrada. La explícita (cachedContents) no se usa.
            "cache_creation": 0,
        },
        "output_token_details": {"reasoning": getattr(usage, "thoughts_token_count", None) or 0},
    }


# ── Modelo ────────────────────────────────────────────────────────────────────


class ChatGemini(BaseChatModel):
    """Modelo de chat de LangChain sobre la Gemini API. Lo construye `build`."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    spec: ModelSpec

    @property
    def _llm_type(self) -> str:
        return "google-genai"

    @property
    def _identifying_params(self) -> dict[str, Any]:
        return {"model": self.spec.model, "provider": PROVIDER}

    def bind_tools(self, tools: Sequence[Any], *, tool_choice: Any = None, **kwargs: Any):
        kwargs["tools"] = [tool_declaration(t) for t in tools]
        if tool_choice is not None:
            kwargs["tool_choice"] = tool_choice
        return self.bind(**kwargs)

    def request(self, messages: Sequence[BaseMessage], **kwargs: Any) -> dict:
        spec = self.spec
        system, contents = to_contents(messages)
        config: dict[str, Any] = {
            "automatic_function_calling": types.AutomaticFunctionCallingConfig(disable=True),
        }
        if system:
            config["system_instruction"] = system
        if spec.temperature is not None:
            config["temperature"] = spec.temperature
        if spec.max_tokens:
            config["max_output_tokens"] = spec.max_tokens
        if spec.params.get("thinking_level"):
            config["thinking_config"] = types.ThinkingConfig(
                thinking_level=spec.params["thinking_level"].upper()
            )
        if kwargs.get("tools"):
            config["tools"] = [types.Tool(function_declarations=kwargs["tools"])]
            if kwargs.get("tool_choice") is not None:
                config["tool_config"] = _tool_config(kwargs["tool_choice"])
        return {
            "model": spec.model,
            "contents": contents,
            "config": types.GenerateContentConfig(**config),
        }

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        client = _client(self.spec.api_base, self.spec.timeout, self.spec.max_retries)
        response = client.models.generate_content(**self.request(messages, **kwargs))
        return ChatResult(generations=[ChatGeneration(message=to_ai_message(response, self.spec.model))])

    async def _agenerate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: AsyncCallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        client = _client(self.spec.api_base, self.spec.timeout, self.spec.max_retries)
        response = await client.aio.models.generate_content(**self.request(messages, **kwargs))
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


def _tool_config(choice: Any) -> types.ToolConfig:
    if choice in ("auto", None):
        mode, names = "AUTO", None
    elif choice == "none":
        mode, names = "NONE", None
    elif choice in ("required", "any") or choice is True:
        mode, names = "ANY", None
    else:
        mode, names = "ANY", [str(choice)]
    return types.ToolConfig(
        function_calling_config=types.FunctionCallingConfig(mode=mode, allowed_function_names=names)
    )


def build(spec: ModelSpec) -> BaseChatModel:
    unknown = sorted(set(spec.params) - set(KNOWN_PARAMS))
    if unknown:
        # Solo nombres: los valores vienen del config del cliente.
        logger.warning("Parámetros que Gemini no conoce, ignorados (%s): %s", spec.model, unknown)
    return ChatGemini(spec=spec)
