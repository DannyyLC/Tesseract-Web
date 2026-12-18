import { Module } from '@nestjs/common';
import { DatasetsModule } from '@/automation/datasets/datasets.module';
import { WorkflowsModule } from '@/automation/workflows/workflows.module';
import { MessengerModule } from '@/messaging/channels/messenger/messenger.module';
import { TelegramConfigModule } from '@/messaging/channels/telegram/telegram-config.module';
import { WhatsappConfigModule } from '@/messaging/channels/whatsapp-config/whatsapp-config.module';
import { ConversationsModule } from '@/messaging/conversations/conversations.module';
import { ToolsModule } from '@/automation/tools/core/tools.module';
import { InvoiceModule } from '@/billing/invoice/invoice.module';
import { PlatformMaintenanceService } from './actions/platform-maintenance.actions';
import { CronTriggersModule } from '@/automation/cron-triggers/cron-triggers.module';
import { CloudTasksModule } from '@/platform/tasks/cloud-tasks.module';
import { ScheduledEventsAdminController } from './controllers/admin/scheduled-events.admin.controller';
import { ScheduledEventsToolController } from './controllers/internal/scheduled-events-tool.controller';
import { ScheduledEventsWorkerController } from './controllers/internal/scheduled-events-worker.controller';
import { ScheduledEventsController } from './controllers/user-ui/scheduled-events.controller';
import { ScheduledEventAgentTurnService } from './core/scheduled-event-agent-turn.service';
import { ScheduledEventsDispatcherService } from './core/scheduled-events-dispatcher.service';
import { ScheduledEventsExecutorService } from './core/scheduled-events-executor.service';
import { ScheduledEventsPlatformService } from './core/scheduled-events-platform.service';
import { ScheduledEventsSystemActionsService } from './core/scheduled-events-system-actions.service';
import { ScheduledEventsToolAdminService } from './core/scheduled-events-tool-admin.service';
import { ScheduledEventsCoreModule } from './scheduled-events-core.module';

/**
 * Eventos programados: seguimientos, recordatorios y tareas de la plataforma que corren aunque
 * Cloud Run esté en cero. Ver docs/plans/eventos-programados.md.
 *
 * Cloud Scheduler → `dispatch` (cada hora) → Cloud Tasks → `execute` (un evento por tarea).
 */
@Module({
  imports: [
    ScheduledEventsCoreModule,
    CloudTasksModule,
    // Imágenes de catálogo en lo que manda un evento.
    DatasetsModule,
    WorkflowsModule,
    ConversationsModule,
    WhatsappConfigModule,
    MessengerModule,
    TelegramConfigModule,
    // Sondeo de credenciales y reintento de CFDI (acciones de plataforma).
    ToolsModule,
    InvoiceModule,
    CronTriggersModule,
  ],
  controllers: [
    ScheduledEventsWorkerController,
    ScheduledEventsToolController,
    ScheduledEventsController,
    ScheduledEventsAdminController,
  ],
  providers: [
    PlatformMaintenanceService,
    ScheduledEventsDispatcherService,
    ScheduledEventsExecutorService,
    ScheduledEventsPlatformService,
    ScheduledEventAgentTurnService,
    ScheduledEventsSystemActionsService,
    ScheduledEventsToolAdminService,
  ],
})
export class ScheduledEventsModule {}
