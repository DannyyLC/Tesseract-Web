"""
Capa de proveedores LLM (docs/plans/router-proveedores-llm.md).

- `specs_for_agent`: config del agente → modelo principal y fallbacks, ya resueltos.
- `build_chat_model`: el conector de su proveedor construye el modelo.
- `visible_text`: el texto que ve el cliente de una respuesta.
- `preamble_text`: el texto que acompañó a una tool call (respaldo si no hubo respuesta).
- `block_reason`: si el proveedor bloqueó la respuesta por seguridad.
"""

from .providers import PROVIDERS, UnknownProviderError, resolve_provider
from .router import build_chat_model
from .spec import ModelSpec, specs_for_agent
from .text import block_reason, preamble_text, visible_text

__all__ = [
    "PROVIDERS",
    "ModelSpec",
    "UnknownProviderError",
    "block_reason",
    "build_chat_model",
    "preamble_text",
    "resolve_provider",
    "specs_for_agent",
    "visible_text",
]
