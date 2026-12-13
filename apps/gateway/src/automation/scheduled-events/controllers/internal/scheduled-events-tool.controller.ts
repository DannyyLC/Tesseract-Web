import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import {
  Prisma,
  ScheduledEvent,
  ScheduledEventActorType,
  ScheduledEventStatus,
} from '@tesseract/database';
import { DatasetImagesService } from '@/automation/datasets/core/dataset-images.service';
import { PrismaService } from '@/platform/database/prisma.service';
import { resolveTimezone } from '@/platform/common/utils/resolve-timezone';
import { EventAccessGuard, EventToolRequest, eventClaimsOf } from '../../core/event-token.service';
import { formatLocal, formatRelative, parseLocalDateTime } from '../../core/event-time';
import { EventAgentResponse, EventTurnState } from '../../core/scheduled-event-agent-turn.service';
import { ScheduledEventsService } from '../../core/scheduled-events.service';
import {
  CreateToolEventDto,
  EventWhenDto,
  RespondToolEventDto,
  UpdateToolEventDto,
} from '../../dto/scheduled-event-tool.dto';

const AGENT = { type: ScheduledEventActorType.AGENT } as const;

/**
 * Lo que llama la tool `scheduled_events` del servicio de agentes
 * (apps/agents/src/tools/scheduled_events.py).
 *
 * No hay `conversationId` en ninguna ruta: sale del token, igual que en la HITL y los catálogos.
 * El modelo nunca elige la conversación. Los límites son los mismos que en el panel porque todo
 * pasa por `ScheduledEventsService`. Los mensajes de error van dirigidos al modelo: le dicen qué
 * corregir.
 */
@SkipThrottle()
@Controller('internal/scheduled-events/tool')
@UseGuards(EventAccessGuard)
export class ScheduledEventsToolController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scheduledEventsService: ScheduledEventsService,
    private readonly datasetImagesService: DatasetImagesService,
  ) {}

  @Get('events')
  async list(@Req() request: EventToolRequest) {
    const claims = eventClaimsOf(request);
    const timezone = await this.timezoneOf(claims.workflowId);
    const events = await this.scheduledEventsService.listLiveForConversation(
      claims.organizationId,
      claims.conversationId,
    );
    return {
      eventos: events
        .filter((event) => event.id !== claims.eventId)
        .map((event) => this.toToolView(event, timezone)),
    };
  }

  @Post('events')
  async create(@Req() request: EventToolRequest, @Body() body: CreateToolEventDto) {
    const claims = eventClaimsOf(request);
    const timezone = await this.timezoneOf(claims.workflowId);
    const dueAt = this.resolveWhen(body, timezone);
    if (!dueAt) {
      throw new BadRequestException(
        'Indica cuándo: en_minutos (número) o fecha_hora ("AAAA-MM-DD HH:MM", hora local)',
      );
    }

    const event = await this.scheduledEventsService.createConversationEvent({
      organizationId: claims.organizationId,
      conversationId: claims.conversationId,
      dueAt,
      notes: body.notes,
      toleranceMinutes: body.toleranceMinutes,
      actor: AGENT,
    });

    return { ok: true, evento: this.toToolView(event, timezone) };
  }

  @Patch('events/:id')
  async update(
    @Req() request: EventToolRequest,
    @Param('id') id: string,
    @Body() body: UpdateToolEventDto,
  ) {
    const claims = eventClaimsOf(request);
    const timezone = await this.timezoneOf(claims.workflowId);
    const dueAt = this.resolveWhen(body, timezone) ?? undefined;

    if (!dueAt && body.notes === undefined && body.toleranceMinutes === undefined) {
      throw new BadRequestException('No indicaste nada que cambiar');
    }

    const event = await this.scheduledEventsService.updateEvent(
      claims.organizationId,
      id,
      {
        ...(dueAt && { dueAt }),
        ...(body.notes !== undefined && { notes: body.notes }),
        ...(body.toleranceMinutes !== undefined && { toleranceMinutes: body.toleranceMinutes }),
        actor: AGENT,
      },
      { conversationId: claims.conversationId },
    );

    return { ok: true, evento: this.toToolView(event, timezone) };
  }

  @Delete('events/:id')
  async remove(@Req() request: EventToolRequest, @Param('id') id: string) {
    const claims = eventClaimsOf(request);
    if (claims.eventId === id) {
      throw new ConflictException(
        'Ese es el evento que te despertó; no se elimina. Responde con responder_evento.',
      );
    }
    await this.scheduledEventsService.deleteEvent(claims.organizationId, id, {
      conversationId: claims.conversationId,
    });
    return { ok: true };
  }

  /**
   * `responder_evento`. Solo existe en turnos de evento (el token trae `eventId`). Valida contra
   * el modo que fijó el ejecutor y guarda la decisión; el envío lo hace el ejecutor al terminar el
   * turno. Si se llama más de una vez, cuenta la última.
   */
  @Post('respond')
  async respond(@Req() request: EventToolRequest, @Body() body: RespondToolEventDto) {
    const claims = eventClaimsOf(request);
    if (!claims.eventId) {
      throw new ForbiddenException('responder_evento solo existe en turnos que despertó un evento');
    }

    const event = await this.prisma.scheduledEvent.findFirst({
      where: {
        id: claims.eventId,
        organizationId: claims.organizationId,
        conversationId: claims.conversationId,
      },
    });

    if (!event || event.version !== claims.eventVersion) {
      throw new NotFoundException('El evento ya no está vigente');
    }
    if (event.status !== ScheduledEventStatus.RUNNING) {
      throw new ConflictException('El evento ya no está en ejecución');
    }

    const state = (event.result ?? {}) as unknown as EventTurnState;
    const mode = state.turn?.mode;

    if (body.send) {
      if (mode === 'template') {
        const fields = state.turn.templateFields ?? [];
        const provided = body.fields ?? {};
        const missing = fields.filter((field) => !String(provided[field] ?? '').trim());
        if (missing.length) {
          throw new BadRequestException(
            `Faltan campos de la plantilla: ${missing.join(', ')}. ` +
              `Envía campos con exactamente estas llaves: ${fields.join(', ') || '(ninguna)'}.`,
          );
        }
      } else if (!(body.text ?? '').trim()) {
        throw new BadRequestException('Para enviar, escribe el texto en "texto"');
      }
    }

    // La imagen se valida ahora, mientras el agente todavía puede elegir otra.
    if (body.send && body.image && mode === 'template' && !state.turn.templateHasImage) {
      throw new BadRequestException('Esta plantilla no lleva imagen: envíala sin "imagen"');
    }
    const image =
      body.send && body.image
        ? await this.datasetImagesService.resolveReference(
            claims.organizationId,
            claims.workflowId,
            body.image,
          )
        : undefined;

    const response: EventAgentResponse = {
      send: body.send,
      ...(body.send && mode !== 'template' && { text: body.text?.trim() }),
      ...(body.send && mode === 'template' && { fields: body.fields ?? {} }),
      ...(image && { image }),
    };

    await this.prisma.scheduledEvent.update({
      where: { id: event.id },
      data: { result: { ...state, response } as unknown as Prisma.InputJsonObject },
    });

    return {
      ok: true,
      mensaje: body.send
        ? 'Registrado: se enviará al terminar tu turno.'
        : 'Registrado: no se enviará nada.',
    };
  }

  private resolveWhen(when: EventWhenDto, timezone: string): Date | null {
    if (when.inMinutes) {
      return new Date(Date.now() + when.inMinutes * 60_000);
    }
    if (when.localDateTime) {
      const parsed = parseLocalDateTime(when.localDateTime, timezone);
      if (!parsed) {
        throw new BadRequestException('fecha_hora debe ser "AAAA-MM-DD HH:MM" en hora local');
      }
      return parsed;
    }
    return null;
  }

  private async timezoneOf(workflowId: string): Promise<string> {
    const workflow = await this.prisma.workflow.findUnique({
      where: { id: workflowId },
      select: { timezone: true, organization: { select: { timezone: true } } },
    });
    return resolveTimezone(workflow?.organization?.timezone, workflow?.timezone);
  }

  private toToolView(event: ScheduledEvent, timezone: string) {
    return {
      id: event.id,
      cuando: formatLocal(event.dueAt, timezone),
      falta: formatRelative(event.dueAt, new Date()),
      nota: event.notes ?? '',
    };
  }
}
