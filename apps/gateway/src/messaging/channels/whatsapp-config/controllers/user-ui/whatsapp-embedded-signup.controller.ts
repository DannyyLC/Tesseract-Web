import { WorkflowsService } from '@/automation/workflows/workflows.service';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { Audit } from '@/platform/audit/audit.decorator';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Inject,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiResponse,
  ApiResponseBuilder,
  UserRole,
  WhatsAppEmbeddedSignupLink,
  WhatsAppOnboardingSessionView,
} from '@tesseract/types';
import { Response } from 'express';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { ErrorCode } from '@/platform/common/exceptions/base/error-codes.enum';
import { httpErrorDetail } from '@/platform/common/utils/error-message';
import { ClaimOnboardingWabaDto } from '../../embedded-signup/dto/claim-onboarding-waba.dto';
import { CreateEmbeddedSignupLinkDto } from '../../embedded-signup/dto/create-embedded-signup-link.dto';
import { WhatsappEmbeddedSignupService } from '../../embedded-signup/whatsapp-embedded-signup.service';
import { YCloudPartnerEventsService } from '../../embedded-signup/ycloud-partner-events.service';
import { WhatsappConfigService } from '../../whatsapp-config.service';

/**
 * Alta de números por Embedded Signup (YCloud Partner Direct Link, botón del SDK). La UI pide un
 * link, lo abre con `YCloudOnboarding.open`, reporta la WABA que el SDK le entrega al terminar y
 * consulta la sesión hasta que el webhook confirma.
 */
@Controller('whatsapp-config/embedded-signup')
@UseGuards(JwtAuthGuard, RolesGuard)
export class WhatsappEmbeddedSignupController {
  constructor(
    private readonly embeddedSignup: WhatsappEmbeddedSignupService,
    private readonly partnerEvents: YCloudPartnerEventsService,
    private readonly workflowsService: WorkflowsService,
    private readonly whatsappConfigService: WhatsappConfigService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  @Post('links')
  @Audit('create', 'whatsapp-config/embedded-signup')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async createLink(
    @CurrentUser() currUser: UserPayload,
    @Body() body: CreateEmbeddedSignupLinkDto,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<WhatsAppEmbeddedSignupLink | null>>> {
    const apiResponse = new ApiResponseBuilder<WhatsAppEmbeddedSignupLink | null>();

    // El id llega del body: el workflow tiene que ser de esta organización.
    const workflow = await this.workflowsService.getRoutingState(
      currUser.organizationId,
      body.workflowId,
    );
    if (!workflow) {
      apiResponse
        .setStatusCode(HttpStatus.BAD_REQUEST)
        .setData(null)
        .setMessage('Workflow not found in this organization');
      return res.status(HttpStatus.BAD_REQUEST).json(apiResponse.build());
    }

    // Tope de números del plan. Se vuelve a revisar al confirmar el alta (otra sesión pudo ocupar
    // el lugar mientras tanto); aquí evita mandar al cliente a Meta para nada. Con el tope lleno
    // todavía se deja pasar si hay números desconectados: reconectarlos no ocupa lugar, y si en la
    // ventana elige uno nuevo, el alta falla con el mismo motivo al confirmarse.
    const quota = await this.whatsappConfigService.getNumberQuota(currUser.organizationId);
    if (quota.limit !== -1 && quota.used >= quota.limit && quota.disconnected === 0) {
      apiResponse
        .setStatusCode(HttpStatus.FORBIDDEN)
        .setData(null)
        .setMessage('WhatsApp number limit reached');
      // Con código propio: el front no debe tomarlo por un "sin permiso" genérico.
      return res
        .status(HttpStatus.FORBIDDEN)
        .json({ ...apiResponse.build(), errorCode: ErrorCode.WHATSAPP_NUMBER_LIMIT_REACHED });
    }

    try {
      const link = await this.embeddedSignup.createLink({
        organizationId: currUser.organizationId,
        workflowId: body.workflowId,
        requestedByUserId: currUser.sub,
        onboardingType: body.onboardingType,
        locale: body.locale,
      });
      apiResponse
        .setStatusCode(HttpStatus.CREATED)
        .setData(link)
        .setMessage('Onboarding link created');
      return res.status(HttpStatus.CREATED).json(apiResponse.build());
    } catch (error) {
      this.logger.error('No se pudo crear el link de Embedded Signup en YCloud', {
        organizationId: currUser.organizationId,
        error: httpErrorDetail(error),
      });
      apiResponse
        .setStatusCode(HttpStatus.BAD_GATEWAY)
        .setData(null)
        .setMessage('Could not create the onboarding link');
      return res.status(HttpStatus.BAD_GATEWAY).json(apiResponse.build());
    }
  }

  /**
   * El navegador reporta la WABA que el SDK le entregó con `CONNECTED`. Es lo que permite al
   * webhook saber a qué sesión pertenece la vinculación (el `partnerCustomerId` es uno solo).
   */
  @Post('sessions/:id/claim')
  @Audit('link', 'whatsapp-config/embedded-signup', { resourceIdParam: 'id' })
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async claimWaba(
    @CurrentUser() currUser: UserPayload,
    @Param('id') id: string,
    @Body() body: ClaimOnboardingWabaDto,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<WhatsAppOnboardingSessionView | null>>> {
    const apiResponse = new ApiResponseBuilder<WhatsAppOnboardingSessionView | null>();
    const result = await this.embeddedSignup.claimWaba(currUser.organizationId, id, body);
    if (!result.ok) {
      const status = result.reason === 'not-found' ? HttpStatus.NOT_FOUND : HttpStatus.CONFLICT;
      apiResponse
        .setStatusCode(status)
        .setData(null)
        .setMessage(
          result.reason === 'not-found'
            ? 'Onboarding session not found'
            : 'Onboarding session already claimed another WhatsApp Business Account',
        );
      return res.status(status).json(apiResponse.build());
    }
    // Si YCloud ya muestra la WABA vinculada (p. ej. un alta repetida, que no vuelve a mandar el
    // webhook), se cierra aquí mismo. Nunca lanza.
    let claimed = result.session;
    if (claimed.status === 'PENDING') {
      if (await this.partnerEvents.reconcileSession(currUser.organizationId, id, { force: true })) {
        claimed = (await this.embeddedSignup.getSession(currUser.organizationId, id)) ?? claimed;
      }
    }
    apiResponse.setStatusCode(HttpStatus.OK).setData(claimed).setMessage('WABA claimed');
    return res.status(HttpStatus.OK).json(apiResponse.build());
  }

  @Get('sessions/:id')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async getSession(
    @CurrentUser() currUser: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<Response<ApiResponse<WhatsAppOnboardingSessionView | null>>> {
    const apiResponse = new ApiResponseBuilder<WhatsAppOnboardingSessionView | null>();
    let session = await this.embeddedSignup.getSession(currUser.organizationId, id);
    // Mientras la UI espera, se le pregunta a YCloud de vez en cuando (no en cada sondeo) por si
    // el webhook no llega. Nunca lanza.
    if (
      session?.status === 'PENDING' &&
      (await this.partnerEvents.reconcileSession(currUser.organizationId, id))
    ) {
      session = await this.embeddedSignup.getSession(currUser.organizationId, id);
    }
    if (!session) {
      apiResponse
        .setStatusCode(HttpStatus.NOT_FOUND)
        .setData(null)
        .setMessage('Onboarding session not found');
      return res.status(HttpStatus.NOT_FOUND).json(apiResponse.build());
    }
    apiResponse
      .setStatusCode(HttpStatus.OK)
      .setData(session)
      .setMessage('Onboarding session retrieved');
    return res.status(HttpStatus.OK).json(apiResponse.build());
  }
}
