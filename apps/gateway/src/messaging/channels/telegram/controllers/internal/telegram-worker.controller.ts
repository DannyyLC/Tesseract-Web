import { readExecutionResult } from '@/automation/executions/execution-result';
import { DatasetImagesService } from '@/automation/datasets/core/dataset-images.service';
import { sendCatalogImages } from '../../../shared/send-catalog-images';
import { MediaPolicy } from '@/automation/media-processing/media-policy';
import { WorkflowsService } from '@/automation/workflows/workflows.service';
import { ConversationsService } from '@/messaging/conversations/conversations.service';
import { WorkflowInactiveException } from '@/platform/common/exceptions';
import { CloudTasksOidcGuard } from '@/platform/tasks/cloud-tasks-oidc.guard';
import { CloudTasksService } from '@/platform/tasks/cloud-tasks.service';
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
import { SkipThrottle } from '@nestjs/throttler';
import {
  ChatRole,
  Conversation,
  ConversationChannel,
  TelegramConfig,
  TelegramConnectionStatus,
  TriggerType,
} from '@tesseract/database';
import { JsonObject } from '@prisma/client/runtime/client';
import { Response } from 'express';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import {
  TURN_MAX_WAIT_SECONDS,
  TURN_POLL_SECONDS,
} from '../../../shared/channel-message-queue.service';
import { interpretTelegramMessage } from '../../telegram-message-interpreter';
import { TelegramConfigService } from '../../telegram-config.service';
import {
  BufferedMessage,
  TELEGRAM_MAX_WINDOW_SECONDS,
  TELEGRAM_WINDOW_SECONDS,
  TelegramMessageQueueService,
} from '../../telegram-message-queue.service';
import { TELEGRAM_TASK_PREFIX, TELEGRAM_WORKER_PATH } from '../../telegram-worker.constants';

interface ProcessWindowBody {
  organizationId: string;
  telegramConfigId: string;
  /** Chat id de Telegram de quien escribe. */
  chatId: string;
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
 * Procesamiento diferido de los mensajes de Telegram.
 *
 * Gemelo de `WhatsappWorkerController`/`MessengerWorkerController`: Cloud Tasks invoca
 * este endpoint unos segundos después de que llega el webhook, ya con toda la ráfaga
 * del usuario acumulada. Corre como una request normal de Cloud Run, así que tiene CPU
 * asignada de principio a fin.
 *
 * Contrato de códigos de respuesta, que es lo que decide si Cloud Tasks reintenta:
 *
 * - **5xx** → fallo transitorio (base de datos, servicio de agents). Reintentar.
 * - **2xx** → terminado, o fallo permanente que reintentar no arregla. No reintentar.
 */
@SkipThrottle()
@UseGuards(CloudTasksOidcGuard)
@Controller('telegram-config/internal')
export class TelegramWorkerController {
  constructor(
    private readonly telegramConfigService: TelegramConfigService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
    private readonly workflowsService: WorkflowsService,
    private readonly telegramMessageQueueService: TelegramMessageQueueService,
    private readonly conversationsService: ConversationsService,
    private readonly cloudTasks: CloudTasksService,
      private readonly datasetImagesService: DatasetImagesService,
  ) {}

  @Post('process-window')
  async processWindow(@Body() body: ProcessWindowBody, @Res() res: Response) {
    const { organizationId, telegramConfigId, chatId, windowId } = body;
    const logContext = { organizationId, telegramConfigId, chatId, windowId };

    const deferred = await this.deferIfStillTyping(body, logContext);
    if (deferred) {
      return res.status(HttpStatus.OK).send(deferred);
    }

    const turn = await this.telegramMessageQueueService.acquireTurn(
      organizationId,
      telegramConfigId,
      chatId,
    );
    if (!turn.acquired) {
      const waiting = await this.deferWhileBusy(body, logContext);
      if (waiting) {
        return res.status(HttpStatus.OK).send(waiting);
      }
    }

    // La marca se suelta ANTES de contestarle a Cloud Tasks: en Cloud Run la CPU se
    // estrangula en cuanto sale la respuesta. Ver el worker de WhatsApp para el porqué.
    let outcome: WindowOutcome;
    try {
      outcome = await this.processTurn(body, logContext);
    } finally {
      await this.telegramMessageQueueService.releaseTurn(
        organizationId,
        telegramConfigId,
        chatId,
        turn.token,
      );
    }

    return res.status(outcome.status).send(outcome.body);
  }

  private async processTurn(
    body: ProcessWindowBody,
    logContext: Record<string, unknown>,
  ): Promise<WindowOutcome> {
    const { organizationId, telegramConfigId, chatId, windowId } = body;

    const drained = await this.telegramMessageQueueService.drainWindow(
      organizationId,
      telegramConfigId,
      chatId,
      windowId,
    );

    if (drained.messages.length === 0) {
      this.logger.warn('Ventana de Telegram vacía, no hay nada que procesar', logContext);
      return { status: HttpStatus.OK, body: { processed: false, reason: 'empty-window' } };
    }

    try {
      const account = await this.telegramConfigService.getTelegramConfigById(telegramConfigId);

      if (!account?.isActive) {
        this.logger.warn('Config de Telegram ausente o inactiva al procesar la ventana', logContext);
        await this.commit(drained.processingKey);
        return { status: HttpStatus.OK, body: { processed: false, reason: 'inactive-config' } };
      }

      // El webhook ya descarta un bot sin aprobar; esto cubre una ventana agendada
      // antes de que un super admin revocara la aprobación.
      if (!account.approvedAt) {
        this.logger.warn('Bot de Telegram sin aprobar; no se responde', logContext);
        await this.commit(drained.processingKey);
        return { status: HttpStatus.OK, body: { processed: false, reason: 'unapproved-config' } };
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

      // Si un humano ya tomó la conversación, el bot no emite nada en todo el turno.
      // `execute()` vuelve a comprobarlo y sigue siendo la guardia autoritativa.
      const conversation = await this.conversationsService.findActiveTelegramConversation(
        account.id,
        chatId,
      );
      const isIntervened = conversation?.isHumanInTheLoop === true;

      const { mediaPolicy: policy, presenceIndicators } =
        await this.workflowsService.getChannelPolicy(organizationId, account.defaultWorkflowId);

      if (!isIntervened && presenceIndicators) {
        // Telegram no tiene "visto"; solo el indicador de "escribiendo...". Ver el
        // comentario de `sendTypingIndicator`.
        await this.telegramConfigService.sendTypingIndicator(account, chatId);
      }

      if (account.connectionStatus !== TelegramConnectionStatus.CONNECTED) {
        await this.telegramConfigService.updateConnectionStatus(
          account.id,
          TelegramConnectionStatus.CONNECTED,
        );
      }

      const interpreted = this.interpretMessages(drained.messages, policy);

      if (!isIntervened) {
        for (const notice of interpreted.notices) {
          await this.telegramConfigService.sendTextMessage(account, chatId, notice);
        }
      }

      if (!interpreted.aggregatedText.trim()) {
        const sentNotices = isIntervened ? [] : [...interpreted.notices];
        if (interpreted.notices.length === 0) {
          if (!isIntervened) {
            await this.telegramConfigService.sendTextMessage(
              account,
              chatId,
              policy.messages.unsupportedFormat,
            );
            sentNotices.push(policy.messages.unsupportedFormat);
          }
          this.logger.error('No se pudo extraer texto de la ventana', { ...logContext, isIntervened });
        }
        await this.recordWindowWithoutText(
          account,
          chatId,
          conversation,
          interpreted.transcript,
          sentNotices,
          logContext,
        );
        await this.commit(drained.processingKey);
        return { status: HttpStatus.OK, body: { processed: false, reason: 'no-text' } };
      }

      this.logger.info('Ventana de Telegram agregada', {
        ...logContext,
        messageCount: drained.messages.length,
        textLength: interpreted.aggregatedText.length,
      });

      const execution = await this.workflowsService.execute(
        organizationId,
        account.defaultWorkflowId,
        { message: interpreted.transcript },
        {
          channel: ConversationChannel.TELEGRAM,
          telegramData: { telegramConfigId: account.id, chatId },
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
        const skipped = result?.skipped;
        const detail = { ...logContext, executionId: execution.id, conversationId: result?.conversationId };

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
      await this.telegramConfigService.sendTextMessage(account, chatId, assistantContent);

      await this.commit(drained.processingKey);

      // Las imágenes de catálogo que pidió el agente, después del texto y ya confirmada la
      // ventana: un reintento nunca vuelve a mandar ni el texto ni las imágenes.
      await sendCatalogImages(
        organizationId,
        result?.images,
        this.datasetImagesService,
        (files) => this.telegramConfigService.sendImageLinks(account, chatId, files),
        this.logger,
        logContext,
      );

      try {
        const fullConversation = await this.conversationsService.findOne(
          organizationId,
          result?.conversationId,
        );

        await this.telegramConfigService.handleActionsDerivatedFromMetadata(
          fullConversation.id,
          organizationId,
          fullConversation?.metadata as JsonObject,
          account,
          chatId,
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
        await this.commit(drained.processingKey);
        this.logger.warn('Ejecución bloqueada, ventana confirmada sin reintento', {
          ...logContext,
          reason: error.message,
        });
        return { status: HttpStatus.OK, body: { processed: false, reason: 'blocked' } };
      }

      this.logger.error('Error procesando la ventana de Telegram', {
        ...logContext,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });

      return { status: HttpStatus.INTERNAL_SERVER_ERROR, body: { processed: false } };
    }
  }

  private async deferIfStillTyping(
    body: ProcessWindowBody,
    logContext: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const { organizationId, telegramConfigId, chatId, windowId } = body;

    const lastBufferedAt = await this.telegramMessageQueueService.peekLastBufferedAt(
      organizationId,
      telegramConfigId,
      chatId,
    );

    if (lastBufferedAt === null) {
      return null;
    }

    const now = Date.now();
    const windowStartedAt = body.windowStartedAt ?? lastBufferedAt;
    const silenceMs = now - lastBufferedAt;
    const totalWaitMs = now - windowStartedAt;

    const stillTyping = silenceMs < TELEGRAM_WINDOW_SECONDS * 1000;
    const capReached = totalWaitMs >= TELEGRAM_MAX_WINDOW_SECONDS * 1000;

    if (!stillTyping || capReached) {
      if (capReached && stillTyping) {
        this.logger.info('Tope de ventana alcanzado, se responde con lo acumulado', {
          ...logContext,
          totalWaitMs,
        });
      }
      return null;
    }

    const extension = (body.extension ?? 0) + 1;
    const remainingMs = TELEGRAM_WINDOW_SECONDS * 1000 - silenceMs;

    await this.cloudTasks.enqueue({
      path: TELEGRAM_WORKER_PATH,
      delaySeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
      taskId: [
        TELEGRAM_TASK_PREFIX,
        CloudTasksService.sanitizeIdPart(organizationId),
        CloudTasksService.sanitizeIdPart(telegramConfigId),
        CloudTasksService.sanitizeIdPart(chatId),
        windowId,
        `x${extension}`,
      ].join('-'),
      payload: { organizationId, telegramConfigId, chatId, windowId, windowStartedAt, extension },
    });

    this.logger.debug('La persona sigue escribiendo, se extiende la ventana', {
      ...logContext,
      extension,
      silenceMs,
    });

    return { processed: false, reason: 'still-typing', extension };
  }

  private async deferWhileBusy(
    body: ProcessWindowBody,
    logContext: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const { organizationId, telegramConfigId, chatId, windowId } = body;

    const now = Date.now();
    const busySince = body.busySince ?? now;

    if (now - busySince >= TURN_MAX_WAIT_SECONDS * 1000) {
      this.logger.error('La conversación sigue ocupada tras el tope de espera; se procesa sin turno', {
        ...logContext,
        waitedMs: now - busySince,
      });
      return null;
    }

    const extension = (body.extension ?? 0) + 1;

    await this.cloudTasks.enqueue({
      path: TELEGRAM_WORKER_PATH,
      delaySeconds: TURN_POLL_SECONDS,
      taskId: [
        TELEGRAM_TASK_PREFIX,
        CloudTasksService.sanitizeIdPart(organizationId),
        CloudTasksService.sanitizeIdPart(telegramConfigId),
        CloudTasksService.sanitizeIdPart(chatId),
        windowId,
        `x${extension}`,
      ].join('-'),
      payload: { organizationId, telegramConfigId, chatId, windowId, windowStartedAt: now, extension, busySince },
    });

    this.logger.info('Hay un turno en curso en la conversación, la ventana espera', {
      ...logContext,
      extension,
      waitedMs: now - busySince,
    });

    return { processed: false, reason: 'busy', extension };
  }

  /**
   * Convierte los mensajes crudos de la ventana en un solo texto para el agente.
   *
   * A diferencia de WhatsApp/Messenger, no hay transcripción de audio ni OCR para este
   * canal todavía: es puro texto/pie/marcador, así que no hace falta `async` ni
   * `MediaProcessingService`.
   */
  private interpretMessages(
    messages: BufferedMessage[],
    policy: MediaPolicy,
  ): { aggregatedText: string; transcript: string; notices: string[] } {
    const parts: string[] = [];
    const transcriptParts: string[] = [];
    const notices = new Set<string>();

    for (const buffered of messages) {
      const interpreted = interpretTelegramMessage(buffered.event.message, policy);

      if (interpreted.placeholder) transcriptParts.push(interpreted.placeholder);
      if (interpreted.text) {
        parts.push(interpreted.text);
        transcriptParts.push(interpreted.text);
      }
      if (interpreted.notice) notices.add(interpreted.notice);
    }

    return {
      aggregatedText: joinParts(parts),
      transcript: joinParts(transcriptParts),
      notices: [...notices],
    };
  }

  /**
   * Deja en el historial una ventana que no llega a `execute()` porque no trae texto.
   * Gemelo del método del worker de WhatsApp/Messenger; no ejecuta ni cobra, best-effort.
   */
  private async recordWindowWithoutText(
    account: TelegramConfig,
    chatId: string,
    knownConversation: Conversation | null,
    transcript: string,
    sentNotices: string[],
    logContext: Record<string, unknown>,
  ): Promise<void> {
    if (!transcript || !account.defaultWorkflowId) return;

    try {
      const conversation =
        knownConversation ??
        (await this.conversationsService.findOrCreateConversationFromTelegramMessage(
          account.defaultWorkflowId,
          account.id,
          chatId,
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

  private async commit(processingKey: string | null): Promise<void> {
    if (processingKey) {
      await this.telegramMessageQueueService.commitWindow(processingKey);
    }
  }
}

function joinParts(parts: string[]): string {
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join('\n');
}
