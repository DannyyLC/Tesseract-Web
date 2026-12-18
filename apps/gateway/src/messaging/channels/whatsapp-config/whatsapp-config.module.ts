import { DatasetsModule } from '@/automation/datasets/datasets.module';
import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { UtilityModule } from '@/platform/utility/utility.module';
import { ToolsModule } from '@/automation/tools/core/tools.module';
import { WorkflowsModule } from '@/automation/workflows/workflows.module';
import { WhatsappConfigController } from './controllers/user-ui/whatsapp-config.controller';
import { WhatsappConfigService } from './whatsapp-config.service';
import { WhatsappMessageQueueService } from './whatsapp-message-queue.service';
import { MediaProcessingModule } from '@/automation/media-processing/media-processing.module';
import { GoogleDriveModule } from '@/platform/cloud/google-drive/google-drive.module';
import { ConversationsModule } from '@/messaging/conversations/conversations.module';
import { WebhookDedupModule } from '@/platform/webhooks/webhook-dedup.module';
import { CloudTasksModule } from '@/platform/tasks/cloud-tasks.module';
import { WhatsappWorkerController } from './controllers/internal/whatsapp-worker.controller';
import { WhatsappConfigAdminController } from './controllers/admin/whatsapp-config.admin.controller';
import { EndUsersModule } from '@/identity/end-users/end-users.module';
import { YCloudTransporter } from './transporters/ycloud.transporter';
import { MetaTransporter } from './transporters/meta.transporter';
import { WBTransporterResolver } from './transporters/wb-transporter.resolver';
import { WBPayloadConsumerResolver } from './payload-consumers/wb-payload-consumer.resolver';
import { NotificationsModule } from '@/messaging/notifications/notifications.module';
import { YCloudPartnerClient } from './ycloud/ycloud-partner.client';
import { WhatsappEmbeddedSignupService } from './embedded-signup/whatsapp-embedded-signup.service';
import { YCloudPartnerEventsService } from './embedded-signup/ycloud-partner-events.service';
import { WhatsappEmbeddedSignupController } from './controllers/user-ui/whatsapp-embedded-signup.controller';
import { YCloudPartnerWebhookController } from './controllers/webhooks/ycloud-partner-webhook.controller';
import { MetaGraphClient } from './meta/meta-graph.client';
import { WhatsappTemplateImportService } from './templates/whatsapp-template-import.service';
import { WhatsappTemplateAuthoringService } from './templates/whatsapp-template-authoring.service';
import { WabaTemplatesGateway } from './templates/waba-templates.gateway';
import { WhatsappTemplateStatusEventsService } from './templates/status-events/whatsapp-template-status-events.service';
import { TemplateHeaderImageModule } from './templates/template-header-image.module';

@Module({
  // `ToolsModule` va por `SecretFieldsCipher`: las credenciales de `sessionData` se guardan cifradas con KMS.
  // `EndUsersModule` va por la lista negra: el webhook descarta lo que mande un contacto bloqueado.
  imports: [DatasetsModule, UtilityModule, HttpModule, ToolsModule, WorkflowsModule, MediaProcessingModule, GoogleDriveModule, 
    ConversationsModule, WebhookDedupModule, CloudTasksModule, EndUsersModule, NotificationsModule,
    TemplateHeaderImageModule],
  providers: [
    WhatsappConfigService,
    WhatsappMessageQueueService,
    YCloudTransporter,
    MetaTransporter,
    WBTransporterResolver,
    WBPayloadConsumerResolver,
    YCloudPartnerClient,
    WhatsappEmbeddedSignupService,
    YCloudPartnerEventsService,
    MetaGraphClient,
    WabaTemplatesGateway,
    WhatsappTemplateImportService,
    WhatsappTemplateAuthoringService,
    WhatsappTemplateStatusEventsService,
  ],
  // `WhatsappEmbeddedSignupController` va antes que `WhatsappConfigController`: sus rutas
  // (`embedded-signup/...`) son más específicas que los `:id` de este último.
  controllers: [
    WhatsappEmbeddedSignupController,
    YCloudPartnerWebhookController,
    WhatsappConfigController,
    WhatsappWorkerController,
    WhatsappConfigAdminController,
  ],
  exports: [WhatsappConfigService, WhatsappMessageQueueService],
})
export class WhatsappConfigModule {}
