"""
Conector de Google (Gemini API), sin red: petición, conversión de mensajes y respuesta.
Las respuestas se construyen con los tipos reales del SDK. No hay modelos de Gemini en el
catálogo todavía; la prueba en vivo queda para cuando se dé de alta el primero.
"""

import logging
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest

src_path = Path(__file__).parent.parent / "src"
sys.path.insert(0, str(src_path))

from google.genai import types  # noqa: E402
from langchain_core.messages import (  # noqa: E402
    AIMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_core.tools import tool  # noqa: E402

from core.llm import ModelSpec, visible_text  # noqa: E402
from core.llm.connectors import google_genai as gg  # noqa: E402


def spec(**fields) -> ModelSpec:
    return ModelSpec(**{"model": "gemini-4-pro", "provider": "google", **fields})


def response(*parts, finish_reason="STOP", block_reason=None, usage=None):
    return types.GenerateContentResponse.model_validate(
        {
            "candidates": [
                {
                    "content": {"role": "model", "parts": list(parts)},
                    "finish_reason": finish_reason,
                }
            ],
            "prompt_feedback": {"block_reason": block_reason} if block_reason else None,
            "usage_metadata": usage
            or {
                "prompt_token_count": 1000,
                "cached_content_token_count": 700,
                "candidates_token_count": 40,
                "thoughts_token_count": 60,
                "total_token_count": 1100,
            },
            "model_version": "gemini-4-pro-001",
        }
    )


CALL = {
    "function_call": {"id": "fc_1", "name": "consultar_inventario", "args": {"vehiculo": "Versa"}},
    "thought_signature": b"FIRMA",
}


@tool
def consultar_inventario(vehiculo: str) -> str:
    """Consulta el inventario."""
    return "ok"


class TestPeticion:
    def test_basica(self):
        req = gg.ChatGemini(spec=spec(max_output_tokens=65000)).request(
            [SystemMessage(content="Eres asesor."), HumanMessage(content="hola")]
        )
        config = req["config"]

        assert req["model"] == "gemini-4-pro"
        assert config.system_instruction == "Eres asesor."
        assert config.automatic_function_calling.disable is True
        # Gemini no exige tope: sin max_tokens del agente, decide el modelo.
        assert config.max_output_tokens is None
        assert config.temperature is None and config.thinking_config is None
        assert [c.role for c in req["contents"]] == ["user"]

    def test_parametros_del_agente(self):
        config = gg.ChatGemini(
            spec=spec(temperature=0.4, max_tokens=800, params={"thinking_level": "low"})
        ).request([HumanMessage(content="hola")])["config"]

        assert config.temperature == 0.4
        assert config.max_output_tokens == 800
        assert config.thinking_config.thinking_level == types.ThinkingLevel.LOW

    def test_tools_sin_ejecucion_automatica(self):
        bound = gg.ChatGemini(spec=spec()).bind_tools([consultar_inventario])
        config = bound.bound.request([HumanMessage(content="hola")], **bound.kwargs)["config"]

        declaration = config.tools[0].function_declarations[0]
        assert declaration.name == "consultar_inventario"
        assert declaration.parameters_json_schema["required"] == ["vehiculo"]

    def test_parametro_desconocido(self, caplog):
        with caplog.at_level(logging.WARNING):
            gg.build(spec(params={"top_k": "secreto"}))

        assert "top_k" in caplog.text and "secreto" not in caplog.text


class TestMensajes:
    def test_respuesta_propia_conserva_la_firma(self):
        reply = gg.to_ai_message(response({"text": "Reviso."}, CALL), "gemini-4-pro")
        _, contents = gg.to_contents(
            [
                HumanMessage(content="¿Sigue el Versa?"),
                reply,
                ToolMessage(content="disponible", tool_call_id="fc_1", name="consultar_inventario"),
            ]
        )

        assert [c.role for c in contents] == ["user", "model", "user"]
        call_part = contents[1].parts[1]
        assert call_part.function_call.name == "consultar_inventario"
        assert call_part.thought_signature == b"FIRMA"
        result = contents[2].parts[0].function_response
        assert (result.id, result.name, result.response) == (
            "fc_1",
            "consultar_inventario",
            {"result": "disponible"},
        )

    def test_function_call_ajena_lleva_la_firma_comodin(self):
        de_openai = AIMessage(
            content=[{"type": "text", "text": "Reviso.", "phase": "commentary"}],
            tool_calls=[{"name": "inventario", "args": {"v": 1}, "id": "call_1"}],
        )
        _, contents = gg.to_contents(
            [de_openai, ToolMessage(content="ok", tool_call_id="call_1")]
        )

        part = contents[0].parts[0]
        assert part.function_call.name == "inventario"
        assert part.thought_signature == gg.FOREIGN_THOUGHT_SIGNATURE
        # Sin `name` en el ToolMessage, se toma de la tool call.
        assert contents[1].parts[0].function_response.name == "inventario"


class TestRespuesta:
    def test_texto_visible_sin_pensamiento(self):
        reply = gg.to_ai_message(
            response({"text": "Pienso...", "thought": True}, {"text": "Sí está."}), "gemini-4-pro"
        )

        assert visible_text(reply) == "Sí está."

    def test_uso(self):
        reply = gg.to_ai_message(response({"text": "ok"}), "gemini-4-pro")

        assert reply.usage_metadata["input_tokens"] == 1000
        # El pensamiento se cobra como salida y Gemini lo reporta aparte.
        assert reply.usage_metadata["output_tokens"] == 100
        assert reply.usage_metadata["input_token_details"] == {"cache_read": 700, "cache_creation": 0}
        assert reply.response_metadata["model_name"] == "gemini-4-pro"
        assert reply.response_metadata["provider_model"] == "gemini-4-pro-001"

    def test_function_call_sin_id_recibe_uno(self):
        call = {"function_call": {"name": "x", "args": {}}}
        reply = gg.to_ai_message(response(call), "gemini-4-pro")

        assert reply.tool_calls[0]["id"].startswith("call_")

    @pytest.mark.parametrize(
        "kwargs",
        [{"finish_reason": "SAFETY"}, {"finish_reason": "PROHIBITED_CONTENT"}, {"block_reason": "SAFETY"}],
    )
    def test_bloqueo_no_es_error_ni_texto(self, kwargs):
        reply = gg.to_ai_message(response({"text": "parcial"}, **kwargs), "gemini-4-pro")

        assert visible_text(reply) == ""
        assert reply.response_metadata["blocked"] is True
        assert reply.response_metadata["block_reason"]


class TestLlamada:
    def test_sin_llave_falla_al_llamar_no_al_construir(self, monkeypatch):
        monkeypatch.delenv("GEMINI_API_KEY", raising=False)
        gg._client.cache_clear()
        model = gg.build(spec())  # armar la cadena de fallbacks no falla

        with pytest.raises(RuntimeError, match="GEMINI_API_KEY"):
            model.invoke([HumanMessage(content="hola")])

    def test_invoke(self):
        captured = {}

        def generate_content(**request):
            captured.update(request)
            return response({"text": "hola"})

        fake = SimpleNamespace(models=SimpleNamespace(generate_content=generate_content))
        with patch.object(gg, "_client", return_value=fake) as client:
            reply = gg.build(spec(timeout=30, max_retries=4)).invoke([HumanMessage(content="hola")])

        client.assert_called_once_with(None, 30, 4)
        assert captured["model"] == "gemini-4-pro"
        assert visible_text(reply) == "hola"
