import { Link } from '@/i18n/routing';
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';

/**
 * Estilo común de los campos de las pantallas de canal. El foco usa `border-focus`, el
 * token del sistema que se adapta al tema, en vez de un azul fijo.
 */
export const CHANNEL_INPUT_CLASSES =
  'w-full rounded-xl border border-transparent bg-[var(--surface-tint)] px-3 py-2 text-text-primary outline-none transition-all focus:border-border-focus focus:bg-surface';

interface ChannelPageHeaderProps {
  backHref: string;
  title: string;
  description: string;
}

/** Cabecera de las pantallas de alta/edición de un canal: flecha de regreso, título y texto. */
export function ChannelPageHeader({ backHref, title, description }: ChannelPageHeaderProps) {
  return (
    <>
      <div className="w-full px-6 py-8">
        <div className="flex w-full items-start gap-4">
          <Link
            href={backHref}
            className="group -ml-2 mt-1 shrink-0 rounded-full p-2 text-text-tertiary transition-all hover:bg-[var(--surface-tint)]"
          >
            <ArrowLeft size={20} className="transition-transform group-hover:-translate-x-0.5" />
          </Link>

          <div>
            <h1 className="break-words text-3xl font-bold tracking-tight text-text-primary">
              {title}
            </h1>
            <p className="mt-2 max-w-3xl break-words text-base leading-relaxed text-[var(--text-muted)] sm:text-lg">
              {description}
            </p>
          </div>
        </div>
      </div>

      <div className="h-px w-full bg-surface-secondary" />
    </>
  );
}

interface ChannelFormFieldProps {
  id: string;
  label: string;
  /** Texto gris junto a la etiqueta: "(Opcional)", "(Déjalo vacío para conservarlo)". */
  suffix?: string;
  hint?: string;
  children: ReactNode;
}

export function ChannelFormField({ id, label, suffix, hint, children }: ChannelFormFieldProps) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm font-medium text-text-primary">
        {label} {suffix && <span className="text-text-tertiary">{suffix}</span>}
      </label>
      {children}
      {hint && <p className="text-xs text-text-secondary">{hint}</p>}
    </div>
  );
}

/** Marco de tarjeta que envuelve el formulario, igual al del resto de secciones del workflow. */
export function ChannelFormCard({ children }: { children: ReactNode }) {
  return (
    <div className="px-8 py-8">
      <div className="mx-auto w-full max-w-3xl rounded-2xl border border-border bg-[var(--surface-subtle)] p-4 sm:p-6">
        {children}
      </div>
    </div>
  );
}
