import { Body, Controller, HttpStatus, Post, Res, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Response } from 'express';
import { CloudTasksOidcGuard } from '@/platform/tasks/cloud-tasks-oidc.guard';
import { ScheduledEventsDispatcherService } from '../../core/scheduled-events-dispatcher.service';
import { ScheduledEventsExecutorService } from '../../core/scheduled-events-executor.service';
import { ExecuteScheduledEventDto } from '../../dto/scheduled-event-worker.dto';

/**
 * Endpoints que solo invocan Google Cloud:
 *  - `dispatch`: Cloud Scheduler, cada hora (job `tesseract-events-dispatcher`). La ruta está
 *    fija en el job: no cambiarla sin cambiarlo a él.
 *  - `execute`: Cloud Tasks, una tarea por evento (cola `tesseract-events`).
 *
 * Los dos firman con la misma cuenta de servicio y audiencia igual a la URL, así que basta el
 * mismo guard OIDC que ya protege a los workers de WhatsApp y Messenger.
 */
@SkipThrottle()
@UseGuards(CloudTasksOidcGuard)
@Controller('scheduled-events/internal')
export class ScheduledEventsWorkerController {
  constructor(
    private readonly dispatcher: ScheduledEventsDispatcherService,
    private readonly executor: ScheduledEventsExecutorService,
  ) {}

  @Post('dispatch')
  async dispatch(@Res() res: Response) {
    const summary = await this.dispatcher.dispatch();
    return res.status(HttpStatus.OK).send(summary);
  }

  @Post('execute')
  async execute(@Body() body: ExecuteScheduledEventDto, @Res() res: Response) {
    const outcome = await this.executor.execute(body.eventId, body.version);
    return res.status(outcome.status).send(outcome.body);
  }
}
