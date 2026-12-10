jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

import type { MessageMetadata } from '@tesseract/types';
import { readWhatsappInteractive } from './whatsapp-options-preview';

describe('readWhatsappInteractive', () => {
  const metadata: MessageMetadata = {
    interactive: {
      kind: 'buttons',
      body: '¿Es para una empresa o para uso personal?',
      options: [
        { id: 'opt_1', title: 'Empresa' },
        { id: 'opt_2', title: 'Uso personal' },
      ],
    },
  };

  it('devuelve los botones de un mensaje del asistente en WhatsApp', () => {
    expect(readWhatsappInteractive(metadata, 'WHATSAPP', 'ASSISTANT')).toEqual(metadata.interactive);
    expect(readWhatsappInteractive(metadata, 'WHATSAPP', 'assistant')).toEqual(metadata.interactive);
  });

  it('nunca los muestra en un mensaje del usuario, aunque traiga la misma forma', () => {
    expect(readWhatsappInteractive(metadata, 'WHATSAPP', 'USER')).toBeUndefined();
  });

  it('nunca los muestra fuera de WhatsApp', () => {
    expect(readWhatsappInteractive(metadata, 'MESSENGER', 'ASSISTANT')).toBeUndefined();
    expect(readWhatsappInteractive(metadata, 'DASHBOARD', 'ASSISTANT')).toBeUndefined();
    expect(readWhatsappInteractive(metadata, undefined, 'ASSISTANT')).toBeUndefined();
  });

  it('ignora metadata sin opciones o con una forma que no reconoce', () => {
    expect(readWhatsappInteractive(undefined, 'WHATSAPP', 'ASSISTANT')).toBeUndefined();
    expect(readWhatsappInteractive({}, 'WHATSAPP', 'ASSISTANT')).toBeUndefined();
    expect(
      readWhatsappInteractive(
        { interactive: { kind: 'buttons', body: 'x', options: [] } },
        'WHATSAPP',
        'ASSISTANT',
      ),
    ).toBeUndefined();
    expect(
      readWhatsappInteractive(
        { interactive: { kind: 'carousel', body: 'x', options: [{ id: '1', title: 'A' }] } } as never,
        'WHATSAPP',
        'ASSISTANT',
      ),
    ).toBeUndefined();
  });
});
