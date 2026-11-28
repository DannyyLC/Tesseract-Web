/**
 * @file connect-integration-modal.spec.tsx
 * Solo las herramientas que piden credenciales del cliente van a OAuth. Las de plataforma
 * (eventos programados, datasets) se mandaban a Google con un scope vacío y Google las
 * rechazaba con "Missing required parameter: scope".
 */

import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { GetToolsDto } from '@tesseract/types';

const mockCreateTenantTool = jest.fn();
const mockRedirectToGoogleAuth = jest.fn();

jest.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

jest.mock('sonner', () => ({
  toast: { info: jest.fn(), error: jest.fn(), success: jest.fn() },
}));

jest.mock('@/components/ui/modal', () => ({
  Modal: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) =>
    isOpen ? <div>{children}</div> : null,
}));

jest.mock('@/components/ui/dynamic-icon', () => ({ DynamicIcon: () => null }));

jest.mock('@/hooks/automation/use-tenant-tools', () => ({
  useTenantToolMutations: () => ({
    createTenantTool: { mutateAsync: mockCreateTenantTool, isPending: false },
  }),
}));

jest.mock('@/lib/api/endpoints/root-api', () => ({
  __esModule: true,
  default: {
    getInstance: () => ({
      getToolsOauthApi: () => ({ redirectToGoogleAuth: mockRedirectToGoogleAuth }),
    }),
  },
}));

import { ConnectIntegrationModal } from './connect-integration-modal';

const catalogTool = (provider: string) =>
  ({
    id: 'catalog-1',
    toolName: 'scheduled_events',
    displayName: 'Eventos programados',
    provider,
    functions: [],
  }) as unknown as GetToolsDto;

describe('ConnectIntegrationModal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCreateTenantTool.mockResolvedValue({ id: 'tenant-tool-1' });
  });

  it('una herramienta de plataforma termina en el modal, sin pasar por Google', async () => {
    render(
      <ConnectIntegrationModal isOpen onClose={jest.fn()} catalogTool={catalogTool('platform')} />,
    );

    expect(screen.queryByText(/connectWith/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('finishSetup'));

    await waitFor(() => expect(screen.getByText('readyHeading')).toBeInTheDocument());
    expect(mockCreateTenantTool).toHaveBeenCalledTimes(1);
    expect(mockRedirectToGoogleAuth).not.toHaveBeenCalled();
  });

  it('responder_evento no se muestra, pero siempre se manda al crear', async () => {
    const tool = {
      ...catalogTool('platform'),
      functions: [
        { id: 'f1', functionName: 'crear_evento', displayName: 'Crear evento', isRequired: false },
        {
          id: 'f2',
          functionName: 'responder_evento',
          displayName: 'Responder evento',
          isRequired: true,
        },
      ],
    } as unknown as GetToolsDto;
    render(<ConnectIntegrationModal isOpen onClose={jest.fn()} catalogTool={tool} />);

    expect(screen.getByText('Crear evento')).toBeInTheDocument();
    expect(screen.queryByText('Responder evento')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('finishSetup'));

    await waitFor(() =>
      expect(mockCreateTenantTool).toHaveBeenCalledWith(
        expect.objectContaining({ allowedFunctions: ['crear_evento', 'responder_evento'] }),
      ),
    );
  });

  it('una herramienta de Google crea la instancia y redirige a OAuth', async () => {
    render(
      <ConnectIntegrationModal isOpen onClose={jest.fn()} catalogTool={catalogTool('google')} />,
    );

    fireEvent.click(screen.getByText(/connectWith/));

    await waitFor(() => expect(mockRedirectToGoogleAuth).toHaveBeenCalledWith('tenant-tool-1'));
    expect(screen.queryByText('readyHeading')).not.toBeInTheDocument();
  });
});
