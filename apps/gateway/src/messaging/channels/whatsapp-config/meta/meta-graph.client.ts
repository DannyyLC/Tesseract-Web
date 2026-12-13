import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { firstValueFrom } from 'rxjs';
import { MetaTransporter } from '../transporters/meta.transporter';
import { RawRemoteTemplate } from '../templates/remote-template';

interface GraphPage<T> {
  data?: T[];
  paging?: { cursors?: { after?: string }; next?: string };
}

/** Máximo que acepta Graph por página en estos edges. */
const PAGE_LIMIT = 100;
/** Tope de páginas: evita un bucle sin fin si `paging` viniera mal. 2 000 plantillas sobran. */
const MAX_PAGES = 20;

const TEMPLATE_FIELDS =
  'id,name,language,status,category,parameter_format,components,rejected_reason';

/**
 * Llamadas a la Graph API con el token de un número del conector `meta` (el de nuestra app). Son
 * las que cuentan como uso de `whatsapp_business_management` en la App Review: lo que pasa por
 * YCloud usa la app de YCloud. Solo habla HTTP; quien llama descifra el token y valida la WABA.
 */
@Injectable()
export class MetaGraphClient {
  constructor(private readonly httpService: HttpService) {}

  /** Plantillas de la WABA (`GET /{waba}/message_templates`), paginando con el cursor. */
  async listTemplates(wabaId: string, accessToken: string): Promise<RawRemoteTemplate[]> {
    return this.listAll<RawRemoteTemplate>(`${wabaId}/message_templates`, accessToken, {
      fields: TEMPLATE_FIELDS,
    });
  }

  /**
   * Crea una plantilla en la WABA (`POST /{waba}/message_templates`). Meta la manda a revisión y
   * responde con su id, su estado (casi siempre `PENDING`) y la categoría que le asignó.
   */
  async createTemplate(
    wabaId: string,
    accessToken: string,
    template: Record<string, unknown>,
  ): Promise<{ id?: string; status?: string; category?: string }> {
    const { data } = await firstValueFrom(
      this.httpService.post<{ id?: string; status?: string; category?: string }>(
        `${MetaTransporter.api_base_url}/${wabaId}/message_templates`,
        template,
        { headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' } },
      ),
    );
    return data;
  }

  /**
   * Edita una plantilla (`POST /{template_id}`). Los `components` reemplazan todos los anteriores y
   * la plantilla vuelve a revisión. Meta solo responde `{ success: true }`.
   */
  async editTemplate(
    templateId: string,
    accessToken: string,
    edit: Record<string, unknown>,
  ): Promise<{ success?: boolean }> {
    const { data } = await firstValueFrom(
      this.httpService.post<{ success?: boolean }>(
        `${MetaTransporter.api_base_url}/${encodeURIComponent(templateId)}`,
        edit,
        { headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' } },
      ),
    );
    return data;
  }

  /** Ids de los números de la WABA (`GET /{waba}/phone_numbers`). */
  async listPhoneNumberIds(wabaId: string, accessToken: string): Promise<string[]> {
    const numbers = await this.listAll<{ id?: string }>(`${wabaId}/phone_numbers`, accessToken, {
      fields: 'id',
    });
    return numbers.map((number) => number.id).filter((id): id is string => Boolean(id));
  }

  /**
   * Recorre un edge pidiendo la página siguiente con `after`. No se sigue `paging.next` tal cual:
   * es una URL armada por el servidor y trae el token en el query string.
   */
  private async listAll<T>(
    path: string,
    accessToken: string,
    params: Record<string, string>,
  ): Promise<T[]> {
    const items: T[] = [];
    let after: string | undefined;

    for (let page = 0; page < MAX_PAGES; page++) {
      const { data } = await firstValueFrom(
        this.httpService.get<GraphPage<T>>(`${MetaTransporter.api_base_url}/${path}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          params: { ...params, limit: PAGE_LIMIT, ...(after && { after }) },
        }),
      );
      items.push(...(data.data ?? []));

      after = data.paging?.next ? data.paging.cursors?.after : undefined;
      if (!after) break;
    }
    return items;
  }
}
