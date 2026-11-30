'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Modal } from '@/components/ui/modal';
import { useTenantToolMutations } from '@/hooks/automation/use-tenant-tools';
import { getApiErrorMessage } from '@/lib/api/api-error';

interface CalendarIntegrationModalProps {
  isOpen: boolean;
  onClose: () => void;
  toolId: string;
  /** `null` = el calendario principal de la cuenta conectada. */
  currentCalendarId: string | null;
  connectedAccount: string | null;
}

/**
 * Elige en qué calendario trabaja una integración de Google Calendar.
 *
 * Por defecto usa el principal de la cuenta con la que se conectó; aquí se puede apuntar a otro
 * al que esa cuenta tenga acceso (por ejemplo, el calendario compartido del equipo). El servidor
 * comprueba con Google que la cuenta lo puede leer antes de guardarlo. Desconectar las
 * credenciales borra esta elección, a propósito.
 */
export function CalendarIntegrationModal({
  isOpen,
  onClose,
  toolId,
  currentCalendarId,
  connectedAccount,
}: CalendarIntegrationModalProps) {
  const t = useTranslations('Integrations');
  const { setCalendar } = useTenantToolMutations();
  const [mode, setMode] = useState<'primary' | 'other'>(currentCalendarId ? 'other' : 'primary');
  const [calendarId, setCalendarId] = useState(currentCalendarId ?? '');

  useEffect(() => {
    if (!isOpen) return;
    setMode(currentCalendarId ? 'other' : 'primary');
    setCalendarId(currentCalendarId ?? '');
  }, [isOpen, currentCalendarId]);

  const wanted = mode === 'primary' ? null : calendarId.trim() || null;
  const unchanged = wanted === currentCalendarId;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (unchanged) {
      onClose();
      return;
    }
    try {
      await setCalendar.mutateAsync({ id: toolId, calendarId: wanted });
      toast.success(t('calendarSaved'));
      onClose();
    } catch (error) {
      toast.error(getApiErrorMessage(error, t('calendarSaveError')));
    }
  };

  const optionClass = (active: boolean) =>
    `flex w-full items-start gap-3 rounded-xl border px-4 py-3 text-left transition-colors ${
      active
        ? 'border-accent bg-[var(--surface-tint)]'
        : 'border-border hover:bg-[var(--surface-tint)]'
    }`;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('calendarModalTitle')}>
      <form onSubmit={handleSubmit} className="space-y-5">
        <p className="text-sm text-text-secondary">
          {connectedAccount
            ? t('calendarModalDescAccount', { account: connectedAccount })
            : t('calendarModalDesc')}
        </p>

        <div className="space-y-2" role="radiogroup">
          <button
            type="button"
            role="radio"
            aria-checked={mode === 'primary'}
            onClick={() => setMode('primary')}
            className={optionClass(mode === 'primary')}
          >
            <span className="mt-1 h-3 w-3 flex-shrink-0 rounded-full border border-border bg-[var(--surface-subtle)]">
              {mode === 'primary' && <span className="block h-full w-full rounded-full bg-accent" />}
            </span>
            <span>
              <span className="block text-sm font-medium text-text-primary">
                {t('calendarPrimary')}
              </span>
              <span className="block text-xs text-text-tertiary">{t('calendarPrimaryHint')}</span>
            </span>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={mode === 'other'}
            onClick={() => setMode('other')}
            className={optionClass(mode === 'other')}
          >
            <span className="mt-1 h-3 w-3 flex-shrink-0 rounded-full border border-border bg-[var(--surface-subtle)]">
              {mode === 'other' && <span className="block h-full w-full rounded-full bg-accent" />}
            </span>
            <span>
              <span className="block text-sm font-medium text-text-primary">
                {t('calendarOther')}
              </span>
              <span className="block text-xs text-text-tertiary">{t('calendarOtherHint')}</span>
            </span>
          </button>
        </div>

        {mode === 'other' && (
          <div className="space-y-1.5">
            <label htmlFor="calendar-id" className="text-xs font-medium text-text-secondary">
              {t('calendarIdLabel')}
            </label>
            <input
              id="calendar-id"
              autoFocus
              type="text"
              value={calendarId}
              onChange={(e) => setCalendarId(e.target.value)}
              maxLength={320}
              placeholder="c_0123abcd@group.calendar.google.com"
              className="w-full rounded-xl border border-border bg-[var(--surface-subtle)] px-4 py-2.5 font-mono text-xs text-text-primary outline-none transition-all focus:border-[var(--border-subtle)] focus:ring-2 focus:ring-[var(--border-subtle)]"
            />
            <p className="text-xs text-text-tertiary">{t('calendarIdHelp')}</p>
          </div>
        )}

        <div className="flex gap-3">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-xl bg-[var(--surface-tint)] px-4 py-2.5 text-sm font-medium text-text-primary transition-colors hover:bg-[var(--surface-tint-md)]"
          >
            {t('cancelButton')}
          </button>
          <button
            type="submit"
            disabled={setCalendar.isPending || (mode === 'other' && !calendarId.trim())}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-text-inverse transition-opacity hover:opacity-80 disabled:opacity-40"
          >
            {setCalendar.isPending && <Loader2 size={14} className="animate-spin" />}
            {setCalendar.isPending ? t('calendarVerifying') : t('saveButton')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
