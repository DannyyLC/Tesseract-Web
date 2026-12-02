"""Grafo supervisor (legacy): un turno completo del nodo supervisor."""

import sys
from pathlib import Path
from unittest.mock import patch

src_path = Path(__file__).parent.parent / "src"
sys.path.insert(0, str(src_path))

from langchain_core.language_models.fake_chat_models import FakeListChatModel  # noqa: E402
from langchain_core.messages import HumanMessage, SystemMessage  # noqa: E402

from core.context import TenantContext  # noqa: E402
from graphs.supervisor_agent import _make_supervisor_node  # noqa: E402


class RecordingModel(FakeListChatModel):
    """Guarda los mensajes que recibe para revisar el system prompt."""

    seen: list = []

    def _call(self, messages, *args, **kwargs):
        type(self).seen = list(messages)
        return super()._call(messages, *args, **kwargs)


def test_el_supervisor_decide_con_la_hora_en_el_prompt():
    """Antes `time_context` no existía en el nodo y cada turno fallaba con NameError."""
    ctx = TenantContext(
        tenant_id="t",
        workflow_id="wf",
        conversation_id="c",
        user_type="internal",
        user_id="u",
        channel="dashboard",
        timezone="America/Mexico_City",
        agents_config={
            "supervisor": {"model": "gpt-6-luna", "provider": "openai", "system_prompt": "Coordina."}
        },
    )
    model = RecordingModel(responses=['{"next": "FINISH"}'])
    with patch("graphs.supervisor_agent.get_llm", return_value=model):
        node = _make_supervisor_node("supervisor", ["researcher"], ctx)

    update = node({"messages": [HumanMessage(content="hola")], "iteration_count": 0})

    assert update["next"] == "FINISH"
    # La decisión vino del modelo (no del except que fuerza FINISH ante un error).
    assert RecordingModel.seen, "el supervisor no llegó a llamar al modelo"
    system = RecordingModel.seen[0]
    assert isinstance(system, SystemMessage)
    assert system.content.startswith("Coordina.")
    assert "SUPERVISOR PROTOCOL" in system.content
