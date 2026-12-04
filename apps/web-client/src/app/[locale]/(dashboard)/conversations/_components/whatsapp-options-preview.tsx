'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDown, List } from 'lucide-react';
import type { MessageInteractive, MessageMetadata } from '@tesseract/types';

/**
 * Texto del botón que abre la lista. Es el que el gateway le manda a WhatsApp
 * (`LIST_BUTTON_LABEL` en `interactive-options.ts`), fijo en español: se muestra tal cual porque
 * esto reproduce lo que vio el cliente, no es un texto de la interfaz.
 */
const WHATSAPP_LIST_BUTTON_LABEL = 'Ver opciones';

/**
 * Las opciones como botones solo si salieron así: conversación de WhatsApp y mensaje del
 * asistente. Un mensaje del usuario con el mismo formato es texto que escribió él, y en otros
 * canales las opciones nunca salen como botones (van numeradas en el texto, que ya es lo que se
 * pinta). La metadata viene del servidor, así que se valida su forma antes de usarla.
 */
export function readWhatsappInteractive(
  metadata: MessageMetadata | undefined,
  channel: string | undefined,
  role: string,
): MessageInteractive | undefined {
  if (channel !== 'WHATSAPP' || role.toLowerCase() !== 'assistant') return undefined;

  const interactive = metadata?.interactive;
  if (
    !interactive ||
    (interactive.kind !== 'buttons' && interactive.kind !== 'list') ||
    typeof interactive.body !== 'string' ||
    !Array.isArray(interactive.options) ||
    interactive.options.length === 0 ||
    interactive.options.some((option) => typeof option?.title !== 'string')
  ) {
    return undefined;
  }

  return interactive;
}

/**
 * Los botones o la lista tal como le llegaron al cliente en WhatsApp, pegados al borde derecho
 * de la respuesta (`ml-auto`; la burbuja es un bloque, no flex). Solo de muestra: los mandó
 * la IA, y tocarlos aquí sería contestarnos a nosotros mismos. En la lista, lo único que responde
 * al clic es desplegar las filas, igual que en el teléfono.
 */
export function WhatsappOptionsPreview({ interactive }: { interactive: MessageInteractive }) {
  const t = useTranslations('Conversations');
  const [isListOpen, setIsListOpen] = useState(false);

  const optionClass =
    'rounded-xl border border-border px-4 py-2 text-center text-sm font-medium text-success-600';

  if (interactive.kind === 'buttons') {
    return (
      <div
        className="mt-3 flex w-full max-w-sm flex-col gap-1.5 ml-auto"
        data-tooltip={t('whatsappOptionsHint')}
      >
        {interactive.options.map((option) => (
          <div key={option.id} className={optionClass}>
            {option.title}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="mt-3 ml-auto w-full max-w-sm">
      <button
        type="button"
        onClick={() => setIsListOpen((open) => !open)}
        aria-expanded={isListOpen}
        data-tooltip={t('whatsappOptionsHint')}
        className={`${optionClass} flex w-full items-center justify-center gap-2 transition-colors hover:bg-[var(--surface-tint)]`}
      >
        <List size={14} />
        {WHATSAPP_LIST_BUTTON_LABEL}
        <ChevronDown
          size={14}
          className={`transition-transform ${isListOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isListOpen && (
        <ul className="mt-1.5 divide-y divide-border rounded-xl border border-border">
          {interactive.options.map((option) => (
            <li key={option.id} className="px-4 py-2.5">
              <p className="text-sm font-medium text-text-primary">{option.title}</p>
              {option.description && (
                <p className="mt-0.5 text-xs text-text-tertiary">{option.description}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
