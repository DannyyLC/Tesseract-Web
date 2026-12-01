"""
Contrato gRPC de los conectores por proveedor (docs/plans/router-proveedores-llm.md, Fase 1).

Gateway y motor se despliegan por separado, así que cada campo nuevo tiene que funcionar en las
dos combinaciones: gateway nuevo con motor viejo (lo ignora, no hay nada que probar aquí) y
gateway viejo con motor nuevo, que es lo que cubren los casos "sin campos nuevos".
"""

import sys
from pathlib import Path

src_path = Path(__file__).parent.parent / "src"
sys.path.insert(0, str(src_path))

from agents.v1 import agents_pb2  # noqa: E402
from grpc_servicer import _agent_config_to_dict, _build_execution_metadata  # noqa: E402


def config(**fields) -> agents_pb2.AgentConfig:
    fields.setdefault("model", "gpt-6-luna")
    return agents_pb2.AgentConfig(system_prompt="hola", **fields)


class TestAgentConfigProveedor:
    def test_gateway_viejo_sin_campos_nuevos(self):
        cfg = _agent_config_to_dict(config(fallbacks=["claude-haiku-5-5"]))

        assert cfg["provider"] is None
        assert cfg["max_output_tokens"] is None
        assert cfg["fallback_models"] == []
        assert cfg["provider_params"] == {}
        # Lo de siempre sigue llegando igual.
        assert cfg["fallbacks"] == ["claude-haiku-5-5"]

    def test_proveedor_y_fallbacks_con_proveedor(self):
        cfg = _agent_config_to_dict(
            config(
                provider="openai",
                fallbacks=["claude-haiku-5-5"],
                fallback_models=[
                    agents_pb2.FallbackModel(model="claude-haiku-5-5", provider="anthropic")
                ],
            )
        )

        assert cfg["provider"] == "openai"
        assert cfg["fallback_models"] == [
            {"model": "claude-haiku-5-5", "provider": "anthropic", "max_output_tokens": None}
        ]

    def test_fallback_sin_proveedor_queda_en_none(self):
        cfg = _agent_config_to_dict(
            config(provider="openai", fallback_models=[agents_pb2.FallbackModel(model="x")])
        )

        assert cfg["fallback_models"] == [{"model": "x", "provider": None, "max_output_tokens": None}]

    def test_tope_de_salida_del_catalogo(self):
        cfg = _agent_config_to_dict(
            config(
                provider="anthropic",
                max_output_tokens=128000,
                fallback_models=[
                    agents_pb2.FallbackModel(model="y", provider="openai", max_output_tokens=64000)
                ],
            )
        )

        assert cfg["max_output_tokens"] == 128000
        assert cfg["fallback_models"][0]["max_output_tokens"] == 64000


class TestProviderParams:
    def test_solo_los_campos_presentes(self):
        """Ausente = no se manda: nunca aparece el default del proto ("")."""
        cfg = _agent_config_to_dict(
            config(provider="openai", openai=agents_pb2.OpenAIParams(reasoning_effort="none"))
        )

        assert cfg["provider_params"] == {"reasoning_effort": "none"}

    def test_mensaje_vacio_no_trae_parametros(self):
        cfg = _agent_config_to_dict(config(provider="openai", openai=agents_pb2.OpenAIParams()))

        assert cfg["provider_params"] == {}

    def test_false_explicito_se_conserva(self):
        """prompt_cache=false es una decisión, no una ausencia."""
        cfg = _agent_config_to_dict(
            config(
                model="claude-haiku-5-5",
                provider="anthropic",
                anthropic=agents_pb2.AnthropicParams(prompt_cache=False),
            )
        )

        assert cfg["provider_params"] == {"prompt_cache": False}

    def test_parametros_de_otro_proveedor_se_descartan(self, caplog):
        cfg = _agent_config_to_dict(
            config(
                model="claude-haiku-5-5",
                provider="anthropic",
                openai=agents_pb2.OpenAIParams(reasoning_effort="secreto"),
            )
        )

        assert cfg["provider_params"] == {}
        assert "se ignoran" in caplog.text
        # El WARNING nombra, nunca muestra valores.
        assert "secreto" not in caplog.text


class TestContentBlocked:
    def _metadata(self, content_blocked):
        return _build_execution_metadata(
            execution_time_ms=1,
            graph_type="pipeline",
            agents_count=1,
            usage_by_model={},
            human_handoff=None,
            content_blocked=content_blocked,
        )

    def test_reporta_el_bloqueo(self):
        metadata = self._metadata({"agent": "general", "reason": "refusal"})

        assert metadata.HasField("content_blocked")
        assert (metadata.content_blocked.blocked, metadata.content_blocked.reason) == (True, "refusal")
        assert metadata.content_blocked.agent == "general"

    def test_sin_bloqueo_el_campo_no_viene(self):
        assert not self._metadata(None).HasField("content_blocked")

    def test_primer_bloqueo_del_turno(self):
        from grpc_servicer import _first_block

        assert _first_block({"content_blocked": []}) is None
        assert _first_block(
            {"content_blocked": [{"node_id": "n", "agent": "a", "reason": "SAFETY"}, {"agent": "b"}]}
        ) == {"agent": "a", "reason": "SAFETY"}


class TestModelUsageCache:
    def _usage(self, metadata):
        return metadata.usage_by_model["claude-haiku-5-5"]

    def test_manda_los_tokens_de_cache(self):
        metadata = _build_execution_metadata(
            execution_time_ms=1,
            graph_type="pipeline",
            agents_count=1,
            usage_by_model={
                "claude-haiku-5-5": {
                    "input_tokens": 100,
                    "output_tokens": 20,
                    "total_tokens": 1120,
                    "cache_read_tokens": 900,
                    "cache_write_tokens": 100,
                }
            },
            human_handoff=None,
        )

        usage = self._usage(metadata)
        assert usage.cache_read_tokens == 900
        assert usage.cache_write_tokens == 100
        # Los totales de la ejecución cuentan toda la entrada, con la caché.
        assert (metadata.input_tokens, metadata.output_tokens, metadata.total_tokens) == (
            1100,
            20,
            1120,
        )

    def test_sin_datos_de_cache_van_en_cero(self):
        metadata = _build_execution_metadata(
            execution_time_ms=1,
            graph_type="pipeline",
            agents_count=1,
            usage_by_model={
                "claude-haiku-5-5": {"input_tokens": 100, "output_tokens": 20, "total_tokens": 120}
            },
            human_handoff=None,
        )

        usage = self._usage(metadata)
        assert (usage.cache_read_tokens, usage.cache_write_tokens) == (0, 0)
