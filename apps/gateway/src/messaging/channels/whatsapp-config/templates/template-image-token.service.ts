import {
  CanActivate,
  ExecutionContext,
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';

/**
 * Credencial con la que la tool `send_bulk_whatsapp` pide, justo antes de enviar, la imagen del
 * header de una plantilla: la de una fila del catálogo o la predeterminada de la plantilla.
 *
 * Mismo patrón que `DatasetTokenService`: el alcance (organización, workflow y número) sale del
 * token, nunca del body, así que el modelo solo puede nombrar plantillas de su número e imágenes de
 * los catálogos conectados a su workflow.
 *
 * Firma con el secreto de los catálogos porque da acceso a lo mismo, sus imágenes. La audiencia
 * propia impide usar un token en lugar del otro.
 */
export interface TemplateImageTokenClaims {
  organizationId: string;
  workflowId: string;
  whatsAppConfigId: string;
}

const AUDIENCE = 'template-header-image';
/** Margen sobre el timeout del workflow, para que el token no expire a media conversación. */
const TTL_MARGIN_SECONDS = 300;

@Injectable()
export class TemplateImageTokenService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  private get secret(): string {
    const secret = this.configService.get<string>('DATASET_TOKEN_SECRET');
    if (!secret) {
      throw new InternalServerErrorException('DATASET_TOKEN_SECRET no está configurado');
    }
    return secret;
  }

  async sign(claims: TemplateImageTokenClaims, workflowTimeoutSeconds: number): Promise<string> {
    return this.jwtService.signAsync(claims, {
      secret: this.secret,
      expiresIn: workflowTimeoutSeconds + TTL_MARGIN_SECONDS,
      audience: AUDIENCE,
    });
  }

  verify(token: string): TemplateImageTokenClaims {
    try {
      const payload = this.jwtService.verify<TemplateImageTokenClaims>(token, {
        secret: this.secret,
        audience: AUDIENCE,
      });

      if (!payload.organizationId || !payload.workflowId || !payload.whatsAppConfigId) {
        throw new UnauthorizedException('Token de imagen de plantilla incompleto');
      }

      return payload;
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Token de imagen de plantilla inválido o expirado');
    }
  }
}

export interface TemplateImageRequest extends Request {
  templateImageClaims?: TemplateImageTokenClaims;
}

/** Claims que dejó `TemplateImageAccessGuard`. Falla cerrado si una ruta se quedó sin el guard. */
export function templateImageClaimsOf(request: TemplateImageRequest): TemplateImageTokenClaims {
  if (!request.templateImageClaims) {
    throw new UnauthorizedException('Falta el token de imagen de plantilla');
  }
  return request.templateImageClaims;
}

@Injectable()
export class TemplateImageAccessGuard implements CanActivate {
  constructor(private readonly tokenService: TemplateImageTokenService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<TemplateImageRequest>();
    const header = request.headers.authorization ?? '';

    if (!header.startsWith('Bearer ')) {
      throw new UnauthorizedException('Falta el token de imagen de plantilla');
    }

    request.templateImageClaims = this.tokenService.verify(header.slice('Bearer '.length));
    return true;
  }
}
