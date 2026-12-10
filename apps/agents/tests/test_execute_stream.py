"""
Streaming del panel interno (ExecuteStream), docs/plans/router-proveedores-llm.md Fase 10.

Al cliente del stream solo le llega texto visible: nunca una lista de bloques (el proto espera
texto), ni el preámbulo de una llamada que terminó en tool calls.
"""

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

src_path = Path(__file__).parent.parent / "src"
sys.path.insert(0, str(src_path))

from langchain_core.messages import AIMessageChunk, HumanMessage  # noqa: E402

import grpc_servicer  # noqa: E402
from agents.v1 import agents_pb2  # noqa: E402
from core.llm import ModelSpec  # noqa: E402
from core.llm.connectors import openai_responses as oa  # noqa: E402


def request() -> agents_pb2.AgentExecutionRequest:
    return agents_pb2.AgentExecutionRequest(
        tenant_id="t",
        workflow_id="wf",
        conversation_id="c",
        user_type="internal",
        user_id="u",
        channel="dashboard",
        user_message="hola",
        graph_config='{"type": "pipeline"}',
        agents_config={"a": agents_pb2.AgentConfig(model="gpt-6-luna", provider="openai")},
    )


class FakeGraph:
    def __init__(self, events):
        self._events = events

    async def astream_events(self, *_args, **_kwargs):
        for event in self._events:
            yield event


async def collect(events):
    with patch.object(grpc_servicer, "create_pipeline_agent", return_value=FakeGraph(events)):
        servicer = grpc_servicer.AgentsServicer()
        return [e async for e in servicer.ExecuteStream(request(), SimpleNamespace())]


def stream_event(content) -> dict:
    return {"event": "on_chat_model_stream", "tags": [], "data": {"chunk": AIMessageChunk(content=content)}}


class TestTokensDelStream:
    def test_solo_texto_visible(self):
        events = asyncio.run(
            collect(
                [
                    # Llamada que terminó en tool calls: fragmento sin texto.
                    stream_event(""),
                    # Respuesta en bloques: preámbulo + respuesta.
                    stream_event(
                        [
                            {"type": "text", "text": "Reviso. ", "phase": "commentary"},
                            {"type": "text", "text": "Sí está.", "phase": "final_answer"},
                        ]
                    ),
                ]
            )
        )

        tokens = [e.content for e in events if e.type == "token"]
        assert tokens == ["Sí está."]
        # El stream cierra con la metadata.
        assert events[-1].type in ("metadata", "end")


class TestFragmentoUnicoDelConector:
    """El fragmento único llega como evento de streaming por el mecanismo real de LangChain."""

    def _events(self, reply):
        async def create(**_):
            return reply

        fake_client = SimpleNamespace(responses=SimpleNamespace(create=create))
        model = oa.build(ModelSpec(model="gpt-6-luna", provider="openai"))

        async def run():
            with patch.object(oa, "_async_client", return_value=fake_client):
                return [
                    e
                    async for e in model.astream_events([HumanMessage(content="hola")], version="v2")
                    if e["event"] == "on_chat_model_stream"
                ]

        return asyncio.run(run())

    def test_respuesta_final_como_un_fragmento(self):
        from tests.test_openai_connector import message, response

        events = self._events(response(message("Reviso.", "commentary"), message("Sí.", "final_answer")))

        assert [e["data"]["chunk"].content for e in events if e["data"]["chunk"].content] == ["Sí."]

    def test_tool_call_sin_texto(self):
        from tests.test_openai_connector import function_call, message, response

        events = self._events(
            response(message("Déjame revisar.", "commentary"), function_call("x", "{}"))
        )

        assert all(not e["data"]["chunk"].content for e in events)
