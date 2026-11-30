import { unwrapData } from '@/lib/api/unwrap-data';
import ApiRequestManager from '../../../api-request-manager';
import { ApiResponse, AuditActorScope, AuditLogListResult } from '@tesseract/types';

export interface AdminAuditLogsQuery {
  organizationId?: string;
  scope?: AuditActorScope;
  result?: 'success' | 'failure';
  search?: string;
  page?: number;
  limit?: number;
}

class AuditLogsAdminApi {
  public apiRequestManager: ApiRequestManager;
  private static BASE_URL = '/admin/audit-logs';

  constructor() {
    this.apiRequestManager = ApiRequestManager.getInstance();
  }

  public async list(query: AdminAuditLogsQuery = {}): Promise<AuditLogListResult> {
    const params = new URLSearchParams();
    if (query.organizationId) params.append('organizationId', query.organizationId);
    if (query.scope) params.append('scope', query.scope);
    if (query.result) params.append('result', query.result);
    if (query.search) params.append('search', query.search);
    if (query.page) params.append('page', query.page.toString());
    if (query.limit) params.append('limit', query.limit.toString());
    const qs = params.toString();

    const result = await this.apiRequestManager.get<ApiResponse<AuditLogListResult>>(
      `${AuditLogsAdminApi.BASE_URL}${qs ? `?${qs}` : ''}`,
    );
    return unwrapData(result);
  }
}

export default AuditLogsAdminApi;
