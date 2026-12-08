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
  /** WABA del número. Solo lo tienen los números dados de alta por Embedded Signup. */
  wabaId: string | null;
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
  whatsAppConfigId: string;
  createdAt: Date;
  updatedAt: Date;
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
