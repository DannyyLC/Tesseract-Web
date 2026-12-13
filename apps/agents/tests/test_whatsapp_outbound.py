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

import httpx  # noqa: E402
from langchain_core.utils.function_calling import convert_to_openai_tool  # noqa: E402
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


# ─── Lo que ve y manda el modelo ──────────────────────────────────────────────

LINK = "https://storage.googleapis.com/bucket/x.jpg?X-Goog-Signature=abc"
PROMO = {
    "name": "promo_vehiculo",
    "language": "es_MX",
    "body": "Hola {{1}}, tenemos la {{2}}",
    "variables": {"body": ["nombre_cliente", "modelo"]},
    "header_format": "IMAGE",
}
IMAGE_CREDENTIALS = {"access_token": "token-imagen"}


def config_with(templates, **extra):
    return {
        **CONFIG,
        "available_templates": templates,
        "api_base": "https://gateway.test/api",
        **extra,
    }


IMAGE_CONFIG = config_with({TEMPLATE_ID: PROMO}, catalog_images=True)


def gateway_error(status_code, body):
    response = Mock(status_code=status_code)
    response.json = Mock(return_value=body)
    response.raise_for_status = Mock(
        side_effect=httpx.HTTPStatusError("no", request=Mock(), response=response)
    )
    return response


def run(config, *messages, image=None, provider=None):
    """Corre la tool. Devuelve el resultado, lo pedido al Gateway y lo enviado al proveedor."""
    tool = load_whatsapp_outbound_tools(IMAGE_CREDENTIALS, config)[0]
    image_calls, sent = [], []

    def post(url, **kwargs):
        if url.startswith("https://gateway.test"):
            image_calls.append({"url": url, **kwargs})
            return image or fake_response({"link": LINK})
        sent.append(kwargs["json"])
        return provider or fake_response({"id": "msg-1", "status": "accepted"})

    with patch("tools.whatsapp_outbound.httpx.post", side_effect=post):
        result = json.loads(
            tool.invoke({"messages": [{"to": "+524490000001", **message} for message in messages]})
        )
    return result, image_calls, sent


def component(payload, kind):
    return next((c for c in payload["template"]["components"] if c["type"] == kind), None)


def texts(payload):
    return [p["text"] for p in component(payload, "body")["parameters"]]


CAMPOS = {"modelo": "Hilux 2024", "nombre_cliente": "Ana"}


def test_los_campos_con_nombre_salen_en_el_orden_de_la_plantilla():
    _, _, sent = run(IMAGE_CONFIG, {"plantilla": "promo_vehiculo", "campos": CAMPOS})

    assert texts(sent[0]) == ["Ana", "Hilux 2024"]


def test_un_campo_sale_en_una_sola_linea():
    campos = {"nombre_cliente": "Ana", "modelo": "Hilux\n\n2024\tblanca"}
    _, _, sent = run(IMAGE_CONFIG, {"plantilla": "promo_vehiculo", "campos": campos})

    assert texts(sent[0])[1] == "Hilux 2024 blanca"


def test_si_falta_un_campo_no_se_envia_y_dice_cual():
    result, image_calls, sent = run(
        IMAGE_CONFIG, {"plantilla": "promo_vehiculo", "campos": {"nombre_cliente": "Ana", "modelo": " "}}
    )

    assert sent == [] and image_calls == []
    assert "Faltan campos de la plantilla: modelo." in result["results"][0]["error"]


def test_un_mensaje_mal_armado_no_detiene_a_los_demas():
    result, _, sent = run(
        IMAGE_CONFIG,
        {"plantilla": "promo_vehiculo", "campos": {}},
        {"plantilla": "promo_vehiculo", "campos": CAMPOS},
    )

    assert (result["sent"], result["failed"], len(sent)) == (1, 1, 1)


def test_una_plantilla_que_no_existe_dice_cuales_hay():
    result, _, sent = run(IMAGE_CONFIG, {"plantilla": "otra", "campos": {}})

    assert sent == []
    assert "Disponibles: promo_vehiculo" in result["results"][0]["error"]


def test_sin_nombres_guardados_los_campos_salen_del_texto():
    templates = {
        "a": {"name": "pos", "language": "es", "body": "Hola {{1}}, {{2}}", "variables": {}},
        "b": {
            "name": "named",
            "language": "es",
            "body": "Hola {{cliente}}",
            "variables": {},
            "parameter_format": "NAMED",
        },
    }
    _, _, sent = run(
        config_with(templates),
        {"plantilla": "pos", "campos": {"variable_2": "B", "variable_1": "A"}},
        {"plantilla": "named", "campos": {"cliente": "Ana"}},
    )

    assert texts(sent[0]) == ["A", "B"]
    assert component(sent[1], "body")["parameters"][0]["parameter_name"] == "cliente"


def test_la_misma_plantilla_en_dos_idiomas_se_distingue_por_el_idioma():
    base = {"name": "aviso", "body": "x", "variables": {}}
    config = config_with({"a": {**base, "language": "es_MX"}, "b": {**base, "language": "en_US"}})
    _, _, sent = run(config, {"plantilla": "aviso (en_US)", "campos": {}})

    assert sent[0]["template"]["language"]["code"] == "en_US"


# ─── Imagen ───────────────────────────────────────────────────────────────────


def test_la_imagen_elegida_se_pide_al_gateway_y_va_en_el_header():
    result, image_calls, sent = run(
        IMAGE_CONFIG,
        {
            "plantilla": "promo_vehiculo",
            "campos": CAMPOS,
            "imagen": {"fila": "r1", "columna": "foto"},
        },
    )

    assert image_calls[0]["url"] == "https://gateway.test/api/internal/whatsapp-templates/header-image"
    assert image_calls[0]["json"] == {
        "templateId": TEMPLATE_ID,
        "image": {"recordId": "r1", "field": "foto"},
    }
    assert image_calls[0]["headers"] == {"Authorization": "Bearer token-imagen"}
    assert component(sent[0], "header")["parameters"] == [{"type": "image", "image": {"link": LINK}}]
    assert "storage.googleapis.com" not in json.dumps(result)


def test_sin_elegir_imagen_va_la_predeterminada():
    _, image_calls, sent = run(IMAGE_CONFIG, {"plantilla": "promo_vehiculo", "campos": CAMPOS})

    assert image_calls[0]["json"] == {"templateId": TEMPLATE_ID}
    assert component(sent[0], "header")["parameters"][0]["image"] == {"link": LINK}


def test_la_misma_imagen_para_varios_se_pide_una_vez():
    message = {"plantilla": "promo_vehiculo", "campos": CAMPOS}
    chosen = {**message, "imagen": {"fila": "r1", "columna": "foto"}}
    _, image_calls, sent = run(IMAGE_CONFIG, message, message, chosen, chosen)

    assert (len(image_calls), len(sent)) == (2, 4)


def test_una_imagen_que_no_existe_no_se_envia_y_explica_por_que():
    message = {
        "plantilla": "promo_vehiculo",
        "campos": CAMPOS,
        "imagen": {"fila": "r9", "columna": "foto"},
    }
    result, image_calls, sent = run(
        IMAGE_CONFIG, message, message, image=gateway_error(404, {"message": "Esa fila no existe"})
    )

    assert sent == [] and len(image_calls) == 1
    assert [r["error"] for r in result["results"]] == ["Esa fila no existe"] * 2


def test_un_fallo_interno_del_gateway_no_llega_al_modelo():
    result, _, sent = run(
        IMAGE_CONFIG,
        {"plantilla": "promo_vehiculo", "campos": CAMPOS},
        image=gateway_error(500, {"message": "detalle interno"}),
    )

    assert sent == []
    assert result["results"][0]["error"] == "No se pudo obtener la imagen de la plantilla"


def test_imagen_en_una_plantilla_que_no_la_lleva_es_un_error():
    config = config_with({TEMPLATE_ID: {**PROMO, "header_format": None}}, catalog_images=True)
    result, image_calls, sent = run(
        config,
        {
            "plantilla": "promo_vehiculo",
            "campos": CAMPOS,
            "imagen": {"fila": "r1", "columna": "foto"},
        },
    )

    assert sent == [] and image_calls == []
    assert "no lleva imagen" in result["results"][0]["error"]


def test_el_enlace_firmado_no_aparece_en_el_error_del_proveedor():
    message = {"plantilla": "promo_vehiculo", "campos": CAMPOS}
    rejected = Mock(status_code=400, text=f"no pude descargar {LINK} " + "x" * 300)
    rejected.raise_for_status = Mock(
        side_effect=httpx.HTTPStatusError("no", request=Mock(), response=rejected)
    )
    failed = fake_response({"id": "m", "status": "failed", "errorMessage": f"descarga {LINK}"})

    for provider in (rejected, failed):
        result, _, _ = run(IMAGE_CONFIG, message, provider=provider)
        assert "[imagen]" in result["results"][0]["error"]
        assert "Signature" not in result["results"][0]["error"]


def test_el_formato_anterior_tambien_lleva_la_imagen_de_la_plantilla():
    _, _, sent = run(
        IMAGE_CONFIG, {"template_id": TEMPLATE_ID, "variables": {"body": ["Ana", None]}}
    )

    assert texts(sent[0]) == ["Ana", "No Disponible"]
    assert component(sent[0], "header")["parameters"][0]["image"] == {"link": LINK}


# ─── Descripción que se arma en cada ejecución ────────────────────────────────


def description_of(config):
    return load_whatsapp_outbound_tools(IMAGE_CREDENTIALS, config)[0].description


def test_la_descripcion_dice_texto_campos_e_imagen_de_cada_plantilla():
    description = description_of(
        config_with(
            {"a": PROMO, "b": {**PROMO, "name": "aviso", "header_format": None}},
            catalog_images=True,
        )
    )

    assert 'Texto: "Hola {{nombre_cliente}}, tenemos la {{modelo}}"' in description
    assert "Campos: nombre_cliente, modelo." in description
    aviso, promo = description.splitlines()[-2:]
    assert "aviso" in aviso and "Imagen: NO" in aviso
    assert "promo_vehiculo" in promo and "Imagen: SÍ. Elige una del catálogo" in promo


def test_sin_catalogos_con_imagenes_no_se_ofrece_elegir():
    assert "no mandes `imagen`" in description_of(config_with({"a": PROMO}))


def test_la_descripcion_no_crece_sin_limite():
    templates = {
        f"id-{i}": {**PROMO, "name": f"plantilla_{i:03}", "body": "palabra " * 200}
        for i in range(100)
    }
    description = description_of(config_with(templates))

    assert "plantilla_000" in description and "plantilla_099" in description
    assert len(description) < 30_000


def test_la_firma_solo_muestra_el_formato_nuevo():
    tool = load_whatsapp_outbound_tools(IMAGE_CREDENTIALS, IMAGE_CONFIG)[0]
    parameters = convert_to_openai_tool(tool)["function"]["parameters"]
    item = parameters["properties"]["messages"]["items"]

    assert set(item["properties"]) == {"to", "plantilla", "campos", "imagen"}
    assert item["required"] == ["to", "plantilla", "campos"]
