'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { DownloadCloud, Loader2, Pencil, Plus, Power, Trash2, X } from 'lucide-react';
import { Modal } from '@/components/ui/modal';
import {
  useAdminWhatsappTemplateMutations,
  useAdminWhatsappTemplates,
} from '@/hooks/messaging/use-admin-whatsapp-config';
import { useApiErrorMessage } from '@/hooks/shared/use-api-error-message';
import { btnGhost, btnPrimary, inputClass, labelClass } from '@/app/[locale]/admin/_styles';
import type { WhatsAppTemplate, WhatsAppTemplateImportSummary, WhatsAppTemplateRef } from '@tesseract/types';
import { isToastHandled } from '@/lib/api/api-error';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  organizationId: string;
  configId: string;
  configLabel: string;
  /** Proveedor del número: de dónde se importan las plantillas (Meta o YCloud). */
  provider: string;
  /** Sin WABA no hay de dónde importar. */
  wabaId: string | null;
}

/** Color del estado en Meta: texto plano con color, sin píldoras. */
function statusClass(status: string): string {
  if (status === 'APPROVED') return 'text-[var(--success-text-adaptive)]';
  if (status === 'PENDING' || status === 'IN_APPEAL') return 'text-[var(--warning-text-adaptive)]';
  return 'text-[var(--danger-text-adaptive)]';
}

const refLabel = ({ name, language }: WhatsAppTemplateRef) => `${name} (${language})`;

interface FormState {
  id: string | null;
  name: string;
  displayName: string;
  language: string;
  /** Variables del cuerpo, separadas por coma — es lo que de verdad se usa al mandar. */
  bodyVariables: string;
  /** Texto aprobado en Meta. Lo necesitan los eventos programados (el agente lo lee). */
  body: string;
  /** Importada desde la WABA: nombre, idioma y texto son de Meta y no se editan aquí. */
  imported: boolean;
  /** `NAMED`: los nombres de variables son los de Meta y tampoco se editan. */
  named: boolean;
}

const EMPTY_FORM: FormState = {
  id: null,
  name: '',
  displayName: '',
  language: 'es_MX',
  bodyVariables: '',
  body: '',
  imported: false,
  named: false,
};

/**
 * CRUD de templates de un número — Meta los registra por número (WABA), no por
 * organización ni por workflow, así que el schema los cuelga de `WhatsAppConfig`.
 * Cualquier workflow con acceso a este número puede mandarlos, no solo el que lo tiene
 * como default: no hace falta (ni existe) un vínculo template↔workflow.
 *
 * Header/botones también existen en el schema (`variables.header`/`variables.buttons`)
 * pero se quedan fuera de este formulario a propósito — el caso de uso real es casi
 * siempre variables del cuerpo.
 */
export function WhatsappTemplatesAdminModal({
  isOpen,
  onClose,
  organizationId,
  configId,
  configLabel,
  provider,
  wabaId,
}: Props) {
  const t = useTranslations('Admin.WhatsappTemplatesModal');
  const getApiErrorMessage = useApiErrorMessage();
  const { data: templates, isLoading } = useAdminWhatsappTemplates(
    organizationId,
    isOpen ? configId : null,
  );
  const { createTemplate, updateTemplate, deleteTemplate, importTemplates } =
    useAdminWhatsappTemplateMutations(organizationId, configId);

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [lastImport, setLastImport] = useState<WhatsAppTemplateImportSummary | null>(null);

  const sourceLabel = provider === 'meta' ? 'Meta' : 'YCloud';

  const handleImport = () => {
    importTemplates.mutate(undefined, {
      onSuccess: (summary) => {
        setLastImport(summary);
        toast.success(t('importDone', { total: summary.total }));
      },
      onError: (e) => !isToastHandled(e) && toast.error(getApiErrorMessage(e)),
    });
  };

  const startCreate = () => {
    setForm(EMPTY_FORM);
    setIsFormOpen(true);
  };

  const startEdit = (template: WhatsAppTemplate) => {
    setForm({
      id: template.id,
      name: template.name,
      displayName: template.displayName ?? '',
      language: template.language,
      bodyVariables: (template.variables?.body ?? []).join(', '),
      body: template.body ?? '',
      imported: Boolean(template.externalId),
      named: template.parameterFormat === 'NAMED',
    });
    setIsFormOpen(true);
  };

  const handleSubmit = () => {
    const name = form.name.trim();
    if (!name) return;

    const body = form.bodyVariables
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);

    const data = {
      name,
      displayName: form.displayName.trim() || undefined,
      language: form.language.trim() || 'es_MX',
      variables: { body },
      body: form.body.trim() || undefined,
    };
    // De una importada solo se edita lo que es del equipo: el nombre amigable y, si es
    // posicional, los nombres de sus variables. Lo demás lo pisa la siguiente importación.
    const importedData = {
      displayName: data.displayName,
      ...(!form.named && { variables: data.variables }),
    };

    const mutation = form.id
      ? updateTemplate.mutateAsync({ id: form.id, data: form.imported ? importedData : data })
      : createTemplate.mutateAsync(data);

    mutation
      .then(() => {
        toast.success(form.id ? t('templateUpdated') : t('templateCreated'));
        setIsFormOpen(false);
        setForm(EMPTY_FORM);
      })
      .catch((e: unknown) => !isToastHandled(e) && toast.error(getApiErrorMessage(e)));
  };

  const handleDelete = (template: WhatsAppTemplate) => {
    deleteTemplate.mutate(template.id, {
      onSuccess: () => toast.success(t('templateDeleted')),
      onError: (e) => !isToastHandled(e) && toast.error(getApiErrorMessage(e)),
    });
  };

  const handleToggleActive = (template: WhatsAppTemplate) => {
    updateTemplate.mutate(
      { id: template.id, data: { isActive: !template.isActive } },
      { onError: (e) => !isToastHandled(e) && toast.error(getApiErrorMessage(e)) },
    );
  };

  const isSaving = createTemplate.isPending || updateTemplate.isPending;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('modalTitle', { config: configLabel })}
      size="lg"
    >
      <div className="space-y-4">
        <p className="text-xs text-text-secondary">{t('subtitle')}</p>

        <div className="space-y-2 rounded-xl border border-border p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-text-primary">
                {t('importTitle', { source: sourceLabel })}
              </p>
              <p className="text-[11px] text-text-tertiary">
                {wabaId ? t('importHint', { wabaId }) : t('importNeedsWaba')}
              </p>
            </div>
            <button
              className={`${btnPrimary} shrink-0`}
              onClick={handleImport}
              disabled={!wabaId || importTemplates.isPending}
            >
              {importTemplates.isPending ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <DownloadCloud size={14} />
              )}
              {t('importButton', { source: sourceLabel })}
            </button>
          </div>

          {lastImport && (
            <div className="space-y-1 border-t border-border pt-2 text-xs text-text-secondary">
              <p>
                {t('importSummary', {
                  total: lastImport.total,
                  created: lastImport.created.length,
                  updated: lastImport.updated.length,
                  deactivated: lastImport.deactivated.length,
                })}
              </p>
              {lastImport.deactivated.length > 0 && (
                <p className="text-[var(--warning-text-adaptive)]">
                  {t('importDeactivated', {
                    names: lastImport.deactivated.map(refLabel).join(', '),
                  })}
                </p>
              )}
              {lastImport.variablesReset.length > 0 && (
                <p className="text-[var(--warning-text-adaptive)]">
                  {t('importVariablesReset', {
                    names: lastImport.variablesReset.map(refLabel).join(', '),
                  })}
                </p>
              )}
              {lastImport.unsupported.length > 0 && (
                <p className="text-[var(--danger-text-adaptive)]">
                  {t('importUnsupported', {
                    names: lastImport.unsupported
                      .map((item) => `${refLabel(item)}: ${t(`unsupported.${item.reason}`)}`)
                      .join('; '),
                  })}
                </p>
              )}
            </div>
          )}
        </div>

        {isLoading ? (
          <div className="flex justify-center py-8">
            <Loader2 size={20} className="animate-spin text-text-tertiary" />
          </div>
        ) : !templates?.length ? (
          <p className="rounded-xl border border-dashed border-border py-6 text-center text-sm text-text-secondary">
            {t('empty')}
          </p>
        ) : (
          <ul className="space-y-2">
            {templates.map((template) => (
              <li
                key={template.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-border p-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-text-primary">
                    {template.displayName || template.name}
                  </p>
                  <p className="truncate text-xs text-text-tertiary">
                    {template.name} · {template.language}
                    {template.category && ` · ${template.category}`}
                    {template.status && (
                      <>
                        {' · '}
                        <span className={statusClass(template.status)}>{template.status}</span>
                      </>
                    )}
                    {!template.isActive && t('inactiveSuffix')}
                  </p>
                  {template.unsupportedReason && (
                    <p className="truncate text-[11px] text-[var(--danger-text-adaptive)]">
                      {t(`unsupported.${template.unsupportedReason}`)}
                    </p>
                  )}
                  {template.syncedAt && (
                    <p className="text-[11px] text-text-tertiary">
                      {t('syncedAt', { date: new Date(template.syncedAt).toLocaleString() })}
                    </p>
                  )}
                  <p className="mt-0.5 truncate font-mono text-[11px] text-text-tertiary">
                    {template.id}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    onClick={() => handleToggleActive(template)}
                    data-tooltip={template.isActive ? t('deactivateTitle') : t('activateTitle')} aria-label={template.isActive ? t('deactivateTitle') : t('activateTitle')}
                    className={`rounded-xl p-1.5 transition-colors hover:bg-[var(--surface-tint)] ${
                      template.isActive
                        ? 'text-[var(--success-text-adaptive)]'
                        : 'text-text-tertiary'
                    }`}
                  >
                    <Power size={14} />
                  </button>
                  <button
                    onClick={() => startEdit(template)}
                    data-tooltip={t('editTitle')} aria-label={t('editTitle')}
                    className="rounded-xl p-1.5 text-text-secondary transition-colors hover:bg-[var(--surface-tint)]"
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    onClick={() => handleDelete(template)}
                    data-tooltip={t('deleteTitle')} aria-label={t('deleteTitle')}
                    className="rounded-xl p-1.5 text-danger transition-colors hover:bg-[var(--danger-tint-hover)]"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {isFormOpen ? (
          <div className="space-y-3 rounded-xl border border-border p-3">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-text-primary">
                {form.id ? t('editFormTitle') : t('newFormTitle')}
              </p>
              <button
                onClick={() => setIsFormOpen(false)}
                className="rounded-lg p-1 text-text-tertiary transition-colors hover:bg-[var(--surface-tint)]"
              >
                <X size={14} />
              </button>
            </div>

            <div>
              <label className={labelClass}>{t('nameLabel')}</label>
              <input
                className={inputClass}
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder={t('namePlaceholder')}
                disabled={form.imported}
              />
              <p className="mt-1 text-[11px] text-text-tertiary">
                {form.imported ? t('importedFieldsHint') : t('nameHint')}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>{t('displayNameLabel')}</label>
                <input
                  className={inputClass}
                  value={form.displayName}
                  onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))}
                />
              </div>
              <div>
                <label className={labelClass}>{t('languageLabel')}</label>
                <input
                  className={inputClass}
                  value={form.language}
                  onChange={(e) => setForm((f) => ({ ...f, language: e.target.value }))}
                  placeholder="es_MX"
                  disabled={form.imported}
                />
              </div>
            </div>

            <div>
              <label className={labelClass}>{t('bodyVariablesLabel')}</label>
              <input
                className={inputClass}
                value={form.bodyVariables}
                onChange={(e) => setForm((f) => ({ ...f, bodyVariables: e.target.value }))}
                placeholder={t('bodyVariablesPlaceholder')}
                disabled={form.named}
              />
              <p className="mt-1 text-[11px] text-text-tertiary">
                {form.named ? t('namedVariablesHint') : t('bodyVariablesHint')}
              </p>
            </div>

            <div>
              <label className={labelClass}>{t('bodyLabel')}</label>
              <textarea
                className={`${inputClass} min-h-[80px] resize-y`}
                value={form.body}
                onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
                placeholder={t('bodyPlaceholder')}
                disabled={form.imported}
              />
              <p className="mt-1 text-[11px] text-text-tertiary">{t('bodyHint')}</p>
            </div>

            <button
              className={`${btnPrimary} w-full justify-center`}
              onClick={handleSubmit}
              disabled={!form.name.trim() || isSaving}
            >
              {isSaving && <Loader2 size={14} className="animate-spin" />}
              {form.id ? t('save') : t('createTemplate')}
            </button>
          </div>
        ) : (
          <button
            onClick={startCreate}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-border py-2.5 text-sm font-medium text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary"
          >
            <Plus size={16} />
            {t('addTemplate')}
          </button>
        )}

        <div className="flex justify-end pt-1">
          <button className={btnGhost} onClick={onClose}>
            {t('close')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
