import { Module } from '@nestjs/common';
import { WorkflowsController } from './controllers/user-ui/workflows.controller';
import { WorkflowsAdminController } from './controllers/admin/workflows.admin.controller';
import { WorkflowsExecutionAdminController } from './controllers/admin/workflows-execution.admin.controller';
import { WorkflowsTestWorkerController } from './controllers/internal/workflows-test-worker.controller';
import { WorkflowsService } from './workflows.service';
import { WorkflowsAdminService } from './workflows-admin.service';
import { WorkflowConfigValidator } from './workflow-config.validator';
import { ExecutionsModule } from '@/automation/executions/executions.module';
import { OrganizationsModule } from '@/identity/organizations/organizations.module';
import { AgentsModule } from '../agents/agents.module';
import { ConversationsModule } from '@/messaging/conversations/conversations.module';
import { CreditsModule } from '@/billing/credits/credits.module';
import { LlmModelsModule } from '@/automation/llm-models/llm-models.module';
import { ExternalWorkflowsController } from './controllers/external/workflows.controller';
import { UtilityModule } from '@/platform/utility/utility.module';
import { ToolsModule } from '../tools/core/tools.module';
import { MediaProcessingModule } from '@/automation/media-processing/media-processing.module';
import { DatasetsModule } from '../datasets/datasets.module';
import { TemplateHeaderImageModule } from '@/messaging/channels/whatsapp-config/templates/template-header-image.module';
import { CloudTasksModule } from '@/platform/tasks/cloud-tasks.module';
import { EndUsersModule } from '@/identity/end-users/end-users.module';
import { AnalyticsModule } from '@/billing/analytics/analytics.module';
import { ScheduledEventsCoreModule } from '../scheduled-events/scheduled-events-core.module';

/**
 * WorkflowsModule
 * Agrupa toda la funcionalidad relacionada con workflows
 */
@Module({
  imports: [
    UtilityModule,
    ExecutionsModule,
    OrganizationsModule,
    AgentsModule,
    ConversationsModule,
    CreditsModule,
    LlmModelsModule,
    ToolsModule,
    MediaProcessingModule,
    DatasetsModule,
    TemplateHeaderImageModule,
    CloudTasksModule,
    // Última guardia de la lista negra antes de gastar el LLM.
    EndUsersModule,
    // Segmentos de las tarjetas del listado del admin (con fallas, margen negativo, inactivos).
    AnalyticsModule,
    // Bloque de eventos pendientes y token de la tool `scheduled_events` al armar el payload.
    ScheduledEventsCoreModule,
  ],
  controllers: [
    WorkflowsController,
    ExternalWorkflowsController,
    WorkflowsAdminController,
    WorkflowsExecutionAdminController,
    WorkflowsTestWorkerController,
  ],
  providers: [WorkflowsService, WorkflowsAdminService, WorkflowConfigValidator],
  exports: [WorkflowsService, WorkflowsAdminService],
})
export class WorkflowsModule {}
