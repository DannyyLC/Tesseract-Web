import React, { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { WhatsappTemplateVariableNames } from './whatsapp-template-variable-names';

jest.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${Object.values(values).join(' ')}` : key,
}));
// El formulario de crear trae el cliente de la API; aquí solo interesa cómo normaliza el nombre.
jest.mock('./whatsapp-template-create-form', () => ({
  toSnakeCase: (value: string) => value.toLowerCase().replace(/\s+/g, '_'),
}));

const BODY = 'Hola {{1}}, tenemos la {{2}}';

function Harness({
  initial,
  ...props
}: { initial: string[] } & Partial<React.ComponentProps<typeof WhatsappTemplateVariableNames>>) {
  const [names, setNames] = useState(initial);
  return (
    <WhatsappTemplateVariableNames
      body={BODY}
      named={false}
      savedCount={initial.length}
      showErrors={false}
      {...props}
      names={names}
      onChange={setNames}
    />
  );
}

const inputs = () => screen.getAllByRole('textbox') as HTMLInputElement[];

describe('WhatsappTemplateVariableNames', () => {
  it('muestra cada nombre junto a su hueco y cómo lo lee el agente', async () => {
    const user = userEvent.setup();
    render(<Harness initial={['variable_1', 'modelo']} />);

    expect(screen.getByText('{{1}}')).toBeInTheDocument();
    expect(screen.getByText('{{2}}')).toBeInTheDocument();

    await user.clear(inputs()[0]);
    await user.type(inputs()[0], 'Nombre Cliente');

    expect(inputs().map((input) => input.value)).toEqual(['nombre_cliente', 'modelo']);
    expect(
      screen.getByText('Hola {{nombre_cliente}}, tenemos la {{modelo}}'),
    ).toBeInTheDocument();
  });

  it('avisa si los nombres guardados no cuadran con el texto y abre un campo por hueco', () => {
    render(<Harness initial={['nombre']} />);

    expect(screen.getByText('variableCountChanged 1 2')).toBeInTheDocument();
    expect(inputs().map((input) => input.value)).toEqual(['nombre', '']);
  });

  it('marca el nombre repetido al intentar guardar', () => {
    render(<Harness initial={['dato', 'dato']} showErrors />);

    expect(screen.getByText('variableErrors.variable_name_duplicate')).toBeInTheDocument();
    expect(inputs()[1]).toHaveAttribute('aria-invalid', 'true');
  });

  it('no deja cambiar los nombres que vienen de Meta', () => {
    render(<Harness initial={['cliente']} body="Hola {{cliente}}" named />);

    expect(inputs()[0]).toBeDisabled();
  });

  it('sin el texto, las variables se agregan y se quitan en orden', async () => {
    const user = userEvent.setup();
    render(<Harness initial={['nombre']} body="" />);

    await user.click(screen.getByRole('button', { name: 'addVariable' }));
    expect(inputs()).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'removeLastVariable' }));
    expect(inputs().map((input) => input.value)).toEqual(['nombre']);
  });
});
