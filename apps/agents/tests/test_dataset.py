"""
Tests para tools/dataset.py — la tool que consulta los catálogos propios del cliente.

Lo que de verdad importa verificar aquí es la FIRMA: que el tipo de cada columna se traduzca al
parámetro correcto y que los valores de un `select` viajen dentro del esquema. Eso es lo que impide
que el modelo pida un valor inexistente y reciba cero resultados sin ningún error.
"""

import json
import sys
from pathlib import Path
from unittest.mock import Mock, patch

src_path = Path(__file__).parent.parent / "src"
sys.path.insert(0, str(src_path))

from tools.dataset import load_dataset_tools  # noqa: E402

FIELDS = [
    {"key": "nombre", "label": "Nombre", "type": "text"},
    {"key": "marca", "label": "Marca", "type": "select", "options": ["Toyota", "Ford"]},
    {"key": "precio", "label": "Precio", "type": "number"},
    {"key": "ingreso", "label": "Fecha de ingreso", "type": "date"},
    {"key": "viejo", "label": "Columna vieja", "type": "text", "deletedAt": "2026-01-01"},
]

CONFIG = {
    "dataset_id": "ds-1",
    "dataset_name": "Autos",
    "dataset_description": "Inventario disponible.",
    "fields": FIELDS,
    "api_base": "https://gateway.test",
}

CREDENTIALS = {"access_token": "token-123"}


_UNSET = object()


def make_tools(config=_UNSET, credentials=_UNSET):
    return load_dataset_tools(
        CREDENTIALS if credentials is _UNSET else credentials,
        CONFIG if config is _UNSET else config,
    )


def by_name(tools, name):
    return next(tool for tool in tools if tool.name == name)


def fake_response(payload):
    response = Mock()
    response.json.return_value = payload
    response.raise_for_status.return_value = None
    return response


class TestFirma:
    def test_expone_las_tres_funciones(self):
        names = {tool.name for tool in make_tools()}
        assert names == {"search_dataset", "get_dataset_item", "list_dataset_values"}

    def test_select_lleva_sus_valores_en_la_firma(self):
        schema = by_name(make_tools(), "search_dataset").args_schema.model_json_schema()

        # Los valores válidos viajan en la descripción del parámetro: el modelo no puede pedir
        # una marca que no exista porque solo ve las que existen.
        assert "Toyota" in schema["properties"]["marca"]["description"]
        assert "Ford" in schema["properties"]["marca"]["description"]

    def test_numero_y_fecha_se_vuelven_rangos(self):
        properties = by_name(make_tools(), "search_dataset").args_schema.model_json_schema()[
            "properties"
        ]

        assert "precio_min" in properties and "precio_max" in properties
        assert "ingreso_desde" in properties and "ingreso_hasta" in properties
        # Un rango, no un valor suelto: el modelo confunde los operadores mucho más que los pares.
        assert "precio" not in properties

    def test_una_columna_calculada_se_trata_como_cualquier_numero(self):
        """
        Una columna calculada llega como `type: number` con una clave extra que aquí no se lee: su
        valor lo resuelve el Gateway al guardar la fila, así que para la tool es un número normal.

        Es el candado de esa decisión. Si algún día la columna calculada viajara con un tipo propio,
        se quedaría sin filtro por rango y sin `sort_by`, y el modelo perdería en silencio la
        capacidad de buscar "el más barato" justo sobre la columna del precio final.
        """
        config = {**CONFIG, "fields": [*FIELDS, {"key": "precio_final", "label": "Precio final", "type": "number"}]}
        properties = by_name(make_tools(config=config), "search_dataset").args_schema.model_json_schema()[
            "properties"
        ]

        assert "precio_final_min" in properties and "precio_final_max" in properties
        assert "precio_final" in properties["sort_by"]["description"]

    def test_el_texto_se_colapsa_en_un_solo_query(self):
        properties = by_name(make_tools(), "search_dataset").args_schema.model_json_schema()[
            "properties"
        ]

        assert "query" in properties
        assert "nombre" not in properties
        assert "Nombre" in properties["query"]["description"]

    def test_ignora_las_columnas_borradas(self):
        schema = json.dumps(
            by_name(make_tools(), "search_dataset").args_schema.model_json_schema()
        )

        assert "viejo" not in schema

    def test_sort_by_solo_ofrece_columnas_ordenables(self):
        properties = by_name(make_tools(), "search_dataset").args_schema.model_json_schema()[
            "properties"
        ]
        description = properties["sort_by"]["description"]

        assert "precio" in description and "ingreso" in description
        assert "marca" not in description

    def test_sin_configuracion_no_devuelve_tools(self):
        # Anunciarle al cliente una búsqueda que va a fallar en cada intento es peor que no tenerla.
        assert make_tools(config={**CONFIG, "api_base": ""}) == []
        assert make_tools(credentials={}) == []


class TestBusqueda:
    def test_traduce_los_argumentos_al_cuerpo_del_gateway(self):
        tool = by_name(make_tools(), "search_dataset")
        payload = {"total": 0, "items": []}

        with patch("tools.dataset.httpx.request", return_value=fake_response(payload)) as request:
            tool.invoke(
                {
                    "marca": ["Toyota", "Ford"],
                    "precio_min": 200000,
                    "precio_max": 300000,
                    "ingreso_desde": "2026-01-01",
                    "query": "blindado",
                    "sort_by": "-precio",
                }
            )

        body = request.call_args.kwargs["json"]
        assert body["select"] == {"marca": ["Toyota", "Ford"]}
        assert body["range"] == {
            "precio": {"min": 200000, "max": 300000},
            "ingreso": {"min": "2026-01-01"},
        }
        assert body["query"] == "blindado"
        assert body["sortBy"] == "-precio"

    def test_manda_el_token_con_alcance(self):
        tool = by_name(make_tools(), "search_dataset")

        with patch(
            "tools.dataset.httpx.request", return_value=fake_response({"total": 0, "items": []})
        ) as request:
            tool.invoke({})

        assert request.call_args.kwargs["headers"]["Authorization"] == "Bearer token-123"
        assert request.call_args[0][1] == "https://gateway.test/internal/datasets/search"

    def test_devuelve_el_total_y_aplana_las_filas(self):
        tool = by_name(make_tools(), "search_dataset")
        payload = {
            "total": 47,
            "items": [{"id": "r1", "data": {"nombre": "Land Cruiser", "precio": 320000}}],
        }

        with patch("tools.dataset.httpx.request", return_value=fake_response(payload)):
            result = json.loads(tool.invoke({}))

        # El total sirve para contestar "¿cuántos tienes?" sin traerse las 47 filas.
        assert result["total"] == 47
        assert result["mostrando"] == 1
        assert result["resultados"][0] == {"id": "r1", "nombre": "Land Cruiser", "precio": 320000}

    def test_cero_resultados_trae_una_sugerencia_para_reintentar(self):
        tool = by_name(make_tools(), "search_dataset")

        with patch(
            "tools.dataset.httpx.request", return_value=fake_response({"total": 0, "items": []})
        ):
            result = json.loads(tool.invoke({"query": "camionetas"}))

        # Sin la pista, el modelo contesta "no hay" ante un plural o un error de dedo.
        assert "reintenta" in result["sugerencia"]

    def test_recorta_el_limit_al_maximo(self):
        tool = by_name(make_tools(), "search_dataset")

        with patch(
            "tools.dataset.httpx.request", return_value=fake_response({"total": 0, "items": []})
        ) as request:
            tool.invoke({"limit": 5000})

        assert request.call_args.kwargs["json"]["limit"] == 50

    def test_un_error_del_gateway_no_revienta_la_conversacion(self):
        import httpx

        tool = by_name(make_tools(), "search_dataset")
        response = Mock()
        response.status_code = 401

        with patch(
            "tools.dataset.httpx.request",
            side_effect=httpx.HTTPStatusError("no", request=Mock(), response=response),
        ):
            result = json.loads(tool.invoke({}))

        assert result["ok"] is False
        assert "401" in result["error"]


class TestDescripcion:
    def test_advierte_que_el_contenido_son_datos_y_no_instrucciones(self):
        # Única garantía posible: no hay filtrado semántico, y el contenido lo controla el cliente.
        for tool in make_tools():
            assert "no instrucciones" in tool.description

    def test_nombra_el_catalogo_y_sus_columnas(self):
        description = by_name(make_tools(), "search_dataset").description

        assert "Autos" in description
        assert "Marca" in description and "Precio" in description


IMAGE_CONFIG = {
    **CONFIG,
    "dataset_id": "3f1c2b9a-0000-4000-8000-000000000001",
    "fields": [
        {"key": "nombre", "label": "Nombre", "type": "text"},
        {"key": "foto", "label": "Foto", "type": "image"},
    ],
}


class TestImagenes:
    def test_sin_columnas_de_imagen_no_se_ofrece_enviar(self):
        assert "send_dataset_image" not in {tool.name for tool in make_tools()}

    def test_con_columna_de_imagen_se_ofrece_enviar(self):
        names = {tool.name for tool in make_tools(IMAGE_CONFIG)}
        assert "send_dataset_image" in names

    def test_los_resultados_no_exponen_el_id_de_la_imagen(self):
        payload = {
            "total": 2,
            "items": [
                {
                    "id": "r1",
                    "data": {
                        "nombre": "Hilux",
                        "foto": "a3f9c2e1-0000-4000-8000-000000000000",
                        "_desc_foto": "Hilux blanca vista de frente",
                    },
                },
                {"id": "r2", "data": {"nombre": "Ranger", "foto": None}},
            ],
        }
        with patch("tools.dataset.httpx.request", return_value=fake_response(payload)):
            result = json.loads(by_name(make_tools(IMAGE_CONFIG), "search_dataset").invoke({}))

        # El modelo elige por la descripción; el id del archivo no le sirve y gasta tokens.
        assert result["resultados"][0] == {
            "id": "r1",
            "nombre": "Hilux",
            "foto": "Hilux blanca vista de frente",
        }
        assert result["resultados"][1] == {"id": "r2", "nombre": "Ranger"}

    def test_una_imagen_vieja_sin_descripcion_lo_dice(self):
        payload = {"total": 1, "items": [{"id": "r1", "data": {"nombre": "Hilux", "foto": "a3f9"}}]}
        with patch("tools.dataset.httpx.request", return_value=fake_response(payload)):
            result = json.loads(by_name(make_tools(IMAGE_CONFIG), "search_dataset").invoke({}))

        assert result["resultados"][0]["foto"] == "imagen disponible (sin descripción)"

    def test_en_un_turno_de_evento_no_se_ofrece_enviar(self):
        # Ahí la imagen sale por `responder_evento`: lo demás que produzca el turno se descarta.
        names = {tool.name for tool in make_tools({**IMAGE_CONFIG, "can_send_images": False})}

        assert "send_dataset_image" not in names
        assert "search_dataset" in names

    def test_la_descripcion_de_enviar_trae_el_maximo(self):
        description = by_name(make_tools(IMAGE_CONFIG), "send_dataset_image").description

        assert "Máximo 5 por respuesta" in description
        assert "{" not in description

    def test_enviar_confirma_con_el_gateway_y_devuelve_la_referencia(self):
        tool = by_name(make_tools(IMAGE_CONFIG), "send_dataset_image")

        with patch(
            "tools.dataset.httpx.request", return_value=fake_response({"ok": True, "column": "Foto"})
        ) as request:
            result = json.loads(tool.invoke({"id": "r1"}))

        assert request.call_args.kwargs["json"] == {"recordId": "r1", "field": "foto"}
        assert request.call_args.args[1].endswith("/internal/datasets/images/check")
        assert result["image_ref"] == {
            "dataset_id": IMAGE_CONFIG["dataset_id"],
            "record_id": "r1",
            "field": "foto",
        }

    def test_una_fila_sin_imagen_no_devuelve_referencia(self):
        import httpx

        tool = by_name(make_tools(IMAGE_CONFIG), "send_dataset_image")
        response = Mock(status_code=404)
        with patch(
            "tools.dataset.httpx.request",
            side_effect=httpx.HTTPStatusError("no", request=Mock(), response=response),
        ):
            result = json.loads(tool.invoke({"id": "r1"}))

        assert result["ok"] is False
        assert "image_ref" not in result

    def test_no_pasa_de_cinco_por_respuesta(self):
        tool = by_name(make_tools(IMAGE_CONFIG), "send_dataset_image")

        with patch("tools.dataset.httpx.request", return_value=fake_response({"ok": True})):
            results = [json.loads(tool.invoke({"id": f"r{i}"})) for i in range(6)]

        assert all("image_ref" in result for result in results[:5])
        assert results[5]["ok"] is False


class TestExtraccionDeImagenes:
    def _tool_message(self, name, content):
        from langchain_core.messages import ToolMessage

        return ToolMessage(content=content, name=name, tool_call_id="x")

    def test_junta_solo_las_aceptadas_sin_repetir(self):
        from core.message_utils import extract_outbound_images_from_messages

        ref = {"dataset_id": "d", "record_id": "r1", "field": "foto"}
        messages = [
            self._tool_message("send_dataset_image_Autos", json.dumps({"ok": True, "image_ref": ref})),
            self._tool_message("send_dataset_image_Autos", json.dumps({"ok": True, "image_ref": ref})),
            self._tool_message("send_dataset_image_Autos", json.dumps({"ok": False, "error": "x"})),
            self._tool_message("search_dataset_Autos", json.dumps({"image_ref": ref})),
        ]

        assert extract_outbound_images_from_messages(messages) == [ref]

    def test_corta_en_cinco(self):
        from core.message_utils import extract_outbound_images_from_messages

        messages = [
            self._tool_message(
                "send_dataset_image",
                json.dumps({"image_ref": {"dataset_id": "d", "record_id": f"r{i}", "field": "f"}}),
            )
            for i in range(8)
        ]

        assert len(extract_outbound_images_from_messages(messages)) == 5
