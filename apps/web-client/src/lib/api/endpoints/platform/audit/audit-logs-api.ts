import { unwrapData } from '@/lib/api/unwrap-data';
import ApiRequestManager from '../../../api-request-manager';
import { ApiResponse, AuditActorScope, OrganizationAuditLogListResult } from '@tesseract/types';

export interface AuditLogsQuery {
  scope?: AuditActorScope;
  result?: 'success' | 'failure';
  search?: string;
  /** Inicio del rango (ISO 8601, incluido). */
  from?: string;
  /** Fin del rango (ISO 8601, incluido). */
  to?: string;
  page?: number;
  limit?: number;
}

/** Bitácora de la organización de la sesión. No recibe `organizationId`: lo pone el servidor. */
class AuditLogsApi {
  public apiRequestManager: ApiRequestManager;
  private static BASE_URL = '/audit-logs';

  constructor() {
    this.apiRequestManager = ApiRequestManager.getInstance();
  }

  public async list(query: AuditLogsQuery = {}): Promise<OrganizationAuditLogListResult> {
    const params = new URLSearchParams();
    if (query.scope) params.append('scope', query.scope);
    if (query.result) params.append('result', query.result);
    if (query.search) params.append('search', query.search);
    if (query.from) params.append('from', query.from);
    if (query.to) params.append('to', query.to);
    if (query.page) params.append('page', query.page.toString());
    if (query.limit) params.append('limit', query.limit.toString());
    const qs = params.toString();

    const result = await this.apiRequestManager.get<ApiResponse<OrganizationAuditLogListResult>>(
      `${AuditLogsApi.BASE_URL}${qs ? `?${qs}` : ''}`,
    );
    return unwrapData(result);
  }
}

export default AuditLogsApi;
