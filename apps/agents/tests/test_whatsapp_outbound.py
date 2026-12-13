"""
Tests de tools/whatsapp_outbound.py.

Se fija qué sale hacia YCloud (los valores de la plantilla, en el orden en que los manda quien
llama) y cómo se interpreta la respuesta: un 2xx no basta, porque YCloud reporta en `status` un
envío que Meta rechazó.
"""

import json
import sys
from pathlib import Path
from unittest.mock import Mock, patch

src_path = Path(__file__).parent.parent / "src"
sys.path.insert(0, str(src_path))

from tools.whatsapp_outbound import load_whatsapp_outbound_tools  # noqa: E402

TEMPLATE_ID = "tpl-1"
CONFIG = {
    "from_number": "+524490000000",
    "api_key": "key-123",
    "available_templates": {
        TEMPLATE_ID: {
            "name": "prospecto_interesado",
            "language": "es_MX",
            "variables": {"body": ["client_number", "tema_interes", "detalles"]},
        }
    },
}
BODY = ["523951420216", "Número foráneo", "Resumen fijo"]


def fake_response(data):
    response = Mock()
    response.raise_for_status = Mock()
    response.json = Mock(return_value=data)
    return response


def send(ycloud_data):
    tool = load_whatsapp_outbound_tools({}, CONFIG)[0]
    with patch("tools.whatsapp_outbound.httpx.post", return_value=fake_response(ycloud_data)) as post:
        result = json.loads(
            tool.invoke(
                {"messages": [{"to": "+524490000001", "template_id": TEMPLATE_ID, "variables": {"body": BODY}}]}
            )
        )
    return result, post


def test_manda_los_valores_tal_cual_los_da_quien_llama():
    _, post = send({"id": "msg-1", "status": "accepted"})

    payload = post.call_args.kwargs["json"]
    body = next(c for c in payload["template"]["components"] if c["type"] == "body")
    assert [p["text"] for p in body["parameters"]] == BODY


def test_aceptado_por_ycloud_cuenta_como_enviado():
    result, _ = send({"id": "msg-1", "status": "accepted"})

    assert result["sent"] == 1
    assert result["results"][0]["message_id"] == "msg-1"


def test_status_failed_cuenta_como_fallido_con_su_error():
    result, _ = send({"id": "msg-1", "status": "failed", "errorCode": "131026", "errorMessage": "Undeliverable"})

    assert result["sent"] == 0
    assert result["failed"] == 1
    assert "131026" in result["results"][0]["error"]


def test_plantilla_named_manda_cada_valor_con_su_parameter_name():
    config = {
        **CONFIG,
        "available_templates": {
            TEMPLATE_ID: {
                **CONFIG["available_templates"][TEMPLATE_ID],
                "parameter_format": "NAMED",
            }
        },
    }
    tool = load_whatsapp_outbound_tools({}, config)[0]
    with patch(
        "tools.whatsapp_outbound.httpx.post",
        return_value=fake_response({"id": "msg-1", "status": "accepted"}),
    ) as post:
        tool.invoke(
            {"messages": [{"to": "+524490000001", "template_id": TEMPLATE_ID, "variables": {"body": BODY}}]}
        )

    body = next(c for c in post.call_args.kwargs["json"]["template"]["components"] if c["type"] == "body")
    assert [(p["parameter_name"], p["text"]) for p in body["parameters"]] == list(
        zip(["client_number", "tema_interes", "detalles"], BODY)
    )


def test_plantilla_posicional_no_manda_parameter_name():
    _, post = send({"id": "msg-1", "status": "accepted"})

    body = next(c for c in post.call_args.kwargs["json"]["template"]["components"] if c["type"] == "body")
    assert all("parameter_name" not in p for p in body["parameters"])


IMAGE_CONFIG = {
    **CONFIG,
    "available_templates": {
        TEMPLATE_ID: {
            **CONFIG["available_templates"][TEMPLATE_ID],
            "header_format": "IMAGE",
            "header_image_url": "https://storage.googleapis.com/bucket/x.jpg?X-Goog-Signature=abc",
        }
    },
}


def send_with(config, variables):
    tool = load_whatsapp_outbound_tools({}, config)[0]
    with patch(
        "tools.whatsapp_outbound.httpx.post",
        return_value=fake_response({"id": "msg-1", "status": "accepted"}),
    ) as post:
        tool.invoke({"messages": [{"to": "+524490000001", "template_id": TEMPLATE_ID, "variables": variables}]})
    return post.call_args.kwargs["json"]["template"]["components"]


def header_of(components):
    return next((c for c in components if c["type"] == "header"), None)


def test_plantilla_con_imagen_manda_la_imagen_guardada():
    components = send_with(IMAGE_CONFIG, {"body": BODY})

    assert header_of(components) == {
        "type": "header",
        "parameters": [
            {"type": "image", "image": {"link": IMAGE_CONFIG["available_templates"][TEMPLATE_ID]["header_image_url"]}}
        ],
    }


def test_header_image_del_agente_reemplaza_la_guardada():
    components = send_with(IMAGE_CONFIG, {"body": BODY, "header_image": "https://cdn.example.com/a.jpg"})

    assert header_of(components)["parameters"][0]["image"] == {"link": "https://cdn.example.com/a.jpg"}


def test_header_image_que_no_es_https_se_ignora():
    components = send_with(IMAGE_CONFIG, {"body": BODY, "header_image": "http://interno/a.jpg"})

    assert header_of(components)["parameters"][0]["image"]["link"].startswith("https://storage.googleapis.com/")


def test_plantilla_sin_imagen_ignora_header_image():
    components = send_with(CONFIG, {"body": BODY, "header_image": "https://cdn.example.com/a.jpg"})

    assert header_of(components) is None
