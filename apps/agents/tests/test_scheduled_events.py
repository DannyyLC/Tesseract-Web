"""
Tests para tools/scheduled_events.py — seguimientos y recordatorios de una conversación.

Lo que importa: que sin URL o token no ofrezca una tool rota, que cada función pegue contra la ruta
correcta con el token (nunca con un id de conversación: lo pone el token), que `responder_evento`
solo exista en turnos de evento, y que el mensaje de error del Gateway le llegue al modelo para
que corrija.
"""

import json
import sys
from pathlib import Path
from unittest.mock import Mock, patch

src_path = Path(__file__).parent.parent / "src"
sys.path.insert(0, str(src_path))

import httpx  # noqa: E402
from tools.scheduled_events import (  # noqa: E402
    context_block_for,
    load_scheduled_events_tools,
)

CONFIG = {"api_base": "https://gateway.test/api", "timezone": "America/Mexico_City"}
CREDENTIALS = {"access_token": "token-123"}
EVENT_TURN_FREE = {"event_id": "evt-1", "mode": "free", "notes": "seguimiento 1"}
EVENT_TURN_TEMPLATE = {
    "event_id": "evt-1",
    "mode": "template",
    "template": {"name": "seguimiento_rgm", "body": "Hola {{1}}", "fields": ["nombre"]},
}


def fake_response(status_code=200, body=None):
    response = Mock()
    response.status_code = status_code
    response.json = Mock(return_value=body if body is not None else {"ok": True})
    response.raise_for_status = Mock()
    if status_code >= 400:
        response.raise_for_status.side_effect = httpx.HTTPStatusError(
            "error", request=Mock(), response=response
        )
    return response


def by_name(tools):
    return {tool.name: tool for tool in tools}


def test_sin_token_o_sin_url_no_ofrece_la_tool():
    assert load_scheduled_events_tools({}, CONFIG) == []
    assert load_scheduled_events_tools(CREDENTIALS, {}) == []


def test_turno_normal_no_ofrece_responder_evento():
    names = set(by_name(load_scheduled_events_tools(CREDENTIALS, CONFIG)))
    assert names == {"listar_eventos", "crear_evento", "editar_evento", "eliminar_evento"}


def test_turno_de_evento_agrega_responder_evento():
    tools = by_name(
        load_scheduled_events_tools(CREDENTIALS, {**CONFIG, "event_turn": EVENT_TURN_FREE})
    )
    assert "responder_evento" in tools
    assert "abierta" in tools["responder_evento"].description


def test_modo_plantilla_describe_los_campos():
    tools = by_name(
        load_scheduled_events_tools(CREDENTIALS, {**CONFIG, "event_turn": EVENT_TURN_TEMPLATE})
    )
    description = tools["responder_evento"].description
    assert "CERRADA" in description
    assert "seguimiento_rgm" in description
    assert "nombre" in description


def test_crear_evento_traduce_argumentos_y_usa_el_token():
    tools = by_name(load_scheduled_events_tools(CREDENTIALS, CONFIG))

    with patch(
        "tools.scheduled_events.httpx.request", return_value=fake_response(body={"ok": True})
    ) as request:
        tools["crear_evento"].invoke({"en_minutos": 180, "nota": "seguimiento 1 de 5"})

    request.assert_called_once_with(
        "POST",
        "https://gateway.test/api/internal/scheduled-events/tool/events",
        json={"inMinutes": 180, "notes": "seguimiento 1 de 5"},
        headers={"Authorization": "Bearer token-123"},
        timeout=15.0,
    )


def test_editar_y_eliminar_usan_el_id_en_la_ruta():
    tools = by_name(load_scheduled_events_tools(CREDENTIALS, CONFIG))

    with patch("tools.scheduled_events.httpx.request", return_value=fake_response()) as request:
        tools["editar_evento"].invoke({"id": "abc", "fecha_hora": "2026-12-01 10:00"})
        tools["eliminar_evento"].invoke({"id": "abc"})

    first, second = request.call_args_list
    assert first.args[:2] == (
        "PATCH",
        "https://gateway.test/api/internal/scheduled-events/tool/events/abc",
    )
    assert first.kwargs["json"] == {"localDateTime": "2026-12-01 10:00"}
    assert second.args[:2] == (
        "DELETE",
        "https://gateway.test/api/internal/scheduled-events/tool/events/abc",
    )


def test_responder_evento_manda_la_decision():
    tools = by_name(
        load_scheduled_events_tools(CREDENTIALS, {**CONFIG, "event_turn": EVENT_TURN_TEMPLATE})
    )

    with patch("tools.scheduled_events.httpx.request", return_value=fake_response()) as request:
        tools["responder_evento"].invoke({"enviar": True, "campos": {"nombre": "Carlos"}})

    assert request.call_args.args[:2] == (
        "POST",
        "https://gateway.test/api/internal/scheduled-events/tool/respond",
    )
    assert request.call_args.kwargs["json"] == {"send": True, "fields": {"nombre": "Carlos"}}


def test_el_error_del_gateway_le_llega_al_modelo():
    tools = by_name(load_scheduled_events_tools(CREDENTIALS, CONFIG))
    error = fake_response(
        409, body={"statusCode": 409, "message": "Ya hay un evento a menos de 60 min"}
    )

    with patch("tools.scheduled_events.httpx.request", return_value=error):
        result = json.loads(tools["crear_evento"].invoke({"en_minutos": 30}))

    assert result == {"ok": False, "error": "Ya hay un evento a menos de 60 min"}


def test_error_de_validacion_con_lista_de_mensajes():
    tools = by_name(load_scheduled_events_tools(CREDENTIALS, CONFIG))
    error = fake_response(400, body={"message": ["inMinutes must be an integer", "otro"]})

    with patch("tools.scheduled_events.httpx.request", return_value=error):
        result = json.loads(tools["crear_evento"].invoke({"en_minutos": 5}))

    assert result["error"] == "inMinutes must be an integer; otro"


def test_error_de_red_no_revienta():
    tools = by_name(load_scheduled_events_tools(CREDENTIALS, CONFIG))

    with patch(
        "tools.scheduled_events.httpx.request",
        side_effect=httpx.ConnectError("sin red"),
    ):
        result = json.loads(tools["listar_eventos"].invoke({}))

    assert result["ok"] is False


def test_context_block_solo_de_la_tool_de_eventos():
    instances = {
        "uuid-dataset": {"tool_name": "dataset", "config": {"context_block": "no"}},
        "uuid-eventos": {
            "tool_name": "scheduled_events",
            "config": {"context_block": "  EVENTOS PROGRAMADOS ...\n- Ninguno.  "},
        },
    }
    assert context_block_for(instances) == "EVENTOS PROGRAMADOS ...\n- Ninguno."
    assert context_block_for({}) is None
    assert context_block_for({"x": {"tool_name": "scheduled_events", "config": {}}}) is None


def _responder(event_turn):
    return by_name(load_scheduled_events_tools(CREDENTIALS, {**CONFIG, "event_turn": event_turn}))[
        "responder_evento"
    ]


def test_responder_evento_manda_la_imagen_elegida():
    tool = _responder({**EVENT_TURN_FREE, "catalog_images": True})

    with patch("tools.scheduled_events.httpx.request", return_value=fake_response()) as request:
        tool.invoke(
            {"enviar": True, "texto": "Mira", "imagen": {"fila": "r1", "columna": "foto"}}
        )

    assert request.call_args.kwargs["json"] == {
        "send": True,
        "text": "Mira",
        "image": {"recordId": "r1", "field": "foto"},
    }


def test_responder_evento_dice_si_puede_llevar_imagen():
    template = EVENT_TURN_TEMPLATE["template"]
    with_image = {**EVENT_TURN_TEMPLATE, "template": {**template, "has_image": True}}

    assert "descripción de la imagen" in _responder(
        {**EVENT_TURN_FREE, "catalog_images": True}
    ).description
    assert "No uses 'imagen'" in _responder(EVENT_TURN_FREE).description
    assert "no lleva imagen" in _responder(
        {**EVENT_TURN_TEMPLATE, "catalog_images": True}
    ).description
    assert "elegirla del catálogo" in _responder({**with_image, "catalog_images": True}).description
    assert "predeterminada: no uses" in _responder(with_image).description
