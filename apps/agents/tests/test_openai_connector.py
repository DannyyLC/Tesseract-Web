"""
Conector de OpenAI (Responses API), sin red: petición, conversión de mensajes y respuesta.
Los items de salida se construyen con los tipos reales del SDK para que un cambio de formato
rompa aquí y no en producción. La prueba en vivo es scripts/contract_models.py.
"""

import logging
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

src_path = Path(__file__).parent.parent / "src"
sys.path.insert(0, str(src_path))

import pytest  # noqa: E402
from langchain_core.messages import (  # noqa: E402
    AIMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_core.tools import tool  # noqa: E402
from openai.types.responses import (  # noqa: E402
    ResponseFunctionToolCall,
    ResponseOutputMessage,
    ResponseReasoningItem,
    ResponseUsage,
)

from core.llm import ModelSpec, visible_text  # noqa: E402
from core.llm.connectors import openai_responses as oa  # noqa: E402


def spec(**fields) -> ModelSpec:
    return ModelSpec(**{"model": "gpt-6-luna", "provider": "openai", **fields})


def message(text: str, phase: str | None) -> ResponseOutputMessage:
    return ResponseOutputMessage.model_validate(
        {
            "id": "msg_1",
            "type": "message",
            "role": "assistant",
            "status": "completed",
            "phase": phase,
            "content": [{"type": "output_text", "text": text, "annotations": []}],
        }
    )


def function_call(name: str, arguments: str, call_id: str = "call_1") -> ResponseFunctionToolCall:
    return ResponseFunctionToolCall.model_validate(
        {"type": "function_call", "name": name, "arguments": arguments, "call_id": call_id}
    )


def usage(input_tokens=1000, cached=600, written=100, output=50) -> ResponseUsage:
    return ResponseUsage.model_validate(
        {
            "input_tokens": input_tokens,
            "input_tokens_details": {"cached_tokens": cached, "cache_write_tokens": written},
            "output_tokens": output,
            "output_tokens_details": {"reasoning_tokens": 10},
            "total_tokens": input_tokens + output,
        }
    )


def response(*items, **extra):
    return SimpleNamespace(
        output=list(items),
        usage=extra.get("usage", usage()),
        model="gpt-6-luna-2026-05-18",
        id="resp_1",
        status="completed",
        incomplete_details=None,
    )


@tool
def consultar_inventario(vehiculo: str) -> str:
    """Consulta el inventario."""
    return "ok"


class TestPeticion:
    def test_basica(self):
        payload = oa.ChatOpenAIResponses(spec=spec()).request([HumanMessage(content="hola")])

        assert payload["model"] == "gpt-6-luna"
        assert payload["store"] is False
        assert payload["include"] == ["reasoning.encrypted_content"]
        # Lo que el agente no define no se manda.
        for key in ("temperature", "max_output_tokens", "reasoning", "text", "tools"):
            assert key not in payload

    def test_parametros_del_agente(self):
        model = oa.ChatOpenAIResponses(
            spec=spec(
                temperature=1,
                max_tokens=500,
                params={"reasoning_effort": "none", "verbosity": "low"},
                cache_key="wf-1:ventas",
            )
        )
        payload = model.request([HumanMessage(content="hola")])

        assert payload["temperature"] == 1
        assert payload["max_output_tokens"] == 500
        assert payload["reasoning"] == {"effort": "none"}
        assert payload["text"] == {"verbosity": "low"}
        assert payload["prompt_cache_key"] == oa.prompt_cache_key("wf-1:ventas")
        assert len(payload["prompt_cache_key"]) <= 64

    def test_el_tope_del_catalogo_no_se_manda(self):
        """OpenAI no exige tope: sin max_tokens del agente, decide el modelo."""
        payload = oa.ChatOpenAIResponses(spec=spec(max_output_tokens=128000)).request([])

        assert "max_output_tokens" not in payload

    def test_tools_en_formato_responses(self):
        bound = oa.ChatOpenAIResponses(spec=spec()).bind_tools([consultar_inventario])
        payload = bound.bound.request([HumanMessage(content="hola")], **bound.kwargs)

        assert payload["tools"] == [
            {
                "type": "function",
                "name": "consultar_inventario",
                "description": "Consulta el inventario.",
                "parameters": {
                    "type": "object",
                    "properties": {"vehiculo": {"type": "string"}},
                    "required": ["vehiculo"],
                },
                "strict": False,
            }
        ]

    def test_parametro_desconocido_se_ignora_con_aviso_sin_valor(self, caplog):
        with caplog.at_level(logging.WARNING):
            model = oa.build(spec(params={"top_k": "secreto"}))

        assert "top_k" in caplog.text
        assert "secreto" not in caplog.text
        assert "top_k" not in model.request([])


class TestMensajesAInput:
    def test_historial_de_la_base_va_como_respuesta_final(self):
        items = oa.to_input(
            [
                SystemMessage(content="Eres un asesor."),
                HumanMessage(content="Hola"),
                AIMessage(content="¡Hola! ¿En qué le ayudo?"),
                HumanMessage(content="¿Sigue el Versa?"),
            ]
        )

        assert items == [
            {"role": "system", "content": "Eres un asesor."},
            {"role": "user", "content": "Hola"},
            {
                "type": "message",
                "role": "assistant",
                "content": "¡Hola! ¿En qué le ayudo?",
                "phase": "final_answer",
            },
            {"role": "user", "content": "¿Sigue el Versa?"},
        ]

    def test_mensaje_ajeno_con_tool_calls(self):
        """De otro proveedor (fallback cruzado): solo texto visible y tool calls."""
        ajeno = AIMessage(
            content=[
                {"type": "thinking", "thinking": "..."},
                {"type": "text", "text": "Déjame revisar."},
            ],
            tool_calls=[{"name": "consultar_inventario", "args": {"vehiculo": "Versa"}, "id": "t1"}],
        )
        items = oa.to_input([ajeno, ToolMessage(content="disponible", tool_call_id="t1")])

        assert items == [
            {"type": "message", "role": "assistant", "content": "Déjame revisar.", "phase": "commentary"},
            {
                "type": "function_call",
                "call_id": "t1",
                "name": "consultar_inventario",
                "arguments": '{"vehiculo": "Versa"}',
            },
            {"type": "function_call_output", "call_id": "t1", "output": "disponible"},
        ]

    def test_respuesta_propia_se_reenvia_completa(self):
        """Dentro del loop: preámbulo con su phase, razonamiento cifrado y function call."""
        reasoning = ResponseReasoningItem.model_validate(
            {"id": "rs_1", "type": "reasoning", "summary": [], "encrypted_content": "ENC"}
        )
        reply = oa.to_ai_message(
            response(
                reasoning,
                message("Reviso el inventario.", "commentary"),
                function_call("consultar_inventario", '{"vehiculo": "Versa"}'),
            ),
            "gpt-6-luna",
        )

        assert oa.to_input([reply]) == [
            {"type": "reasoning", "id": "rs_1", "summary": [], "encrypted_content": "ENC"},
            {
                "type": "message",
                "role": "assistant",
                "content": "Reviso el inventario.",
                "phase": "commentary",
            },
            {
                "type": "function_call",
                "call_id": "call_1",
                "name": "consultar_inventario",
                "arguments": '{"vehiculo": "Versa"}',
            },
        ]


class TestRespuesta:
    def test_preambulo_y_respuesta_separados(self):
        """El caso que duplicaba en WhatsApp: al cliente solo llega la respuesta."""
        reply = oa.to_ai_message(
            response(
                message("Claro, le ayudo.", "commentary"),
                message("El Versa 2024 sigue disponible.", "final_answer"),
            ),
            "gpt-6-luna",
        )

        assert visible_text(reply) == "El Versa 2024 sigue disponible."

    @pytest.mark.parametrize("final", [None, "", "  "])
    def test_respuesta_escrita_como_preambulo_no_se_pierde(self, final):
        """gpt-6-luna: la respuesta en `commentary` y el `final_answer` vacío o ausente."""
        items = [message("Hola, soy Gustavo. ¿Te encuentras en Aguascalientes?", "commentary")]
        if final is not None:
            items.append(message(final, "final_answer"))

        reply = oa.to_ai_message(response(*items), "gpt-6-luna")

        assert visible_text(reply).strip() == "Hola, soy Gustavo. ¿Te encuentras en Aguascalientes?"
        assert oa.to_input([reply])[0]["phase"] == "final_answer"

    def test_de_varios_preambulos_sin_respuesta_solo_sale_el_ultimo(self):
        reply = oa.to_ai_message(
            response(message("Reviso.", "commentary"), message("Sí está.", "commentary")), "gpt-6-luna"
        )

        assert visible_text(reply) == "Sí está."

    def test_preambulo_con_tool_call_sigue_oculto(self):
        reply = oa.to_ai_message(
            response(message("Déjame revisar.", "commentary"), function_call("x", "{}")), "gpt-6-luna"
        )

        assert visible_text(reply) == ""

    def test_tool_calls(self):
        reply = oa.to_ai_message(
            response(function_call("consultar_inventario", '{"vehiculo": "Versa"}')), "gpt-6-luna"
        )

        assert reply.tool_calls == [
            {
                "type": "tool_call",
                "name": "consultar_inventario",
                "args": {"vehiculo": "Versa"},
                "id": "call_1",
            }
        ]

    def test_argumentos_invalidos_no_rompen(self):
        reply = oa.to_ai_message(response(function_call("x", "{roto")), "gpt-6-luna")

        assert reply.tool_calls == []
        assert reply.invalid_tool_calls[0]["name"] == "x"

    def test_uso_y_modelo_del_catalogo(self):
        reply = oa.to_ai_message(response(message("ok", "final_answer")), "gpt-6-luna")

        assert reply.usage_metadata["input_tokens"] == 1000
        assert reply.usage_metadata["input_token_details"] == {
            "cache_read": 600,
            "cache_creation": 100,
        }
        # La llave del costo es el nombre del catálogo, no el snapshot fechado.
        assert reply.response_metadata["model_name"] == "gpt-6-luna"
        assert reply.response_metadata["provider_model"] == "gpt-6-luna-2026-05-18"

    def test_rechazo_no_es_texto_visible(self):
        refusal = ResponseOutputMessage.model_validate(
            {
                "id": "msg_1",
                "type": "message",
                "role": "assistant",
                "status": "completed",
                "content": [{"type": "refusal", "refusal": "No puedo ayudar con eso."}],
            }
        )
        reply = oa.to_ai_message(response(refusal), "gpt-6-luna")

        assert visible_text(reply) == ""
        assert reply.content == [{"type": "refusal", "refusal": "No puedo ayudar con eso."}]
        assert reply.response_metadata["blocked"] is True
        assert reply.response_metadata["block_reason"] == "refusal"


class TestLlamada:
    def test_invoke_usa_el_cliente_con_reintentos_y_timeout_del_agente(self):
        captured = {}

        class FakeResponses:
            def create(self, **payload):
                captured.update(payload)
                return response(message("hola", "final_answer"))

        fake_client = SimpleNamespace(responses=FakeResponses())
        with patch.object(oa, "_client", return_value=fake_client) as client:
            reply = oa.build(spec(timeout=30, max_retries=4)).invoke([HumanMessage(content="hola")])

        client.assert_called_once_with(None, 30, 4)
        assert captured["store"] is False
        assert visible_text(reply) == "hola"


class TestStreamingDelPanel:
    """El panel arma la respuesta con los tokens: un fragmento con la respuesta final."""

    def _stream(self, reply):
        fake_client = SimpleNamespace(
            responses=SimpleNamespace(create=lambda **_: reply)
        )
        with patch.object(oa, "_client", return_value=fake_client):
            return list(oa.build(spec()).stream([HumanMessage(content="hola")]))

    def test_respuesta_final_en_un_fragmento(self):
        chunks = self._stream(
            response(message("Reviso.", "commentary"), message("Sí está.", "final_answer"))
        )

        # Un solo fragmento con texto (LangChain agrega uno vacío de cierre).
        assert [c.content for c in chunks if c.content] == ["Sí está."]
        assert chunks[0].usage_metadata["input_tokens"] == 1000

    def test_con_tool_calls_no_emite_el_preambulo(self):
        chunks = self._stream(
            response(
                message("Déjame revisar.", "commentary"),
                function_call("consultar_inventario", '{"vehiculo": "Versa"}'),
            )
        )
        merged = chunks[0]
        for c in chunks[1:]:
            merged += c

        assert merged.content == ""
        assert merged.tool_calls[0]["args"] == {"vehiculo": "Versa"}
        # El loop puede reenviarlo completo (con el preámbulo y su phase).
        assert oa.to_input([merged])[0]["phase"] == "commentary"
