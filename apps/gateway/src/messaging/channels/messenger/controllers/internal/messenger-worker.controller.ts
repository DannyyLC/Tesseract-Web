import {
  Body,
  Controller,
  ForbiddenException,
  HttpStatus,
  Inject,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { DatasetImagesService } from '@/automation/datasets/core/dataset-images.service';
import { sendCatalogImages } from '../../../shared/send-catalog-images';
import { SkipThrottle } from '@nestjs/throttler';
import {
  ChatRole,
  Conversation,
  ConversationChannel,
  MessengerConfig,
  MessengerConnectionStatus,
  TriggerType,
} from '@tesseract/database';
import { Response } from 'express';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import {
  MediaPolicy,
  approximateAudioSeconds,
  maxAudioBytes,
} from '@/automation/media-processing/media-policy';
import {
  MediaProcessingService,
  ProcessedAttachment,
} from '@/automation/media-processing/media-processing.service';
import { mediaPlaceholder } from '@/automation/media-processing/media-placeholders';
import { WorkflowsService } from '@/automation/workflows/workflows.service';
import { ConversationsService } from '@/messaging/conversations/conversations.service';
import { CloudTasksOidcGuard } from '@/platform/tasks/cloud-tasks-oidc.guard';
import { CloudTasksService } from '@/platform/tasks/cloud-tasks.service';
import { JsonObject } from '@prisma/client/runtime/client';
import {
  TURN_MAX_WAIT_SECONDS,
  TURN_POLL_SECONDS,
} from '../../../shared/channel-message-queue.service';
import { MessengerInboundEvent } from '../../dto';
import { MessengerConfigService } from '../../messenger-config.service';
import {
  BufferedMessage,
  MESSENGER_MAX_WINDOW_SECONDS,
  MESSENGER_WINDOW_SECONDS,
  MessengerMessageQueueService,
} from '../../messenger-message-queue.service';
import { MESSENGER_TASK_PREFIX, MESSENGER_WORKER_PATH } from '../../messenger-worker.constants';
import { readExecutionResult } from '@/automation/executions/execution-result';
import { AgentLlmFailedException, WorkflowInactiveException } from '@/platform/common/exceptions';

interface ProcessWindowBody {
  organizationId: string;
  /** Página de Facebook que recibió los mensajes. */
  pageId: string;
  /** PSID de quien escribe. */
  senderId: string;
  windowId: string;
  /** Epoch ms del primer mensaje de la ventana; sirve para aplicar el tope total. */
  windowStartedAt?: number;
  /**
   * Cuántas veces se ha reagendado esta ventana, porque la persona seguía escribiendo o
   * porque había otro turno en curso. Hace único el nombre de cada tarea reagendada.
   */
  extension?: number;
  /** Epoch ms de la primera vez que esta ventana encontró la conversación ocupada. */
  busySince?: number;
}

/** Lo que el worker le contesta a Cloud Tasks; el status decide si reintenta. */
interface WindowOutcome {
  status: HttpStatus;
  body: Record<string, unknown>;
}

/**
 * Procesamiento diferido de los mensajes de Messenger.
 *
 * Gemelo de `WhatsappWorkerController`: Cloud Tasks invoca este endpoint unos segundos
 * después de que llega el webhook, ya con toda la ráfaga del usuario acumulada. Corre
 * como una request normal de Cloud Run, así que tiene CPU asignada de principio a fin.
 *
 * Contrato de códigos de respuesta, que es lo que decide si Cloud Tasks reintenta:
 *
 * - **5xx** → fallo transitorio (base de datos, servicio de agents, STT). Reintentar.
 * - **2xx** → terminado, o fallo permanente que reintentar no arregla. No reintentar.
 */
@SkipThrottle()
@UseGuards(CloudTasksOidcGuard)
@Controller('messenger/internal')
export class MessengerWorkerController {
  constructor(
    private readonly messengerConfigService: MessengerConfigService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
    private readonly workflowsService: WorkflowsService,
    private readonly messengerMessageQueueService: MessengerMessageQueueService,
    private readonly mediaProcessingService: MediaProcessingService,
    private readonly conversationsService: ConversationsService,
    private readonly cloudTasks: CloudTasksService,
      private readonly datasetImagesService: DatasetImagesService,
  ) {}

  @Post('process-window')
  async processWindow(@Body() body: ProcessWindowBody, @Res() res: Response) {
    const { organizationId, pageId, senderId, windowId } = body;
    const logContext = { organizationId, pageId, senderId, windowId };

    // Ventana deslizante: si el último mensaje es más reciente que el silencio
    // requerido, la persona sigue escribiendo. Se reagenda sin tocar el buffer para
    // responder una sola vez a toda la ráfaga, en lugar de partirla en respuestas
    // sueltas cada vez que se cruza una frontera de tiempo.
    const deferred = await this.deferIfStillTyping(body, logContext);
    if (deferred) {
      return res.status(HttpStatus.OK).send(deferred);
    }

    // Un solo turno a la vez por conversación; ver el worker de WhatsApp para el porqué.
    const turn = await this.messengerMessageQueueService.acquireTurn(
      organizationId,
      pageId,
      senderId,
    );
    if (!turn.acquired) {
      const waiting = await this.deferWhileBusy(body, logContext);
      if (waiting) {
        return res.status(HttpStatus.OK).send(waiting);
      }
    }

    // La marca se suelta ANTES de contestarle a Cloud Tasks: en Cloud Run la CPU se
    // estrangula en cuanto sale la respuesta, y un borrado posterior podría quedarse
    // congelado y dejar la conversación ocupada hasta que la marca caduque.
    let outcome: WindowOutcome;
    try {
      outcome = await this.processTurn(body, logContext);
    } finally {
      await this.messengerMessageQueueService.releaseTurn(
        organizationId,
        pageId,
        senderId,
        turn.token,
      );
    }

    return res.status(outcome.status).send(outcome.body);
  }

  /**
   * Procesa la ventana con el turno ya tomado: la drena, ejecuta el workflow y responde
   * al cliente. Devuelve lo que hay que contestarle a Cloud Tasks en vez de contestarlo,
   * para que `processWindow` suelte el turno antes.
   */
  private async processTurn(
    body: ProcessWindowBody,
    logContext: Record<string, unknown>,
  ): Promise<WindowOutcome> {
    const { organizationId, pageId, senderId, windowId } = body;

    const drained = await this.messengerMessageQueueService.drainWindow(
      organizationId,
      pageId,
      senderId,
      windowId,
    );

    if (drained.messages.length === 0) {
      // Puede pasar sin que nada esté mal: un reintento posterior al éxito, o una
      // ventana que expiró. No hay nada que hacer y no hay que reintentar.
      this.logger.warn('Ventana de Messenger vacía, no hay nada que procesar', logContext);
      return { status: HttpStatus.OK, body: { processed: false, reason: 'empty-window' } };
    }

    try {
      const account = await this.messengerConfigService.getMessengerConfigByPageId(pageId);

      if (!account?.isActive) {
        this.logger.warn(
          'Config de Messenger ausente o inactiva al procesar la ventana',
          logContext,
        );
        await this.commit(drained.processingKey);
        return { status: HttpStatus.OK, body: { processed: false, reason: 'inactive-config' } };
      }

      if (!account.defaultWorkflowId) {
        this.logger.error('Falta defaultWorkflowId; no se puede responder', logContext);
        await this.commit(drained.processingKey);
        return { status: HttpStatus.OK, body: { processed: false, reason: 'missing-config' } };
      }

      // El webhook ya descarta lo que llega con el workflow apagado; esto cubre la ventana que
      // se agendó con el flujo activo y lo apagaron antes de que corriera. Desactivado no
      // responde ni guarda nada, así que se descarta aquí, antes de los efectos visibles
      // (visto, escribiendo) y de transcribir. Sin esta guardia, `execute()` lanzaba, el
      // worker devolvía 500 y Cloud Tasks reintentaba hasta que caducara el buffer.
      const routing = await this.workflowsService.getRoutingState(
        organizationId,
        account.defaultWorkflowId,
      );
      if (!routing?.isActive) {
        this.logger.warn('Workflow apagado o inexistente; la ventana se descarta', logContext);
        await this.commit(drained.processingKey);
        return {
          status: HttpStatus.OK,
          body: { processed: false, reason: routing ? 'inactive-workflow' : 'missing-workflow' },
        };
      }

      // Si un humano ya tomó la conversación, el bot no emite nada en todo el turno: ni
      // respuesta, ni avisos de media, ni visto/escribiendo. Ver el worker de WhatsApp.
      // `execute()` vuelve a comprobarlo y sigue siendo la guardia autoritativa.
      const conversation = await this.conversationsService.findActiveMessengerConversation(
        account.id,
        senderId,
      );
      const isIntervened = conversation?.isHumanInTheLoop === true;

      const { mediaPolicy: policy, presenceIndicators } =
        await this.workflowsService.getChannelPolicy(organizationId, account.defaultWorkflowId);

      // El workflow puede apagar visto/escribiendo (`presenceIndicators`); ver el worker de
      // WhatsApp para el porqué.
      if (!isIntervened && presenceIndicators) {
        // Marcar como leído cuanto antes: es la señal de vida que ve el usuario.
        await this.messengerConfigService.markSeenAndSendTypingIndicator(account, senderId);
      }

      if (account.connectionStatus !== MessengerConnectionStatus.CONNECTED) {
        await this.messengerConfigService.updateConnectionStatus(
          account.id,
          MessengerConnectionStatus.CONNECTED,
        );
      }

      const interpreted = await this.interpretMessages(
        organizationId,
        drained.messages,
        policy,
        logContext,
      );

      // Los avisos van primero y el texto se sigue procesando: si alguien manda una
      // imagen junto con su pregunta, se le dice que la imagen no se puede leer pero su
      // pregunta igual se contesta. Con la conversación intervenida no sale ninguno: son
      // texto del bot y el bot está apagado.
      if (!isIntervened) {
        for (const notice of interpreted.notices) {
          await this.messengerConfigService.sendTextMessage(account, senderId, notice);
        }
      }

      if (!interpreted.aggregatedText.trim()) {
        // Lo que de verdad le llegó al cliente, para dejarlo en el historial tal cual.
        const sentNotices = isIntervened ? [] : [...interpreted.notices];
        if (interpreted.notices.length === 0) {
          // Red de seguridad: ningún camino conocido llega aquí sin haber avisado, pero
          // si aparece uno nuevo, el usuario recibe algo en vez de silencio. Salvo con la
          // conversación intervenida, donde el silencio es justamente lo correcto.
          if (!isIntervened) {
            await this.messengerConfigService.sendTextMessage(
              account,
              senderId,
              policy.messages.unsupportedFormat,
            );
            sentNotices.push(policy.messages.unsupportedFormat);
          }
          this.logger.error('No se pudo extraer texto de la ventana', {
            ...logContext,
            mediaErrors: interpreted.mediaErrors,
            isIntervened,
          });
        }
        await this.recordWindowWithoutText(
          account,
          pageId,
          senderId,
          conversation,
          interpreted.transcript,
          sentNotices,
          logContext,
        );
        await this.commit(drained.processingKey);
        return { status: HttpStatus.OK, body: { processed: false, reason: 'no-text' } };
      }

      // Mismo criterio que en el worker de WhatsApp: la longitud sirve para seguir el
      // pipeline, el contenido del mensaje del cliente no se escribe en los logs.
      this.logger.info('Ventana de Messenger agregada', {
        ...logContext,
        messageCount: drained.messages.length,
        textLength: interpreted.aggregatedText.length,
      });

      const execution = await this.workflowsService.execute(
        organizationId,
        account.defaultWorkflowId,
        // El transcript y no solo el texto: con los marcadores, el LLM sabe que el cliente
        // mandó también un adjunto que no pudo ver.
        { message: interpreted.transcript },
        {
          channel: ConversationChannel.MESSENGER,
          // Contexto del canal para resolver la conversación. El equivalente de
          // `whatsappData`, que viaja como parámetro propio por razones históricas.
          messengerData: interpreted.primaryEvent,
          // Ya procesados aquí: `execute()` no debe volver a transcribirlos.
          preProcessedAttachments: interpreted.attachments,
        },
        undefined,
        undefined,
        undefined,
        TriggerType.WEBHOOK,
      );

      const result = readExecutionResult(execution.result);
      const messages = result?.messages ?? [];
      const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
      const assistantContent = lastMessage?.role === 'assistant' ? lastMessage.content : null;

      if (!assistantContent) {
        // Sin texto del asistente no se manda nada. Antes salía un fallback en inglés que el
        // cliente recibía cada vez que escribía con la conversación intervenida, porque la
        // rama HITL de `execute()` devuelve la ejecución sin mensajes.
        const skipped = result?.skipped;
        const detail = {
          ...logContext,
          executionId: execution.id,
          conversationId: result?.conversationId,
        };

        if (skipped === 'hitl') {
          this.logger.info('Conversación intervenida por un humano: el bot no responde', detail);
        } else {
          this.logger.error('Ejecución sin mensaje del asistente; no se envía nada', detail);
        }

        await this.commit(drained.processingKey);
        return {
          status: HttpStatus.OK,
          body: { processed: false, reason: skipped === 'hitl' ? 'hitl' : 'no-assistant-message' },
        };
      }

      // Responder ANTES de consultar la conversación: `findOne` lanza si el id viene
      // vacío o la conversación está borrada, y hacerlo primero tiraba al piso una
      // respuesta ya generada y ya cobrada al tenant.
      await this.messengerConfigService.sendTextMessage(account, senderId, assistantContent);

      // A partir de aquí el usuario ya tiene su respuesta: la ventana se cierra pase
      // lo que pase, para que un reintento no vuelva a ejecutar el workflow.
      await this.commit(drained.processingKey);

      // Las imágenes de catálogo que pidió el agente, después del texto y ya confirmada la
      // ventana: un reintento nunca vuelve a mandar ni el texto ni las imágenes.
      await sendCatalogImages(
        organizationId,
        result?.images,
        this.datasetImagesService,
        (files) => this.messengerConfigService.sendImageLinks(account, senderId, files),
        this.logger,
        logContext,
      );

      try {
        const conversation = await this.conversationsService.findOne(
          organizationId,
          result?.conversationId,
        );

        await this.messengerConfigService.handleActionsDerivatedFromMetadata(
          conversation.id,
          organizationId,
          conversation?.metadata as JsonObject,
          account,
          senderId,
          account.defaultWorkflowId,
        );
      } catch (metadataError) {
        this.logger.error('Fallaron las acciones derivadas de metadata', {
          ...logContext,
          conversationId: result?.conversationId,
          error: metadataError instanceof Error ? metadataError.message : String(metadataError),
          stack: metadataError instanceof Error ? metadataError.stack : undefined,
        });
      }

      return { status: HttpStatus.OK, body: { processed: true } };
    } catch (error) {
      if (error instanceof WorkflowInactiveException) {
        // Lo apagaron entre la guardia de arriba y `execute()`: mismo criterio que la guardia,
        // se descarta sin reintento.
        await this.commit(drained.processingKey);
        this.logger.warn('Workflow apagado al ejecutar; la ventana se descarta', logContext);
        return { status: HttpStatus.OK, body: { processed: false, reason: 'inactive-workflow' } };
      }

      if (error instanceof ForbiddenException) {
        // Bloqueo de negocio (sin crédito o sin suscripción activa): reintentar no lo va a
        // arreglar, así que la ventana SÍ se confirma para que Cloud Tasks no insista para
        // siempre en algo que nunca va a pasar la guardia. Mismo criterio que el worker de
        // WhatsApp y que `WorkflowsTestWorkerController`.
        await this.commit(drained.processingKey);
        this.logger.warn('Ejecución bloqueada, ventana confirmada sin reintento', {
          ...logContext,
          reason: error.message,
        });
        return { status: HttpStatus.OK, body: { processed: false, reason: 'blocked' } };
      }

      if (error instanceof AgentLlmFailedException) {
        // El modelo no respondió (ni sus fallbacks). Reintentar repetiría las tools y avisos
        // que el turno ya ejecutó y casi siempre falla igual, así que la ventana se confirma
        // y al cliente no se le manda nada. La ejecución ya quedó FAILED y la conversación
        // marcada para seguimiento del equipo (WorkflowsService.execute).
        await this.commit(drained.processingKey);
        this.logger.error('El modelo no respondió, ventana confirmada sin reintento', {
          ...logContext,
          reason: error.message,
        });
        return { status: HttpStatus.OK, body: { processed: false, reason: 'llm-failed' } };
      }

      // La ventana NO se confirma: sigue en Redis para que el reintento la retome.
      this.logger.error('Error procesando la ventana de Messenger', {
        ...logContext,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });

      return { status: HttpStatus.INTERNAL_SERVER_ERROR, body: { processed: false } };
    }
  }

  /**
   * Decide si hay que esperar más antes de responder.
   *
   * Devuelve el cuerpo de respuesta si reagendó (y por tanto no hay que procesar
   * ahora), o `null` si toca procesar ya. Reagendar es barato: mira la cola del
   * buffer sin consumirla y crea otra tarea con el tiempo que falta.
   */
  private async deferIfStillTyping(
    body: ProcessWindowBody,
    logContext: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const { organizationId, pageId, senderId, windowId } = body;

    const lastBufferedAt = await this.messengerMessageQueueService.peekLastBufferedAt(
      organizationId,
      pageId,
      senderId,
    );

    if (lastBufferedAt === null) {
      return null; // Buffer vacío: que siga el flujo normal y lo reporte.
    }

    const now = Date.now();
    const windowStartedAt = body.windowStartedAt ?? lastBufferedAt;
    const silenceMs = now - lastBufferedAt;
    const totalWaitMs = now - windowStartedAt;

    const stillTyping = silenceMs < MESSENGER_WINDOW_SECONDS * 1000;
    const capReached = totalWaitMs >= MESSENGER_MAX_WINDOW_SECONDS * 1000;

    if (!stillTyping || capReached) {
      if (capReached && stillTyping) {
        // No se pierde nada: lo que llegue después arma la siguiente ventana.
        this.logger.info('Tope de ventana alcanzado, se responde con lo acumulado', {
          ...logContext,
          totalWaitMs,
        });
      }
      return null;
    }

    const extension = (body.extension ?? 0) + 1;
    const remainingMs = MESSENGER_WINDOW_SECONDS * 1000 - silenceMs;

    await this.cloudTasks.enqueue({
      path: MESSENGER_WORKER_PATH,
      // Al menos un segundo: agendar en el pasado inmediato dispara al instante y
      // desperdicia el reagendado.
      delaySeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
      taskId: [
        MESSENGER_TASK_PREFIX,
        CloudTasksService.sanitizeIdPart(organizationId),
        CloudTasksService.sanitizeIdPart(pageId),
        CloudTasksService.sanitizeIdPart(senderId),
        windowId,
        `x${extension}`,
      ].join('-'),
      payload: { organizationId, pageId, senderId, windowId, windowStartedAt, extension },
    });

    this.logger.debug('La persona sigue escribiendo, se extiende la ventana', {
      ...logContext,
      extension,
      silenceMs,
    });

    return { processed: false, reason: 'still-typing', extension };
  }

  /**
   * Reagenda la ventana porque la conversación tiene un turno en curso. Gemelo del de
   * WhatsApp: se vuelve a mirar cada `TURN_POLL_SECONDS` y, pasado el tope, se procesa
   * sin turno para que el buffer no caduque con los mensajes adentro.
   */
  private async deferWhileBusy(
    body: ProcessWindowBody,
    logContext: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const { organizationId, pageId, senderId, windowId } = body;

    const now = Date.now();
    const busySince = body.busySince ?? now;

    if (now - busySince >= TURN_MAX_WAIT_SECONDS * 1000) {
      this.logger.error(
        'La conversación sigue ocupada tras el tope de espera; se procesa sin turno',
        {
          ...logContext,
          waitedMs: now - busySince,
        },
      );
      return null;
    }

    const extension = (body.extension ?? 0) + 1;

    await this.cloudTasks.enqueue({
      path: MESSENGER_WORKER_PATH,
      delaySeconds: TURN_POLL_SECONDS,
      taskId: [
        MESSENGER_TASK_PREFIX,
        CloudTasksService.sanitizeIdPart(organizationId),
        CloudTasksService.sanitizeIdPart(pageId),
        CloudTasksService.sanitizeIdPart(senderId),
        windowId,
        `x${extension}`,
      ].join('-'),
      payload: {
        organizationId,
        pageId,
        senderId,
        windowId,
        // El tope de la ventana deslizante cuenta desde que se libera la conversación.
        windowStartedAt: now,
        extension,
        busySince,
      },
    });

    this.logger.info('Hay un turno en curso en la conversación, la ventana espera', {
      ...logContext,
      extension,
      waitedMs: now - busySince,
    });

    return { processed: false, reason: 'busy', extension };
  }

  /**
   * Deja en el historial una ventana que no llega a `execute()` porque no trae texto: el
   * marcador de lo que mandó el cliente y los avisos que se le enviaron. Gemelo del método
   * del worker de WhatsApp; ver allá el porqué. No ejecuta ni cobra, y es best-effort.
   */
  private async recordWindowWithoutText(
    account: MessengerConfig,
    pageId: string,
    senderId: string,
    knownConversation: Conversation | null,
    transcript: string,
    sentNotices: string[],
    logContext: Record<string, unknown>,
  ): Promise<void> {
    if (!transcript || !account.defaultWorkflowId) return;

    try {
      const conversation =
        knownConversation ??
        (await this.conversationsService.findOrCreateConversationFromMessengerMessage(
          account.defaultWorkflowId,
          pageId,
          senderId,
        ));

      await this.conversationsService.addMessage(conversation.id, ChatRole.USER, transcript, {
        source: 'unprocessed_media',
      });
      for (const notice of sentNotices) {
        await this.conversationsService.addMessage(conversation.id, ChatRole.ASSISTANT, notice, {
          source: 'media_notice',
        });
      }

      await this.conversationsService.update(conversation.organizationId, conversation.id, {
        messageCount: { increment: 1 + sentNotices.length },
      });
    } catch (error) {
      this.logger.error('No se pudo guardar en el historial una ventana sin texto', {
        ...logContext,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Convierte los mensajes crudos de la ventana en un solo texto para el agente.
   *
   * La transcripción ocurre aquí, **una sola vez por audio**, y pasa por
   * `MediaProcessingService` para aprovechar su caché por `contentHash`. Ojo: Meta no
   * publica el hash del archivo y sus URLs del CDN vienen firmadas (distintas en cada
   * entrega), así que la caché solo acierta dentro de la misma entrega — a diferencia
   * de WhatsApp, donde el `sha256` sí permite reconocer un reenvío.
   *
   * Cada tipo se consulta contra la política del workflow antes de descargar nada, así
   * que un tipo apagado no cuesta ni un byte.
   */
  private async interpretMessages(
    organizationId: string,
    messages: BufferedMessage[],
    policy: MediaPolicy,
    logContext: Record<string, unknown>,
  ): Promise<{
    aggregatedText: string;
    transcript: string;
    primaryEvent: MessengerInboundEvent;
    attachments?: ProcessedAttachment[];
    notices: string[];
    mediaErrors: string[];
  }> {
    const parts: string[] = [];
    // Lo mismo que `parts`, más un marcador por cada adjunto que no llegó como texto, en el
    // orden en que llegó. Es lo que se guarda y lo que ve el LLM.
    const transcriptParts: string[] = [];
    const mediaErrors: string[] = [];
    const attachments: ProcessedAttachment[] = [];
    // Set para no repetir el mismo aviso si mandan tres imágenes seguidas.
    const notices = new Set<string>();

    for (const buffered of messages) {
      const { messaging } = buffered.event;

      // Un botón o menú persistente llega como postback: el título es lo que el usuario
      // ve y toca, así que es lo más parecido a lo que "dijo".
      const postbackText = messaging.postback?.title ?? messaging.postback?.payload;
      if (postbackText) {
        parts.push(postbackText);
        transcriptParts.push(postbackText);
      }

      if (messaging.message?.text) {
        parts.push(messaging.message.text);
        transcriptParts.push(messaging.message.text);
      }

      // A diferencia de WhatsApp, un mensaje de Messenger puede traer texto y varios
      // adjuntos a la vez, así que se recorren todos en lugar de mirar un solo `type`.
      for (const attachment of messaging.message?.attachments ?? []) {
        const url = attachment.payload?.url;
        // Se descarta al final si el adjunto sí terminó como texto (audio transcrito).
        const partsBefore = parts.length;

        switch (attachment.type) {
          case 'image':
            // Messenger no tiene caption: la imagen no aporta texto por sí sola. Cuando
            // se encienda el OCR, este es el punto donde entra.
            if (!policy.image.enabled) {
              notices.add(policy.messages.imageDisabled);
            }
            break;

          case 'video':
            notices.add(policy.messages.videoDisabled);
            this.logger.warn('Mensaje de video recibido, no soportado', {
              ...logContext,
              messageId: buffered.messageId,
            });
            break;

          case 'audio': {
            if (!policy.audio.enabled) {
              notices.add(policy.messages.audioDisabled);
              break;
            }

            if (!url) {
              notices.add(policy.messages.audioFailed);
              mediaErrors.push('Adjunto de audio sin URL');
              break;
            }

            const { attachments: processed } =
              await this.mediaProcessingService.processIncomingAttachments(organizationId, [
                {
                  type: 'AUDIO',
                  sourceUrl: url,
                  // Meta no manda el mime type del adjunto; sus notas de voz salen en
                  // MP4/AAC, que es lo que asume el STT si no se le dice otra cosa.
                  mimeType: 'audio/mp4',
                  maxBytes: maxAudioBytes(policy),
                },
              ]);

            const processedAudio = processed?.[0];

            if (processedAudio?.tooLarge) {
              notices.add(policy.messages.audioTooLong);
              this.logger.warn('Audio rechazado por exceder el límite', {
                ...logContext,
                messageId: buffered.messageId,
                sizeBytes: processedAudio.sizeBytes,
                // Aproximado: el webhook no trae la duración, se deriva del tamaño.
                approxSeconds: processedAudio.sizeBytes
                  ? approximateAudioSeconds(processedAudio.sizeBytes)
                  : undefined,
                maxSeconds: policy.audio.maxSeconds,
              });
              break;
            }

            if (!processedAudio?.processedText) {
              // Avisar aunque la ventana traiga texto además del audio: si no, el usuario
              // ve una respuesta y se queda pensando por qué ignoramos su nota de voz.
              notices.add(policy.messages.audioFailed);
              mediaErrors.push(processedAudio?.processingError ?? 'STT sin texto');
              this.logger.error('Falló la transcripción de un audio', {
                ...logContext,
                messageId: buffered.messageId,
                error: processedAudio?.processingError,
              });
              break;
            }

            parts.push(processedAudio.processedText);
            attachments.push(processedAudio);
            break;
          }

          default:
            // Archivos, ubicaciones, contactos compartidos y `fallback` (enlaces que
            // Meta no supo clasificar). Antes solo se registraba y el usuario no recibía
            // nada.
            notices.add(policy.messages.unsupportedFormat);
            this.logger.warn('Tipo de adjunto de Messenger no manejado', {
              ...logContext,
              messageId: buffered.messageId,
              type: attachment.type,
            });
        }

        if (parts.length > partsBefore) {
          transcriptParts.push(parts[parts.length - 1]);
        } else {
          transcriptParts.push(mediaPlaceholder(attachment.type));
        }
      }
    }

    return {
      aggregatedText: joinParts(parts),
      transcript: joinParts(transcriptParts),
      // El primer mensaje representa la ventana: es el que aporta el contexto de
      // remitente a `execute()`, igual que hacía el "dueño" de la ventana.
      primaryEvent: messages[0].event,
      attachments: attachments.length > 0 ? attachments : undefined,
      notices: [...notices],
      mediaErrors,
    };
  }

  private async commit(processingKey: string | null): Promise<void> {
    if (processingKey) {
      await this.messengerMessageQueueService.commitWindow(processingKey);
    }
  }
}

function joinParts(parts: string[]): string {
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join('\n');
}
