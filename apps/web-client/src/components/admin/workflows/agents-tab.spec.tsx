import React, { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { toast } from 'sonner';
import { AgentsTab } from './agents-tab';
import type { WorkflowConfig } from '@/lib/workflow-config/config-edit';
import type {
  AdminTenantTool,
  EditorContext,
} from '@/lib/api/endpoints/automation/workflows/workflows-admin-api';

// Traductor de prueba: la clave seguida de los valores interpolados.
jest.mock('next-intl', () => ({
  useTranslations: () => (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${Object.values(params).join(' ')}` : key,
}));

jest.mock('sonner', () => ({
  toast: { info: jest.fn(), error: jest.fn(), success: jest.fn() },
}));

// El editor de prompt no interviene en estas pruebas.
jest.mock('./prompt-editor', () => ({ PromptEditor: () => null }));

/**
 * El editor muestra lo que el modelo del agente permite configurar, con las capacidades
 * del catálogo (las mismas que usa el validador del gateway al guardar).
 */
const models: EditorContext['models'] = [
  {
    id: '1',
    modelName: 'claude-sonnet-5-5',
    provider: 'anthropic',
    tier: 'STANDARD',
    supportsTemperature: false,
    supportsPromptCache: false,
    allowedParams: {},
    params: [],
  },
  {
    id: '2',
    modelName: 'gpt-6.1-sol',
    provider: 'openai',
    tier: 'STANDARD',
    supportsTemperature: true,
    supportsPromptCache: false,
    allowedParams: { reasoning_effort: ['low', 'medium', 'high', 'xhigh'] },
    params: [
      { name: 'reasoning_effort', type: 'string', values: ['low', 'medium', 'high', 'xhigh'] },
    ],
  },
  {
    id: '3',
    modelName: 'gpt-6-luna',
    provider: 'openai',
    tier: 'BASIC',
    supportsTemperature: true,
    supportsPromptCache: false,
    allowedParams: { reasoning_effort: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] },
    params: [{ name: 'reasoning_effort', type: 'string', values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] }],
  },
  {
    id: '4',
    modelName: 'claude-haiku-5-5',
    provider: 'anthropic',
    tier: 'BASIC',
    supportsTemperature: false,
    supportsPromptCache: true,
    allowedParams: {},
    params: [{ name: 'prompt_cache', type: 'boolean', values: [] }],
  },
];

let latest: WorkflowConfig;

function Harness({
  agent,
  tenantTools = [],
}: {
  agent: Record<string, unknown>;
  tenantTools?: AdminTenantTool[];
}) {
  const [config, setConfig] = useState<WorkflowConfig>({
    type: 'agent',
    agents: { ventas: { system_prompt: 'SP', ...agent } },
  });
  latest = config;
  return (
    <AgentsTab
      config={config}
      onChange={(next) => {
        latest = next;
        setConfig(next);
      }}
      models={models}
      tenantTools={tenantTools}
    />
  );
}

const temperatureInput = () => screen.getByRole('spinbutton');

beforeEach(() => jest.clearAllMocks());

describe('AgentsTab — capacidades del modelo', () => {
  it('deshabilita temperature y lo avisa si el modelo no la acepta', () => {
    render(<Harness agent={{ model: 'claude-sonnet-5-5' }} />);

    expect(temperatureInput()).toBeDisabled();
    expect(screen.getByText('temperatureUnsupported')).toBeInTheDocument();
    expect(screen.queryByText('modelParamsTitle')).not.toBeInTheDocument();
  });

  it('ofrece un selector con los valores que declara el modelo y escribe model_params', async () => {
    render(<Harness agent={{ model: 'gpt-6.1-sol' }} />);

    expect(temperatureInput()).toBeEnabled();
    const select = screen.getByLabelText('reasoning_effort');
    expect(Array.from((select as HTMLSelectElement).options).map((o) => o.value)).toEqual([
      '',
      'low',
      'medium',
      'high',
      'xhigh',
    ]);

    await userEvent.selectOptions(select, 'high');

    expect(latest.agents?.ventas?.model_params).toEqual({ reasoning_effort: 'high' });
  });

  it('ofrece solo los valores que el modelo declara', () => {
    render(<Harness agent={{ model: 'gpt-6-luna', model_params: { reasoning_effort: 'none' } }} />);

    const select = screen.getByLabelText('reasoning_effort');
    expect(select.tagName).toBe('SELECT');
    expect(select).toHaveValue('none');
  });

  it('al cambiar a un modelo que no los acepta quita temperature y model_params y lo avisa', async () => {
    render(
      <Harness
        agent={{ model: 'gpt-6-luna', temperature: 1, model_params: { reasoning_effort: 'none' } }}
      />,
    );

    await userEvent.selectOptions(screen.getByDisplayValue(/gpt-6-luna/), 'claude-sonnet-5-5');

    expect(latest.agents?.ventas).toEqual({ system_prompt: 'SP', model: 'claude-sonnet-5-5' });
    expect(toast.info).toHaveBeenCalledWith(
      expect.stringContaining('temperature, model_params.reasoning_effort'),
    );
  });

  it('un config viejo con valores no aceptados se avisa y se quita solo al pedirlo', async () => {
    render(
      <Harness agent={{ model: 'gpt-6.1-sol', model_params: { reasoning_effort: 'none' } }} />,
    );

    // Abrir el editor no modifica el config.
    expect(latest.agents?.ventas?.model_params).toEqual({ reasoning_effort: 'none' });
    expect(screen.getByText(/notAcceptedByModel/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'removeNotAccepted' }));

    expect(latest.agents?.ventas?.model_params).toBeUndefined();
  });

  it('un parámetro booleano es una casilla: marcar escribe true y desmarcar borra la llave', async () => {
    render(<Harness agent={{ model: 'claude-haiku-5-5' }} />);

    const checkbox = screen.getByLabelText('prompt_cache');
    expect(checkbox).not.toBeChecked();

    await userEvent.click(checkbox);
    expect(latest.agents?.ventas?.model_params).toEqual({ prompt_cache: true });

    await userEvent.click(checkbox);
    expect(latest.agents?.ventas?.model_params).toBeUndefined();
  });

  it('al cambiar a un modelo sin caché quita prompt_cache', async () => {
    render(<Harness agent={{ model: 'claude-haiku-5-5', model_params: { prompt_cache: true } }} />);

    await userEvent.selectOptions(
      screen.getByDisplayValue(/claude-haiku-5-5/),
      'claude-sonnet-5-5',
    );

    expect(latest.agents?.ventas?.model_params).toBeUndefined();
  });

  it('borrar un agente pide confirmación antes de quitarlo', async () => {
    render(<Harness agent={{ model: 'gpt-6-luna' }} />);

    await userEvent.click(screen.getByRole('button', { name: /deleteButton/ }));

    // Hasta confirmar, el agente sigue en el config.
    expect(latest.agents?.ventas).toBeDefined();
    expect(screen.getByText(/confirmDeleteBody ventas/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'confirmDeleteButton' }));

    expect(latest.agents?.ventas).toBeUndefined();
  });
});

const CALC = '0d8ab548-ab7a-4b74-88fa-703f8b99ce75';
const CATALOG = 'e36e720e-05f3-423c-a5c8-c26720b52811';

const linkedTool = (id: string, displayName: string, status = 'CONNECTED'): AdminTenantTool => ({
  id,
  displayName,
  isConnected: status === 'CONNECTED',
  status,
  allowedFunctions: null,
  toolCatalog: { id: `cat-${id}`, toolName: displayName, displayName, icon: null, functions: [] },
});

const linked = [linkedTool(CALC, 'Calculadora'), linkedTool(CATALOG, 'Catálogo')];

describe('AgentsTab — tools del agente', () => {
  it('solo ofrece las integraciones vinculadas y marca las asignadas', () => {
    render(<Harness agent={{ model: 'gpt-6-luna', tools: [CALC] }} tenantTools={linked} />);

    expect(screen.getByLabelText(/Calculadora/)).toBeChecked();
    expect(screen.getByLabelText(/Catálogo/)).not.toBeChecked();
    expect(screen.getByText('toolsAssigned 1 2')).toBeInTheDocument();
  });

  it('marcar agrega el id y desmarcar la última borra la clave', async () => {
    render(<Harness agent={{ model: 'gpt-6-luna' }} tenantTools={linked} />);

    await userEvent.click(screen.getByLabelText(/Catálogo/));
    expect(latest.agents?.ventas?.tools).toEqual([CATALOG]);

    await userEvent.click(screen.getByLabelText(/Catálogo/));
    expect(latest.agents?.ventas).not.toHaveProperty('tools');
  });

  it('desmarcar y volver a marcar conserva una entrada con configuración propia', async () => {
    const withConfig = { id: CALC, allowed_functions: ['sumar'] };
    render(<Harness agent={{ model: 'gpt-6-luna', tools: [withConfig] }} tenantTools={linked} />);

    await userEvent.click(screen.getByLabelText(/Calculadora/));
    await userEvent.click(screen.getByLabelText(/Calculadora/));

    expect(latest.agents?.ventas?.tools).toEqual([withConfig]);
  });

  it('lista aparte las del config que no están vinculadas y permite quitarlas', async () => {
    const ajena = '11111111-2222-3333-4444-555555555555';
    render(<Harness agent={{ model: 'gpt-6-luna', tools: [CALC, ajena] }} tenantTools={linked} />);

    expect(screen.getByText('toolNotLinked 11111111')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /removeTool/ }));

    expect(latest.agents?.ventas?.tools).toEqual([CALC]);
  });

  it('sin integraciones vinculadas lo explica en lugar de mostrar casillas', () => {
    render(<Harness agent={{ model: 'gpt-6-luna', tools: [CALC] }} />);

    expect(screen.getByText('noLinkedTools')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByText(/toolNotLinked/)).toBeInTheDocument();
  });

  it('avisa si una integración asignable no está conectada', () => {
    render(
      <Harness
        agent={{ model: 'gpt-6-luna' }}
        tenantTools={[linkedTool(CALC, 'Calculadora', 'EXPIRED_AUTH')]}
      />,
    );

    expect(screen.getByText('toolNotConnected')).toBeInTheDocument();
  });
});
