'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Maximize2, Minimize2 } from 'lucide-react';
import { toIntlLocale } from '@/lib/intl-locale';

interface Props {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  placeholder?: string;
  minRows?: number;
}

const TEXTAREA_CLASS =
  'w-full resize-none rounded-xl border border-border bg-surface focus:bg-surface-secondary px-3 py-2 font-mono text-xs leading-relaxed text-text-primary outline-none transition-colors';

/**
 * Textarea para system prompts.
 *
 * Es el motivo de todo este editor: dentro del JSON el prompt es una sola línea con
 * `\n` escapados, imposible de leer. Aquí se ve como texto, monoespaciado, creciendo
 * con el contenido y con opción de pantalla completa para los prompts largos.
 */
export function PromptEditor({
  value,
  onChange,
  label = 'system_prompt',
  placeholder,
  minRows = 12,
}: Props) {
  const t = useTranslations('Admin.PromptEditor');
  const intlLocale = toIntlLocale(useLocale());
  const ref = useRef<HTMLTextAreaElement>(null);
  const measureRef = useRef<HTMLTextAreaElement>(null);
  const [expanded, setExpanded] = useState(false);

  // Autoexpansión: la altura sigue al contenido en vez de dejar una barra interna.
  // Se mide en un clon oculto, nunca en el textarea visible: colapsarlo a `auto` para leer
  // su `scrollHeight` encogía la página un instante, el navegador recortaba el scroll y la
  // vista saltaba con cada tecla. La altura solo se toca cuando de verdad cambia.
  const fitHeight = useCallback(() => {
    const el = ref.current;
    const measure = measureRef.current;
    if (!el || !measure || expanded) return;
    measure.style.width = `${el.offsetWidth}px`;
    measure.value = el.value;
    const border = el.offsetHeight - el.clientHeight;
    const next = `${Math.max(measure.scrollHeight + border, minRows * 20)}px`;
    if (el.style.height !== next) el.style.height = next;
  }, [expanded, minRows]);

  useLayoutEffect(fitHeight, [value, fitHeight]);

  // El ancho también cambia los renglones (ventana, sidebar colapsado).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let width = el.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (el.offsetWidth === width) return;
      width = el.offsetWidth;
      fitHeight();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitHeight]);

  const chars = value?.length ?? 0;
  const lines = value ? value.split('\n').length : 0;

  return (
    <div className={expanded ? 'fixed inset-0 z-[80] flex flex-col bg-surface p-4' : 'relative'}>
      <div className="mb-1 flex items-center justify-between">
        <label className="text-xs font-medium text-text-secondary">{label}</label>
        <div className="flex items-center gap-3">
          <span className="text-[11px] tabular-nums text-text-secondary">
            {t('charsAndLines', { chars: chars.toLocaleString(intlLocale), lines })}
          </span>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="rounded-lg p-1 text-text-secondary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary"
            data-tooltip={expanded ? t('exitFullscreen') : t('fullscreen')} aria-label={expanded ? t('exitFullscreen') : t('fullscreen')}
          >
            {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </div>
      </div>

      <textarea
        ref={ref}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        className={`${TEXTAREA_CLASS} ${expanded ? 'flex-1' : ''}`}
      />
      {/* Clon para medir: mismas clases (fuente, padding, borde), fuera de la vista. */}
      <textarea
        ref={measureRef}
        aria-hidden
        tabIndex={-1}
        readOnly
        rows={1}
        className={`${TEXTAREA_CLASS} pointer-events-none invisible absolute left-0 top-0 !h-0 overflow-hidden`}
      />
    </div>
  );
}
