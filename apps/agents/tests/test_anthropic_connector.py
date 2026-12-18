"""
Conector de Anthropic (Messages API), sin red: petición, conversión de mensajes y respuesta.
Las respuestas se construyen con los tipos reales del SDK. La prueba en vivo es
scripts/contract_models.py.
"""

import logging
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

src_path = Path(__file__).parent.parent / "src"
sys.path.insert(0, str(src_path))

from anthropic.types import Message  # noqa: E402
from langchain_core.messages import (  # noqa: E402
    AIMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_core.tools import tool  # noqa: E402

from core.llm import ModelSpec, visible_text  # noqa: E402
from core.llm.connectors import anthropic_messages as an  # noqa: E402


def spec(**fields) -> ModelSpec:
    return ModelSpec(**{"model": "claude-haiku-5-5", "provider": "anthropic", **fields})


def message(*content, stop_reason="end_turn", cache_read=0, cache_write=0) -> Message:
    return Message.model_validate(
        {
            "id": "msg_1",
            "type": "message",
            "role": "assistant",
            "model": "claude-haiku-5-5-20260501",
            "content": list(content),
            "stop_reason": stop_reason,
            "stop_sequence": None,
            "usage": {
                "input_tokens": 100,
                "output_tokens": 20,
                "cache_read_input_tokens": cache_read,
                "cache_creation_input_tokens": cache_write,
            },
        }
    )


TEXT = lambda text: {"type": "text", "text": text}  # noqa: E731
TOOL_USE = {"type": "tool_use", "id": "toolu_1", "name": "consultar_inventario", "input": {"vehiculo": "Versa"}}
THINKING = {"type": "thinking", "thinking": "Debo revisar.", "signature": "SIG"}


@tool
def consultar_inventario(vehiculo: str) -> str:
    """Consulta el inventario."""
    return "ok"


class TestPeticion:
    def test_basica_con_tope_del_catalogo(self):
        payload = an.ChatAnthropicMessages(spec=spec(max_output_tokens=128000)).request(
            [SystemMessage(content="Eres asesor."), HumanMessage(content="hola")]
        )

        assert payload["model"] == "claude-haiku-5-5"
        # Anthropic exige max_tokens: sin el del agente, el del catálogo.
        assert payload["max_tokens"] == 128000
        assert payload["system"] == [{"type": "text", "text": "Eres asesor."}]
        assert payload["messages"] == [{"role": "user", "content": [TEXT("hola")]}]
        # Caché apagada por defecto; temperature nunca.
        assert "cache_control" not in payload
        assert "cache_control" not in payload["system"][0]
        assert "temperature" not in payload

    def test_max_tokens_del_agente_manda(self):
        payload = an.ChatAnthropicMessages(spec=spec(max_tokens=500, max_output_tokens=128000)).request([])

        assert payload["max_tokens"] == 500

    def test_cache_encendida(self):
        payload = an.ChatAnthropicMessages(spec=spec(params={"prompt_cache": True})).request(
            [SystemMessage(content="Eres asesor."), HumanMessage(content="hola")]
        )

        assert payload["system"][-1]["cache_control"] == {"type": "ephemeral"}
        assert payload["cache_control"] == {"type": "ephemeral"}

    def test_prompt_cache_false_es_apagada(self):
        payload = an.ChatAnthropicMessages(spec=spec(params={"prompt_cache": False})).request(
            [SystemMessage(content="x")]
        )

        assert "cache_control" not in payload

    def test_tools(self):
        bound = an.ChatAnthropicMessages(spec=spec()).bind_tools([consultar_inventario])
        payload = bound.bound.request([HumanMessage(content="hola")], **bound.kwargs)

        assert payload["tools"] == [
            {
                "name": "consultar_inventario",
                "description": "Consulta el inventario.",
                "input_schema": {
                    "type": "object",
                    "properties": {"vehiculo": {"type": "string"}},
                    "required": ["vehiculo"],
                },
            }
        ]

    def test_avisos_sin_valores(self, caplog):
        with caplog.at_level(logging.WARNING):
            an.build(spec(params={"top_k": "secreto"}, temperature=0.3))

        assert "top_k" in caplog.text and "temperature" in caplog.text
        assert "secreto" not in caplog.text


class TestMensajes:
    def test_resultados_de_tools_van_juntos_en_un_mensaje_del_usuario(self):
        ajeno = AIMessage(
            content="Reviso ambos.",
            tool_calls=[
                {"name": "a", "args": {}, "id": "t1"},
                {"name": "b", "args": {"x": 1}, "id": "t2"},
            ],
        )
        _, turns = an.to_request_messages(
            [
                HumanMessage(content="hola"),
                ajeno,
                ToolMessage(content="r1", tool_call_id="t1"),
                ToolMessage(content="r2", tool_call_id="t2"),
            ]
        )

        assert turns == [
            {"role": "user", "content": [TEXT("hola")]},
            {
                "role": "assistant",
                "content": [
                    TEXT("Reviso ambos."),
                    {"type": "tool_use", "id": "t1", "name": "a", "input": {}},
                    {"type": "tool_use", "id": "t2", "name": "b", "input": {"x": 1}},
                ],
            },
            {
                "role": "user",
                "content": [
                    {"type": "tool_result", "tool_use_id": "t1", "content": "r1"},
                    {"type": "tool_result", "tool_use_id": "t2", "content": "r2"},
                ],
            },
        ]

    def test_mensaje_de_openai_solo_texto_visible(self):
        """Fallback cruzado: sin el preámbulo de OpenAI ni sus items."""
        de_openai = AIMessage(
            content=[
                {"type": "text", "text": "Reviso.", "phase": "commentary"},
                {"type": "text", "text": "Sí está.", "phase": "final_answer"},
            ],
            additional_kwargs={"openai_replay": [{"type": "reasoning", "id": "rs_1"}]},
        )
        _, turns = an.to_request_messages([de_openai])

        assert turns == [{"role": "assistant", "content": [TEXT("Sí está.")]}]

    def test_respuesta_propia_se_reenvia_con_thinking_firmado(self):
        reply = an.to_ai_message(message(THINKING, TEXT("Reviso."), TOOL_USE, stop_reason="tool_use"), "x")
        _, turns = an.to_request_messages([reply])

        assert turns[0]["content"] == [THINKING, TEXT("Reviso."), TOOL_USE]


class TestRespuesta:
    def test_texto_visible_sin_thinking(self):
        reply = an.to_ai_message(message(THINKING, TEXT("Sí, sigue disponible.")), "claude-haiku-5-5")

        assert visible_text(reply) == "Sí, sigue disponible."

    def test_tool_calls(self):
        reply = an.to_ai_message(message(TEXT("Reviso."), TOOL_USE, stop_reason="tool_use"), "x")

        assert reply.tool_calls == [
            {
                "type": "tool_call",
                "name": "consultar_inventario",
                "args": {"vehiculo": "Versa"},
                "id": "toolu_1",
            }
        ]

    def test_uso_en_convencion_de_langchain(self):
        """Anthropic reporta la entrada sin caché; aquí input_tokens es la total."""
        reply = an.to_ai_message(message(TEXT("ok"), cache_read=800, cache_write=50), "claude-haiku-5-5")

        assert reply.usage_metadata["input_tokens"] == 950
        assert reply.usage_metadata["input_token_details"] == {"cache_read": 800, "cache_creation": 50}
        assert reply.response_metadata["model_name"] == "claude-haiku-5-5"
        assert reply.response_metadata["provider_model"] == "claude-haiku-5-5-20260501"

    def test_rechazo_es_bloqueo_sin_texto(self):
        """Lo que alcanzó a escribir antes de negarse no llega al cliente."""
        reply = an.to_ai_message(message(TEXT("Claro, para eso"), stop_reason="refusal"), "x")

        assert reply.response_metadata["blocked"] is True
        assert reply.response_metadata["block_reason"] == "refusal"
        assert visible_text(reply) == ""

    def test_respuesta_normal_no_esta_bloqueada(self):
        assert an.to_ai_message(message(TEXT("ok")), "x").response_metadata["blocked"] is False


class TestLlamada:
    def test_invoke_con_reintentos_y_timeout_del_agente(self):
        captured = {}

        def create(**payload):
            captured.update(payload)
            return message(TEXT("hola"))

        fake_client = SimpleNamespace(messages=SimpleNamespace(create=create))
        with patch.object(an, "_client", return_value=fake_client) as client:
            reply = an.build(spec(timeout=30, max_retries=4)).invoke([HumanMessage(content="hola")])

        client.assert_called_once_with(None, 30, 4)
        assert captured["model"] == "claude-haiku-5-5"
        assert visible_text(reply) == "hola"

    def test_streaming_del_panel_sin_preambulo(self):
        fake_client = SimpleNamespace(
            messages=SimpleNamespace(
                create=lambda **_: message(TEXT("Reviso."), TOOL_USE, stop_reason="tool_use")
            )
        )
        with patch.object(an, "_client", return_value=fake_client):
            chunks = list(an.build(spec()).stream([HumanMessage(content="hola")]))
        merged = chunks[0]
        for c in chunks[1:]:
            merged += c

        assert merged.content == ""
        assert merged.tool_calls[0]["name"] == "consultar_inventario"
