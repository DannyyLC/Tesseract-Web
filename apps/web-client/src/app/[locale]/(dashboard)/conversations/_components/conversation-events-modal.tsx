'use client';

import React, { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  XCircle,
} from 'lucide-react';
import { formatTimezoneLabel } from '@tesseract/types';
import { Modal } from '@/components/ui/modal';
import {
  useConversationEvents,
  useScheduledEventLimits,
  useScheduledEventMutations,
} from '@/hooks/automation/use-scheduled-events';
import type {
  ScheduledEventDto,
  ScheduledEventStatus,
} from '@/lib/api/endpoints/automation/scheduled-events/scheduled-events-api';
import { toApiError } from '@/lib/api/api-error';

const LIVE: ScheduledEventStatus[] = ['PENDING', 'QUEUED', 'RUNNING'];
const EDITABLE: ScheduledEventStatus[] = ['PENDING', 'QUEUED'];
/** Cuántos eventos terminados se muestran debajo de los vivos. */
const FINISHED_SHOWN = 10;

interface ConversationEventsModalProps {
  conversationId: string;
  isOpen: boolean;
  onClose: () => void;
  /** OWNER y ADMIN. VIEWER solo ve. */
  canManage: boolean;
  /** En una conversación cerrada no se programan eventos. */
  isClosed: boolean;
  /**
   * El workflow tiene la herramienta de eventos programados. Sin ella el gateway rechaza el
   * alta (409); se siguen viendo los eventos que ya existan, pero no se crean nuevos.
   */
  toolEnabled: boolean;
  /**
   * Zona IANA del workflow. Las fechas se eligen y se muestran en ella, no en la del navegador:
   * "14:00" son las 14:00 del workflow, esté donde esté quien agenda.
   */
  timezone: string;
}

/** Qué formulario está abierto: ninguno, el de crear o el de editar dentro de una tarjeta. */
type FormMode = { kind: 'none' } | { kind: 'create' } | { kind: 'edit'; id: string };

/**
 * "AAAA-MM-DDTHH:MM" en la zona del workflow, para `<input type="datetime-local">`. Los getters de
 * `Date` usan la zona del navegador, así que las partes salen de `Intl` con la zona explícita.
 */
function toZonedInputValue(date: Date, timezone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function errorMessage(error: unknown, fallback: string): string {
  const message = toApiError(error).response?.data?.message;
  if (Array.isArray(message)) return message.join('. ');
  return typeof message === 'string' && message ? message : fallback;
}

const STATUS_STYLE: Record<ScheduledEventStatus, { className: string; Icon: typeof Clock }> = {
  PENDING: { className: 'text-info-600', Icon: Clock },
  QUEUED: { className: 'text-info-600', Icon: Clock },
  RUNNING: { className: 'text-accent', Icon: Loader2 },
  DONE: { className: 'text-success-600', Icon: CheckCircle2 },
  EXPIRED: { className: 'text-warning-600', Icon: AlertCircle },
  FAILED: { className: 'text-danger', Icon: XCircle },
  PAUSED: { className: 'text-warning-600', Icon: AlertCircle },
};

interface EventFormProps {
  title: string;
  /** Etiqueta de la zona del workflow, para decir en qué hora se agenda. */
  timezoneLabel: string;
  initialDueAt?: string;
  initialNotes?: string;
  submitLabel: string;
  maxNoteLength: number;
  isSaving: boolean;
  /** Sin `onCancel` no hay botón de cancelar (el formulario es lo único que se muestra). */
  onCancel?: () => void;
  onSubmit: (
    input: { dueAtLocal: string; notes: string },
    onError: (message: string) => void,
  ) => void;
}

/** Formulario de fecha y nota. El mismo para crear (abajo) y para editar (dentro de la tarjeta). */
function EventForm({
  title,
  timezoneLabel,
  initialDueAt = '',
  initialNotes = '',
  submitLabel,
  maxNoteLength,
  isSaving,
  onCancel,
  onSubmit,
}: EventFormProps) {
  const t = useTranslations('ScheduledEvents');
  const [dueAtInput, setDueAtInput] = useState(initialDueAt);
  const [notes, setNotes] = useState(initialNotes);
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    setError(null);
    if (!dueAtInput) {
      setError(t('dateRequired'));
      return;
    }
    // Tal cual lo escribió: el gateway lo interpreta en la zona del workflow.
    onSubmit({ dueAtLocal: dueAtInput, notes: notes.trim() }, setError);
  };

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-medium text-text-primary">{title}</h3>
      <label className="block space-y-1">
        <span className="text-xs text-text-tertiary">{t('dateLabel')}</span>
        <input
          type="datetime-local"
          value={dueAtInput}
          onChange={(event) => setDueAtInput(event.target.value)}
          className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary"
        />
        <span className="block text-xs text-text-tertiary">
          {t('timezoneHint', { zone: timezoneLabel })}
        </span>
      </label>
      <label className="block space-y-1">
        <span className="text-xs text-text-tertiary">{t('notesLabel')}</span>
        <textarea
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          maxLength={maxNoteLength}
          rows={3}
          placeholder={t('notesPlaceholder')}
          className="w-full resize-none rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary"
        />
        <span className="block text-xs text-text-tertiary">{t('notesHint')}</span>
      </label>

      {error && (
        <p className="flex items-start gap-1.5 text-sm text-danger">
          <AlertCircle size={14} className="mt-0.5 shrink-0" />
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2">
        {onCancel && (
          <button
            onClick={onCancel}
            className="rounded-full px-4 py-2 text-sm font-medium text-text-secondary transition-colors hover:bg-surface-secondary"
          >
            {t('cancel')}
          </button>
        )}
        <button
          onClick={submit}
          disabled={isSaving}
          className="flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {isSaving && <Loader2 size={14} className="animate-spin" />}
          {submitLabel}
        </button>
      </div>
    </div>
  );
}

/**
 * Eventos programados de una conversación: seguimientos y recordatorios que creó el agente o una
 * persona. No hay distinción de permisos entre unos y otros: quien puede gestionar, gestiona todos.
 * La nota la lee el agente cuando el evento llega.
 *
 * Crear: sin eventos pendientes el formulario se muestra directo; con alguno, detrás del botón
 * "Nuevo evento", que desaparece al llegar al límite. Editar: la tarjeta se abre con el formulario.
 */
export default function ConversationEventsModal({
  conversationId,
  isOpen,
  onClose,
  canManage,
  isClosed,
  toolEnabled,
  timezone,
}: ConversationEventsModalProps) {
  const t = useTranslations('ScheduledEvents');
  const locale = useLocale();
  const { data: events = [], isLoading } = useConversationEvents(conversationId, isOpen);
  const { data: limits } = useScheduledEventLimits(isOpen);
  const { createEvent, updateEvent, deleteEvent } = useScheduledEventMutations(conversationId);

  const [mode, setMode] = useState<FormMode>({ kind: 'none' });
  const [listError, setListError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const { live, finished } = useMemo(() => {
    const sorted = [...events].sort(
      (a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime(),
    );
    return {
      live: sorted.filter((event) => LIVE.includes(event.status)),
      finished: sorted
        .filter((event) => !LIVE.includes(event.status))
        .reverse()
        .slice(0, FINISHED_SHOWN),
    };
  }, [events]);

  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: timezone,
      }),
    [locale, timezone],
  );
  const timezoneLabel = formatTimezoneLabel(timezone);

  const maxNoteLength = limits?.maxNoteLength ?? 1000;
  const featureOff = !!limits && limits.maxPendingPerConversation <= 0;
  const atLimit = !!limits && live.length >= limits.maxPendingPerConversation;
  const canCreate = canManage && !featureOff && toolEnabled && !isClosed && !atLimit;
  /** Sin eventos pendientes el formulario de crear es lo único que hay: se muestra directo. */
  const showCreateInline = canCreate && live.length === 0;
  const showCreateForm = canCreate && (showCreateInline || mode.kind === 'create');

  const closeForm = () => setMode({ kind: 'none' });

  const remove = (id: string) => {
    setListError(null);
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    deleteEvent.mutate(id, {
      onSettled: () => setConfirmDeleteId(null),
      onError: (error: unknown) => setListError(errorMessage(error, t('deleteError'))),
    });
  };

  const creatorLabel = (event: ScheduledEventDto) =>
    event.createdByType === 'AGENT'
      ? t('createdByAgent')
      : event.createdByType === 'USER'
        ? t('createdByUser')
        : t('createdBySystem');

  const renderEvent = (event: ScheduledEventDto) => {
    const { className, Icon } = STATUS_STYLE[event.status];
    const editable = canManage && EDITABLE.includes(event.status);
    const isEditing = mode.kind === 'edit' && mode.id === event.id;

    return (
      <li
        key={event.id}
        className={`rounded-xl border bg-surface p-3 transition-colors ${
          isEditing ? 'border-border-hover' : 'border-border'
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 text-sm font-medium text-text-primary">
              <CalendarClock size={14} className="shrink-0 text-text-tertiary" />
              {dateFormatter.format(new Date(event.dueAt))}
            </p>
            <p className={`mt-1 flex items-center gap-1.5 text-xs font-medium ${className}`}>
              <Icon size={12} className={event.status === 'RUNNING' ? 'animate-spin' : ''} />
              {t(`status.${event.status}`)}
              <span className="font-normal text-text-tertiary">· {creatorLabel(event)}</span>
            </p>
            {event.notes && !isEditing && (
              <p className="mt-2 whitespace-pre-wrap text-sm text-text-secondary">{event.notes}</p>
            )}
            {event.lastError && (event.status === 'FAILED' || event.status === 'EXPIRED') && (
              <p className="mt-2 text-xs text-text-tertiary">{event.lastError}</p>
            )}
          </div>

          {editable && !isEditing && (
            <div className="flex shrink-0 items-center gap-1">
              <button
                onClick={() => setMode({ kind: 'edit', id: event.id })}
                className="rounded-full p-1.5 text-text-tertiary transition-colors hover:bg-surface-secondary hover:text-text-primary"
                data-tooltip={t('edit')} aria-label={t('edit')}
              >
                <Pencil size={14} />
              </button>
              <button
                onClick={() => remove(event.id)}
                disabled={deleteEvent.isPending}
                className={`flex items-center gap-1 rounded-full p-1.5 text-xs transition-colors hover:bg-surface-secondary ${
                  confirmDeleteId === event.id
                    ? 'text-danger'
                    : 'text-text-tertiary hover:text-danger'
                }`}
                data-tooltip={t('delete')}
              >
                <Trash2 size={14} />
                {confirmDeleteId === event.id && <span>{t('confirmDelete')}</span>}
              </button>
            </div>
          )}
        </div>

        {isEditing && (
          <div className="mt-3 border-t border-border pt-3">
            <EventForm
              title={t('editTitle')}
              timezoneLabel={timezoneLabel}
              initialDueAt={toZonedInputValue(new Date(event.dueAt), timezone)}
              initialNotes={event.notes ?? ''}
              submitLabel={t('save')}
              maxNoteLength={maxNoteLength}
              isSaving={updateEvent.isPending}
              onCancel={closeForm}
              onSubmit={({ dueAtLocal, notes }, onError) =>
                updateEvent.mutate(
                  { id: event.id, input: { dueAtLocal, notes: notes || null } },
                  {
                    onSuccess: closeForm,
                    onError: (error: unknown) => onError(errorMessage(error, t('saveError'))),
                  },
                )
              }
            />
          </div>
        )}
      </li>
    );
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('title')} size="lg">
      <div className="space-y-5">
        <p className="text-sm text-text-secondary">{t('description')}</p>

        {isLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 size={18} className="animate-spin text-text-tertiary" />
          </div>
        ) : (
          <>
            {/* Sin pendientes y con el formulario a la vista, "no hay eventos" sobra. */}
            {(live.length > 0 || !showCreateInline) && (
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-text-tertiary">
                    {t('pendingTitle')}
                    {limits && limits.maxPendingPerConversation > 0 && (
                      <span className="ml-2 font-normal normal-case tracking-normal">
                        {t('pendingCount', {
                          count: live.length,
                          max: limits.maxPendingPerConversation,
                        })}
                      </span>
                    )}
                  </h3>
                  {canCreate && live.length > 0 && mode.kind !== 'create' && (
                    <button
                      onClick={() => setMode({ kind: 'create' })}
                      className="flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text-primary transition-colors hover:border-border-hover"
                    >
                      <Plus size={14} />
                      {t('newButton')}
                    </button>
                  )}
                </div>
                {live.length === 0 ? (
                  <p className="text-sm text-text-tertiary">{t('noPending')}</p>
                ) : (
                  <ul className="space-y-2">{live.map(renderEvent)}</ul>
                )}
                {listError && (
                  <p className="flex items-start gap-1.5 text-sm text-danger">
                    <AlertCircle size={14} className="mt-0.5 shrink-0" />
                    {listError}
                  </p>
                )}
              </section>
            )}

            {showCreateForm && (
              <section className="rounded-xl border border-border p-4">
                <EventForm
                  title={t('newTitle')}
                  timezoneLabel={timezoneLabel}
                  submitLabel={t('schedule')}
                  maxNoteLength={maxNoteLength}
                  isSaving={createEvent.isPending}
                  onCancel={showCreateInline ? undefined : closeForm}
                  onSubmit={({ dueAtLocal, notes }, onError) =>
                    createEvent.mutate(
                      { dueAtLocal, notes: notes || undefined },
                      {
                        onSuccess: closeForm,
                        onError: (error: unknown) => onError(errorMessage(error, t('saveError'))),
                      },
                    )
                  }
                />
              </section>
            )}

            {finished.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-text-tertiary">
                  {t('finishedTitle')}
                </h3>
                <ul className="space-y-2">{finished.map(renderEvent)}</ul>
              </section>
            )}
          </>
        )}

        {canManage && !featureOff && !toolEnabled && (
          <p className="text-sm text-text-tertiary">{t('toolMissing')}</p>
        )}
        {canManage && !featureOff && toolEnabled && isClosed && (
          <p className="text-sm text-text-tertiary">{t('closedConversation')}</p>
        )}
        {canManage && !featureOff && toolEnabled && !isClosed && atLimit && (
          <p className="text-sm text-text-tertiary">{t('limitReached')}</p>
        )}
        {featureOff && <p className="text-sm text-text-tertiary">{t('notInPlan')}</p>}
      </div>
    </Modal>
  );
}
