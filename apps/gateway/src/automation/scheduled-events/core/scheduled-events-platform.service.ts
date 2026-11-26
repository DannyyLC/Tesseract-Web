import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ScheduledEvent, ScheduledEventLevel, ScheduledEventStatus } from '@tesseract/database';
import { PrismaService } from '@/platform/database/prisma.service';
import { isValidTimezone } from '@/platform/common/utils/resolve-timezone';
import { isValidCron, nextCronOccurrence } from './event-time';
import { ScheduledEventAction } from './scheduled-events.constants';
import { ScheduledEventsService, toEventView } from './scheduled-events.service';

/**
 * Eventos de plataforma para el panel de super admin. Cada uno tiene una acción fija (su código vive
 * en `actions/`); desde el panel solo se administra el cuándo: horario, pausa y reanudación.
 *
 * Solo `PLATFORM_INTERNAL`. El cierre de conversaciones (`PLATFORM_ENFORCED`, uno por
 * organización) es obligatorio: se puede consultar, no pausar.
 */
@Injectable()
export class ScheduledEventsPlatformService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scheduledEventsService: ScheduledEventsService,
  ) {}

  async list() {
    const enforcedWhere = {
      level: ScheduledEventLevel.PLATFORM_ENFORCED,
      action: ScheduledEventAction.CLOSE_INACTIVE_CONVERSATIONS,
    };
    const [events, organizations, withErrors] = await Promise.all([
      this.prisma.scheduledEvent.findMany({
        where: { level: ScheduledEventLevel.PLATFORM_INTERNAL },
        orderBy: { action: 'asc' },
      }),
      this.prisma.scheduledEvent.count({ where: enforcedWhere }),
      this.prisma.scheduledEvent.count({ where: { ...enforcedWhere, lastError: { not: null } } }),
    ]);

    return {
      events: events.map(toEventView),
      enforcedClose: { organizations, withErrors },
    };
  }

  /** Cambia el horario. Si el evento no está pausado, queda reprogramado para su nueva ocurrencia. */
  async updateSchedule(
    eventId: string,
    input: { recurrence?: string; timezone?: string },
  ): Promise<ScheduledEvent> {
    const current = await this.getPlatformEvent(eventId);
    const recurrence = (input.recurrence ?? current.recurrence ?? '').trim();
    const timezone = (input.timezone ?? current.recurrenceTimezone ?? 'UTC').trim();

    const requestedTimezone: string = timezone;
    if (!isValidTimezone(timezone)) {
      throw new BadRequestException(`Zona horaria inválida: ${requestedTimezone}`);
    }
    if (!recurrence || !isValidCron(recurrence, timezone)) {
      throw new BadRequestException(`Expresión cron inválida: "${recurrence}"`);
    }
    if (current.status === ScheduledEventStatus.RUNNING) {
      throw new ConflictException('El evento se está ejecutando; inténtalo en un momento');
    }

    const paused = current.status === ScheduledEventStatus.PAUSED;
    const event = await this.prisma.scheduledEvent.update({
      where: { id: current.id },
      data: {
        recurrence,
        recurrenceTimezone: timezone,
        dueAt: nextCronOccurrence(recurrence, timezone, new Date()),
        // Versión nueva: una tarea ya encolada con el horario viejo se descarta sola.
        version: { increment: 1 },
        queuedAt: null,
        ...(!paused && { status: ScheduledEventStatus.PENDING }),
      },
    });

    if (!paused) await this.scheduledEventsService.queueIfDueSoon(event);
    return event;
  }

  async pause(eventId: string): Promise<ScheduledEvent> {
    const current = await this.getPlatformEvent(eventId);
    if (current.status === ScheduledEventStatus.PAUSED) return current;
    if (current.status === ScheduledEventStatus.RUNNING) {
      throw new ConflictException('El evento se está ejecutando; inténtalo en un momento');
    }

    return this.prisma.scheduledEvent.update({
      where: { id: current.id },
      data: {
        status: ScheduledEventStatus.PAUSED,
        version: { increment: 1 },
        queuedAt: null,
      },
    });
  }

  /** Reanuda desde la siguiente ocurrencia: lo que se perdió mientras estuvo pausado no se recupera. */
  async resume(eventId: string): Promise<ScheduledEvent> {
    const current = await this.getPlatformEvent(eventId);
    if (current.status !== ScheduledEventStatus.PAUSED) return current;

    const event = await this.prisma.scheduledEvent.update({
      where: { id: current.id },
      data: {
        status: ScheduledEventStatus.PENDING,
        version: { increment: 1 },
        queuedAt: null,
        dueAt: nextCronOccurrence(
          current.recurrence ?? '0 * * * *',
          current.recurrenceTimezone ?? 'UTC',
          new Date(),
        ),
      },
    });

    await this.scheduledEventsService.queueIfDueSoon(event);
    return event;
  }

  private async getPlatformEvent(eventId: string): Promise<ScheduledEvent> {
    const event = await this.prisma.scheduledEvent.findFirst({
      where: { id: eventId, level: ScheduledEventLevel.PLATFORM_INTERNAL },
    });
    if (!event) throw new NotFoundException('Evento de plataforma no encontrado');
    return event;
  }
}
