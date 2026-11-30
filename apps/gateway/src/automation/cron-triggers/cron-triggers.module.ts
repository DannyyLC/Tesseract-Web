import { Module } from '@nestjs/common';
import { WorkflowsModule } from '../workflows/workflows.module';
import { ScheduledEventsCoreModule } from '../scheduled-events/scheduled-events-core.module';
import { CronTriggersController } from './cron-triggers.controller';
import { CronTriggersService } from './cron-triggers.service';

@Module({
  // Cada trigger activo es un evento programado recurrente (ver CronTriggersService).
  imports: [WorkflowsModule, ScheduledEventsCoreModule],
  controllers: [CronTriggersController],
  providers: [CronTriggersService],
  exports: [CronTriggersService],
})
export class CronTriggersModule {}
