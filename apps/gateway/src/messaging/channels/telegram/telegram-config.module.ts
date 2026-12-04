import { DatasetsModule } from '@/automation/datasets/datasets.module';
import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { ToolsModule } from '@/automation/tools/core/tools.module';
import { WorkflowsModule } from '@/automation/workflows/workflows.module';
import { ConversationsModule } from '@/messaging/conversations/conversations.module';
import { NotificationsModule } from '@/messaging/notifications/notifications.module';
import { GoogleDriveModule } from '@/platform/cloud/google-drive/google-drive.module';
import { CloudTasksModule } from '@/platform/tasks/cloud-tasks.module';
import { UtilityModule } from '@/platform/utility/utility.module';
import { WebhookDedupModule } from '@/platform/webhooks/webhook-dedup.module';
import { EndUsersModule } from '@/identity/end-users/end-users.module';
import { TelegramConfigAdminController } from './controllers/admin/telegram-config.admin.controller';
import { TelegramWorkerController } from './controllers/internal/telegram-worker.controller';
import { TelegramConfigController } from './controllers/user-ui/telegram-config.controller';
import { TelegramConfigService } from './telegram-config.service';
import { TelegramMessageQueueService } from './telegram-message-queue.service';

@Module({
  imports: [DatasetsModule, 
    UtilityModule,
    HttpModule,
    WorkflowsModule,
    GoogleDriveModule,
    ConversationsModule,
    WebhookDedupModule,
    CloudTasksModule,
    // Por KmsService: el token del bot y el secreto del webhook se guardan cifrados.
    ToolsModule,
    // Por la lista negra: el webhook descarta lo que mande un contacto bloqueado.
    EndUsersModule,
    // Por EmailService: aviso a soporte cuando un cliente da de alta un bot.
    NotificationsModule,
  ],
  providers: [TelegramConfigService, TelegramMessageQueueService],
  controllers: [TelegramConfigController, TelegramWorkerController, TelegramConfigAdminController],
  exports: [TelegramConfigService, TelegramMessageQueueService],
})
export class TelegramConfigModule {}
