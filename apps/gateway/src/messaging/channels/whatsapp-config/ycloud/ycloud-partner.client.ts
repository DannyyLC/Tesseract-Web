import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { WhatsAppOnboardingType, YCloudOnboardingLocale } from '@tesseract/types';
import { firstValueFrom } from 'rxjs';
import { RawRemoteTemplate } from '../templates/remote-template';
import { YCLOUD_API_BASE, ycloudHeaders } from './ycloud-api';

/** Respuesta de `POST /partner/embeddedSignup/links`. */
export interface YCloudOnboardingLink {
  /** Lleva el token en el fragmento (`#token=`): es una credencial temporal, no se loguea. */
  onboardingUrl: string;
  /** Unix en milisegundos. */
  expiresAt: number;
}

/** Lo que se usa de un `WhatsappPhoneNumber` de YCloud. */
export interface YCloudPhoneNumber {
  id: string;
  /** E.164, p. ej. `+16315551111`. Es lo que llega como `to` en los webhooks de mensajes. */
  phoneNumber: string;
  displayPhoneNumber?: string;
  wabaId: string;
  verifiedName?: string;
  status?: string;
}

interface YCloudPage<T> {
  offset: number;
  limit: number;
  length: number;
  items?: T[];
}

/** Máximo que acepta YCloud por página. */
const PAGE_LIMIT = 100;
/** Tope de páginas: una WABA admite pocas decenas de números; esto solo evita un bucle sin fin. */
const MAX_PAGES = 10;
/** Tope de páginas de plantillas: 2 000 sobran; evita un bucle sin fin. */
const MAX_TEMPLATE_PAGES = 20;

/** Lo que se usa de un `WhatsappTemplate` de YCloud: la forma de la Cloud API más su `wabaId`. */
export type YCloudTemplate = RawRemoteTemplate & { wabaId?: string };

/**
 * Cliente de la API de partner de YCloud (Partner Direct Link / Embedded Signup). Solo habla
 * HTTP: no sabe de organizaciones ni de workflows. Autentica con la llave de la cuenta de
 * partner (`Y_CLOUD_API_KEY`), la misma con la que se mandan los mensajes.
 */
@Injectable()
export class YCloudPartnerClient {
  constructor(private readonly httpService: HttpService) {}

  /**
   * Crea el link de alta. Va siempre del lado del servidor: la llave nunca sale al navegador.
   *
   * @param partnerCustomerId Id estable de nuestro lado, sin datos sensibles. YCloud lo devuelve
   *   en el webhook de vinculación, y es lo que liga la WABA con quien abrió el flujo.
   */
  async createOnboardingLink(params: {
    partnerCustomerId: string;
    onboardingType: WhatsAppOnboardingType;
    locale?: YCloudOnboardingLocale;
  }): Promise<YCloudOnboardingLink> {
    const { data } = await firstValueFrom(
      this.httpService.post<YCloudOnboardingLink>(
        `${YCLOUD_API_BASE}/partner/embeddedSignup/links`,
        params,
        { headers: ycloudHeaders() },
      ),
    );
    return data;
  }

  /** Todos los números de una WABA (`GET /whatsapp/phoneNumbers?filter.wabaId=`), paginando. */
  async listPhoneNumbers(wabaId: string): Promise<YCloudPhoneNumber[]> {
    const numbers: YCloudPhoneNumber[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { data } = await firstValueFrom(
        this.httpService.get<YCloudPage<YCloudPhoneNumber>>(
          `${YCLOUD_API_BASE}/whatsapp/phoneNumbers`,
          {
            headers: ycloudHeaders(),
            params: { 'filter.wabaId': wabaId, page, limit: PAGE_LIMIT },
          },
        ),
      );
      const items = data.items ?? [];
      numbers.push(...items);
      if (items.length < PAGE_LIMIT) break;
    }
    // El filtro es del lado de YCloud; se vuelve a aplicar por si lo ignora (p. ej. un parámetro
    // mal escrito devolvería los números de TODAS las WABA de la cuenta de partner).
    return numbers.filter((number) => number.wabaId === wabaId);
  }

  /**
   * Crea una plantilla en una WABA (`POST /whatsapp/templates`). YCloud la manda a revisión de Meta y
   * responde con la plantilla, ya con su `status` (casi siempre `PENDING`).
   */
  async createTemplate(template: Record<string, unknown> & { wabaId: string }): Promise<YCloudTemplate> {
    const { data } = await firstValueFrom(
      this.httpService.post<YCloudTemplate>(`${YCLOUD_API_BASE}/whatsapp/templates`, template, {
        headers: ycloudHeaders(),
      }),
    );
    return data;
  }

  /**
   * Edita una plantilla (`PATCH /whatsapp/templates/{waba}/{name}/{language}`). Los `components`
   * reemplazan todos los anteriores; YCloud no permite cambiar la categoría. Responde la plantilla.
   */
  async editTemplate(
    wabaId: string,
    name: string,
    language: string,
    edit: { components: unknown[] },
  ): Promise<YCloudTemplate> {
    const path = [wabaId, name, language].map(encodeURIComponent).join('/');
    const { data } = await firstValueFrom(
      this.httpService.patch<YCloudTemplate>(`${YCLOUD_API_BASE}/whatsapp/templates/${path}`, edit, {
        headers: ycloudHeaders(),
      }),
    );
    return data;
  }

  /** Plantillas de una WABA (`GET /whatsapp/templates?filter.wabaId=`), paginando. */
  async listTemplates(wabaId: string): Promise<YCloudTemplate[]> {
    const templates: YCloudTemplate[] = [];
    for (let page = 1; page <= MAX_TEMPLATE_PAGES; page++) {
      const { data } = await firstValueFrom(
        this.httpService.get<YCloudPage<YCloudTemplate>>(`${YCLOUD_API_BASE}/whatsapp/templates`, {
          headers: ycloudHeaders(),
          params: { 'filter.wabaId': wabaId, page, limit: PAGE_LIMIT },
        }),
      );
      const items = data.items ?? [];
      templates.push(...items);
      if (items.length < PAGE_LIMIT) break;
    }
    // Igual que con los números: sin este filtro, un parámetro ignorado traería las plantillas de
    // todas las WABA de la cuenta de partner y se importarían en el número equivocado.
    return templates.filter((template) => template.wabaId === wabaId);
  }
}
