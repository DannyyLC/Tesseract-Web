import { approximateAudioSeconds, maxAudioBytes } from '@/automation/media-processing/media-policy';
import { mediaPlaceholder } from '@/automation/media-processing/media-placeholders';
import { MediaProcessingService } from '@/automation/media-processing/media-processing.service';
import * as crypto from 'crypto';
import { Logger } from 'winston';
import {
  EBMessageType,
  IWBPayloadConsumer,
  WBEventTypes,
  WBInboundFields,
  WBInterpretedMessage,
  WBMediaSource,
} from './wb-payload-consumer.interface';

/**
 * Marcadores para el historial, en el mismo estilo que `MEDIA_PLACEHOLDERS`: contexto para el
 * LLM y para quien lee el panel, fijos en español.
 */
export const INBOUND_MARKERS = {
  /** `request_welcome`: abrió el chat (desde un anuncio o un enlace) sin escribir nada. */
  welcome: '[El cliente abrió el chat sin escribir nada]',
  /** `referral`: el mensaje llegó desde un anuncio o una publicación de Meta. */
  referral: (headline?: string) =>
    headline ? `[Llegó desde el anuncio: "${headline}"]` : '[Llegó desde un anuncio]',
} as const;
import { WhatsAppConfig } from '@prisma/client';
import { maskPhone } from '@/platform/common/utils/mask-phone';
import { WorkflowsService } from '@/automation/workflows/workflows.service';
import { WhatsappConfigService } from '../whatsapp-config.service';

export abstract class BaseWBPayloadConsumer<TPayload> implements IWBPayloadConsumer {

  protected associatedAccount: WhatsAppConfig;
  constructor(
    protected readonly payload: TPayload,
    protected readonly logger: Logger,
    protected readonly mediaProcessingService: MediaProcessingService,
    protected readonly workflowsService: WorkflowsService,
    protected readonly whatsappConfigService: WhatsappConfigService,
  ) {}

  async initAsyncProcesses() {
    const targetNumber = this.getWBEventType() == WBEventTypes.MsgEchoes ? this.getFromNumber() : this.getToNumber();
    const account = await this.whatsappConfigService.getWhatsappConfigByPhoneNumber(targetNumber);

    if (account) this.associatedAccount = account;
  }

  abstract verifySignature(rawBody: string, headers: object): Promise<boolean>;
  abstract getFromNumber(): string;
  abstract getToNumber(): string;
  abstract getSendTime(): string;
  abstract getWhatsappMessageId(): string;
  abstract getWBEventType(): WBEventTypes;
  abstract getMessageType(): EBMessageType;

  /** `type` del mensaje tal como lo manda el proveedor (`text`, `sticker`, ...), sin agrupar. */
  protected abstract rawMessageType(): string | undefined;
  protected abstract textBody(): string | undefined;
  protected abstract imageCaption(): string | undefined;
  /** Botones, plantilla, anuncio y contexto: misma forma en ambos proveedores. */
  protected abstract inboundFields(): WBInboundFields | undefined;
  /** Dónde bajar el audio; puede consultar al proveedor. `undefined` si el mensaje no lo trae. */
  abstract audioSource(): Promise<WBMediaSource | undefined>;
  /** Dónde bajar la imagen; puede consultar al proveedor. `undefined` si el mensaje no lo trae. */
  abstract imageSource(): Promise<WBMediaSource | undefined>;

  /**
   * Interpretación de un mensaje. La lógica de política (qué tipos se procesan, qué aviso
   * se da) es la misma para todos los proveedores y vive aquí; cada uno solo aporta dónde
   * están el texto, el pie de imagen y el audio dentro de su payload.
   */
  async getInterpretedMessage(): Promise<WBInterpretedMessage> {
    // Acuses y otros eventos sin mensaje: no hay nada que interpretar ni que avisar.
    if (this.getWBEventType() === WBEventTypes.NotAllowed) return {};

    const interpreted = await this.interpretByType();

    // Un mensaje que llega desde un anuncio de Meta trae `referral` sea del tipo que sea
    // (casi siempre texto: el mensaje predefinido de la campaña). El título del anuncio va
    // como contexto para el agente y para quien lea el panel, antes de cualquier otro marcador.
    const referral = this.inboundFields()?.referral;
    if (referral) {
      const marker = INBOUND_MARKERS.referral(referral.headline?.trim() || undefined);
      interpreted.placeholder = [marker, interpreted.placeholder].filter(Boolean).join(' ');
    }

    return interpreted;
  }

  private async interpretByType(): Promise<WBInterpretedMessage> {
    const organizationId = this.associatedAccount.organizationId;
    const logContext = { 
      organizationId: organizationId, 
      phoneNumber: this.associatedAccount.phoneNumber, 
      userNumber: maskPhone(this.getToNumber()) 
    };
    const defaultWorkflowId = this.associatedAccount.defaultWorkflowId;
    const { mediaPolicy: policy } = await this.workflowsService.getChannelPolicy(organizationId, defaultWorkflowId || '');

    const messageId = this.getWhatsappMessageId();

    switch (this.rawMessageType()) {
      case 'text':
        return { text: this.textBody() };

      case 'interactive':
        return this.interpretInteractive();

      case 'button': {
        // Botón de respuesta rápida de una plantilla: `text` es lo que ve el cliente en su
        // burbuja; `payload` lo definió quien creó la plantilla y puede ser un código.
        const button = this.inboundFields()?.button;
        const title = button?.text?.trim() || button?.payload?.trim();
        if (!title) return this.unsupported();
        return {
          text: title,
          selection: {
            source: 'template_button',
            id: button?.payload,
            title,
            contextMessageId: this.contextMessageId(),
          },
        };
      }

      case 'request_welcome':
        // Sin esto el agente no se enteraba y el cliente que llegó del anuncio no recibía nada.
        return { text: INBOUND_MARKERS.welcome };

      case 'image':
        // Con la imagen encendida solo se aprovecha el pie: la imagen en sí todavía no se
        // procesa, así que el marcador va en los dos casos.
        if (!policy.image.enabled) {
          return { notice: policy.messages.imageDisabled, placeholder: mediaPlaceholder('image') };
        }
        return { text: this.imageCaption(), placeholder: mediaPlaceholder('image') };

      case 'video':
        this.logger.warn('Mensaje de video recibido, no soportado', { ...logContext, messageId });
        return { notice: policy.messages.videoDisabled, placeholder: mediaPlaceholder('video') };

      case 'audio':
        return this.interpretAudio(messageId);

      default:
        // Stickers, documentos, ubicaciones, contactos. Antes solo se registraba y el
        // usuario no recibía nada.
        return this.unsupported();
    }
  }

  /** Toque en uno de nuestros botones (`button_reply`) o en una fila de lista (`list_reply`). */
  private async interpretInteractive(): Promise<WBInterpretedMessage> {
    const interactive = this.inboundFields()?.interactive;
    const reply = interactive?.button_reply ?? interactive?.list_reply;
    const title = reply?.title?.trim();
    // Otros interactivos (formularios de Flows, `nfm_reply`) no traen un título que leer.
    if (!title) return this.unsupported();

    return {
      text: title,
      selection: {
        source: interactive?.list_reply ? 'list_reply' : 'button_reply',
        id: reply?.id,
        title,
        contextMessageId: this.contextMessageId(),
      },
    };
  }

  private contextMessageId(): string | undefined {
    const context = this.inboundFields()?.context;
    return context?.id || context?.message_id || undefined;
  }

  /**
   * Lo que no se sabe leer: aviso al cliente y marcador en el historial. El log lleva las
   * llaves del mensaje (nunca los valores, que son datos del cliente) para poder ver qué
   * mandó el proveedor la próxima vez que algo nuevo llegue, como pasó con las campañas.
   */
  private async unsupported(): Promise<WBInterpretedMessage> {
    const organizationId = this.associatedAccount.organizationId;
    const { mediaPolicy: policy } = await this.workflowsService.getChannelPolicy(
      organizationId,
      this.associatedAccount.defaultWorkflowId || '',
    );
    const fields = this.inboundFields() as Record<string, unknown> | undefined;
    this.logger.warn('Tipo de mensaje de WhatsApp no manejado', {
      organizationId,
      phoneNumber: this.associatedAccount.phoneNumber,
      userNumber: maskPhone(this.getFromNumber()),
      messageId: this.getWhatsappMessageId(),
      type: this.rawMessageType(),
      messageKeys: fields ? Object.keys(fields).sort() : [],
      interactiveType: (fields?.interactive as { type?: string } | undefined)?.type,
    });
    return {
      notice: policy.messages.unsupportedFormat,
      placeholder: mediaPlaceholder(this.rawMessageType()),
    };
  }

  private async interpretAudio(
    messageId: string,
  ): Promise<WBInterpretedMessage> {
    const organizationId = this.associatedAccount.organizationId;
    const logContext = { 
      organizationId: organizationId, 
      phoneNumber: this.associatedAccount.phoneNumber, 
      userNumber: maskPhone(this.getToNumber()) 
    };
    const defaultWorkflowId = this.associatedAccount.defaultWorkflowId;
    const { mediaPolicy: policy } = await this.workflowsService.getChannelPolicy(organizationId, defaultWorkflowId || '');

    const placeholder = mediaPlaceholder('audio');

    if (!policy.audio.enabled) return { notice: policy.messages.audioDisabled, placeholder };

    let attachment;
    try {
      const source = await this.audioSource();
      if (!source) throw new Error('El mensaje de audio no trae multimedia');

      const { attachments } = await this.mediaProcessingService.processIncomingAttachments(organizationId, [
        {
          type: 'AUDIO',
          sourceUrl: source.url,
          sourceHeaders: source.headers,
          mimeType: source.mimeType,
          sha256: source.sha256,
          maxBytes: maxAudioBytes(policy),
        },
      ]);
      attachment = attachments?.[0];
    } catch (error) {
      // Resolver o bajar la multimedia falló antes de llegar a la transcripción; se trata
      // igual que una transcripción fallida.
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.error('No se pudo obtener el audio', { ...logContext, messageId, error: detail });
      return { notice: policy.messages.audioFailed, mediaError: detail, placeholder };
    }

    if (attachment?.tooLarge) {
      this.logger.warn('Audio rechazado por exceder el límite', {
        ...logContext,
        messageId,
        sizeBytes: attachment.sizeBytes,
        // Aproximado: el webhook no trae la duración, se deriva del tamaño. Sirve
        // para entender de un vistazo si el límite está bien calibrado.
        approxSeconds: attachment.sizeBytes
          ? approximateAudioSeconds(attachment.sizeBytes)
          : undefined,
        maxSeconds: policy.audio.maxSeconds,
      });
      return { notice: policy.messages.audioTooLong, placeholder };
    }

    if (!attachment?.processedText) {
      // Avisar aunque la ventana traiga texto además del audio: si no, se contestaría al
      // texto y la nota de voz moriría en silencio.
      const detail = attachment?.processingError ?? 'STT sin texto';
      this.logger.error('Falló la transcripción de un audio', {
        ...logContext,
        messageId,
        error: attachment?.processingError,
      });
      return { notice: policy.messages.audioFailed, mediaError: detail, placeholder };
    }

    return { text: attachment.processedText, attachment };
  }

  /** Node baja a minúsculas los nombres de header, pero el llamador puede pasarlos como quiera. */
  protected headerValue(headers: object, name: string): string {
    const wanted = name.toLowerCase();
    for (const [key, value] of Object.entries(headers ?? {})) {
      if (key.toLowerCase() !== wanted) continue;
      return (Array.isArray(value) ? value[0] : value)?.toString() ?? '';
    }
    return '';
  }

  /** Comparación en tiempo constante; `timingSafeEqual` exige buffers de igual longitud. */
  protected safeEqual(received: string, expected: string): boolean {
    const receivedBuffer = Buffer.from(received, 'utf8');
    const expectedBuffer = Buffer.from(expected, 'utf8');
    if (receivedBuffer.length !== expectedBuffer.length) return false;
    return crypto.timingSafeEqual(receivedBuffer, expectedBuffer);
  }
}
