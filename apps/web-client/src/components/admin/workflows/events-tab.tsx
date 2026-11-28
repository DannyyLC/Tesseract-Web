'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { AlertTriangle, CalendarClock, CheckCircle2, Loader2, Play } from 'lucide-react';
import { CopyButton } from '@/components/ui/copy-button';
import { useApiErrorMessage } from '@/hooks/shared/use-api-error-message';
import {
  useAdminScheduledEventsMutations,
  useAdminWorkflowEvents,
  useAdminWorkflowEventsTool,
} from '@/hooks/automation/use-admin-scheduled-events';
import type { AdminWorkflowDetail } from '@/lib/api/endpoints/automation/workflows/workflows-admin-api';
import { isToastHandled } from '@/lib/api/api-error';
import {
  btnGhost,
  btnPrimary,
  emptyClass,
  inputClass,
  labelClass,
  monoClass,
  noteClass,
  sectionClass,
  sectionTitleClass,
  warningBannerClass,
} from '@/app/[locale]/admin/_styles';

interface Props {
  workflow: AdminWorkflowDetail;
}

const STATUS_CLASS: Record<string, string> = {
  PENDING: 'text-info-600',
  QUEUED: 'text-info-600',
  RUNNING: 'text-accent',
  DONE: 'text-success-600',
  EXPIRED: 'text-warning-600',
  FAILED: 'text-danger',
  PAUSED: 'text-warning-600',
};

/**
 * Eventos programados del workflow, para el super admin: dar de alta la tool `scheduled_events`,
 * fijar la plantilla de WhatsApp que se usa fuera de la ventana de 24 h y ver los eventos.
 *
 * No toca el borrador del config: la tool se crea y se vincula al instante, pero que un agente la
 * use (su id en `agents[x].tools`) y lo que dice su prompt sigue siendo cosa del config.
 */
export function EventsTab({ workflow }: Props) {
  const t = useTranslations('Admin.WorkflowEditor.events');
  const getApiErrorMessage = useApiErrorMessage();
  const { data: status, isLoading } = useAdminWorkflowEventsTool(
    workflow.organizationId,
    workflow.id,
  );
  const { data: events = [] } = useAdminWorkflowEvents(workflow.organizationId, workflow.id);
  const { enableTool, setTemplate, dispatchNow } = useAdminScheduledEventsMutations(
    workflow.organizationId,
    workflow.id,
  );
  const [templateId, setTemplateId] = useState<string | null>(null);

  const tool = status?.tool ?? null;
  const currentTemplateId = tool?.config?.templates?.whatsapp ?? '';
  const selectedTemplateId = templateId ?? currentTemplateId;
  const selectedTemplate = status?.templates.find((tpl) => tpl.id === selectedTemplateId);

  /** Agentes del config (guardado) que ya tienen la tool en su `tools`. */
  const assignedAgents = useMemo(() => {
    if (!tool) return [];
    const agents = (workflow.config?.agents ?? {}) as Record<string, { tools?: unknown[] }>;
    return Object.entries(agents)
      .filter(([, agent]) =>
        (agent.tools ?? []).some((entry) =>
          typeof entry === 'string'
            ? entry === tool.id
            : (entry as { id?: string })?.id === tool.id,
        ),
      )
      .map(([name]) => name);
  }, [tool, workflow.config]);

  const onError = (error: unknown) =>
    !isToastHandled(error) && toast.error(getApiErrorMessage(error));

  if (isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 size={18} className="animate-spin text-text-tertiary" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <p className="text-xs text-text-secondary">{t('intro')}</p>

      {/* ── Tool ── */}
      <section className={`${sectionClass} space-y-3 p-4`}>
        <h3 className={sectionTitleClass}>{t('toolTitle')}</h3>
        {!tool ? (
          <>
            <p className="text-sm text-text-secondary">{t('toolMissing')}</p>
            <button
              className={btnPrimary}
              disabled={enableTool.isPending || !!workflow.deletedAt}
              onClick={() =>
                enableTool.mutate(undefined, {
                  onSuccess: () => toast.success(t('toolCreated')),
                  onError,
                })
              }
            >
              {enableTool.isPending && <Loader2 size={14} className="animate-spin" />}
              {t('enableTool')}
            </button>
          </>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <span className="text-sm text-text-primary">{tool.displayName}</span>
              <code className={monoClass}>{tool.id}</code>
              <CopyButton text={tool.id} />
            </div>
            {assignedAgents.length > 0 ? (
              <p className="flex items-center gap-1.5 text-sm text-success-600">
                <CheckCircle2 size={14} />
                {t('assignedTo', { agents: assignedAgents.join(', ') })}
              </p>
            ) : (
              <p className="flex items-center gap-1.5 text-sm text-warning-600">
                <AlertTriangle size={14} />
                {t('notAssigned')}
              </p>
            )}
            <p className={noteClass}>{t('toolHint')}</p>
          </>
        )}
      </section>

      {/* ── Plantilla de WhatsApp ── */}
      {tool && (
        <section className={`${sectionClass} space-y-3 p-4`}>
          <h3 className={sectionTitleClass}>{t('templateTitle')}</h3>
          <p className="text-sm text-text-secondary">{t('templateIntro')}</p>

          {status && status.templates.length === 0 ? (
            <div className={warningBannerClass}>{t('noTemplates')}</div>
          ) : (
            <>
              <label className="block">
                <span className={labelClass}>{t('templateLabel')}</span>
                <select
                  className={inputClass}
                  value={selectedTemplateId}
                  onChange={(event) => setTemplateId(event.target.value)}
                >
                  <option value="">{t('noTemplateOption')}</option>
                  {status?.templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {(tpl.displayName || tpl.name) +
                        (tpl.phoneNumber ? ` · ${tpl.phoneNumber}` : '')}
                      {tpl.body ? '' : ` — ${t('missingBody')}`}
                    </option>
                  ))}
                </select>
              </label>

              {selectedTemplate && (
                <div className="space-y-1 rounded-xl border border-border p-3 text-sm">
                  <p className="text-text-secondary">
                    {selectedTemplate.body || (
                      <span className="text-warning-600">{t('missingBodyHint')}</span>
                    )}
                  </p>
                  {(selectedTemplate.variables?.body ?? []).length > 0 && (
                    <p className="text-xs text-text-tertiary">
                      {t('fields', { fields: (selectedTemplate.variables?.body ?? []).join(', ') })}
                    </p>
                  )}
                </div>
              )}

              <button
                className={btnPrimary}
                disabled={setTemplate.isPending || selectedTemplateId === currentTemplateId}
                onClick={() =>
                  setTemplate.mutate(
                    { toolId: tool.id, whatsapp: selectedTemplateId || null },
                    {
                      onSuccess: () => {
                        setTemplateId(null);
                        toast.success(t('templateSaved'));
                      },
                      onError,
                    },
                  )
                }
              >
                {setTemplate.isPending && <Loader2 size={14} className="animate-spin" />}
                {t('saveTemplate')}
              </button>
            </>
          )}
          <p className={noteClass}>{t('messengerNote')}</p>
        </section>
      )}

      {/* ── Eventos ── */}
      <section className={`${sectionClass} space-y-3 p-4`}>
        <div className="flex items-center justify-between gap-3">
          <h3 className={sectionTitleClass}>{t('eventsTitle')}</h3>
          <button
            className={btnGhost}
            disabled={dispatchNow.isPending}
            data-tooltip={t('dispatchHint')}
            onClick={() =>
              dispatchNow.mutate(undefined, {
                onSuccess: (summary) =>
                  toast.success(t('dispatched', { queued: summary?.queued ?? 0 })),
                onError,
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

        {events.length === 0 ? (
          <div className={emptyClass}>{t('noEvents')}</div>
        ) : (
          <ul className="space-y-2">
            {events.map((event) => (
              <li key={event.id} className="rounded-xl border border-border p-3 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <CalendarClock size={14} className="text-text-tertiary" />
                  <span className="text-text-primary">
                    {new Date(event.dueAt).toLocaleString()}
                  </span>
                  <span className={`font-medium ${STATUS_CLASS[event.status] ?? ''}`}>
                    {t(`status.${event.status}`)}
                  </span>
                  <span className="text-text-tertiary">{t(`actor.${event.createdByType}`)}</span>
                  {event.conversationId && (
                    <code className={monoClass}>{event.conversationId.slice(0, 8)}</code>
                  )}
                </div>
                {event.notes && <p className="mt-1 text-text-secondary">{event.notes}</p>}
                {event.lastError && (
                  <p className="mt-1 text-xs text-text-tertiary">{event.lastError}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
