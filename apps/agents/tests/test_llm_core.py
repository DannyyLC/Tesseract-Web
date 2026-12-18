"""
Núcleo de la capa de proveedores (docs/plans/router-proveedores-llm.md, Fase 4):
resolución del proveedor, texto visible, especificación de modelos y router.
"""

import sys
from pathlib import Path
from unittest.mock import patch

import pytest

src_path = Path(__file__).parent.parent / "src"
sys.path.insert(0, str(src_path))

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage  # noqa: E402

from core.llm import (  # noqa: E402
    ModelSpec,
    UnknownProviderError,
    build_chat_model,
    resolve_provider,
    specs_for_agent,
    visible_text,
)
from core.llm import router  # noqa: E402
from core.message_utils import convert_langchain_messages_to_dict  # noqa: E402
from core.usage import UsageAccumulator  # noqa: E402


class TestResolveProvider:
    def test_manda_el_del_gateway(self):
        # Aunque el nombre sugiera otro: la fuente de verdad es el catálogo.
        assert resolve_provider("gpt-raro", "anthropic") == "anthropic"

    @pytest.mark.parametrize(
        "model, expected",
        [
            ("gpt-6-luna", "openai"),
            ("o4-mini", "openai"),
            ("claude-haiku-5-5", "anthropic"),
            ("gemini-4-pro", "google"),
        ],
    )
    def test_gateway_viejo_deduce_por_nombre(self, model, expected):
        assert resolve_provider(model, None) == expected

    def test_nombre_desconocido_es_error_explicito(self):
        with pytest.raises(UnknownProviderError, match="no lo mandó"):
            resolve_provider("modelo-raro", None)

    def test_proveedor_sin_conector_es_error(self):
        with pytest.raises(UnknownProviderError, match="no tiene conector"):
            resolve_provider("command-r", "cohere")


class TestVisibleText:
    def test_str_tal_cual(self):
        assert visible_text(AIMessage(content="  hola  ")) == "  hola  "

    def test_bloques_sin_preambulo_ni_razonamiento(self):
        message = AIMessage(
            content=[
                {"type": "reasoning", "summary": []},
                {"type": "text", "text": "Déjame revisar. ", "phase": "commentary"},
                {"type": "text", "text": "Sí, sigue disponible.", "phase": "final_answer"},
                {"type": "tool_use", "id": "t1", "name": "x", "input": {}},
            ]
        )
        assert visible_text(message) == "Sí, sigue disponible."

    def test_vacio(self):
        assert visible_text(AIMessage(content=[])) == ""
        assert visible_text(None) == ""


class TestSpecsForAgent:
    def test_gateway_nuevo(self):
        specs = specs_for_agent(
            {
                "model": "gpt-6-luna",
                "provider": "openai",
                "provider_params": {"reasoning_effort": "none"},
                "model_params": {"reasoning_effort": "none"},
                "temperature": 1,
                "max_output_tokens": 128000,
                "fallbacks": ["gpt-5.6-luna", "claude-haiku-5-5"],
                "fallback_models": [
                    {"model": "gpt-5.6-luna", "provider": "openai", "max_output_tokens": 64000},
                    {"model": "claude-haiku-5-5", "provider": "anthropic", "max_output_tokens": None},
                ],
            }
        )

        assert [(s.model, s.provider) for s in specs] == [
            ("gpt-6-luna", "openai"),
            ("gpt-5.6-luna", "openai"),
            ("claude-haiku-5-5", "anthropic"),
        ]
        assert specs[0].params == {"reasoning_effort": "none"}
        assert specs[0].max_output_tokens == 128000
        # Mismo proveedor: hereda los parámetros. Otro proveedor: los defaults del suyo.
        assert specs[1].params == {"reasoning_effort": "none"}
        assert specs[1].max_output_tokens == 64000
        assert specs[2].params == {}
        # Los comunes son iguales para todos.
        assert {s.temperature for s in specs} == {1}

    def test_gateway_viejo(self):
        specs = specs_for_agent(
            {
                "model": "gpt-6-luna",
                "model_params": {"reasoning_effort": "none"},
                "fallbacks": ["claude-haiku-5-5"],
            }
        )

        assert specs[0].provider == "openai"
        assert specs[0].params == {"reasoning_effort": "none"}
        assert specs[0].max_output_tokens is None
        assert (specs[1].model, specs[1].provider, specs[1].params) == (
            "claude-haiku-5-5",
            "anthropic",
            {},
        )

    def test_api_base_solo_para_el_mismo_proveedor(self):
        specs = specs_for_agent(
            {
                "model": "gpt-6-luna",
                "provider": "openai",
                "api_base": "https://mi-azure.openai.azure.com/",
                "fallback_models": [
                    {"model": "gpt-5.6-luna", "provider": "openai"},
                    {"model": "claude-haiku-5-5", "provider": "anthropic"},
                ],
            }
        )

        assert [s.api_base for s in specs] == [
            "https://mi-azure.openai.azure.com/",
            "https://mi-azure.openai.azure.com/",
            None,
        ]

    def test_defaults_de_timeout_y_reintentos(self):
        spec = specs_for_agent({"model": "gpt-6-luna", "provider": "openai"})[0]
        assert (spec.timeout, spec.max_retries, spec.temperature, spec.max_tokens) == (
            60,
            2,
            None,
            None,
        )

    def test_sin_modelo(self):
        with pytest.raises(ValueError, match="model"):
            specs_for_agent({"provider": "openai"})


class TestRouter:
    def test_usa_el_conector_del_proveedor(self):
        spec = ModelSpec(model="claude-haiku-5-5", provider="anthropic")
        with patch.dict(router.CONNECTORS, {"anthropic": lambda s: f"construido {s.model}"}):
            assert build_chat_model(spec) == "construido claude-haiku-5-5"

    def test_proveedor_sin_conector(self):
        with pytest.raises(ValueError, match="Sin conector"):
            build_chat_model(ModelSpec(model="x", provider="cohere"))

    def test_cada_proveedor_tiene_su_conector(self):
        from core.llm.connectors import anthropic_messages, google_genai, openai_responses

        assert router.CONNECTORS == {
            "openai": openai_responses.build,
            "anthropic": anthropic_messages.build,
            "google": google_genai.build,
        }


class TestUsageConCache:
    def test_separa_la_cache_de_la_entrada(self):
        acc = UsageAccumulator()
        acc.add(
            {
                "input_tokens": 1000,
                "output_tokens": 50,
                "input_token_details": {"cache_read": 800, "cache_creation": 100},
            },
            {"model_name": "claude-haiku-5-5"},
        )

        assert acc.totals()["claude-haiku-5-5"] == {
            "input_tokens": 100,
            "cache_read_tokens": 800,
            "cache_write_tokens": 100,
            "output_tokens": 50,
            "total_tokens": 1050,
        }

    def test_sin_desglose_todo_es_entrada_normal(self):
        acc = UsageAccumulator()
        acc.add({"input_tokens": 1000, "output_tokens": 50}, {"model_name": "gpt-6-luna"})

        totals = acc.totals()["gpt-6-luna"]
        assert (totals["input_tokens"], totals["cache_read_tokens"]) == (1000, 0)
        assert totals["total_tokens"] == 1050


class TestMensajesDelTurno:
    def test_un_mensaje_con_tool_calls_no_sale_al_cliente(self):
        """Su texto es un preámbulo ("déjame revisar"), no una respuesta."""
        messages = [
            HumanMessage(content="¿Sigue el Versa?"),
            AIMessage(
                content="Déjame revisar.",
                tool_calls=[{"name": "inventario", "args": {}, "id": "t1"}],
            ),
            ToolMessage(content="disponible", tool_call_id="t1"),
            AIMessage(content="Sí, sigue disponible."),
        ]

        assistant = [
            m for m in convert_langchain_messages_to_dict(messages) if m["role"] == "assistant"
        ]
        assert assistant == [{"role": "assistant", "content": "Sí, sigue disponible."}]

    def test_bloques_salen_como_texto_visible(self):
        message = AIMessage(
            content=[
                {"type": "text", "text": "Reviso. ", "phase": "commentary"},
                {"type": "text", "text": "Listo.", "phase": "final_answer"},
            ]
        )

        assert convert_langchain_messages_to_dict([message]) == [
            {"role": "assistant", "content": "Listo."}
        ]


class TestNodoAgenteConBloques:
    """El nodo agente con una respuesta en bloques, como la dan los clientes nativos."""

    def _node(self, reply: AIMessage, pattern=None, output_variable=None):
        from langchain_core.language_models.fake_chat_models import GenericFakeChatModel

        from core.context import TenantContext
        from graphs.pipeline import make_agent_node

        ctx = TenantContext(
            tenant_id="t",
            workflow_id="wf",
            conversation_id="c",
            user_type="internal",
            user_id="u",
            channel="dashboard",
            timezone="UTC",
            agents_config={"a": {"model": "gpt-6-luna", "provider": "openai", "system_prompt": "SP"}},
            graph_config={},
        )
        with patch("tools.registry.get_llm", return_value=GenericFakeChatModel(messages=iter([reply]))):
            return make_agent_node("n", "a", output_variable, ctx, pattern)

    def _state(self):
        return {"messages": [HumanMessage(content="hola")], "variables": {}, "execution_path": []}

    def test_al_historial_solo_va_el_texto_visible_con_su_uso(self):
        reply = AIMessage(
            content=[
                {"type": "text", "text": "Reviso. ", "phase": "commentary"},
                {"type": "text", "text": "Sí, sigue disponible.", "phase": "final_answer"},
            ],
            usage_metadata={"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
            response_metadata={"model_name": "gpt-6-luna"},
        )

        final = self._node(reply)(self._state())["messages"][-1]

        assert final.content == "Sí, sigue disponible."
        assert final.usage_metadata["input_tokens"] == 10
        assert final.response_metadata["model_name"] == "gpt-6-luna"

    def test_el_router_clasifica_sobre_el_texto_visible(self):
        """Un tag en el preámbulo no cuenta: solo lo que dice la respuesta."""
        reply = AIMessage(
            content=[
                {"type": "text", "text": "Pienso en [ROUTE:soporte]. ", "phase": "commentary"},
                {"type": "text", "text": "Claro. [ROUTE:ventas]", "phase": "final_answer"},
            ]
        )

        update = self._node(reply, r"\[ROUTE:(\w+)\]", "intent")(self._state())

        assert update["variables"]["intent"] == ["ventas"]
        assert update["messages"][-1].content == "Claro."


class TestFallbackEntreProveedores:
    """OpenAI falla a mitad del loop y responde Anthropic con el historial de OpenAI."""

    def test_anthropic_recibe_solo_lo_portable(self):
        from types import SimpleNamespace

        from anthropic.types import Message

        from core.context import TenantContext
        from core.llm.connectors import anthropic_messages, openai_responses
        from tools import registry

        ctx = TenantContext(
            tenant_id="t",
            workflow_id="wf",
            conversation_id="c",
            user_type="internal",
            user_id="u",
            channel="dashboard",
            timezone="UTC",
            agents_config={
                "a": {
                    "model": "gpt-6-luna",
                    "provider": "openai",
                    "provider_params": {"reasoning_effort": "none"},
                    "fallback_models": [
                        {"model": "claude-haiku-5-5", "provider": "anthropic", "max_output_tokens": 64000}
                    ],
                }
            },
        )

        def openai_down(**_):
            raise RuntimeError("OpenAI no responde")

        sent = {}

        def anthropic_ok(**payload):
            sent.update(payload)
            return Message.model_validate(
                {
                    "id": "m",
                    "type": "message",
                    "role": "assistant",
                    "model": "claude-haiku-5-5",
                    "content": [{"type": "text", "text": "Sí, sigue disponible."}],
                    "stop_reason": "end_turn",
                    "stop_sequence": None,
                    "usage": {"input_tokens": 10, "output_tokens": 5},
                }
            )

        # Respuesta previa de OpenAI en el loop: preámbulo, razonamiento cifrado y tool call.
        de_openai = AIMessage(
            content=[{"type": "text", "text": "Reviso.", "phase": "commentary"}],
            tool_calls=[{"name": "inventario", "args": {"v": "Versa"}, "id": "call_1"}],
            additional_kwargs={
                "openai_replay": [{"type": "reasoning", "id": "rs_1", "encrypted_content": "ENC"}]
            },
        )
        history = [
            HumanMessage(content="¿Sigue el Versa?"),
            de_openai,
            ToolMessage(content="disponible", tool_call_id="call_1"),
        ]

        with patch.object(
            openai_responses, "_client",
            return_value=SimpleNamespace(responses=SimpleNamespace(create=openai_down)),
        ), patch.object(
            anthropic_messages, "_client",
            return_value=SimpleNamespace(messages=SimpleNamespace(create=anthropic_ok)),
        ):
            runnable = registry.chain_fallbacks(ctx, "a", registry.get_llm(ctx, "a"))
            reply = runnable.invoke(history)

        assert visible_text(reply) == "Sí, sigue disponible."
        assert reply.response_metadata["model_name"] == "claude-haiku-5-5"
        # Anthropic no recibe ni el razonamiento ni el preámbulo de OpenAI ni sus parámetros;
        # sí la tool call y su resultado, en su formato, con su propio tope de salida.
        assert sent["max_tokens"] == 64000
        assert sent["messages"] == [
            {"role": "user", "content": [{"type": "text", "text": "¿Sigue el Versa?"}]},
            # El preámbulo de OpenAI (`commentary`) no es texto visible: no viaja.
            {
                "role": "assistant",
                "content": [
                    {"type": "tool_use", "id": "call_1", "name": "inventario", "input": {"v": "Versa"}},
                ],
            },
            {
                "role": "user",
                "content": [{"type": "tool_result", "tool_use_id": "call_1", "content": "disponible"}],
            },
        ]


class TestBloqueoDeContenido:
    """Un bloqueo de seguridad no es un error: sin mensaje, con su uso y reportado."""

    def _node(self, reply):
        from langchain_core.language_models.fake_chat_models import GenericFakeChatModel

        from core.context import TenantContext
        from graphs.pipeline import make_agent_node

        ctx = TenantContext(
            tenant_id="t",
            workflow_id="wf",
            conversation_id="c",
            user_type="internal",
            user_id="u",
            channel="dashboard",
            timezone="UTC",
            agents_config={"a": {"model": "gpt-6-luna", "provider": "openai", "system_prompt": "SP"}},
            graph_config={},
        )
        with patch("tools.registry.get_llm", return_value=GenericFakeChatModel(messages=iter([reply]))):
            return make_agent_node("n", "a", None, ctx, None)

    def test_nodo_registra_el_bloqueo_sin_mensaje_y_con_su_uso(self):
        reply = AIMessage(
            content=[{"type": "refusal", "refusal": "No puedo ayudar con eso."}],
            usage_metadata={"input_tokens": 30, "output_tokens": 8, "total_tokens": 38},
            response_metadata={"model_name": "gpt-6-luna", "blocked": True, "block_reason": "refusal"},
        )

        update = self._node(reply)(
            {"messages": [HumanMessage(content="hola")], "variables": {}, "execution_path": []}
        )

        assert update["content_blocked"] == [{"node_id": "n", "agent": "a", "reason": "refusal"}]
        assert "messages" not in update
        # La llamada se cobró: su uso no se pierde.
        assert update["internal_usage"][0]["usage_metadata"]["input_tokens"] == 30

    def test_sin_bloqueo_no_hay_marca(self):
        update = self._node(AIMessage(content="Hola"))(
            {"messages": [HumanMessage(content="hola")], "variables": {}, "execution_path": []}
        )

        assert "content_blocked" not in update
