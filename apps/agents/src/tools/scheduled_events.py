"""
Scheduled Events Tool - Seguimientos y recordatorios de una conversación.

Es una tool especial del sistema, como `dataset`: el Gateway la enriquece en cada ejecución y el
alcance a la conversación lo da un token firmado (el modelo nunca elige la conversación). Ver
docs/plans/eventos-programados.md.

FUNCIONES:
    listar_eventos, crear_evento, editar_evento, eliminar_evento
        En cualquier turno. Pegan contra el Gateway, que aplica los límites del plan.
    responder_evento
        Solo en turnos que despertó un evento (`config.event_turn`). Es la única salida de esos
        turnos: el texto final del agente se descarta y lo que se envía es lo que entregue aquí.

CONFIG (inyectada por el Gateway al construir el payload):
    {
        "api_base": "https://gateway.../api",
        "timezone": "America/Mexico_City",
        "context_block": "EVENTOS PROGRAMADOS DE ESTA CONVERSACIÓN ...",   # va al system prompt
        "event_turn": {                                   # solo en turnos de evento
            "event_id": "uuid", "mode": "free" | "template", "notes": "...",
            "due_at_local": "martes 25 nov, 17:00", "created_by": "AGENT",
            "catalog_images": true,              # hay catálogos con imágenes que puede elegir
            "template": {"name": "...", "body": "Hola {{1}}...", "fields": ["nombre"],
                         "has_image": true}
        }
    }

CREDENTIALS:
    {"access_token": "..."}
"""

import json
import logging
from typing import Any, Optional

import httpx
from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)

TOOL_NAME = "scheduled_events"
DEFAULT_TIMEOUT_SECONDS = 15.0

WHEN_HELP = (
    "Indica cuándo con en_minutos (relativo: 180 = 3 horas, 1440 = 1 día, 10080 = 1 semana, "
    "43200 = 30 días) o con fecha_hora en hora local con el formato 'AAAA-MM-DD HH:MM'."
)


def context_block_for(tool_instances: dict[str, Any]) -> Optional[str]:
    """
    Bloque de eventos pendientes que el Gateway preparó para el system prompt. El historial no
    guarda las llamadas a tools de turnos anteriores: sin este bloque el agente no sabría qué
    eventos ya programó.
    """
    for instance in (tool_instances or {}).values():
        if not isinstance(instance, dict) or instance.get("tool_name") != TOOL_NAME:
            continue
        block = (instance.get("config") or {}).get("context_block")
        if isinstance(block, str) and block.strip():
            return block.strip()
    return None


def _error_message(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        return f"HTTP {response.status_code}"
    message = body.get("message") if isinstance(body, dict) else None
    if isinstance(message, list):
        return "; ".join(str(item) for item in message)
    return str(message) if message else f"HTTP {response.status_code}"


def _call(api_base: str, token: str, method: str, path: str, body: Optional[dict] = None) -> str:
    url = f"{api_base.rstrip('/')}/internal/scheduled-events/tool/{path}"
    try:
        response = httpx.request(
            method,
            url,
            json=body,
            headers={"Authorization": f"Bearer {token}"},
            timeout=DEFAULT_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        return json.dumps(response.json(), ensure_ascii=False, default=str)
    except httpx.HTTPStatusError as exc:
        # El mensaje del Gateway va dirigido al modelo (qué corregir); no trae datos del cliente.
        message = _error_message(exc.response)
        logger.warning("scheduled_events %s %s → %s", method, path, exc.response.status_code)
        return json.dumps({"ok": False, "error": message}, ensure_ascii=False)
    except httpx.RequestError as exc:
        logger.error("scheduled_events %s %s: error de red: %s", method, path, exc)
        return json.dumps({"ok": False, "error": "No se pudo contactar al servidor de eventos"})


def _when(en_minutos: Optional[int], fecha_hora: Optional[str]) -> dict[str, Any]:
    body: dict[str, Any] = {}
    if en_minutos:
        body["inMinutes"] = int(en_minutos)
    if fecha_hora:
        body["localDateTime"] = fecha_hora
    return body


class CrearEventoInput(BaseModel):
    en_minutos: Optional[int] = Field(default=None, description="Minutos a partir de ahora")
    fecha_hora: Optional[str] = Field(
        default=None, description="Hora local 'AAAA-MM-DD HH:MM' (alternativa a en_minutos)"
    )
    nota: Optional[str] = Field(
        default=None,
        description=(
            "Qué es el evento y qué harás cuando llegue (la leerás tú mismo en ese momento). "
            "Ej.: 'Seguimiento 2 de 5: retomar el filtro de stands de tiro'."
        ),
    )
    tolerancia_minutos: Optional[int] = Field(
        default=None,
        description="Retraso máximo aceptable si algo falla. Omítelo para usar el de la plataforma.",
    )


class EditarEventoInput(CrearEventoInput):
    id: str = Field(description="id del evento, tal como aparece en tu lista de eventos")


class EliminarEventoInput(BaseModel):
    id: str = Field(description="id del evento, tal como aparece en tu lista de eventos")


class ImagenCatalogo(BaseModel):
    fila: str = Field(
        description="id de la fila del catálogo, tal como viene en los resultados de la búsqueda"
    )
    columna: str = Field(description="Columna de imagen de esa fila (ej. foto)")


class ResponderEventoInput(BaseModel):
    enviar: bool = Field(description="true para enviar al cliente; false para no enviar nada")
    texto: Optional[str] = Field(
        default=None, description="Mensaje al cliente (solo si la ventana está abierta)"
    )
    campos: Optional[dict[str, str]] = Field(
        default=None, description="Valores de la plantilla (solo si la ventana está cerrada)"
    )
    imagen: Optional[ImagenCatalogo] = Field(
        default=None, description="Imagen del catálogo que acompaña al mensaje (opcional)"
    )


def _responder_description(event_turn: dict[str, Any]) -> str:
    base = (
        "ÚNICA forma de responder en este turno, que lo despertó un evento programado (no un "
        "mensaje del cliente). Tu texto final NO se envía: solo lo que entregues aquí. Usa "
        "enviar=false si con el historial ya no tiene sentido escribir."
    )
    catalog_images = bool(event_turn.get("catalog_images"))
    if event_turn.get("mode") == "template":
        template = event_turn.get("template") or {}
        fields = template.get("fields") or []
        return (
            f"{base} La ventana de 24 h está CERRADA: solo puedes enviar la plantilla "
            f"'{template.get('name', '')}'. Texto de la plantilla: {template.get('body', '')!r}. "
            + (
                f"Llena 'campos' con exactamente estas llaves: {', '.join(fields)}."
                if fields
                else "La plantilla no tiene campos: usa enviar=true sin campos."
            )
            + _template_image_help(bool(template.get("has_image")), catalog_images)
            + " No uses 'texto'."
        )
    return f"{base} La ventana está abierta: escribe el mensaje en 'texto'." + (
        " Si una foto del catálogo ayuda, mándala con 'imagen': busca la fila, elige por la "
        "descripción de la imagen y pasa su id y la columna. Llega después del texto."
        if catalog_images
        else " No uses 'imagen'."
    )


def _template_image_help(has_image: bool, catalog_images: bool) -> str:
    if not has_image:
        return " La plantilla no lleva imagen: no uses 'imagen'."
    if not catalog_images:
        return " La plantilla lleva su imagen predeterminada: no uses 'imagen'."
    return (
        " La plantilla lleva una imagen: para elegirla del catálogo usa 'imagen' con el id de la "
        "fila y la columna; si la omites, va la predeterminada."
    )


def load_scheduled_events_tools(credentials: dict[str, Any], config: dict[str, Any]) -> list[BaseTool]:
    api_base = (config or {}).get("api_base") or ""
    token = (credentials or {}).get("access_token") or ""

    if not api_base or not token:
        # Igual que dataset y human_intervention: sin URL o sin token no hay tool que ofrecer.
        logger.warning(
            "scheduled_events: falta configuración (api_base=%s, token=%s). Tool deshabilitada.",
            bool(api_base),
            bool(token),
        )
        return []

    def _listar() -> str:
        return _call(api_base, token, "GET", "events")

    def _crear(
        en_minutos: Optional[int] = None,
        fecha_hora: Optional[str] = None,
        nota: Optional[str] = None,
        tolerancia_minutos: Optional[int] = None,
    ) -> str:
        body = _when(en_minutos, fecha_hora)
        if nota is not None:
            body["notes"] = nota
        if tolerancia_minutos is not None:
            body["toleranceMinutes"] = int(tolerancia_minutos)
        return _call(api_base, token, "POST", "events", body)

    def _editar(
        id: str,
        en_minutos: Optional[int] = None,
        fecha_hora: Optional[str] = None,
        nota: Optional[str] = None,
        tolerancia_minutos: Optional[int] = None,
    ) -> str:
        body = _when(en_minutos, fecha_hora)
        if nota is not None:
            body["notes"] = nota
        if tolerancia_minutos is not None:
            body["toleranceMinutes"] = int(tolerancia_minutos)
        return _call(api_base, token, "PATCH", f"events/{id}", body)

    def _eliminar(id: str) -> str:
        return _call(api_base, token, "DELETE", f"events/{id}")

    tools: list[BaseTool] = [
        StructuredTool.from_function(
            func=_listar,
            name="listar_eventos",
            description=(
                "Lista los eventos pendientes de esta conversación (id, cuándo, cuánto falta y "
                "nota). Normalmente no la necesitas: tu contexto ya trae la lista actualizada."
            ),
        ),
        StructuredTool.from_function(
            func=_crear,
            name="crear_evento",
            description=(
                "Programa un seguimiento o recordatorio en esta conversación. Cuando llegue la hora "
                f"te despertará con su nota para que decidas qué hacer. {WHEN_HELP} Si ya hay un "
                "evento cercano, edítalo en lugar de crear otro."
            ),
            args_schema=CrearEventoInput,
        ),
        StructuredTool.from_function(
            func=_editar,
            name="editar_evento",
            description=f"Cambia la hora, la nota o la tolerancia de un evento pendiente. {WHEN_HELP}",
            args_schema=EditarEventoInput,
        ),
        StructuredTool.from_function(
            func=_eliminar,
            name="eliminar_evento",
            description="Elimina un evento pendiente de esta conversación.",
            args_schema=EliminarEventoInput,
        ),
    ]

    event_turn = (config or {}).get("event_turn")
    if isinstance(event_turn, dict) and event_turn.get("event_id"):

        def _responder(
            enviar: bool,
            texto: Optional[str] = None,
            campos: Optional[dict[str, str]] = None,
            imagen: Optional[ImagenCatalogo] = None,
        ) -> str:
            body: dict[str, Any] = {"send": bool(enviar)}
            if texto is not None:
                body["text"] = texto
            if campos is not None:
                body["fields"] = {str(key): str(value) for key, value in campos.items()}
            if imagen is not None:
                body["image"] = {"recordId": imagen.fila, "field": imagen.columna}
            return _call(api_base, token, "POST", "respond", body)

        tools.append(
            StructuredTool.from_function(
                func=_responder,
                name="responder_evento",
                description=_responder_description(event_turn),
                args_schema=ResponderEventoInput,
            )
        )

    return tools
