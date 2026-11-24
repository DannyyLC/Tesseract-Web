import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuditLogsAdminController } from './controllers/admin/audit-logs.admin.controller';
import { AuditLogsController } from './controllers/user-ui/audit-logs.controller';
import { AuditInterceptor } from './audit.interceptor';
import { AuditService } from './audit.service';

/**
 * Bitácora de auditoría. El interceptor es global (APP_INTERCEPTOR) para que toda ruta de
 * `/admin` quede registrada sin que cada módulo se acuerde; el módulo es `@Global` para que
 * cualquiera pueda inyectar `AuditService` si necesita registrar algo fuera de una petición.
 */
@Global()
@Module({
  controllers: [AuditLogsAdminController, AuditLogsController],
  providers: [AuditService, { provide: APP_INTERCEPTOR, useClass: AuditInterceptor }],
  exports: [AuditService],
})
export class AuditModule {}
