'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Loader2,
  Pause,
  Play,
  Save,
} from 'lucide-react';
import { LogoLoader } from '@/components/ui/logo-loader';
import { useApiErrorMessage } from '@/hooks/shared/use-api-error-message';
import {
  useAdminPlatformEventMutations,
  useAdminPlatformEvents,
} from '@/hooks/automation/use-admin-scheduled-events';
import type { AdminScheduledEventDto } from '@/lib/api/endpoints/automation/scheduled-events/scheduled-events-admin-api';
import { isToastHandled } from '@/lib/api/api-error';
import {
  btnGhost,
  btnPrimary,
  emptyClass,
  inputClass,
  labelClass,
  monoClass,
  noteClass,
  pageSubtitleClass,
  pageTitleClass,
  sectionClass,
} from '../_styles';

/** Acciones con nombre y descripción traducidos (`Admin.PlatformEvents.actions.*`). */
const KNOWN_ACTIONS = new Set([
  'CLEANUP_VERIFICATIONS',
  'CLEANUP_REFRESH_TOKENS',
  'CLEANUP_WEBHOOK_EVENTS',
  'CLEANUP_NOTIFICATIONS',
  'PROBE_TOOL_CREDENTIALS',
  'PURGE_AUDIT_LOGS',
  'RETRY_CFDI',
  'PURGE_SCHEDULED_EVENTS',
]);

/**
 * Eventos de plataforma: tareas que afectan a todas las organizaciones. Cada uno tiene una acción
 * fija (su código vive en el gateway); aquí solo se administra el cuándo — horario, pausa y
 * reanudación. Una acción nueva se agrega en código y aparece sola en esta lista.
 */
export default function PlatformEventsPage() {
  const t = useTranslations('Admin.PlatformEvents');
  const { data, isLoading } = useAdminPlatformEvents();
  const { dispatchNow } = useAdminPlatformEventMutations();
  const getApiErrorMessage = useApiErrorMessage();

  if (isLoading) return <LogoLoader />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className={pageTitleClass}>{t('title')}</h1>
          <p className={pageSubtitleClass}>{t('subtitle')}</p>
        </div>
        <button
          className={btnGhost}
          disabled={dispatchNow.isPending}
          data-tooltip={t('dispatchHint')}
          onClick={() =>
            dispatchNow.mutate(undefined, {
              onSuccess: (summary) =>
                toast.success(t('dispatched', { queued: summary?.queued ?? 0 })),
              onError: (error) => !isToastHandled(error) && toast.error(getApiErrorMessage(error)),
            })
          }
        >
          {dispatchNow.isPending ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <Play size={14} />
          )}
          {t('dispatchNow')}
        </button>
      </div>

      {data && (
        <section className={`${sectionClass} space-y-1 p-4`}>
          <h2 className="text-sm font-semibold text-text-primary">{t('enforcedTitle')}</h2>
          <p className="text-sm text-text-secondary">
            {t('enforcedSummary', { organizations: data.enforcedClose.organizations })}
          </p>
          {data.enforcedClose.withErrors > 0 ? (
            <p className="flex items-center gap-1.5 text-sm text-warning-600">
              <AlertTriangle size={14} />
              {t('enforcedErrors', { count: data.enforcedClose.withErrors })}
            </p>
          ) : (
            <p className="flex items-center gap-1.5 text-sm text-success-600">
              <CheckCircle2 size={14} />
              {t('enforcedOk')}
            </p>
          )}
          <p className={noteClass}>{t('enforcedNote')}</p>
        </section>
      )}

      {!data || data.events.length === 0 ? (
        <div className={emptyClass}>{t('empty')}</div>
      ) : (
        <ul className="space-y-3">
          {data.events.map((event) => (
            <PlatformEventCard key={event.id} event={event} />
          ))}
        </ul>
      )}
    </div>
  );
}

function PlatformEventCard({ event }: { event: AdminScheduledEventDto }) {
  const t = useTranslations('Admin.PlatformEvents');
  const locale = useLocale();
  const getApiErrorMessage = useApiErrorMessage();
  const { updateSchedule, pause, resume } = useAdminPlatformEventMutations();
  const [recurrence, setRecurrence] = useState(event.recurrence ?? '');
  const [timezone, setTimezone] = useState(event.recurrenceTimezone ?? 'UTC');

  const known = KNOWN_ACTIONS.has(event.action);
  const paused = event.status === 'PAUSED';
  const running = event.status === 'RUNNING';
  const dirty =
    recurrence.trim() !== (event.recurrence ?? '') ||
    timezone.trim() !== (event.recurrenceTimezone ?? 'UTC');
  const format = (value: string | null) =>
    value
      ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
          new Date(value),
        )
      : t('never');
  const onError = (error: unknown) =>
    !isToastHandled(error) && toast.error(getApiErrorMessage(error));

  return (
    <li className={`${sectionClass} space-y-3 p-4`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-sm font-semibold text-text-primary">
            <CalendarClock size={15} className="text-text-tertiary" />
            {known ? t(`actions.${event.action}.name`) : event.action}
          </p>
          {known && (
            <p className="mt-0.5 text-xs text-text-secondary">
              {t(`actions.${event.action}.description`)}
            </p>
          )}
        </div>
        <span
          className={`text-xs font-medium ${
            paused ? 'text-warning-600' : running ? 'text-accent' : 'text-success-600'
          }`}
        >
          {paused ? t('statusPaused') : running ? t('statusRunning') : t('statusActive')}
        </span>
      </div>

      <div className="grid gap-x-6 gap-y-1 text-xs text-text-tertiary sm:grid-cols-2">
        <p>
          {t('nextRun')}:{' '}
          <span className="text-text-secondary">{paused ? '—' : format(event.dueAt)}</span>
        </p>
        <p>
          {t('lastRun')}: <span className="text-text-secondary">{format(event.executedAt)}</span>
        </p>
      </div>

      {event.lastError && (
        <p className="flex items-start gap-1.5 text-xs text-danger">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          {event.lastError}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <label className="block">
          <span className={labelClass}>{t('cronLabel')}</span>
          <input
            className={`${inputClass} ${monoClass} w-40`}
            value={recurrence}
            onChange={(e) => setRecurrence(e.target.value)}
          />
        </label>
        <label className="block">
          <span className={labelClass}>{t('timezoneLabel')}</span>
          <input
            className={`${inputClass} w-52`}
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
          />
        </label>
        <button
          className={btnPrimary}
          disabled={!dirty || updateSchedule.isPending}
          onClick={() =>
            updateSchedule.mutate(
              { id: event.id, recurrence: recurrence.trim(), timezone: timezone.trim() },
              { onSuccess: () => toast.success(t('scheduleSaved')), onError },
            )
          }
        >
          {updateSchedule.isPending ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <Save size={14} />
          )}
          {t('saveSchedule')}
        </button>
        <button
          className={btnGhost}
          disabled={running || pause.isPending || resume.isPending}
          onClick={() =>
            paused
              ? resume.mutate(event.id, { onSuccess: () => toast.success(t('resumed')), onError })
              : pause.mutate(event.id, { onSuccess: () => toast.success(t('paused')), onError })
          }
        >
          {paused ? <Play size={14} /> : <Pause size={14} />}
          {paused ? t('resume') : t('pause')}
        </button>
      </div>
    </li>
  );
}
