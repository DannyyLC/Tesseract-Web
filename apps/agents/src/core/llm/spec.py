"""
Especificación de un modelo a construir: todo lo que un conector necesita, ya resuelto.

La arma el motor a partir de la config del agente (lo que mandó el gateway) y la consume el
router. Separarla de la config cruda deja en un solo lugar las reglas de compatibilidad con
un gateway anterior y la forma de los fallbacks.
"""

from dataclasses import dataclass, field
from typing import Any

from .providers import resolve_provider

DEFAULT_TIMEOUT = 60
DEFAULT_MAX_RETRIES = 2


@dataclass(frozen=True)
class ModelSpec:
    model: str
    provider: str
    # Parámetros propios del proveedor (`provider_params`), ya del proveedor correcto.
    params: dict[str, Any] = field(default_factory=dict)
    temperature: float | None = None
    # Tope de salida que pidió el agente; None = no lo definió.
    max_tokens: int | None = None
    # Tope de salida del modelo en el catálogo. Default de los proveedores que exigen uno
    # (Anthropic) cuando el agente no define `max_tokens`.
    max_output_tokens: int | None = None
    timeout: int = DEFAULT_TIMEOUT
    max_retries: int = DEFAULT_MAX_RETRIES
    api_base: str | None = None
    streaming: bool = False
    # Identifica llamadas que comparten prefijo (mismo workflow y agente) para que el proveedor
    # las mande a la misma caché. Lo usa quien lo soporta (OpenAI: `prompt_cache_key`).
    cache_key: str | None = None


def specs_for_agent(
    agent_config: dict, streaming: bool = False, cache_key: str | None = None
) -> list[ModelSpec]:
    """El modelo principal y sus fallbacks, en orden.

    - Proveedor: el que manda el gateway; si no vino (gateway anterior), se deduce del nombre.
    - Parámetros: `provider_params` (gateway nuevo) o, si no vinieron, `model_params` (gateway
      anterior). Un fallback del mismo proveedor usa los del principal; uno de otro proveedor,
      los defaults del suyo: los del principal no le sirven.
    - `api_base`, igual: es la URL de un endpoint de ESE proveedor (un proxy, Azure OpenAI);
      mandársela al fallback de otro proveedor lo haría fallar justo cuando se necesita.
    - Comunes (temperature, max_tokens, timeout, reintentos): iguales para todos.
    """
    model = agent_config.get("model")
    if not model:
        raise ValueError("La config del agente no trae 'model'")

    provider = resolve_provider(model, agent_config.get("provider"))
    params = dict(agent_config.get("provider_params") or agent_config.get("model_params") or {})
    api_base = agent_config.get("api_base") or None

    common = {
        "temperature": agent_config.get("temperature"),
        "max_tokens": agent_config.get("max_tokens") or None,
        "timeout": agent_config.get("timeout") or DEFAULT_TIMEOUT,
        "max_retries": agent_config.get("max_retries") or DEFAULT_MAX_RETRIES,
        "streaming": streaming,
        "cache_key": cache_key,
    }

    specs = [
        ModelSpec(
            model=model,
            provider=provider,
            params=params,
            api_base=api_base,
            max_output_tokens=agent_config.get("max_output_tokens") or None,
            **common,
        )
    ]

    for fallback in _fallbacks_of(agent_config):
        fallback_provider = resolve_provider(fallback["model"], fallback.get("provider"))
        specs.append(
            ModelSpec(
                model=fallback["model"],
                provider=fallback_provider,
                params=params if fallback_provider == provider else {},
                api_base=api_base if fallback_provider == provider else None,
                max_output_tokens=fallback.get("max_output_tokens") or None,
                **common,
            )
        )
    return specs


def _fallbacks_of(agent_config: dict) -> list[dict]:
    """`fallback_models` (gateway nuevo, con proveedor) o `fallbacks` (solo nombres)."""
    models = agent_config.get("fallback_models")
    if models:
        return [f for f in models if isinstance(f, dict) and f.get("model")]
    return [
        {"model": name}
        for name in (agent_config.get("fallbacks") or [])
        if isinstance(name, str) and name
    ]
