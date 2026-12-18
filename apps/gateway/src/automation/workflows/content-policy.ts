/**
 * Qué responde el asistente cuando el proveedor del modelo bloquea una respuesta por seguridad
 * (alguien pregunta por temas que cruzan un guardrail). No es un error: la ejecución queda
 * COMPLETED, se cobra (el proveedor nos cobra igual, y así no hay incentivo para provocar
 * bloqueos en serie) y el turno queda en el historial con este mensaje.
 * Ver docs/plans/router-proveedores-llm.md (Fase 9).
 *
 * Configurable por workflow en `config.contentPolicy.blockedMessage`, como los mensajes de
 * formato no soportado (`resolveMediaPolicy`). Sin configurar, el default.
 */

export const DEFAULT_CONTENT_BLOCKED_MESSAGE =
  'Lo siento, no puedo ayudar con ese tema. ¿Hay algo más en lo que pueda apoyarle?';

/** El único lugar que decide el mensaje: lo que no sea texto con contenido usa el default. */
export function resolveContentBlockedMessage(workflowConfig: unknown): string {
  const policy = (workflowConfig as { contentPolicy?: { blockedMessage?: unknown } } | null)
    ?.contentPolicy;
  const message = policy?.blockedMessage;
  return typeof message === 'string' && message.trim() !== ''
    ? message.trim()
    : DEFAULT_CONTENT_BLOCKED_MESSAGE;
}
