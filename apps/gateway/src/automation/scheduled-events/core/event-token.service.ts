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
 * Credencial con la que la tool `scheduled_events` del servicio de agentes lee y escribe los
 * eventos de UNA conversación.
 *
 * Mismo patrón que `InterventionTokenService`: el alcance (organización, conversación, workflow)
 * sale del token, nunca del body, así que el modelo no puede tocar eventos de otra conversación.
 * `eventId` solo viene en los turnos que despertó un evento: es lo que habilita
 * `responder_evento`. Secreto propio (`EVENTS_TOKEN_SECRET`), sin respaldo en otro.
 */
export interface EventTokenClaims {
  organizationId: string;
  conversationId: string;
  workflowId: string;
  /** Presente solo en turnos de evento. */
  eventId?: string;
  /** Versión del evento al despertar: una respuesta de un turno viejo no pisa la vigente. */
  eventVersion?: number;
}

const AUDIENCE = 'scheduled-events';
/** Margen sobre el timeout del workflow, para que el token no expire a media conversación. */
const TTL_MARGIN_SECONDS = 300;

@Injectable()
export class EventTokenService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  private get secret(): string {
    const secret = this.configService.get<string>('EVENTS_TOKEN_SECRET');
    if (!secret) {
      throw new InternalServerErrorException('EVENTS_TOKEN_SECRET no está configurado');
    }
    return secret;
  }

  /** `true` si se pueden firmar tokens. Sin secreto, la tool simplemente no se ofrece. */
  isConfigured(): boolean {
    return Boolean(this.configService.get<string>('EVENTS_TOKEN_SECRET'));
  }

  async sign(claims: EventTokenClaims, workflowTimeoutSeconds: number): Promise<string> {
    return this.jwtService.signAsync(claims, {
      secret: this.secret,
      expiresIn: workflowTimeoutSeconds + TTL_MARGIN_SECONDS,
      audience: AUDIENCE,
    });
  }

  verify(token: string): EventTokenClaims {
    try {
      const payload = this.jwtService.verify<EventTokenClaims>(token, {
        secret: this.secret,
        audience: AUDIENCE,
      });

      if (!payload.organizationId || !payload.conversationId || !payload.workflowId) {
        throw new UnauthorizedException('Token de eventos incompleto');
      }

      return payload;
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Token de eventos inválido o expirado');
    }
  }
}

export interface EventToolRequest extends Request {
  eventClaims?: EventTokenClaims;
}

/** Claims que dejó `EventAccessGuard`. Falla cerrado si una ruta se quedó sin el guard. */
export function eventClaimsOf(request: EventToolRequest): EventTokenClaims {
  if (!request.eventClaims) {
    throw new UnauthorizedException('Falta el token de eventos');
  }
  return request.eventClaims;
}

@Injectable()
export class EventAccessGuard implements CanActivate {
  constructor(private readonly eventTokenService: EventTokenService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<EventToolRequest>();
    const header = request.headers.authorization ?? '';

    if (!header.startsWith('Bearer ')) {
      throw new UnauthorizedException('Falta el token de eventos');
    }

    request.eventClaims = this.eventTokenService.verify(header.slice('Bearer '.length));
    return true;
  }
}
