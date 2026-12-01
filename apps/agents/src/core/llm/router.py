"""
Router de proveedores: elige el conector de cada modelo.

El resto del motor pide modelos solo por aquí (`build_chat_model`). Ninguna otra parte sabe
qué cliente atiende a qué proveedor ni lee su formato de respuesta.
"""

import logging
from typing import Callable

from langchain_core.language_models import BaseChatModel

from .connectors import anthropic_messages, google_genai, openai_responses
from .spec import ModelSpec

logger = logging.getLogger(__name__)

Connector = Callable[[ModelSpec], BaseChatModel]

# Un conector propio por proveedor, sobre su SDK oficial (docs/plans/router-proveedores-llm.md).
CONNECTORS: dict[str, Connector] = {
    "openai": openai_responses.build,
    "anthropic": anthropic_messages.build,
    "google": google_genai.build,
}


def build_chat_model(spec: ModelSpec) -> BaseChatModel:
    connector = CONNECTORS.get(spec.provider)
    if connector is None:
        # `resolve_provider` ya lo impide; esto cubre un ModelSpec armado a mano.
        raise ValueError(f"Sin conector para el proveedor '{spec.provider}' ({spec.model})")
    return connector(spec)
