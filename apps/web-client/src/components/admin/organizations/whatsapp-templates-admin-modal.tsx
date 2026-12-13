'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useFormatter, useTranslations } from 'next-intl';
import {
  DownloadCloud,
  FilePenLine,
  Loader2,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { Modal } from '@/components/ui/modal';
import {
  useAdminWhatsappTemplateMutations,
  useAdminWhatsappTemplates,
} from '@/hooks/messaging/use-admin-whatsapp-config';
import { useApiErrorMessage } from '@/hooks/shared/use-api-error-message';
import { btnGhost, btnPrimary, inputClass, labelClass } from '@/app/[locale]/admin/_styles';
import {
  type WhatsAppTemplate,
  type WhatsAppTemplateImportSummary,
  type WhatsAppTemplateRef,
  type WhatsAppTemplateStatusGroup,
  type WhatsAppTemplateStatusRefresh,
  emptyTemplateStatusCounts,
  templateEditBlockReason,
  templateStatusGroup,
  validateTemplateVariableNames,
} from '@tesseract/types';
import { isToastHandled } from '@/lib/api/api-error';
import { WhatsappTemplateCreateForm } from './whatsapp-template-create-form';
import { WhatsappTemplateHeaderImagePicker } from './whatsapp-template-header-image-picker';
import {
  WhatsappTemplateVariableNames,
  templateVariableNamesFor,
} from './whatsapp-template-variable-names';
import {
  STATUS_GROUP_CLASS,
  TemplateReviewDetails,
  TemplateStatusSummary,
} from './whatsapp-template-status';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  organizationId: string;
  configId: string;
  configLabel: string;
  /** Proveedor del número: de dónde se importan las plantillas (Meta o YCloud). */
  provider: string;
  /** Sin WABA no hay dónde crear ni de dónde importar. */
  wabaId: string | null;
}

const refLabel = ({ name, language }: WhatsAppTemplateRef) => `${name} (${language})`;

interface FormState {
  id: string | null;
  name: string;
  displayName: string;
  language: string;
  /** Nombres de las variables del cuerpo, en el orden en que se mandan sus valores. */
  variableNames: string[];
  /** Cuántos nombres tenía guardados la plantilla; `null` en una nueva. */
  savedVariableCount: number | null;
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
  variableNames: [],
  savedVariableCount: null,
  body: '',
  imported: false,
  named: false,
};

/**
 * Plantillas de un número: se crean en su WABA (y se mandan a revisión), se importan de ella y se
 * sigue su estado de revisión. El schema las cuelga de `WhatsAppConfig`; cualquier workflow con
 * acceso al número puede mandarlas, no solo el que lo tiene como default.
 *
 * Capturar a mano queda como salida secundaria: para cuando la plantilla existe pero no se puede
 * crear ni importar desde aquí (sin WABA, o el proveedor no responde). Ese formulario es también el
 * de edición, que solo toca lo nuestro (nombre amigable, nombres de variables).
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
  const format = useFormatter();
  const getApiErrorMessage = useApiErrorMessage();
  const { data: templates, isLoading } = useAdminWhatsappTemplates(
    organizationId,
    isOpen ? configId : null,
  );
  const { createTemplate, updateTemplate, deleteTemplate, importTemplates, refreshStatuses, setHeaderImage } =
    useAdminWhatsappTemplateMutations(organizationId, configId);

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  /** Formulario de la WABA abierto: crear (`'new'`) o editar esa plantilla. */
  const [remoteForm, setRemoteForm] = useState<'new' | WhatsAppTemplate | null>(null);
  const [lastImport, setLastImport] = useState<WhatsAppTemplateImportSummary | null>(null);
  const [lastRefresh, setLastRefresh] = useState<WhatsAppTemplateStatusRefresh | null>(null);
  const [statusFilter, setStatusFilter] = useState<WhatsAppTemplateStatusGroup | null>(null);
  // "Ahora" para las fechas relativas y el aviso de 24 h. Se fija al abrir y se mueve con cada
  // consulta a la WABA, no en cada render.
  const [now, setNow] = useState(() => Date.now());

  const sourceLabel = provider === 'meta' ? 'Meta' : 'YCloud';

  const counts = useMemo(() => {
    const result = emptyTemplateStatusCounts();
    for (const template of templates ?? []) result[templateStatusGroup(template.status)]++;
    return result;
  }, [templates]);
  const visibleTemplates = useMemo(
    () =>
      statusFilter
        ? (templates ?? []).filter((template) => templateStatusGroup(template.status) === statusFilter)
        : (templates ?? []),
    [templates, statusFilter],
  );

  const handleImport = () => {
    importTemplates.mutate(undefined, {
      onSuccess: (summary) => {
        setLastImport(summary);
        setNow(Date.now());
        toast.success(t('importDone', { total: summary.total }));
      },
      onError: (e) => !isToastHandled(e) && toast.error(getApiErrorMessage(e)),
    });
  };

  const handleRefresh = () => {
    refreshStatuses.mutate(undefined, {
      onSuccess: (result) => {
        setLastRefresh(result);
        setNow(Date.now());
        toast.success(
          result.changed.length > 0
            ? t('refreshChanged', { count: result.changed.length })
            : t('refreshNoChanges'),
        );
      },
      onError: (e) => !isToastHandled(e) && toast.error(getApiErrorMessage(e)),
    });
  };

  const startManual = () => {
    setShowErrors(false);
    setForm(EMPTY_FORM);
    setIsFormOpen(true);
  };

  const startEdit = (template: WhatsAppTemplate) => {
    setShowErrors(false);
    setForm({
      id: template.id,
      name: template.name,
      displayName: template.displayName ?? '',
      language: template.language,
      variableNames: template.variables?.body ?? [],
      savedVariableCount: template.variables?.body?.length ?? 0,
      body: template.body ?? '',
      imported: Boolean(template.externalId),
      named: template.parameterFormat === 'NAMED',
    });
    setIsFormOpen(true);
  };

  const handleSubmit = () => {
    const name = form.name.trim();
    if (!name) return;

    // Las de Meta (`NAMED`) no se mandan, así que no hay nada suyo que corregir aquí.
    const names = templateVariableNamesFor(form.body, form.variableNames);
    if (!form.named && validateTemplateVariableNames({ body: form.body, names }).length > 0) {
      setShowErrors(true);
      return;
    }
    const saved = templates?.find((template) => template.id === form.id);

    const data = {
      name,
      displayName: form.displayName.trim() || undefined,
      language: form.language.trim() || 'es_MX',
      variables: { ...saved?.variables, body: names },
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
      size="xl"
    >
      {remoteForm ? (
        <WhatsappTemplateCreateForm
          // Una instancia por plantilla: el borrador se precarga al montar.
          key={remoteForm === 'new' ? 'new' : remoteForm.id}
          organizationId={organizationId}
          configId={configId}
          sourceLabel={sourceLabel}
          provider={provider}
          editing={remoteForm === 'new' ? undefined : remoteForm}
          onCancel={() => setRemoteForm(null)}
          onDone={() => {
            setRemoteForm(null);
            setStatusFilter(null);
            setNow(Date.now());
          }}
        />
      ) : (
      <div className="space-y-4">
        <p className="text-xs text-text-secondary">{t('subtitle')}</p>

        <div className="space-y-3 rounded-xl border border-border p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-text-primary">
              {t('wabaTitle', { source: sourceLabel })}
            </p>
            <p className="text-[11px] text-text-tertiary">
              {wabaId ? t('wabaHint', { wabaId }) : t('importNeedsWaba')}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              className={btnPrimary}
              onClick={() => setRemoteForm('new')}
              disabled={!wabaId}
            >
              <Plus size={14} />
              {t('createButton', { source: sourceLabel })}
            </button>
            <button
              className={btnGhost}
              onClick={handleImport}
              disabled={!wabaId || importTemplates.isPending}
              data-tooltip={t('importHint')}
            >
              {importTemplates.isPending ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <DownloadCloud size={14} />
              )}
              {t('importButton', { source: sourceLabel })}
            </button>
            <button
              className={btnGhost}
              onClick={handleRefresh}
              disabled={!wabaId || !templates?.length || refreshStatuses.isPending}
              data-tooltip={t('refreshHint')}
            >
              <RefreshCw size={14} className={refreshStatuses.isPending ? 'animate-spin' : undefined} />
              {t('refreshButton')}
            </button>
          </div>

          {lastRefresh && (
            <div className="space-y-1 border-t border-border pt-2 text-xs text-text-secondary">
              <p>
                {t('refreshSummary', {
                  time: format.dateTime(new Date(lastRefresh.checkedAt), { timeStyle: 'short' }),
                  checked: lastRefresh.checked,
                  changed: lastRefresh.changed.length,
                })}
              </p>
              {lastRefresh.changed.map((change) => (
                <p key={refLabel(change)}>
                  {t('refreshChange', {
                    name: refLabel(change),
                    from: change.from ?? t('noStatus'),
                    to: change.to,
                  })}
                </p>
              ))}
              {lastRefresh.missing.length > 0 && (
                <p className="text-[var(--warning-text-adaptive)]">
                  {t('refreshMissing', { names: lastRefresh.missing.map(refLabel).join(', ') })}
                </p>
              )}
            </div>
          )}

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

        {!isLoading && !!templates?.length && (
          <TemplateStatusSummary counts={counts} selected={statusFilter} onSelect={setStatusFilter} />
        )}

        {isLoading ? (
          <div className="flex justify-center py-8">
            <Loader2 size={20} className="animate-spin text-text-tertiary" />
          </div>
        ) : !visibleTemplates.length ? (
          <p className="rounded-xl border border-dashed border-border py-6 text-center text-sm text-text-secondary">
            {templates?.length ? t('emptyFiltered') : t('empty')}
          </p>
        ) : (
          <ul className="space-y-2">
            {visibleTemplates.map((template) => (
              <li
                key={template.id}
                className="flex items-start justify-between gap-3 rounded-xl border border-border p-3"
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
                        <span className={STATUS_GROUP_CLASS[templateStatusGroup(template.status)]}>
                          {template.status}
                        </span>
                      </>
                    )}
                    {!template.isActive && t('inactiveSuffix')}
                  </p>
                  {template.unsupportedReason && (
                    <p className="truncate text-[11px] text-[var(--danger-text-adaptive)]">
                      {t(`unsupported.${template.unsupportedReason}`)}
                    </p>
                  )}
                  {/* La imagen por defecto se cambia aquí sin pasar por Meta: Meta aprueba el
                      formato, no una imagen fija. Sin ella, el agente no ve la plantilla. */}
                  {template.headerFormat === 'IMAGE' && !template.unsupportedReason && (
                    <div className="mt-1.5 space-y-1">
                      {!template.headerImageId && (
                        <p className="text-[11px] text-[var(--warning-text-adaptive)]">
                          {t('headerImageMissing')}
                        </p>
                      )}
                      <WhatsappTemplateHeaderImagePicker
                        compact
                        organizationId={organizationId}
                        configId={configId}
                        imageId={template.headerImageId}
                        busy={setHeaderImage.isPending && setHeaderImage.variables?.id === template.id}
                        onUploaded={async (imageId) => {
                          await setHeaderImage.mutateAsync({ id: template.id, imageId });
                          toast.success(t('headerImageSaved'));
                        }}
                      />
                    </div>
                  )}
                  <TemplateReviewDetails template={template} now={now} />
                  {template.syncedAt && (
                    <p className="text-[11px] text-text-tertiary">
                      {t('syncedAt', {
                        date: format.dateTime(new Date(template.syncedAt), {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        }),
                      })}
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
                  {!!wabaId && templateEditBlockReason(template, provider) === null && (
                    <button
                      onClick={() => setRemoteForm(template)}
                      data-tooltip={t('editRemoteTitle', { source: sourceLabel })}
                      aria-label={t('editRemoteTitle', { source: sourceLabel })}
                      className="rounded-xl p-1.5 text-text-secondary transition-colors hover:bg-[var(--surface-tint)]"
                    >
                      <FilePenLine size={14} />
                    </button>
                  )}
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

            <WhatsappTemplateVariableNames
              body={form.body}
              names={form.variableNames}
              onChange={(variableNames) => setForm((f) => ({ ...f, variableNames }))}
              named={form.named}
              savedCount={form.savedVariableCount}
              showErrors={showErrors}
            />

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
          // Secundario a propósito: lo normal es crear o importar. Queda para cuando la plantilla
          // existe pero no se puede traer desde aquí.
          <p className="text-center text-[11px] text-text-tertiary">
            {t('manualPrompt')}{' '}
            <button
              type="button"
              onClick={startManual}
              className="font-medium text-text-secondary underline underline-offset-2 hover:text-text-primary"
            >
              {t('manualLink')}
            </button>
          </p>
        )}

        <div className="flex justify-end pt-1">
          <button className={btnGhost} onClick={onClose}>
            {t('close')}
          </button>
        </div>
      </div>
      )}
    </Modal>
  );
}
