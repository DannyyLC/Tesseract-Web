import { unwrapData } from '@/lib/api/unwrap-data';
import ApiRequestManager from '../../../api-request-manager';
import { ApiResponse } from '@tesseract/types';

/** Aceptar una invitación al equipo de soporte. Público: quien la abre aún no tiene cuenta. */
class SupportInvitationsApi {
  public apiRequestManager: ApiRequestManager;
  private static BASE_URL = '/support-invitations';

  constructor() {
    this.apiRequestManager = ApiRequestManager.getInstance();
  }

  public async preview(token: string): Promise<{ email: string; name: string }> {
    const result = await this.apiRequestManager.post<ApiResponse<{ email: string; name: string }>>(
      `${SupportInvitationsApi.BASE_URL}/preview`,
      { token },
    );
    return unwrapData(result);
  }

  public async accept(token: string, email: string, password: string): Promise<{ email: string }> {
    const result = await this.apiRequestManager.post<ApiResponse<{ email: string }>>(
      `${SupportInvitationsApi.BASE_URL}/accept`,
      { token, email, password },
    );
    return unwrapData(result);
  }
}

export default SupportInvitationsApi;
