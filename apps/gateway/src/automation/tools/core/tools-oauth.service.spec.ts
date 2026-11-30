import { BadRequestException } from '@nestjs/common';
import { ToolsOauthService } from './tools-oauth.service';

/**
 * La URL de OAuth de Google solo se arma para herramientas de Google. Una de plataforma
 * (eventos programados) no tiene scopes: la URL salía con `scope=` vacío y Google respondía
 * "Missing required parameter: scope" frente al cliente.
 */
describe('ToolsOauthService · generateGoogleAuthUrl', () => {
  const config = {
    get: jest.fn((key: string) =>
      key === 'GOOGLE_CLIENT_ID' ? 'client-id' : 'https://api.test/api/tools/oauth/callback',
    ),
  };
  const prisma = { tenantTool: { findUnique: jest.fn() } };
  const oauthState = { sign: jest.fn().mockResolvedValue('signed-state') };
  const service = new ToolsOauthService(config as any, prisma as any, oauthState as any);

  const toolWith = (provider: string, scopes: string[] = []) => ({
    id: 'tool-1',
    allowedFunctions: null,
    toolCatalog: {
      provider,
      functions: [{ functionName: 'fn', oauthScopes: scopes }],
    },
  });

  beforeEach(() => jest.clearAllMocks());

  it('rechaza una herramienta de plataforma sin firmar state ni armar URL', async () => {
    prisma.tenantTool.findUnique.mockResolvedValue(toolWith('platform'));

    await expect(service.generateGoogleAuthUrl('tool-1', 'org-1', 'user-1')).rejects.toThrow(
      BadRequestException,
    );
    expect(oauthState.sign).not.toHaveBeenCalled();
  });

  it('para Google arma la URL con los scopes de las funciones y el perfil básico', async () => {
    prisma.tenantTool.findUnique.mockResolvedValue(
      toolWith('google', ['https://www.googleapis.com/auth/calendar']),
    );

    const url = new URL(await service.generateGoogleAuthUrl('tool-1', 'org-1', 'user-1'));
    const scopes = url.searchParams.get('scope')?.split(' ') ?? [];

    expect(url.origin).toBe('https://accounts.google.com');
    expect(scopes).toEqual(
      expect.arrayContaining([
        'https://www.googleapis.com/auth/calendar',
        'https://www.googleapis.com/auth/userinfo.email',
      ]),
    );
    expect(url.searchParams.get('state')).toBe('signed-state');
  });
});
