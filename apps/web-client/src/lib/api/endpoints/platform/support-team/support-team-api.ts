import { unwrapData } from '@/lib/api/unwrap-data';
import ApiRequestManager from '../../../api-request-manager';
import { ApiResponse } from '@tesseract/types';

export interface SupportTeamMember {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  twoFactorEnabled: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  /** La cuenta de las variables de entorno: de emergencia, no se puede quitar desde el panel. */
  isEmergencyAccount: boolean;
  isSelf: boolean;
}

export interface SupportTeamInvitation {
  id: string;
  name: string;
  email: string;
  invitedByName: string | null;
  expiresAt: string;
  isExpired: boolean;
  createdAt: string;
}

export interface SupportTeam {
  members: SupportTeamMember[];
  invitations: SupportTeamInvitation[];
}

/**
 * Equipo de soporte (super admin). Invitar, desactivar, reactivar y quitar piden confirmar con el
 * segundo factor: el interceptor lo resuelve solo, aquí no hay nada que hacer.
 */
class SupportTeamApi {
  public apiRequestManager: ApiRequestManager;
  private static BASE_URL = '/admin/team';

  constructor() {
    this.apiRequestManager = ApiRequestManager.getInstance();
  }

  public async getTeam(): Promise<SupportTeam> {
    const result = await this.apiRequestManager.get<ApiResponse<SupportTeam>>(SupportTeamApi.BASE_URL);
    return unwrapData(result);
  }

  public async invite(email: string, name: string): Promise<SupportTeamInvitation> {
    const result = await this.apiRequestManager.post<ApiResponse<SupportTeamInvitation>>(
      `${SupportTeamApi.BASE_URL}/invitations`,
      { email, name },
    );
    return unwrapData(result);
  }

  public async cancelInvitation(id: string): Promise<void> {
    await this.apiRequestManager.delete(`${SupportTeamApi.BASE_URL}/invitations/${id}`);
  }

  public async deactivate(userId: string): Promise<void> {
    await this.apiRequestManager.post(`${SupportTeamApi.BASE_URL}/${userId}/deactivate`, {});
  }

  public async reactivate(userId: string): Promise<void> {
    await this.apiRequestManager.post(`${SupportTeamApi.BASE_URL}/${userId}/reactivate`, {});
  }

  public async remove(userId: string): Promise<void> {
    await this.apiRequestManager.delete(`${SupportTeamApi.BASE_URL}/${userId}`);
  }
}

export default SupportTeamApi;
