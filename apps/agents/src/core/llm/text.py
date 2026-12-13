"""
Qué texto ve el cliente de una respuesta del modelo.

Con LiteLLM `content` siempre era `str`. Con clientes nativos puede ser una lista de bloques:
texto con `phase` (OpenAI separa el preámbulo `commentary` de la respuesta `final_answer`),
razonamiento, tool calls… Este es el ÚNICO lugar que decide qué de eso llega al cliente, al
historial y a las variables del workflow. Nadie más debe leer `message.content` para eso.
"""

from typing import Any

# Bloques que nunca son texto para el cliente aunque traigan `text`.
_HIDDEN_PHASES = {"commentary"}


def block_reason(message: Any) -> str | None:
    """Motivo del bloqueo de seguridad del proveedor, o None si la respuesta no se bloqueó.

    Los conectores lo dejan en `response_metadata` (`blocked` y `block_reason`). Un bloqueo no
    es un error: la respuesta no trae texto visible y el gateway contesta con el mensaje que
    configuró el workflow (docs/plans/router-proveedores-llm.md, Fase 9).
    """
    metadata = getattr(message, "response_metadata", None) or {}
    if not metadata.get("blocked"):
        return None
    return str(metadata.get("block_reason") or "blocked")


def visible_text(message_or_content: Any) -> str:
    """Texto visible de un mensaje (o de su `content`).

    - `str`: se devuelve tal cual (sin `strip`, para no cambiar lo que ya hacía cada nodo).
    - lista de bloques: se concatenan solo los bloques de texto que no son preámbulo. Se
      excluyen razonamiento, `thinking`, tool calls y cualquier otro tipo.
    """
    content = getattr(message_or_content, "content", message_or_content)
    if content is None:
        return ""
    if isinstance(content, str):
        return content

    parts: list[str] = []
    for block in content:
        if isinstance(block, str):
            parts.append(block)
        elif isinstance(block, dict) and block.get("type") == "text":
            if block.get("phase") in _HIDDEN_PHASES:
                continue
            parts.append(block.get("text") or "")
    return "".join(parts)


def preamble_text(message: Any) -> str:
    """Texto que acompañó a una tool call, preámbulo de OpenAI (`commentary`) incluido.

    Normalmente no lo ve el cliente. Solo sirve de respaldo cuando el turno termina sin
    respuesta (ver el nodo agente).
    """
    text = visible_text(message)
    if text.strip():
        return text
    content = getattr(message, "content", None)
    if not isinstance(content, list):
        return ""
    commentary = [
        b.get("text") or ""
        for b in content
        if isinstance(b, dict) and b.get("type") == "text" and b.get("phase") in _HIDDEN_PHASES
    ]
    return "".join(commentary)
