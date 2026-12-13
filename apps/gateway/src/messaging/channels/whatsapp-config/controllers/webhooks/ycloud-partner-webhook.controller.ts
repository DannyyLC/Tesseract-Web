import { Body, Controller, Headers, Post, Req, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { YCloudPartnerEventsService } from '../../embedded-signup/ycloud-partner-events.service';

/**
 * Webhook de eventos de partner de YCloud: `whatsapp.business_account.updated` (confirma las altas
 * por Embedded Signup) y `whatsapp.template.reviewed` / `whatsapp.template.category_updated`
 * (estado de las plantillas). Va separado del de mensajes porque es otro endpoint en YCloud, con
 * su propio secreto, y su lógica no comparte nada con la ventana de mensajes. Los eventos de
 * plantilla se suscriben en ESTE endpoint: en el de mensajes se ignorarían.
 *
 * Público por diseño (YCloud no manda credenciales): lo protege la firma HMAC y la
 * deduplicación. Sin throttle por la misma razón que el webhook de mensajes: todas las entregas
 * salen de pocas IPs de YCloud.
 */
@Controller('whatsapp-config')
export class YCloudPartnerWebhookController {
  constructor(private readonly partnerEvents: YCloudPartnerEventsService) {}

  @SkipThrottle()
  @Post('ycloud-partner-webhook')
  async handle(
    @Req() req: Request & { rawBody?: Buffer },
    @Body() body: unknown,
    @Headers('ycloud-signature') signature: string | undefined,
    @Res() res: Response,
  ): Promise<Response> {
    const outcome = await this.partnerEvents.processWebhook(req.rawBody, signature, body);
    return res.status(outcome.status).send(outcome.body);
  }
}
