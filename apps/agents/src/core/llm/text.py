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
