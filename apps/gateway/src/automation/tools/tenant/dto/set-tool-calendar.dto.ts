import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class SetToolCalendarDto {
  @IsOptional()
  @IsString()
  @MaxLength(320)
  @ApiPropertyOptional({
    description:
      'ID del calendario de Google (Configuración del calendario → Integrar calendario). Vacío o null = el principal de la cuenta conectada.',
    example: 'c_0123abcd@group.calendar.google.com',
    nullable: true,
  })
  calendarId?: string | null;
}
