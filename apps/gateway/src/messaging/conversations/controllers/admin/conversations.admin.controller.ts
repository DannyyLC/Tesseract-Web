import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiResponse, ApiResponseBuilder, UserRole } from '@tesseract/types';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { ConversationsService } from '../../conversations.service';
import { DatasetImagesService } from '@/automation/datasets/core/dataset-images.service';
import { sendStoredImage } from '@/automation/datasets/core/image-response';
import { QueryConversationsAdminDto, RenameConversationAdminDto } from '../../dto';

/**
 * Conversaciones de un workflow, para el super admin.
 *
 * Sirve para rastrear un error que reportó un cliente: navegar (y opcionalmente
 * continuar, desde la pestaña Probar) cualquier conversación real del workflow — no
 * solo las de prueba, cualquier canal. Solo lectura + renombrar; el resto de acciones
 * (cerrar, marcar HITL, etc.) siguen siendo del dueño de la organización, no del admin.
 */
@ApiTags('Admin - Conversations')
@ApiBearerAuth('access-token')
@Controller('admin/conversations')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
export class ConversationsAdminController {
  constructor(
    private readonly conversationsService: ConversationsService,
    private readonly datasetImagesService: DatasetImagesService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Listar conversaciones de un workflow (paginado, filtro por error)' })
  async findAll(@Query() query: QueryConversationsAdminDto): Promise<ApiResponse> {
    const result = await this.conversationsService.findAllForAdmin(query);
    return new ApiResponseBuilder().setData(result).build();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detalle de una conversación: mensajes + ejecución de cada turno' })
  async findOne(
    @Param('id') id: string,
    @Query('organizationId') organizationId: string,
    @Query('workflowId') workflowId: string,
  ): Promise<ApiResponse> {
    // Sin este chequeo, un query param ausente queda `undefined` y Prisma lo ignora en
    // el `where` — devolvería cualquier conversación con ese id, sin importar de qué
    // organización o workflow (mismo gotcha documentado en getTestExecution()).
    if (!organizationId || !workflowId) {
      throw new BadRequestException('organizationId y workflowId son requeridos');
    }

    const result = await this.conversationsService.findOneForAdmin(organizationId, workflowId, id);
    return new ApiResponseBuilder().setData(result).build();
  }

  /**
   * Una imagen de catálogo que el agente envió en un mensaje, para el chat de prueba. Igual que la
   * ruta del panel de usuario, pero incluye las conversaciones de workflows internos.
   */
  @Get(':id/messages/:messageId/images/:index')
  @ApiOperation({ summary: 'Imagen de catálogo enviada en un mensaje' })
  @Throttle({ default: { limit: 600, ttl: 60000 } })
  async messageImage(
    @Param('id') id: string,
    @Param('messageId') messageId: string,
    @Param('index', ParseIntPipe) index: number,
    @Query('organizationId') organizationId: string,
    @Res() res: Response,
  ): Promise<void> {
    // Mismo gotcha que findOne: sin organización, Prisma ignoraría el filtro.
    if (!organizationId) {
      throw new BadRequestException('organizationId es requerido');
    }

    const images = await this.conversationsService.findMessageImages(
      organizationId,
      id,
      messageId,
      { includeInternal: true },
    );
    const image = images[index];
    if (!image) {
      throw new NotFoundException('Imagen no encontrada');
    }

    sendStoredImage(res, await this.datasetImagesService.openSent(organizationId, image));
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Renombrar una conversación' })
  async rename(
    @Param('id') id: string,
    @Body() dto: RenameConversationAdminDto,
  ): Promise<ApiResponse> {
    await this.conversationsService.renameForAdmin(dto.organizationId, id, dto.title);
    return new ApiResponseBuilder().setMessage('Conversación renombrada').build();
  }
}
