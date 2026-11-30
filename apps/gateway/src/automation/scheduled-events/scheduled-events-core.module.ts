import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { CloudTasksModule } from '@/platform/tasks/cloud-tasks.module';
import { EventAccessGuard, EventTokenService } from './core/event-token.service';
import { ScheduledEventsContextService } from './core/scheduled-events-context.service';
import { ScheduledEventsService } from './core/scheduled-events.service';

/**
 * Núcleo de eventos programados sin dependencias de workflows ni de canales: alta/edición/borrado,
 * límites, token de la tool y el contexto que recibe el agente.
 *
 * Existe aparte de `ScheduledEventsModule` para romper el ciclo: `WorkflowsModule` lo necesita al
 * armar el payload (bloque de eventos pendientes), y el ejecutor de eventos necesita a
 * `WorkflowsModule` para correr el turno del agente.
 *
 * `JwtModule.register({})` sin secreto a propósito: el token se firma con `EVENTS_TOKEN_SECRET`.
 */
@Module({
  imports: [CloudTasksModule, JwtModule.register({})],
  providers: [
    ScheduledEventsService,
    ScheduledEventsContextService,
    EventTokenService,
    EventAccessGuard,
  ],
  exports: [
    ScheduledEventsService,
    ScheduledEventsContextService,
    EventTokenService,
    EventAccessGuard,
  ],
})
export class ScheduledEventsCoreModule {}
