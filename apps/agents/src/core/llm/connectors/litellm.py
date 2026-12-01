"""
Conector provisional: LiteLLM para todos los proveedores.

Es el comportamiento que el motor tenía antes del router, movido aquí sin cambios para que el
router exista desde ya. Cada proveedor deja de usarlo cuando llega su conector propio
(docs/plans/router-proveedores-llm.md, fases 5 a 7) y este archivo se borra en la Fase 11,
junto con la dependencia. No es un respaldo: nunca convive con el conector nativo de un mismo
proveedor.
"""

import logging

from langchain_core.language_models import BaseChatModel

from ..spec import ModelSpec

logger = logging.getLogger(__name__)


def build(spec: ModelSpec) -> BaseChatModel:
    # Importación diferida: las pruebas la parchean en `langchain_community.chat_models`.
    from langchain_community.chat_models import ChatLiteLLM

    llm_kwargs = {
        "model": spec.model,
        "max_retries": spec.max_retries,
        "request_timeout": spec.timeout,
        "streaming": spec.streaming,
    }

    # temperature solo si se especificó: omitirla deja el default del proveedor (los modelos
    # de razonamiento rechazan cualquier otro valor).
    if spec.temperature is not None:
        llm_kwargs["temperature"] = spec.temperature

    # Parámetros del proveedor → model_kwargs. `allowed_openai_params` le dice a LiteLLM que
    # los mande tal cual: sin eso decide por el NOMBRE del modelo qué acepta y bloquea lo que
    # no reconoce (así falló gpt-6-luna con LiteLLM 1.83). Qué acepta cada modelo lo valida el
    # gateway al guardar el workflow.
    if spec.params:
        llm_kwargs["model_kwargs"] = {
            **spec.params,
            "allowed_openai_params": list(spec.params.keys()),
        }

    # Solo el del agente: LiteLLM nunca mandó el tope del catálogo y cambiarlo aquí movería
    # el comportamiento de producción antes de tiempo.
    if spec.max_tokens:
        llm_kwargs["max_tokens"] = spec.max_tokens

    if spec.api_base:
        llm_kwargs["api_base"] = spec.api_base

    return ChatLiteLLM(**llm_kwargs)
