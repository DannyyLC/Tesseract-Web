import { ParsePageSizePipe } from '@/platform/common/pipes/parse-page-size.pipe';
import {
  Controller,
  Post,
  Get,
  Delete,
  Patch,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiKeysService } from '../../api-keys.service';
import { CreateApiKeyDto } from '../../dto/create-api-key.dto';
import { UpdateApiKeyDto } from '../../dto/update-api-key.dto';
import { ApiKeyResponseDto, ApiKeyListDto } from '../../dto/response-api-key.dto';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { UserPayload } from '@/platform/common/types/user-payload.type';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { PaginatedResponse, UserRole } from '@tesseract/types';
import { Audit } from '@/platform/audit/audit.decorator';

/**
 * Controller de API Keys
 * Maneja la creación, listado, eliminación y activación/desactivación de API Keys
 */
@Controller('api-keys')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ApiKeysController {
  constructor(private readonly apiKeysService: ApiKeysService) {}

  /**
   * POST /api-keys
   * Crea un nuevo API Key para la organización
   */
  @Post()
  @Audit('create', 'api-keys')
  @HttpCode(HttpStatus.CREATED)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async create(
    @CurrentUser() user: UserPayload,
    @Body() createDto: CreateApiKeyDto,
  ): Promise<ApiKeyResponseDto> {
    return this.apiKeysService.create(user.organizationId, createDto);
  }

  /**
   * GET /api-keys
   * Lista los API Keys de la organización, paginados por cursor.
   * Con `workflowId` se acota a los de un workflow, que es lo que consume su página de detalle.
   */
  @Get()
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async findAll(
    @CurrentUser() user: UserPayload,
    @Query('cursor') cursor: string | null = null,
    @Query('pageSize', ParsePageSizePipe) pageSize: number,
    @Query('action') action: 'next' | 'prev' | null = null,
    @Query('workflowId') workflowId?: string,
    @Query('search') search?: string,
  ): Promise<PaginatedResponse<ApiKeyListDto>> {
    return this.apiKeysService.findAll(user.organizationId, cursor, pageSize, action, {
      workflowId,
      search,
    });
  }

  /**
   * GET /api-keys/:id
   * Obtiene detalles de un API Key específico
   */
  @Get(':id')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async findOne(@CurrentUser() user: UserPayload, @Param('id') id: string): Promise<ApiKeyListDto> {
    return this.apiKeysService.findOne(user.organizationId, id);
  }

  /**
   * DELETE /api-keys/:id
   * Elimina un API Key (soft delete)
   */
  @Delete(':id')
  @Audit('delete', 'api-keys')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  async delete(@CurrentUser() user: UserPayload, @Param('id') id: string) {
    return this.apiKeysService.delete(user.organizationId, id);
  }

  /**
   * PATCH /api-keys/:id
   * Actualiza un API Key (nombre, descripción y/o estado activo)
   */
  @Patch(':id')
  @Audit('update', 'api-keys')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async update(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() updateDto: UpdateApiKeyDto,
  ): Promise<ApiKeyListDto> {
    return this.apiKeysService.update(user.organizationId, id, updateDto);
  }
}
