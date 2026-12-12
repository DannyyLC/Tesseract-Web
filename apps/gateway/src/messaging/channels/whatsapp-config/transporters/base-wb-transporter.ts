import { Logger } from 'winston';
import { IWBTransporter, WBFile, WBSender, WBTemplate, WBTemplateVariables } from './wb-transporter.interface';
import {
  InteractiveMessage,
  LIST_BUTTON_LABEL,
} from '@/messaging/interactive-options/interactive-options';

/** Pausa entre archivos para no pegarle a los límites de tasa del proveedor. */
const FILE_SEND_DELAY_MS = 500;

export abstract class BaseWBTransporter implements IWBTransporter {
  constructor(protected readonly logger: Logger) {}

  abstract sendTxtMessage(sender: WBSender, to: string, text: string): Promise<void>;
  abstract sendInteractive(sender: WBSender, to: string, message: InteractiveMessage): Promise<void>;
  abstract sendTemplate(sender: WBSender, to: string, template: WBTemplate): Promise<void>;
  protected abstract sendFile(sender: WBSender, to: string, file: WBFile): Promise<void>;
  protected abstract markMessageAsRead(sender: WBSender, messageId: string): Promise<void>;

  async sendFiles(sender: WBSender, to: string, files: WBFile[]): Promise<void> {
    // Secuencial a propósito: evita saturar la API del proveedor.
    for (const file of files) {
      try {
        this.logger.info(`Enviando ${file.type}: ${file.name}...`);
        await this.sendFile(sender, to, file);
        this.logger.info(`Enviado con éxito: ${file.name}`);
        await new Promise((resolve) => setTimeout(resolve, FILE_SEND_DELAY_MS));
      } catch (error: any) {
        // El detalle real del rechazo viene en la respuesta del proveedor, no en el message.
        const detail = error?.response?.data ? JSON.stringify(error.response.data) : error?.message;
        this.logger.error(`Error enviando archivo ${file.name}: ${detail}`);
        // Decisión arquitectónica: continuar con el siguiente archivo aunque falle uno
      }
    }
  }

  async markMessagesAsRead(sender: WBSender, messageIds: string[]): Promise<void> {
    const results = await Promise.allSettled(
      messageIds.map((messageId) => this.markMessageAsRead(sender, messageId)),
    );

    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        const error = result.reason as any;
        const detail = error?.response?.data ? JSON.stringify(error.response.data) : error?.message;
        this.logger.warn(`No se pudo marcar como leído el mensaje ${messageIds[index]}: ${detail}`);
      }
    });
  }

  /** YCloud replica el formato de componentes de la Cloud API de Meta, así que es común. */
  /**
   * @param bodyParameterNames Solo plantillas `NAMED`: el nombre de cada valor de `variables.body`,
   *   que viaja como `parameter_name`.
   */
  protected buildTemplateComponents(
    variables: WBTemplateVariables,
    bodyParameterNames?: string[],
  ): object[] {
    const components: object[] = [];

    if (variables.headerImage) {
      components.push({
        type: 'header',
        parameters: [{ type: 'image', image: { link: variables.headerImage.link } }],
      });
    } else if (variables.header?.length) {
      components.push({
        type: 'header',
        parameters: variables.header.map((text) => ({ type: 'text', text })),
      });
    }

    if (variables.body?.length) {
      components.push({
        type: 'body',
        parameters: variables.body.map((text, index) => ({
          type: 'text',
          ...(bodyParameterNames?.[index] && { parameter_name: bodyParameterNames[index] }),
          text,
        })),
      });
    }

    variables.buttons?.forEach((payload, index) => {
      components.push({
        type: 'button',
        sub_type: 'quick_reply',
        index,
        parameters: [{ type: 'payload', payload }],
      });
    });

    return components;
  }

  /**
   * El objeto `interactive` de la Cloud API. YCloud lo reenvía tal cual en `sendDirectly`, así
   * que es común. Los límites (3 botones, 10 filas, largos) ya los aplicó `planInteractive`.
   */
  protected buildInteractive(message: InteractiveMessage): object {
    if (message.kind === 'buttons') {
      return {
        type: 'button',
        body: { text: message.body },
        action: {
          buttons: message.options.map((option) => ({
            type: 'reply',
            reply: { id: option.id, title: option.title },
          })),
        },
      };
    }

    return {
      type: 'list',
      body: { text: message.body },
      action: {
        button: LIST_BUTTON_LABEL,
        sections: [
          {
            rows: message.options.map((option) => ({
              id: option.id,
              title: option.title,
              ...(option.description && { description: option.description }),
            })),
          },
        ],
      },
    };
  }

  /** WhatsApp exige `filename` para documentos; ambos proveedores usan `link` (no `url`). */
  protected buildMedia(file: WBFile): { link: string; filename?: string } {
    return file.type === 'document' ? { link: file.link, filename: file.name } : { link: file.link };
  }
}
