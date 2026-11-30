"""
Tests unitarios de `evaluate_condition` (apps/agents/src/graphs/pipeline/conditions.py).

No existían casos directos para esta función — solo se ejercitaba indirecto vía
`test_pipeline_primitives.py` armando un grafo completo. Aquí se prueba en aislamiento,
un caso por operador, más el manejo de operador desconocido y de errores de tipo.
"""

import sys
from pathlib import Path

src_path = Path(__file__).parent.parent / "src"
sys.path.insert(0, str(src_path))

import logging  # noqa: E402

import pytest  # noqa: E402
from langchain_core.messages import HumanMessage  # noqa: E402
from langgraph.graph import END  # noqa: E402
from core.context import TenantContext  # noqa: E402
from graphs.pipeline import create_pipeline_agent  # noqa: E402
from graphs.pipeline.conditions import evaluate_condition, make_condition_function  # noqa: E402
from graphs.pipeline.state import initial_state  # noqa: E402


def make_ctx(graph_config=None) -> TenantContext:
    return TenantContext(
        tenant_id="t", workflow_id="wf", conversation_id="c",
        user_type="external", user_id="u", channel="whatsapp",
        timezone="UTC",
        graph_config=graph_config or {},
        agents_config={"a": {"model": "gpt-4o", "system_prompt": "SP"}},
    )


class TestEvaluateCondition:

    @pytest.mark.parametrize(
        "op, field_value, compare_value, expected",
        [
            ("eq", "sedan", "sedan", True),
            ("eq", "sedan", "suv", False),
            ("neq", "sedan", "suv", True),
            ("neq", "sedan", "sedan", False),
            ("gt", 10, 5, True),
            ("gt", 5, 10, False),
            ("gte", 10, 10, True),
            ("gte", 9, 10, False),
            ("lt", 5, 10, True),
            ("lt", 10, 5, False),
            ("lte", 10, 10, True),
            ("lte", 11, 10, False),
            ("contains", "524491960671", "449", True),
            ("contains", "527531157535", "449", False),
            ("in", "b", ["a", "b", "c"], True),
            ("in", "z", ["a", "b", "c"], False),
            ("starts_with", "524491960671", "52449", True),
            ("starts_with", "527531157535", "52449", False),
            ("starts_with", "524491960671", "449", False),
        ],
    )
    def test_operadores(self, op, field_value, compare_value, expected):
        assert evaluate_condition(op, field_value, compare_value) is expected

    def test_operador_desconocido_devuelve_false(self, caplog):
        assert evaluate_condition("regex", "algo", "algo") is False
        assert "Operador de condición desconocido" in caplog.text

    def test_type_error_devuelve_false(self):
        # "gt" entre tipos incompatibles (int vs str) revienta con TypeError en Python puro.
        assert evaluate_condition("gt", 5, "cinco") is False

    def test_starts_with_castea_a_string(self):
        # field_value numérico: debe compararse como string, no reventar.
        assert evaluate_condition("starts_with", 524491960671, "52449") is True


class TestEndAlias:
    """
    En graph_config el fin del grafo se escribe "END"; LangGraph solo reconoce su
    constante END ("__end__"). Sin traducir, el destino "END" caía en un canal
    inexistente (warning "wrote to unknown channel branch:to:END").
    """

    def test_rules_default_end_se_traduce(self):
        fn = make_condition_function("c", {"mode": "rules", "rules": [], "default": "END"}, make_ctx())
        assert fn({"variables": {}}) == END

    def test_rules_goto_end_se_traduce(self):
        config = {"mode": "rules", "default": "otro", "rules": [
            {"when": {"field": "variables.x", "op": "eq", "value": 1}, "goto": "END"},
        ]}
        fn = make_condition_function("c", config, make_ctx())
        assert fn({"variables": {"x": 1}}) == END

    def test_switch_branch_end_se_traduce(self):
        config = {"mode": "switch", "source": "variables.x", "branches": {"a": "END", "default": "n"}}
        fn = make_condition_function("c", config, make_ctx())
        assert fn({"variables": {"x": "a"}}) == END
        assert fn({"variables": {"x": "b"}}) == "n"

    def test_router_fallback_end_se_traduce(self):
        config = {"mode": "router", "route_variable": "variables.intent",
                  "routes": {"ventas": "n"}, "fallback": "END"}
        fn = make_condition_function("c", config, make_ctx())
        assert fn({"variables": {}, "execution_path": []}) == END

    def test_grafo_termina_sin_warning_de_canal(self, caplog):
        graph_config = {
            "nodes": [
                {"id": "s", "type": "set_variables", "config": {"variables": {"x": 0}}},
                {"id": "c", "type": "condition", "config": {
                    "mode": "rules", "default": "END",
                    "rules": [{"when": {"field": "variables.x", "op": "eq", "value": 1}, "goto": "s"}],
                }},
            ],
            "edges": [{"from": "START", "to": "s"}, {"from": "s", "to": "c"}],
        }
        graph = create_pipeline_agent(make_ctx(graph_config))
        with caplog.at_level(logging.WARNING):
            result = graph.invoke(initial_state([HumanMessage(content="hola")]))

        assert result["execution_path"] == ["s", "c"]
        assert "unknown channel" not in caplog.text
