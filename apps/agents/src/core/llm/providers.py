"""
Proveedor de un modelo: decide qué conector lo atiende.

La fuente de verdad es el catálogo (`llm_models.provider`), que el gateway manda en
`AgentConfig.provider`. Inferirlo por el nombre solo existe para un gateway anterior a ese
campo y se borra cuando gateway y motor nuevos estén desplegados
(docs/plans/router-proveedores-llm.md, Fase 11).
"""

import re

PROVIDERS = ("openai", "anthropic", "google")


class UnknownProviderError(ValueError):
    """El modelo no tiene un proveedor con conector."""


_PREFIXES = (
    ("gpt-", "openai"),
    ("chatgpt-", "openai"),
    ("claude-", "anthropic"),
    ("gemini-", "google"),
)
# Serie o de OpenAI: o1, o3, o4-mini…
_OPENAI_O_SERIES = re.compile(r"^o\d")


def resolve_provider(model: str, provider: str | None = None) -> str:
    """El proveedor que manda el gateway o, si no vino, el que se deduce del nombre.

    Nunca hay un default silencioso: mandar un modelo al conector equivocado fallaría con un
    error del proveedor mucho más difícil de leer que este.
    """
    if provider:
        if provider not in PROVIDERS:
            raise UnknownProviderError(
                f"El proveedor '{provider}' del modelo '{model}' no tiene conector "
                f"(disponibles: {', '.join(PROVIDERS)})"
            )
        return provider

    name = (model or "").lower()
    for prefix, inferred in _PREFIXES:
        if name.startswith(prefix):
            return inferred
    if _OPENAI_O_SERIES.match(name):
        return "openai"
    raise UnknownProviderError(
        f"No se puede deducir el proveedor del modelo '{model}' y el gateway no lo mandó"
    )
