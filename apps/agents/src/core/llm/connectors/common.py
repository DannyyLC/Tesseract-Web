"""Piezas compartidas por los conectores propios."""

import json

from langchain_core.messages import AIMessage, AIMessageChunk
from langchain_core.outputs import ChatGenerationChunk

from ..text import visible_text


def as_single_chunk(message: AIMessage) -> ChatGenerationChunk:
    """Una respuesta completa como un solo fragmento de streaming.

    Streaming mínimo para el panel interno (ExecuteStream), que arma la respuesta con los
    tokens: si la llamada terminó en tool calls el fragmento no lleva texto (el preámbulo no es
    respuesta). Al juntarse vuelve a ser el mismo mensaje para el loop: tool calls, items para
    reenviar, uso y metadata. Token por token es la Fase 10 (opcional).
    """
    return ChatGenerationChunk(
        message=AIMessageChunk(
            content="" if message.tool_calls else visible_text(message),
            tool_call_chunks=[
                {
                    "name": call["name"],
                    "args": json.dumps(call["args"], ensure_ascii=False),
                    "id": call["id"],
                    "index": index,
                }
                for index, call in enumerate(message.tool_calls)
            ],
            additional_kwargs=message.additional_kwargs,
            usage_metadata=message.usage_metadata,
            response_metadata=message.response_metadata,
        )
    )
