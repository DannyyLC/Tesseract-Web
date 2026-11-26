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
  Trash2,
  XCircle,
} from 'lucide-react';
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
}

/** "AAAA-MM-DDTHH:MM" en hora local del navegador, para `<input type="datetime-local">`. */
function toLocalInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

function errorMessage(error: unknown, fallback: string): string {
  const message = toApiError(error).response?.data?.message;
  if (Array.isArray(message)) return message.join('. ');
  return typeof message === 'string' && message ? message : fallback;
}

const STATUS_STYLE: Record<
  ScheduledEventStatus,
  { className: string; Icon: typeof Clock }
> = {
  PENDING: { className: 'text-info-600', Icon: Clock },
  QUEUED: { className: 'text-info-600', Icon: Clock },
  RUNNING: { className: 'text-accent', Icon: Loader2 },
  DONE: { className: 'text-success-600', Icon: CheckCircle2 },
  EXPIRED: { className: 'text-warning-600', Icon: AlertCircle },
  FAILED: { className: 'text-danger', Icon: XCircle },
  PAUSED: { className: 'text-warning-600', Icon: AlertCircle },
};

/**
 * Eventos programados de una conversación: seguimientos y recordatorios que creó el agente o una
 * persona. No hay distinción de permisos entre unos y otros: quien puede gestionar, gestiona todos.
 * La nota la lee el agente cuando el evento llega.
 */
export default function ConversationEventsModal({
  conversationId,
  isOpen,
  onClose,
  canManage,
  isClosed,
}: ConversationEventsModalProps) {
  const t = useTranslations('ScheduledEvents');
  const locale = useLocale();
  const { data: events = [], isLoading } = useConversationEvents(conversationId, isOpen);
  const { data: limits } = useScheduledEventLimits(isOpen);
  const { createEvent, updateEvent, deleteEvent } = useScheduledEventMutations(conversationId);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [dueAtInput, setDueAtInput] = useState('');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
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
      }),
    [locale],
  );

  const isSaving = createEvent.isPending || updateEvent.isPending;
  const atLimit = !!limits && live.length >= limits.maxPendingPerConversation && !editingId;
  const featureOff = !!limits && limits.maxPendingPerConversation <= 0;

  const resetForm = () => {
    setEditingId(null);
    setDueAtInput('');
    setNotes('');
    setFormError(null);
  };

  const startEdit = (event: ScheduledEventDto) => {
    setEditingId(event.id);
    setDueAtInput(toLocalInputValue(new Date(event.dueAt)));
    setNotes(event.notes ?? '');
    setFormError(null);
  };

  const submit = () => {
    setFormError(null);
    if (!dueAtInput) {
      setFormError(t('dateRequired'));
      return;
    }
    const dueAt = new Date(dueAtInput).toISOString();
    const options = { onSuccess: resetForm, onError: (error: unknown) => setFormError(errorMessage(error, t('saveError'))) };

    if (editingId) {
      updateEvent.mutate({ id: editingId, input: { dueAt, notes: notes.trim() || null } }, options);
    } else {
      createEvent.mutate({ dueAt, notes: notes.trim() || undefined }, options);
    }
  };

  const remove = (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    deleteEvent.mutate(id, {
      onSettled: () => setConfirmDeleteId(null),
      onError: (error: unknown) => setFormError(errorMessage(error, t('deleteError'))),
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

    return (
      <li
        key={event.id}
        className="rounded-xl border border-border bg-surface p-3"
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
            {event.notes && (
              <p className="mt-2 whitespace-pre-wrap text-sm text-text-secondary">{event.notes}</p>
            )}
            {event.lastError && (event.status === 'FAILED' || event.status === 'EXPIRED') && (
              <p className="mt-2 text-xs text-text-tertiary">{event.lastError}</p>
            )}
          </div>

          {editable && (
            <div className="flex shrink-0 items-center gap-1">
              <button
                onClick={() => startEdit(event)}
                className="rounded-full p-1.5 text-text-tertiary transition-colors hover:bg-surface-secondary hover:text-text-primary"
                title={t('edit')}
              >
                <Pencil size={14} />
              </button>
              <button
                onClick={() => remove(event.id)}
                disabled={deleteEvent.isPending}
                className={`flex items-center gap-1 rounded-full p-1.5 text-xs transition-colors hover:bg-surface-secondary ${
                  confirmDeleteId === event.id ? 'text-danger' : 'text-text-tertiary hover:text-danger'
                }`}
                title={t('delete')}
              >
                <Trash2 size={14} />
                {confirmDeleteId === event.id && <span>{t('confirmDelete')}</span>}
              </button>
            </div>
          )}
        </div>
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
            <section className="space-y-2">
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
              {live.length === 0 ? (
                <p className="text-sm text-text-tertiary">{t('noPending')}</p>
              ) : (
                <ul className="space-y-2">{live.map(renderEvent)}</ul>
              )}
            </section>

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

        {canManage && !featureOff && (isClosed ? (
          <p className="text-sm text-text-tertiary">{t('closedConversation')}</p>
        ) : atLimit ? (
          <p className="text-sm text-text-tertiary">{t('limitReached')}</p>
        ) : (
          <section className="space-y-3 rounded-xl border border-border p-4">
            <h3 className="text-sm font-medium text-text-primary">
              {editingId ? t('editTitle') : t('newTitle')}
            </h3>
            <label className="block space-y-1">
              <span className="text-xs text-text-tertiary">{t('dateLabel')}</span>
              <input
                type="datetime-local"
                value={dueAtInput}
                onChange={(event) => setDueAtInput(event.target.value)}
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-text-tertiary">{t('notesLabel')}</span>
              <textarea
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                maxLength={limits?.maxNoteLength ?? 1000}
                rows={3}
                placeholder={t('notesPlaceholder')}
                className="w-full resize-none rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary"
              />
              <span className="block text-xs text-text-tertiary">{t('notesHint')}</span>
            </label>

            {formError && (
              <p className="flex items-start gap-1.5 text-sm text-danger">
                <AlertCircle size={14} className="mt-0.5 shrink-0" />
                {formError}
              </p>
            )}

            <div className="flex justify-end gap-2">
              {editingId && (
                <button
                  onClick={resetForm}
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
                {editingId ? t('save') : t('schedule')}
              </button>
            </div>
          </section>
        ))}

        {featureOff && <p className="text-sm text-text-tertiary">{t('notInPlan')}</p>}
      </div>
    </Modal>
  );
}
