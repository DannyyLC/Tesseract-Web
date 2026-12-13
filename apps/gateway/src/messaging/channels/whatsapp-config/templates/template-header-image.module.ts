import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { DatasetsModule } from '@/automation/datasets/datasets.module';
import { CloudStorageModule } from '@/platform/cloud/storage/cloud-storage.module';
import { TemplateHeaderImageController } from '../controllers/internal/template-header-image.controller';
import { TemplateHeaderImageService } from './template-header-image.service';
import {
  TemplateImageAccessGuard,
  TemplateImageTokenService,
} from './template-image-token.service';

/**
 * Módulo propio porque lo usan dos lados que no se pueden importar entre sí: el envío y el super
 * admin (`WhatsappConfigModule`) y la config de `send_bulk_whatsapp` (`WorkflowsModule`, que
 * `WhatsappConfigModule` ya importa).
 *
 * `JwtModule.register({})` sin secreto a propósito: `TemplateImageTokenService` pasa el suyo en
 * cada llamada.
 */
@Module({
  imports: [CloudStorageModule, DatasetsModule, JwtModule.register({})],
  controllers: [TemplateHeaderImageController],
  providers: [TemplateHeaderImageService, TemplateImageTokenService, TemplateImageAccessGuard],
  exports: [TemplateHeaderImageService, TemplateImageTokenService],
})
export class TemplateHeaderImageModule {}
