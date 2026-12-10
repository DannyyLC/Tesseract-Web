import { ParsePageSizePipe } from '@/platform/common/pipes/parse-page-size.pipe';
import { UpdateConversationDto, ConversationDetailDto } from '../../dto';
import {
  ConversationsStatsDto as ConversationStatsDto,
  DashboardConversationDto,
} from '@tesseract/types';
import { ConversationsService } from '../../conversations.service';
import { ConversationChannel } from '@tesseract/database';
import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  DefaultValuePipe,
  ParseIntPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { DatasetImagesService } from '@/automation/datasets/core/dataset-images.service';
import { sendStoredImage } from '@/automation/datasets/core/image-response';
import { Request, Response } from 'express';
import { MediaProcessingService } from '@/automation/media-processing/media-processing.service';
import { DEFAULT_MEDIA_POLICY, MediaPolicy } from '@/automation/media-processing/media-policy';

/**
 * Política que rige el dictado del panel: audio siempre encendido.
 *
 * Es deliberadamente distinta de la del workflow. La del workflow decide qué sabe
 * escuchar el agente en WhatsApp; esta solo aporta el tope de duración y los textos de
 * error, reutilizando los mismos defaults para no inventar mensajes nuevos.
 */
const WEB_DICTATION_POLICY: MediaPolicy = {
  ...DEFAULT_MEDIA_POLICY,
  audio: { ...DEFAULT_MEDIA_POLICY.audio, enabled: true },
};

/**
 * Traduce el `?channels=WHATSAPP,MESSENGER` de la query a valores del enum.
 *
 * Descarta en silencio lo que no sea un canal conocido en vez de responder 400: el valor
 * llega de la URL, que el usuario puede editar a mano o conservar de una versión anterior
 * del panel, y un filtro roto no debería tumbar la lista entera. Filtrar es obligatorio
 * porque un string cualquiera dentro de un `in` de Prisma revienta la consulta.
 */
function parseChannels(raw: string | undefined): ConversationChannel[] | undefined {
  if (!raw) return undefined;

  const valid = raw
    .split(',')
    .map((value) => value.trim().toUpperCase())
    .filter((value): value is ConversationChannel =>
      Object.prototype.hasOwnProperty.call(ConversationChannel, value),
    );

  // Sin coincidencias válidas equivale a no filtrar: devolver [] daría una lista vacía.
  return valid.length > 0 ? Array.from(new Set(valid)) : undefined;
}
import {
  ApiResponse,
  ApiResponseBuilder,
  type MessageImage,
  type MessageInteractive,
  PaginatedResponse,
  UserRole,
} from '@tesseract/types';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { Audit } from '@/platform/audit/audit.decorator';

@Controller('conversations')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ConversationsController {
  constructor(
    private readonly conversationsService: ConversationsService,
    private readonly mediaProcessingService: MediaProcessingService,
    private readonly datasetImagesService: DatasetImagesService,
  ) {}

  /**
   * POST /conversations/transcribe
   *
   * Transcribe un dictado grabado en el navegador y devuelve solo el texto. El audio
   * llega como cuerpo binario (`Content-Type: audio/...`), se transcribe al vuelo y se
   * descarta: nunca se almacena ni se convierte en adjunto de un mensaje.
   *
   * No cuelga de una conversación a propósito: el dictado tiene que funcionar también
   * en `/conversations/new`, donde todavía no existe ninguna.
   *
   * Tampoco mira la política del workflow. Esa política gobierna lo que el agente sabe
   * *recibir* por WhatsApp; aquí el audio no llega al workflow —lo que se envía es
   * texto—, así que dictar desde el panel es una comodidad del operador y está siempre
   * disponible. El tope de tamaño sigue vigente como red de seguridad.
   *
   * SUPER_ADMIN incluido: la pestaña "Probar" de un workflow interno (panel de admin)
   * reusa este mismo endpoint para dictar — no lee `@CurrentUser()` ni depende de la
   * organización de quien llama, así que no hay nada que resolver distinto ahí.
   */
  @Post('transcribe')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER, UserRole.SUPER_ADMIN)
  // Cada transcripción cuesta dinero: se limita por si el micrófono se queda pulsado.
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async transcribe(
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<{ text: string }>>> {
    const apiResponse = new ApiResponseBuilder<{ text: string }>();

    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const mimeType = req.headers['content-type'] ?? 'audio/webm';

    const result = await this.mediaProcessingService.transcribeDictation({
      buffer,
      mimeType,
      policy: WEB_DICTATION_POLICY,
    });

    if (result.status === 'PROCESSED') {
      return res
        .status(200)
        .json(
          apiResponse
            .setData({ text: result.text })
            .setMessage('Audio transcribed successfully')
            .setSuccess(true)
            .build(),
        );
    }

    // El mensaje viene de la política del workflow, así que el cliente puede
    // personalizarlo igual que hace con las notas de voz de WhatsApp.
    const status = result.status === 'REJECTED' ? 400 : 502;
    return res
      .status(status)
      .json(apiResponse.setMessage(result.message).setSuccess(false).build());
  }

  @Get('dashboard')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getDashboardData(
    @CurrentUser() user: UserPayload,
    @Query('cursor') cursor: string | null = null,
    @Query('pageSize', ParsePageSizePipe) pageSize: number,
    @Query('action') action: 'next' | 'prev' | null = null,
    @Query('status') status: string | undefined,
    @Query('isIntervened') isIntervened: string | undefined,
    @Query('needsFollowUp') needsFollowUp: string | undefined,
    @Query('workflowId') workflowId: string | undefined,
    @Query('userId') userId: string | undefined,
    @Query('prioritizeHitl', new DefaultValuePipe('true')) prioritizeHitl: string,
    @Query('channels') channels: string | undefined,
    @Query('search') search: string | undefined,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<PaginatedResponse<DashboardConversationDto>>>> {
    const apiResponse = new ApiResponseBuilder<PaginatedResponse<DashboardConversationDto>>();

    const paginatedResponse = await this.conversationsService.findAll({
      organizationId: user.organizationId,
      cursor: cursor,
      take: pageSize,
      paginationAction: action,
      status,
      isHumanInTheLoop:
        isIntervened === 'true' ? true : isIntervened === 'false' ? false : undefined,
      needsFollowUp:
        needsFollowUp === 'true' ? true : needsFollowUp === 'false' ? false : undefined,
      workflowId,
      userId,
      prioritizeHitl: prioritizeHitl !== 'false',
      channels: parseChannels(channels),
      // Un `?search=a&search=b` llega como arreglo; se ignora en vez de tronar el `trim`.
      search: typeof search === 'string' ? search : undefined,
    });

    const items: DashboardConversationDto[] = paginatedResponse.items.map((c) => ({
      id: c.id,
      title: c.title,
      channel: c.channel,
      status: c.status,
      isHumanInTheLoop: c.isHumanInTheLoop,
      needsFollowUp: c.needsFollowUp,
      followUpReason: c.followUpReason,
      endUserPhoneNumber: c.endUserPhoneNumber ?? null,
      whatsappBusinessPhoneNumber: c.whatsappBusinessPhoneNumber ?? null,
      endUserName: c.endUserName ?? null,
      endUserBlockedAt: c.endUserBlockedAt ?? null,
      messengerPageName: c.messengerPageName ?? null,
      messengerSenderId: c.messengerSenderId ?? null,
      messageCount: c.messageCount,
      lastMessageAt: c.lastMessageAt,
      lastMessagePreview: c.lastMessagePreview ?? null,
      lastMessageAuthor: c.lastMessageAuthor ?? null,
      closedAt: c.closedAt,
      workflowId: c.workflowId,
      userId: c.userId,
      isInternal: !!c.userId,
      organizationId: c.organizationId,
    }));

    apiResponse
      .setData({
        ...paginatedResponse,
        items: items,
      })
      .setMessage('Dashboard conversations data retrieved successfully')
      .setSuccess(true);
    return res.status(200).json(apiResponse.build());
  }

  @Get('stats')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getStats(
    @CurrentUser() user: UserPayload,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<ConversationStatsDto>>> {
    const apiResponse = new ApiResponseBuilder<ConversationStatsDto>();
    const stats = await this.conversationsService.getStats(user.organizationId);
    apiResponse
      .setData(stats)
      .setMessage('Conversation stats retrieved successfully')
      .setSuccess(true);
    return res.status(200).json(apiResponse.build());
  }

  @Get(':id')
  @Audit('view', 'conversations', { dedupeMinutes: 10 })
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getById(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<ConversationDetailDto>>> {
    const apiResponse = new ApiResponseBuilder<ConversationDetailDto>();

    const conversation = await this.conversationsService.findOne(user.organizationId, id);
    if (!conversation) {
      throw new NotFoundException(`Conversation with ID ${id} not found`);
    }

    const detailDto: ConversationDetailDto = {
      id: conversation.id,
      title: conversation.title,
      channel: conversation.channel,
      status: conversation.status,
      isHumanInTheLoop: conversation.isHumanInTheLoop,
      needsFollowUp: conversation.needsFollowUp,
      followUpReason: conversation.followUpReason,
      endUserPhoneNumber: conversation.endUserPhoneNumber ?? null,
      endUserName: conversation.endUserName ?? null,
      messengerPageName: conversation.messengerPageName ?? null,
      messageCount: conversation.messageCount,
      lastMessageAt: conversation.lastMessageAt,
      createdAt: conversation.createdAt,
      closedAt: conversation.closedAt,
      workflowId: conversation.workflowId,
      userId: conversation.userId,
      endUserId: conversation.endUserId,
      endUserBlockedAt: conversation.endUserBlockedAt ?? null,
      endUserBlockedReason: conversation.endUserBlockedReason ?? null,
      timezone: conversation.timezone,
      scheduledEventsEnabled: conversation.scheduledEventsEnabled,
      messages: conversation.messages.map((msg) => {
        // De la metadata solo sale lo que el panel pinta: los botones o la lista con que el
        // mensaje llegó por WhatsApp. El resto (origen, marcas de intervención) es interno.
        // Las imágenes de catálogo salen solo con su descripción: el panel las pide por su
        // posición a `GET :id/messages/:messageId/images/:index`, que vuelve a validar todo.
        const interactive = interactiveOf(msg.metadata);
        const images = imagesOf(msg.metadata);
        const metadata = {
          ...(interactive && { interactive }),
          ...(images.length > 0 && { images: images.map((image) => ({ caption: image.caption })) }),
        };
        return {
          id: msg.id,
          role: msg.role,
          content: msg.content,
          createdAt: msg.createdAt,
          attachments: msg.attachments,
          ...(Object.keys(metadata).length > 0 && { metadata }),
        };
      }),
    };

    apiResponse
      .setData(detailDto)
      .setMessage('Conversation retrieved successfully')
      .setSuccess(true);

    return res.status(200).json(apiResponse.build());
  }

  /**
   * Una imagen de catálogo que el agente envió en este mensaje, para el historial. Si ya no está
   * en el catálogo (se reemplazó, se borró la fila o se vació), responde 404 y el panel lo dice.
   */
  @Get(':id/messages/:messageId/images/:index')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  @Throttle({ default: { limit: 600, ttl: 60000 } })
  async messageImage(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Param('messageId') messageId: string,
    @Param('index', ParseIntPipe) index: number,
    @Res() res: Response,
  ): Promise<void> {
    const images = await this.conversationsService.findMessageImages(
      user.organizationId,
      id,
      messageId,
    );
    const image = images[index];
    if (!image) {
      throw new NotFoundException('Imagen no encontrada');
    }

    sendStoredImage(res, await this.datasetImagesService.openSent(user.organizationId, image));
  }

  @Patch(':id')
  @Audit('update', 'conversations')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async update(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() dto: UpdateConversationDto,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<unknown>>> {
    const apiResponse = new ApiResponseBuilder<unknown>();

    const conversation = await this.conversationsService.update(user.organizationId, id, dto);

    apiResponse
      .setData(conversation)
      .setMessage('Conversation updated successfully')
      .setSuccess(true);

    return res.status(200).json(apiResponse.build());
  }

  @Delete(':id')
  @Audit('delete', 'conversations')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async remove(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<unknown>>> {
    const apiResponse = new ApiResponseBuilder<unknown>();

    await this.conversationsService.remove(user.organizationId, id);

    apiResponse.setMessage('Conversation deleted successfully').setSuccess(true);

    return res.status(200).json(apiResponse.build());
  }
}

/** `metadata.images` del mensaje: las imágenes de catálogo que mandó el agente. */
function imagesOf(metadata: unknown): MessageImage[] {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return [];
  const images = (metadata as { images?: unknown }).images;
  return Array.isArray(images) ? (images as MessageImage[]) : [];
}

/** `metadata.interactive` del mensaje, si la tiene. La forma la valida el panel al pintarla. */
function interactiveOf(metadata: unknown): MessageInteractive | undefined {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  const interactive = (metadata as { interactive?: unknown }).interactive;
  return interactive && typeof interactive === 'object'
    ? (interactive as MessageInteractive)
    : undefined;
}
