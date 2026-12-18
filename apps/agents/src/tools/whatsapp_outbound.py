"""
WhatsApp Outbound Tool

Provides send_bulk_whatsapp: a LangChain tool that allows agents to send
WhatsApp template messages to multiple recipients in a single call.

SECURITY MODEL:
    provider, from_number, api_key/access_token, and available_templates are
    ALWAYS injected by the Gateway into tool config. The AI model provides only:
      - to        (recipient phone number)
      - plantilla (name of one of the available templates, or its UUID)
      - campos    (value for each named field of the template)
      - imagen    (catalog row + column, only for templates with an image)

    The model can NEVER choose the sender phone number or the provider, and it never sees or
    provides an image URL.

CÓMO SABE EL MODELO QUÉ LLEVA CADA PLANTILLA:
    La descripción de la tool se arma en cada ejecución con lo que el Gateway leyó de la base: el
    texto de cada plantilla, sus campos y si lleva imagen. No se copia en el system prompt, así que
    editar una plantilla no obliga a tocarlo: ahí solo va cuándo usar cada una.

IMAGEN:
    Se pide al Gateway al momento de enviar. El modelo indica fila y columna de un catálogo; sin
    eso va la predeterminada de la plantilla. El Gateway valida que el catálogo sea de la
    organización y esté conectado al workflow, y devuelve un enlace firmado que el modelo no ve. Si
    la imagen no existe, ese mensaje no se envía y el modelo recibe el motivo.

FORMATO ANTERIOR:
    `template_id` + `variables: {"body": [...]}` (listas por posición) sigue funcionando igual. Lo
    usan los nodos `tool` deterministas y los prompts ya escritos; no aparece en la firma para que
    el modelo tenga una sola forma de llamarla.

CONFIG injected by Gateway via buildAgentPayload (apps/gateway .../workflows.service.ts):
    {
        "provider": "ycloud" | "meta",
        "from_number": "+521234567890",
        "api_key": "<Y_CLOUD_API_KEY>",              # provider == "ycloud"
        "phone_number_id": "<META_PHONE_NUMBER_ID>",  # provider == "meta"
        "access_token": "<META_ACCESS_TOKEN>",        # provider == "meta"
        "available_templates": {
            "<template_uuid>": {
                "name": "recordatorio_cita",
                "language": "es_MX",
                "body": "Hola {{1}}, tu cita es {{2}}",
                "variables": { "body": ["nombre_paciente", "fecha_cita"], ... },
                "header_format": "IMAGE",                 # solo plantillas con imagen
            }
        },
        # Solo si alguna plantilla lleva imagen:
        "api_base": "https://gateway.../api",
        "catalog_images": true                        # hay catálogos con imágenes que elegir
    }

CREDENTIALS (solo si alguna plantilla lleva imagen; token con alcance, el modelo nunca lo ve):
    {"access_token": "..."}
"""

import json
import logging
import re
from typing import Any, Optional

import httpx
from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, ConfigDict, Field
from pydantic.json_schema import SkipJsonSchema

from core.redaction import mask_phone

logger = logging.getLogger(__name__)

YCLOUD_API_BASE = "https://api.ycloud.com/v2"
META_API_BASE = "https://graph.facebook.com/v21.0"
GATEWAY_TIMEOUT_SECONDS = 15.0

# Topes de la descripción de la tool: viaja en cada llamada al modelo. Pasado el total, las
# plantillas que faltan se listan sin su texto, que es lo que ocupa.
MAX_TEMPLATE_BODY_CHARS = 600
MAX_TEMPLATES_TEXT_CHARS = 12_000

_PLACEHOLDER = re.compile(r"\{\{\s*([A-Za-z0-9_]+)\s*\}\}")


# ─── Input schema ─────────────────────────────────────────────────────────────

class ImagenCatalogo(BaseModel):
    fila: str = Field(
        description="id de la fila del catálogo, tal como viene en los resultados de la búsqueda"
    )
    columna: str = Field(description="Columna de imagen de esa fila (ej. foto)")


class WhatsAppMessageItem(BaseModel):
    # En la firma son obligatorios; al validar no, porque el formato anterior no los trae.
    model_config = ConfigDict(json_schema_extra={"required": ["to", "plantilla", "campos"]})

    to: str = Field(description="Número del destinatario en formato E.164 (ej. +521234567890)")
    plantilla: str = Field(
        default="", description="Nombre de la plantilla, tal como aparece en la lista"
    )
    campos: dict[str, Any] = Field(
        default_factory=dict,
        description="Valor de cada campo de la plantilla, con las llaves que indica la lista",
    )
    imagen: Optional[ImagenCatalogo] = Field(
        default=None,
        description=(
            "Solo en plantillas con imagen: la fila y la columna del catálogo. Si la omites, va la "
            "imagen predeterminada de la plantilla"
        ),
    )
    # Formato anterior (ver el encabezado del módulo): se acepta, pero no se le anuncia al modelo.
    template_id: SkipJsonSchema[Optional[str]] = None
    variables: SkipJsonSchema[Optional[dict]] = None


class BulkWhatsAppInput(BaseModel):
    messages: list[WhatsAppMessageItem] = Field(
        description="Lista de mensajes de WhatsApp a enviar"
    )


# ─── Plantillas: cómo las nombra y las llena el modelo ────────────────────────

class _CannotSend(Exception):
    """Este mensaje no se puede armar. El texto va dirigido al modelo: le dice qué corregir."""


def _has_image(tpl: dict) -> bool:
    return tpl.get("header_format") == "IMAGE"


def _component_names(tpl: dict, component: str) -> list[str]:
    names = (tpl.get("variables") or {}).get(component)
    if isinstance(names, list) and names:
        return [str(name) for name in names]
    if component != "body":
        return []
    # Sin nombres guardados se sacan del texto: {{1}} se llama `variable_1`, {{nombre}} `nombre`.
    found = dict.fromkeys(_PLACEHOLDER.findall(tpl.get("body") or ""))
    return [f"variable_{name}" if name.isdigit() else name for name in found]


def _field_names(tpl: dict) -> list[str]:
    """Los campos que llena el modelo, sin repetir, en el orden en que se leen en el mensaje."""
    names = [name for part in ("header", "body", "buttons") for name in _component_names(tpl, part)]
    return list(dict.fromkeys(names))


def _template_labels(available_templates: dict) -> dict[str, str]:
    """
    Con qué nombre ve el modelo cada plantilla: `{id: nombre}`. La misma plantilla puede existir en
    varios idiomas; entonces el idioma va en el nombre.
    """
    names = [tpl["name"] for tpl in available_templates.values()]
    return {
        template_id: (
            tpl["name"] if names.count(tpl["name"]) == 1 else f"{tpl['name']} ({tpl['language']})"
        )
        for template_id, tpl in available_templates.items()
    }


def _readable_body(tpl: dict) -> str:
    """El texto de la plantilla con los nombres de sus campos en lugar de {{1}}, {{2}}…"""
    names = _component_names(tpl, "body")

    def name_of(match: re.Match) -> str:
        key = match.group(1)
        if key.isdigit() and 0 < int(key) <= len(names):
            return "{{" + names[int(key) - 1] + "}}"
        return match.group(0)

    body = " ".join(_PLACEHOLDER.sub(name_of, tpl.get("body") or "").split())
    if len(body) > MAX_TEMPLATE_BODY_CHARS:
        body = body[:MAX_TEMPLATE_BODY_CHARS].rstrip() + "…"
    return body


def _describe_templates(available_templates: dict, catalog_images: bool) -> str:
    """La lista de plantillas que lee el modelo: texto, campos y si llevan imagen."""
    labels = _template_labels(available_templates)
    lines: list[str] = []
    used = 0

    # Orden fijo: si cambiara entre turnos, la descripción no se podría reutilizar de la caché del
    # proveedor.
    for template_id in sorted(available_templates, key=lambda key: (labels[key], key)):
        tpl = available_templates[template_id]
        fields = _field_names(tpl)
        parts = [f'- "{labels[template_id]}".']

        body = _readable_body(tpl)
        if body and used + len(body) <= MAX_TEMPLATES_TEXT_CHARS:
            parts.append(f'Texto: "{body}".')
            used += len(body)

        parts.append(f"Campos: {', '.join(fields)}." if fields else "Campos: ninguno.")

        if not _has_image(tpl):
            parts.append("Imagen: NO.")
        elif catalog_images:
            parts.append(
                "Imagen: SÍ. Elige una del catálogo con `imagen`, o omítela para mandar la "
                "predeterminada."
            )
        else:
            parts.append("Imagen: SÍ, la predeterminada; no mandes `imagen`.")

        lines.append(" ".join(parts))

    return "\n".join(lines)


def _find_template(msg: WhatsAppMessageItem, available_templates: dict) -> tuple[str, dict]:
    """La plantilla por id o por nombre."""
    wanted = (msg.plantilla or msg.template_id or "").strip()
    if wanted in available_templates:
        return wanted, available_templates[wanted]

    labels = _template_labels(available_templates)
    for template_id, label in labels.items():
        if label.lower() == wanted.lower():
            return template_id, available_templates[template_id]

    options = ", ".join(sorted(labels.values())) or "ninguna"
    raise _CannotSend(
        f"La plantilla '{wanted}' no está disponible para este workflow. Disponibles: {options}"
    )


def _variables_from_fields(tpl: dict, campos: dict[str, Any]) -> dict:
    """
    Pasa los campos con nombre a las listas por posición que pide el proveedor. Si falta alguno no
    se envía: Meta rechazaría el mensaje, o el cliente recibiría un hueco.
    """
    # Meta rechaza saltos de línea, tabuladores y espacios seguidos dentro de un campo.
    values = {
        name: " ".join(str(value).split()) for name, value in campos.items() if value is not None
    }
    names = _field_names(tpl)
    missing = [name for name in names if not values.get(name)]

    if missing:
        raise _CannotSend(
            f"Faltan campos de la plantilla: {', '.join(missing)}. "
            f"Envía `campos` con exactamente estas llaves: {', '.join(names)}."
        )

    return {
        component: [values[name] for name in _component_names(tpl, component)]
        for component in ("header", "body", "buttons")
    }


def _request_image_link(
    api_base: str, token: str, template_id: str, image: Optional[ImagenCatalogo]
) -> str:
    """
    Pide al Gateway la imagen con la que sale esta plantilla: la del catálogo o la predeterminada.
    El enlace se usa para enviar y nunca se le devuelve al modelo.
    """
    body: dict[str, Any] = {"templateId": template_id}
    if image is not None:
        body["image"] = {"recordId": image.fila, "field": image.columna}

    try:
        response = httpx.post(
            f"{api_base.rstrip('/')}/internal/whatsapp-templates/header-image",
            json=body,
            headers={"Authorization": f"Bearer {token}"},
            timeout=GATEWAY_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        return response.json()["link"]
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        logger.warning("send_bulk_whatsapp: imagen de plantilla → %s", status)
        # 400 y 404 traen qué corregir (fila o columna equivocada). Lo demás no es del modelo.
        raise _CannotSend(
            _gateway_message(exc.response)
            if status in (400, 404)
            else "No se pudo obtener la imagen de la plantilla"
        ) from exc
    except (httpx.RequestError, KeyError, ValueError) as exc:
        logger.error("send_bulk_whatsapp: no se pudo pedir la imagen de la plantilla: %s", exc)
        raise _CannotSend("No se pudo obtener la imagen de la plantilla") from exc


def _gateway_message(response: httpx.Response) -> str:
    try:
        message = response.json().get("message")
    except (ValueError, AttributeError):
        message = None
    if isinstance(message, list):
        message = "; ".join(str(item) for item in message)
    return str(message) if message else "La imagen indicada no es válida"


# ─── HTTP helpers ─────────────────────────────────────────────────────────────

def _build_template_components(
    variables: dict,
    body_param_names: list[str] | None = None,
    header_image_link: str | None = None,
) -> list[dict]:
    """Común a ambos proveedores: YCloud replica el formato de componentes de la
    Cloud API de Meta.

    body_param_names: solo plantillas NAMED ({{nombre}}). El nombre de cada valor del
    cuerpo, en el mismo orden; Meta exige `parameter_name` en cada parámetro de esas
    plantillas y rechaza el mensaje sin él.

    header_image_link: solo plantillas con imagen en el header. Va en lugar de las
    variables de texto del header."""
    components: list[dict] = []

    header_vars: list[str] = variables.get("header", [])
    body_vars: list[str] = variables.get("body", [])
    button_vars: list[str] = variables.get("buttons", [])

    if header_image_link:
        components.append({
            "type": "header",
            "parameters": [{"type": "image", "image": {"link": header_image_link}}],
        })
    elif header_vars:
        components.append({
            "type": "header",
            "parameters": [{"type": "text", "text": v} for v in header_vars],
        })

    if body_vars:
        parameters = []
        for index, value in enumerate(body_vars):
            parameter = {"type": "text", "text": str(value) if value is not None else "No Disponible"}
            if body_param_names and index < len(body_param_names):
                parameter["parameter_name"] = body_param_names[index]
            parameters.append(parameter)
        components.append({"type": "body", "parameters": parameters})

    for idx, payload_value in enumerate(button_vars):
        components.append({
            "type": "button",
            "sub_type": "quick_reply",
            "index": idx,
            "parameters": [{"type": "payload", "payload": payload_value}],
        })

    return components


def _named_body_params(tpl: dict) -> list[str] | None:
    """Los nombres de las variables del cuerpo si la plantilla es NAMED; si no, None."""
    if tpl.get("parameter_format") != "NAMED":
        return None
    return _component_names(tpl, "body")


def _build_template_payload(
    provider: str,
    from_number: str,
    to: str,
    template_name: str,
    language: str,
    variables: dict,
    body_param_names: list[str] | None = None,
    header_image_link: str | None = None,
) -> dict:
    components = _build_template_components(variables, body_param_names, header_image_link)

    # El payload trae el número destino y los `components`, o sea las variables de la
    # plantilla: nombres, montos, lo que lleve el template. Eso es dato del cliente y no
    # va a Cloud Logging, donde se retiene 30 días. Para depurar basta saber qué plantilla
    # se armó; el detalle se ve en local subiendo LOG_LEVEL.
    logger.debug("calling template %s (%s) with %d component(s)", template_name, provider, len(components))

    if provider == "meta":
        # La Cloud API de Meta no lleva "from": el remitente lo determina el
        # phone_number_id contra el que se llama, y no acepta "policy" en language.
        return {
            "messaging_product": "whatsapp",
            "recipient_type": "individual",
            "to": to,
            "type": "template",
            "template": {
                "name": template_name,
                "language": {"code": language},
                "components": components,
            },
        }

    return {
        "from": from_number,
        "to": to,
        "type": "template",
        "template": {
            "name": template_name,
            "language": {"code": language, "policy": "deterministic"},
            "components": components,
        },
    }


def _extract_message_id(provider: str, data: dict) -> str:
    if provider == "meta":
        messages = data.get("messages") or []
        return messages[0].get("id", "unknown") if messages else "unknown"
    return data.get("id", "unknown")


def _without_link(text: Any, link: str | None) -> Any:
    if not link or not isinstance(text, str):
        return text
    return text.replace(link, "[imagen]").replace(link.replace("/", "\\/"), "[imagen]")


def _send_single_message(
    provider: str,
    payload: dict,
    *,
    api_key: str = "",
    access_token: str = "",
    phone_number_id: str = "",
    private_link: str | None = None,
    timeout: float = 15.0,
) -> dict:
    """
    `private_link`: el enlace firmado de la imagen, si la plantilla lleva. Un rechazo del proveedor
    puede citarlo, y no debe llegar ni al modelo ni a los logs.
    """
    if provider == "meta":
        url = f"{META_API_BASE}/{phone_number_id}/messages"
        headers = {"Authorization": f"Bearer {access_token}", "Content-Type": "application/json"}
    else:
        url = f"{YCLOUD_API_BASE}/whatsapp/messages/sendDirectly"
        headers = {"X-API-Key": api_key, "Content-Type": "application/json"}

    try:
        response = httpx.post(url, json=payload, headers=headers, timeout=timeout)
        response.raise_for_status()
        data = response.json()
        
        message_id = _extract_message_id(provider, data)
        status = data.get("status")
        error_message = _without_link(data.get("errorMessage"), private_link)

        logger.info(
            "%s respuesta: to=%s id=%s status=%s errorCode=%s errorMessage=%s",
            provider,
            mask_phone(payload.get("to")),
            message_id,
            status,
            data.get("errorCode"),
            error_message,
        )

        if status == "failed":
            return {
                "ok": False,
                "message_id": message_id,
                "error": f"{provider} status=failed errorCode={data.get('errorCode')}: {error_message}",
            }

        return {"ok": True, "message_id": message_id}
    except httpx.HTTPStatusError as exc:
        # Primero se quita el enlace y luego se recorta: al revés quedaría un pedazo de él.
        error_body = _without_link(exc.response.text, private_link)[:200]
        logger.error(
            "%s API error %s for to=%s: %s",
            provider,
            exc.response.status_code,
            mask_phone(payload.get("to")),
            error_body,
        )
        return {"ok": False, "error": f"HTTP {exc.response.status_code}: {error_body}"}
    except httpx.RequestError as exc:
        logger.error("Network error sending to %s: %s", mask_phone(payload.get("to")), exc)
        return {"ok": False, "error": f"Network error: {str(exc)}"}


# ─── Tool loader ──────────────────────────────────────────────────────────────

def load_whatsapp_outbound_tools(
    credentials: dict[str, Any],
    config: dict[str, Any],
) -> list[BaseTool]:
    """
    Returns the send_bulk_whatsapp LangChain tool. `credentials` trae el token con el que se pide la
    imagen de las plantillas que la llevan.

    config must contain (injected by Gateway, never from the model):
        provider             str  — "ycloud" (default) o "meta"
        from_number          str  — número remitente (E.164)
        api_key              str  — YCloud API key (provider == "ycloud")
        phone_number_id      str  — Meta phone_number_id (provider == "meta")
        access_token         str  — Meta access token (provider == "meta")
        available_templates  dict — {template_uuid: {name, language, body, variables,
                                    parameter_format, header_format}}. Con
                                    parameter_format "NAMED", variables.body son los
                                    nombres que viajan como parameter_name.
        api_base, catalog_images  — solo si alguna plantilla lleva imagen (ver arriba).
        auto_fill_variables  dict — opcional: {nombre_variable: valor}. Si una
                                    plantilla declara una variable con ese nombre,
                                    el valor se inserta en su posición declarada
                                    (el modelo no la provee ni la controla).
    """
    provider: str = config.get("provider") or "ycloud"
    from_number: str = config.get("from_number", "")
    api_key: str = config.get("api_key", "")
    phone_number_id: str = config.get("phone_number_id", "")
    access_token: str = config.get("access_token", "")
    available_templates: dict = config.get("available_templates", {})

    if provider == "meta":
        if not phone_number_id or not access_token:
            logger.error(
                "send_bulk_whatsapp: phone_number_id o access_token no inyectados en config "
                "para provider 'meta'. Tool deshabilitado."
            )
            return []
    elif not from_number or not api_key:
        logger.error(
            "send_bulk_whatsapp: from_number o api_key no inyectados en config. Tool deshabilitado."
        )
        return []

    gateway_base: str = config.get("api_base") or ""
    image_token: str = (credentials or {}).get("access_token") or ""

    def _image_link(
        template_id: str, image: Optional[ImagenCatalogo], known: dict[tuple, str | _CannotSend]
    ) -> str:
        """
        Un envío a cien personas con la misma imagen la pide una sola vez. El fallo también se
        recuerda: repetirlo por destinatario solo alargaría la espera.
        """
        key = (template_id, image and (image.fila, image.columna))
        if key not in known:
            try:
                known[key] = _request_image_link(gateway_base, image_token, template_id, image)
            except _CannotSend as reason:
                known[key] = reason
        found = known[key]
        if isinstance(found, _CannotSend):
            raise found
        return found

    def _send_one(msg: WhatsAppMessageItem, image_links: dict[tuple, str | _CannotSend]) -> dict:
        template_id, tpl = _find_template(msg, available_templates)
        variables = (
            msg.variables
            if msg.variables is not None
            else _variables_from_fields(tpl, msg.campos)
        )

        header_image_link = None
        if _has_image(tpl):
            header_image_link = _image_link(template_id, msg.imagen, image_links)
        elif msg.imagen is not None:
            raise _CannotSend(
                f"La plantilla '{tpl['name']}' no lleva imagen: envíala sin `imagen`"
            )

        payload = _build_template_payload(
            provider=provider,
            from_number=from_number,  # SISTEMA — el modelo nunca lo controla
            to=msg.to,
            template_name=tpl["name"],
            language=tpl["language"],
            variables=variables,
            body_param_names=_named_body_params(tpl),
            header_image_link=header_image_link,
        )

        result = _send_single_message(
            provider,
            payload,
            api_key=api_key,
            access_token=access_token,
            phone_number_id=phone_number_id,
            private_link=header_image_link,
        )

        # Sin `to` ni valores: son el teléfono del destinatario y el contenido personalizado del
        # mensaje. Lo que hace falta para operar es si el envío salió y con qué plantilla; a quién
        # se le mandó queda en la ejecución.
        logger.info(
            "send_bulk_whatsapp: provider=%s from=%s template=%s ok=%s",
            provider,
            from_number,
            tpl["name"],
            result["ok"],
        )
        return result

    def send_bulk_whatsapp(messages: list[WhatsAppMessageItem]) -> str:
        results = []
        image_links: dict[tuple, str | _CannotSend] = {}

        for msg in messages:
            try:
                result = _send_one(msg, image_links)
            except _CannotSend as reason:
                logger.warning(
                    "send_bulk_whatsapp: mensaje para %s no enviado: %s", mask_phone(msg.to), reason
                )
                result = {"ok": False, "error": str(reason)}
            results.append({"to": msg.to, **result})

        sent = sum(1 for r in results if r.get("ok"))
        failed = len(results) - sent

        return json.dumps(
            {"total": len(results), "sent": sent, "failed": failed, "results": results},
            ensure_ascii=False,
        )

    templates_text = _describe_templates(available_templates, bool(config.get("catalog_images")))

    return [
        StructuredTool.from_function(
            func=send_bulk_whatsapp,
            name="send_bulk_whatsapp",
            description=(
                "Envía mensajes de plantilla de WhatsApp, pre-aprobada por Meta, a uno o varios "
                "números: recordatorios, notificaciones o mensajes programados. En cada mensaje "
                "indica `to` (E.164), `plantilla` y `campos`. Devuelve un resumen JSON con el "
                "resultado de cada envío; si uno falla trae el motivo para corregirlo.\n"
                + (
                    f"PLANTILLAS DISPONIBLES:\n{templates_text}"
                    if templates_text
                    else "No hay plantillas disponibles: no se puede enviar nada."
                )
            ),
            args_schema=BulkWhatsAppInput,
        )
    ]
