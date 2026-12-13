import { Module } from '@nestjs/common';
import { DatasetsModule } from '@/automation/datasets/datasets.module';
import { CloudStorageModule } from '@/platform/cloud/storage/cloud-storage.module';
import { TemplateHeaderImageService } from './template-header-image.service';

/**
 * Módulo propio porque lo usan dos lados que no se pueden importar entre sí: el envío y el super
 * admin (`WhatsappConfigModule`) y la config de `send_bulk_whatsapp` (`WorkflowsModule`, que
 * `WhatsappConfigModule` ya importa).
 */
@Module({
  imports: [CloudStorageModule, DatasetsModule],
  providers: [TemplateHeaderImageService],
  exports: [TemplateHeaderImageService],
})
export class TemplateHeaderImageModule {}
