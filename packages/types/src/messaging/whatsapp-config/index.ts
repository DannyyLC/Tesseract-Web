export * from './template-draft';
export * from './template-status';
export * from './template-edit';
export * from './template-variables';

/**
 * Lo único que la API dice de las credenciales del proveedor. Los secretos (`appSecret`,
 * `accessToken`) nunca salen del gateway: solo se informa si están cargados, para que la UI
 * pueda mostrar "configurado" y dejar que se reemplacen sin verlos.
 */
export interface WhatsAppCredentialsStatus {
  /** No es secreto: es un identificador. `null` si no hay (YCloud, o Meta sin cargar). */
  phoneNumberId: string | null;
  hasAppSecret: boolean;
  hasAccessToken: boolean;
}

export interface WhatsAppConfig {
  id: string;
  phoneNumber: string;
  displayName: string | null;
  description: string | null;
  provider: string;
  credentialPath: string | null;
  webhookSecret: string;
  webhookUrl: string | null;
  connectionStatus: 'PENDING' | 'CONNECTED' | 'ERROR' | 'DISCONNECTED';
  lastConnectedAt: Date | null;
  connectionError: string | null;
  qrCode: string | null;
  qrCodeExpiry: Date | null;
  credentials: WhatsAppCredentialsStatus;
  isActive: boolean;
  /** Cuándo un super admin lo aprobó. `null` = pendiente: no recibe ni envía mensajes. */
  approvedAt: Date | null;
  defaultWorkflowId: string | null;
  /**
   * Solo importa cuando el workflow tiene más de un número: cuál usa `send_bulk_whatsapp` como
   * remitente para templates si la conversación no es por WhatsApp (API/Messenger no traen un
   * número de destino que lo desambigüe solo, a diferencia del webhook de WhatsApp).
   */
  isDefaultForOutbound: boolean;
  /** WABA del número. Lo llena el Embedded Signup o un super admin a mano; hace falta para importar plantillas. */
  wabaId: string | null;
  /** Solo en la lista del super admin: plantillas del número por estado. */
  templateStatusCounts?: WhatsAppTemplateStatusCounts;
  organizationId: string;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface WhatsAppTemplate {
  id: string;
  name: string;
  displayName: string | null;
  language: string;
  variables: { body?: string[]; header?: string[]; buttons?: string[] };
  /** Texto del cuerpo tal como está aprobado en Meta, con {{1}}, {{2}}… */
  body?: string | null;
  isActive: boolean;
  /** Id de la plantilla en Meta. NULL = capturada a mano y nunca importada. */
  externalId: string | null;
  /** Estado en Meta (`APPROVED`, `PENDING`, `REJECTED`…). Solo `APPROVED` se puede enviar. */
  status: string | null;
  category: string | null;
  parameterFormat: WhatsAppTemplateParameterFormat | null;
  /** Por qué el envío no sabe armarla todavía. NULL = se puede enviar. */
  unsupportedReason: WhatsAppTemplateUnsupportedReason | null;
  syncedAt: Date | null;
  /** Componentes completos tal como están en Meta (header, cuerpo, pie, botones, ejemplos). */
  components: unknown[] | null;
  /** Motivo del rechazo que dio Meta, si lo hay. */
  rejectionReason: string | null;
  /** Cuándo se mandó a revisión. NULL en las importadas de Meta (Meta no da la fecha). */
  submittedAt: Date | null;
  /** Cuándo cambió el estado por última vez. */
  statusUpdatedAt: Date | null;
  /** Formato del header en Meta (`TEXT`, `IMAGE`…). NULL = sin header o sin importar todavía. */
  headerFormat: string | null;
  /**
   * La imagen que se envía en el header de una plantilla `IMAGE` si el envío no trae otra. NULL en
   * una `IMAGE` importada sin imagen asignada: el agente no la ve hasta que se le asigne una.
   */
  headerImageId: string | null;
  whatsAppConfigId: string;
  createdAt: Date;
  updatedAt: Date;
}

/** `POSITIONAL` = `{{1}}`, `{{2}}`…; `NAMED` = `{{nombre}}`, y cada parámetro viaja con su nombre. */
export type WhatsAppTemplateParameterFormat = 'POSITIONAL' | 'NAMED';

/**
 * Por qué una plantilla importada no se puede enviar con lo que hoy arma el envío (solo variables
 * de texto en el cuerpo). Es un código: el texto lo pone la UI en su idioma.
 */
export const WHATSAPP_TEMPLATE_UNSUPPORTED_REASONS = [
  /** Header con video, documento o ubicación (la imagen sí se envía). */
  'header_media',
  /** Header de texto con variables. */
  'header_variables',
  /** Botón con variable (p. ej. URL dinámica). */
  'button_variables',
  /** Botón de un tipo que el envío no arma (copiar código, OTP, catálogo, flow…). */
  'button_type',
  /** Componente que el envío no arma (carrusel, oferta por tiempo limitado…). */
  'component_type',
  /** Plantilla de autenticación: exige el código en un botón. */
  'authentication',
] as const;
export type WhatsAppTemplateUnsupportedReason = (typeof WHATSAPP_TEMPLATE_UNSUPPORTED_REASONS)[number];

/** Una plantilla en el resumen de una importación: `nombre (idioma)`. */
export interface WhatsAppTemplateRef {
  name: string;
  language: string;
}

/** Lo que devuelve `POST admin/organizations/:id/whatsapp/:configId/templates/refresh-status`. */
export interface WhatsAppTemplateStatusRefresh {
  /** Plantillas de este número que se encontraron en la WABA. */
  checked: number;
  /** Las que cambiaron de estado en esta consulta. */
  changed: (WhatsAppTemplateRef & { from: string | null; to: string })[];
  /** Guardadas aquí pero ausentes en la WABA. No se tocan: para eso está Importar. */
  missing: WhatsAppTemplateRef[];
  checkedAt: Date;
}

/**
 * Cuántas plantillas de un número hay por estado, para ver de un vistazo dónde hay algo pendiente.
 * `unknown` = capturadas a mano y nunca importadas (sin estado).
 */
export interface WhatsAppTemplateStatusCounts {
  approved: number;
  pending: number;
  rejected: number;
  /** `PAUSED` o `DISABLED`. */
  paused: number;
  unknown: number;
}

/** Lo que devuelve `POST admin/organizations/:id/whatsapp/:configId/templates/import`. */
export interface WhatsAppTemplateImportSummary {
  /** Plantillas que trajo la WABA. */
  total: number;
  created: WhatsAppTemplateRef[];
  updated: WhatsAppTemplateRef[];
  /** Estaban activas aquí y ya no existen en la WABA: se desactivaron, no se borraron. */
  deactivated: WhatsAppTemplateRef[];
  /** Cambió el número o el formato de sus variables: los nombres que tenían se reemplazaron. */
  variablesReset: WhatsAppTemplateRef[];
  unsupported: (WhatsAppTemplateRef & { reason: WhatsAppTemplateUnsupportedReason })[];
}

// ─── Embedded Signup (YCloud Partner Direct Link) ─────────────────────────

/**
 * Modos de alta de YCloud (`onboardingType`):
 * - `WHATSAPP_BUSINESS_PLATFORM`: número solo para la API.
 * - `WHATSAPP_BUSINESS_APP`: coexistencia; el negocio sigue usando la app de WhatsApp Business.
 */
export const WHATSAPP_ONBOARDING_TYPES = ['WHATSAPP_BUSINESS_PLATFORM', 'WHATSAPP_BUSINESS_APP'] as const;
export type WhatsAppOnboardingType = (typeof WHATSAPP_ONBOARDING_TYPES)[number];

export type WhatsAppOnboardingStatus = 'PENDING' | 'CONNECTED' | 'FAILED';

/** Idiomas que acepta la página de alta de YCloud; cualquier otro valor da 400. */
export const YCLOUD_ONBOARDING_LOCALES = ['en_US', 'zh_CN', 'es_ES', 'pt_BR', 'id_ID', 'ru_RU'] as const;
export type YCloudOnboardingLocale = (typeof YCLOUD_ONBOARDING_LOCALES)[number];

export interface CreateEmbeddedSignupLinkDto {
  workflowId: string;
  onboardingType: WhatsAppOnboardingType;
  locale?: YCloudOnboardingLocale;
}

/**
 * Lo que el SDK de YCloud entrega al navegador en `onStatus` con `CONNECTED`. Se reporta a la
 * sesión para ligar la WABA con ella; el webhook firmado es quien lo confirma.
 */
export interface ClaimOnboardingWabaDto {
  wabaId: string;
  /** El número que el cliente eligió en la ventana de Meta: es el único que se da de alta. */
  phoneNumberId: string;
}

/** Link listo para `YCloudOnboarding.open`. Es una credencial temporal: no se loguea ni se comparte. */
export interface WhatsAppEmbeddedSignupLink {
  sessionId: string;
  onboardingUrl: string;
  /** ISO 8601. */
  expiresAt: string;
}

/**
 * Por qué falló un alta, solo cuando el cliente puede hacer algo al respecto. Cualquier otro motivo
 * (número de otra organización, reclamos en conflicto, ...) se queda en logs y bitácora: decírselo
 * al navegador confirmaría datos de otras organizaciones.
 */
export type WhatsAppOnboardingFailureReason = 'number-limit-reached';

/** Estado de un intento de alta, tal como lo consulta la UI mientras espera el webhook. */
export interface WhatsAppOnboardingSessionView {
  id: string;
  onboardingType: WhatsAppOnboardingType;
  status: WhatsAppOnboardingStatus;
  wabaId: string | null;
  linkedPhoneNumbers: string[];
  /** Solo con `status: 'FAILED'` y un motivo que el cliente pueda resolver; si no, `null`. */
  failureReason: WhatsAppOnboardingFailureReason | null;
  /**
   * El número ya existía en la organización ligado a otro workflow: se reconectó sin moverlo. La UI
   * lo dice para que el cliente lo mueva si quiere usarlo en este.
   */
  assignedWorkflow: { id: string; name: string } | null;
  completedAt: string | null;
}
