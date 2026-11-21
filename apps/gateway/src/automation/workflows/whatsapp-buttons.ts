/**
 * Si el workflow puede mandar sus opciones como botones o lista de WhatsApp.
 *
 * Vive en `workflow.config.whatsappButtons`, igual que `presenceIndicators`: sin migración y
 * versionado con el workflow. Solo lo cambia el super admin (el `PUT` del cliente ya no acepta
 * `config`, ver `UpdateWorkflowDto`). APAGADO por defecto: es una capacidad que se habilita,
 * no un comportamiento que todos los workflows traían.
 *
 * Con la bandera apagada el agente igual puede escribir `[[opciones: …]]`, pero el gateway lo
 * convierte en una lista numerada en texto. Ver `messaging/interactive-options`.
 */
export function resolveWhatsappButtons(workflowConfig: unknown): boolean {
  const raw = (workflowConfig as { whatsappButtons?: unknown } | null)?.whatsappButtons;
  // Solo un `true` de verdad lo enciende: un "true" en texto o cualquier basura lo deja apagado.
  return raw === true;
}
