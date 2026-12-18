import { InteractiveMessage } from '@/messaging/interactive-options/interactive-options';
import { WhatsAppConfig } from '@tesseract/database';

/** Valores válidos de `WhatsAppConfig.provider`: cada uno tiene su transporter. */
export type WhatsAppProvider = 'ycloud' | 'meta';

/**
 * Lista en tiempo de ejecución de `WhatsAppProvider`. El tipo de arriba solo existe en
 * tiempo de compilación; esto es lo que deja validar un `WhatsAppConfig.provider` leído
 * de la base ANTES de pedirle un transporter/consumer al resolver correspondiente, para
 * distinguir un dato corrupto (no reintentable) de una falla transitoria.
 */
export const WHATSAPP_PROVIDERS: readonly WhatsAppProvider[] = ['ycloud', 'meta'];

export function isSupportedWhatsAppProvider(value: string): value is WhatsAppProvider {
  return (WHATSAPP_PROVIDERS as readonly string[]).includes(value);
}

/**
 * Lo que un transporter necesita del número remitente. `phoneNumber` es el que manda el
 * llamador (no el guardado): YCloud lo usa tal cual como `from`. Meta no envía por número
 * sino por `phoneNumberId`, que vive en `sessionData`.
 */
export interface WBSender {
  configId: WhatsAppConfig['id'];
  phoneNumber: string;
  sessionData: WhatsAppConfig['sessionData'];
}

/**
 * Variables de una plantilla aprobada, por componente. Cada posición del arreglo es un
 * placeholder `{{1}}`, `{{2}}`, ... de la plantilla.
 */
export interface WBTemplateVariables {
  body?: string[];
  header?: string[];
  buttons?: string[];
  /**
   * Plantillas con header `IMAGE`: la imagen, como enlace que Meta pueda descargar al entregar el
   * mensaje. Va en lugar de `header` (un header de imagen no lleva texto).
   */
  headerImage?: { link: string };
}

export interface WBTemplate {
  name: string;
  language: string;
  variables: WBTemplateVariables;
  /**
   * Solo plantillas `NAMED` (`{{nombre}}`): el nombre de cada variable del cuerpo, en el mismo
   * orden que `variables.body`. Meta exige `parameter_name` en cada parámetro de esas plantillas.
   */
  bodyParameterNames?: string[];
}

export interface WBFile {
  type: 'image' | 'video' | 'audio' | 'document';
  name: string;
  link: string;
}

/** Envío saliente de WhatsApp, independiente del proveedor. */
export interface IWBTransporter {
  sendTxtMessage(sender: WBSender, to: string, text: string): Promise<void>;
  /** Botones de respuesta o lista. Solo dentro de la ventana de 24 h, como el texto libre. */
  sendInteractive(sender: WBSender, to: string, message: InteractiveMessage): Promise<void>;
  sendTemplate(sender: WBSender, to: string, template: WBTemplate): Promise<void>;
  /** Envía los archivos en orden; uno que falle se registra y no detiene a los demás. */
  sendFiles(sender: WBSender, to: string, files: WBFile[]): Promise<void>;
  /**
   * Marca los mensajes entrantes como leídos y dispara el indicador de "escribiendo...".
   * Uno que falle se registra y no detiene a los demás.
   */
  markMessagesAsRead(sender: WBSender, messageIds: string[]): Promise<void>;
}

/**
 * Lado estático del contrato: TypeScript no deja declarar miembros `static` en una
 * interfaz, así que cada clase se valida contra este tipo en el registro del resolver.
 */
export interface WBTransporterClass {
  readonly api_base_url: string;
  new (...args: never[]): IWBTransporter;
}
