import { IsInt, IsUUID, Min } from 'class-validator';

export class ExecuteScheduledEventDto {
  @IsUUID()
  eventId: string;

  @IsInt()
  @Min(1)
  version: number;
}
