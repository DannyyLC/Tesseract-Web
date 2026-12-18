'use client';

import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ArrowLeft, Braces, ExternalLink, Image as ImageIcon, Loader2, Phone, Plus, Reply, Send, Type, X } from 'lucide-react';
import {
  type WhatsAppTemplate,
  draftFromTemplate,
  TEMPLATE_DRAFT_LANGUAGES,
  TEMPLATE_DRAFT_LIMITS,
  type TemplateDraftButton,
  type TemplateDraftCategory,
  type TemplateDraftHeaderFormat,
  type TemplateDraftVariable,
  type WhatsAppTemplateDraft,
  renumberTemplatePlaceholders,
  validateTemplateDraft,
} from '@tesseract/types';
import { InfiniteSelect } from '@/components/ui/infinite-select';
import RootApi from '@/lib/api/endpoints/root-api';
import { WhatsappTemplateHeaderImagePicker } from './whatsapp-template-header-image-picker';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useAdminWhatsappTemplateMutations } from '@/hooks/messaging/use-admin-whatsapp-config';
import { useApiErrorMessage } from '@/hooks/shared/use-api-error-message';
import { isToastHandled } from '@/lib/api/api-error';
import {
  btnGhost,
  btnPrimary,
  dangerBannerClass,
  inputClass,
  labelClass,
  noteClass,
  selectTriggerClass,
  warningBannerClass,
} from '@/app/[locale]/admin/_styles';

interface Props {
  organizationId: string;
  configId: string;
  /** "Meta" o "YCloud": a dónde se manda a revisión. */
  sourceLabel: string;
  /** `WhatsAppConfig.provider`. El header con imagen solo se ofrece en YCloud. */
  provider: string;
  /**
   * Con una plantilla, edita en vez de crear: precarga lo guardado, no deja cambiar nombre, idioma
   * ni categoría, y al enviar la manda de nuevo a revisión. Solo para las que
   * `templateEditBlockReason` permite.
   */
  editing?: WhatsAppTemplate;
  onDone: () => void;
  onCancel: () => void;
}

/**
 * Nombre de plantilla (y de variable) como lo acepta Meta: minúsculas, números y `_`. Se normaliza
 * mientras se escribe para que el error ni siquiera aparezca: "Recordatorio de cita" queda
 * `recordatorio_de_cita`.
 */
export function toSnakeCase(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
}

const EMPTY_DRAFT: WhatsAppTemplateDraft = {
  name: '',
  language: 'es_MX',
  category: 'UTILITY',
  displayName: '',
  header: '',
  body: '',
  footer: '',
  variables: [],
  buttons: [],
};

const NEW_BUTTON: Record<TemplateDraftButton['type'], TemplateDraftButton> = {
  QUICK_REPLY: { type: 'QUICK_REPLY', text: '' },
  URL: { type: 'URL', text: '', url: 'https://' },
  PHONE_NUMBER: { type: 'PHONE_NUMBER', text: '', phoneNumber: '+52' },
};

/**
 * Crea (o edita) una plantilla en la WABA del número y la manda a revisión. Siempre posicional: el cuerpo
 * lleva `{{1}}`, `{{2}}`… y cada uno tiene un nombre (para el agente) y un ejemplo (para Meta). Las
 * reglas son las mismas que aplica el gateway (`validateTemplateDraft`), así que lo que pasa aquí no
 * lo rechaza el servidor por forma, solo Meta por contenido.
 */
export function WhatsappTemplateCreateForm({
  organizationId,
  configId,
  sourceLabel,
  provider,
  editing,
  onDone,
  onCancel,
}: Props) {
  const t = useTranslations('Admin.WhatsappTemplatesModal.Create');
  const getApiErrorMessage = useApiErrorMessage();
  const { createRemoteTemplate, editRemoteTemplate } = useAdminWhatsappTemplateMutations(
    organizationId,
    configId,
  );
  const submission = editing ? editRemoteTemplate : createRemoteTemplate;

  const [draft, setDraft] = useState<WhatsAppTemplateDraft>(
    () => (editing && draftFromTemplate(editing)) || EMPTY_DRAFT,
  );
  const [showErrors, setShowErrors] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const validation = useMemo(() => validateTemplateDraft(draft), [draft]);
  const errorsByField = useMemo(() => {
    const map = new Map<string, string>();
    for (const issue of validation.errors) {
      if (!map.has(issue.field)) map.set(issue.field, t(`errors.${issue.code}`));
    }
    return map;
  }, [validation, t]);
  const fieldError = (field: string) => (showErrors ? errorsByField.get(field) : undefined);

  const update = (patch: Partial<WhatsAppTemplateDraft>) => setDraft((d) => ({ ...d, ...patch }));

  /** Todo cambio al cuerpo pasa por aquí: deja la numeración seguida y las variables en su lugar. */
  const setBody = (body: string, variables: TemplateDraftVariable[] = draft.variables) => {
    const renumbered = renumberTemplatePlaceholders(body, variables);
    setDraft((d) => ({ ...d, ...renumbered }));
  };

  const insertVariable = () => {
    const textarea = bodyRef.current;
    const next = draft.variables.length + 1;
    const placeholder = `{{${next}}}`;
    const start = textarea?.selectionStart ?? draft.body.length;
    const end = textarea?.selectionEnd ?? draft.body.length;
    const body = draft.body.slice(0, start) + placeholder + draft.body.slice(end);
    // La variable nueva va al final de la lista; si se insertó antes que otras, renumerar la mueve a
    // su posición junto con su placeholder.
    setBody(body, [...draft.variables, { name: '', example: '' }]);
    requestAnimationFrame(() => {
      textarea?.focus();
      const caret = start + placeholder.length;
      textarea?.setSelectionRange(caret, caret);
    });
  };

  const setVariable = (index: number, patch: Partial<TemplateDraftVariable>) =>
    update({
      variables: draft.variables.map((variable, i) => (i === index ? { ...variable, ...patch } : variable)),
    });

  const buttons = draft.buttons ?? [];
  const setButton = (index: number, button: TemplateDraftButton) =>
    update({ buttons: buttons.map((b, i) => (i === index ? button : b)) });
  const addButton = (type: TemplateDraftButton['type']) => {
    // Meta exige las respuestas rápidas antes que los demás: se insertan en su grupo.
    const next = { ...NEW_BUTTON[type] };
    if (type === 'QUICK_REPLY') {
      const firstOther = buttons.findIndex((b) => b.type !== 'QUICK_REPLY');
      const at = firstOther === -1 ? buttons.length : firstOther;
      update({ buttons: [...buttons.slice(0, at), next, ...buttons.slice(at)] });
    } else {
      update({ buttons: [...buttons, next] });
    }
  };
  const count = (type: TemplateDraftButton['type']) => buttons.filter((b) => b.type === type).length;

  const handleSubmit = () => {
    setShowErrors(true);
    setServerError(null);
    if (validation.errors.length > 0) return;
    const options = {
      onSuccess: () => {
        toast.success(t(editing ? 'editSubmitted' : 'submitted', { source: sourceLabel }));
        onDone();
      },
      onError: (e: unknown) => {
        // El motivo de Meta va arriba del formulario: es lo que hay que corregir.
        setServerError(getApiErrorMessage(e));
        if (!isToastHandled(e)) toast.error(t(editing ? 'editError' : 'submitError'));
      },
    };
    if (editing) editRemoteTemplate.mutate({ id: editing.id, draft }, options);
    else createRemoteTemplate.mutate(draft, options);
  };

  const headerFormat: TemplateDraftHeaderFormat = draft.headerFormat ?? 'TEXT';
  const headerImageUrl = draft.headerImageId
    ? RootApi.getInstance()
        .getWhatsappConfigAdminApi()
        .templateHeaderImageUrl(organizationId, configId, draft.headerImageId)
    : null;

  const languageOptions = TEMPLATE_DRAFT_LANGUAGES.map((code) => ({
    value: code,
    label: `${t(`languages.${code}`)} (${code})`,
  }));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <button type="button" onClick={onCancel} className="inline-flex items-center gap-1.5 text-xs text-text-secondary hover:text-text-primary">
          <ArrowLeft size={14} />
          {t('back')}
        </button>
        <p className="text-sm font-medium text-text-primary">
          {editing ? t('editTitle', { source: sourceLabel }) : t('title', { source: sourceLabel })}
        </p>
      </div>

      {serverError && <div className={dangerBannerClass}>{serverError}</div>}
      {/* Una aprobada sigue enviándose mientras se revisa la edición, pero tiene límites. */}
      {editing?.status === 'APPROVED' ? (
        <div className={warningBannerClass}>{t('editApprovedWarning')}</div>
      ) : (
        editing && <div className={noteClass}>{t('editNote')}</div>
      )}

      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_240px]">
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={t('nameLabel')}
              hint={editing ? t('lockedHint') : t('nameHint')}
              error={fieldError('name')}
            >
              <input
                className={inputClass}
                value={draft.name}
                maxLength={TEMPLATE_DRAFT_LIMITS.name}
                onChange={(e) => update({ name: toSnakeCase(e.target.value) })}
                placeholder="recordatorio_cita"
                disabled={!!editing}
              />
            </Field>
            <Field label={t('displayNameLabel')} hint={t('displayNameHint')}>
              <input
                className={inputClass}
                value={draft.displayName ?? ''}
                onChange={(e) => update({ displayName: e.target.value })}
              />
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('languageLabel')} error={fieldError('language')}>
              {/* Al editar, nombre, idioma y categoría quedan fijos: ni Meta ni YCloud los cambian. */}
              {editing ? (
                <input className={inputClass} value={draft.language} disabled />
              ) : (
                <InfiniteSelect
                  triggerClassName={selectTriggerClass}
                  value={draft.language}
                  onChange={(language) => update({ language })}
                  options={languageOptions}
                />
              )}
            </Field>
            <Field
              label={t('categoryLabel')}
              hint={editing ? t('categoryLockedHint') : t(`categoryHint.${draft.category}`)}
              error={fieldError('category')}
            >
              {editing ? (
                <input className={inputClass} value={t(`categories.${draft.category}`)} disabled />
              ) : (
                <SegmentedControl<TemplateDraftCategory>
                  value={draft.category}
                  onChange={(category) => update({ category })}
                  options={[
                    { value: 'UTILITY', label: t('categories.UTILITY') },
                    { value: 'MARKETING', label: t('categories.MARKETING') },
                  ]}
                />
              )}
            </Field>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className={`${labelClass} mb-0`}>{t('headerLabel')}</label>
              {/* Solo YCloud recibe la imagen de ejemplo como enlace; Meta directo pide otro flujo. */}
              {provider === 'ycloud' && (
                <SegmentedControl<TemplateDraftHeaderFormat>
                  value={headerFormat}
                  onChange={(format) => update({ headerFormat: format })}
                  options={[
                    { value: 'TEXT', label: t('headerFormats.TEXT'), icon: Type },
                    { value: 'IMAGE', label: t('headerFormats.IMAGE'), icon: ImageIcon },
                  ]}
                />
              )}
            </div>
            {headerFormat === 'IMAGE' ? (
              <Field error={fieldError('headerImageId')}>
                <WhatsappTemplateHeaderImagePicker
                  organizationId={organizationId}
                  configId={configId}
                  imageId={draft.headerImageId}
                  onUploaded={(headerImageId) => update({ headerImageId })}
                />
              </Field>
            ) : (
              <Field hint={t('headerHint')} error={fieldError('header')}>
                <input
                  className={inputClass}
                  value={draft.header ?? ''}
                  maxLength={TEMPLATE_DRAFT_LIMITS.header}
                  onChange={(e) => update({ header: e.target.value })}
                />
              </Field>
            )}
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className={`${labelClass} mb-0`}>{t('bodyLabel')}</label>
              <button
                type="button"
                onClick={insertVariable}
                className="inline-flex items-center gap-1 text-xs font-medium text-text-secondary hover:text-text-primary"
              >
                <Braces size={13} />
                {t('insertVariable')}
              </button>
            </div>
            <textarea
              ref={bodyRef}
              className={`${inputClass} min-h-[110px] resize-y`}
              value={draft.body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={t('bodyPlaceholder')}
            />
            <div className="mt-1 flex items-start justify-between gap-3 text-[11px]">
              <p className={fieldError('body') ? 'text-[var(--danger-text-adaptive)]' : 'text-text-tertiary'}>
                {fieldError('body') ?? t('bodyHint')}
              </p>
              <span className="shrink-0 tabular-nums text-text-tertiary">
                {draft.body.trim().length}/{TEMPLATE_DRAFT_LIMITS.body}
              </span>
            </div>
            {validation.warnings.map((warning) => (
              <p key={warning.code} className="mt-1 text-[11px] text-[var(--warning-text-adaptive)]">
                {t(`warnings.${warning.code}`)}
              </p>
            ))}
          </div>

          {draft.variables.length > 0 && (
            <div className="space-y-2 rounded-xl border border-border p-3">
              <p className="text-xs font-medium text-text-secondary">{t('variablesTitle')}</p>
              {draft.variables.map((variable, index) => (
                <div key={index} className="grid grid-cols-[3rem_minmax(0,1fr)_minmax(0,1fr)] items-start gap-2">
                  <span className="pt-2 font-mono text-xs text-text-tertiary">{`{{${index + 1}}}`}</span>
                  <Field error={fieldError(`variables.${index}.name`)}>
                    <input
                      className={inputClass}
                      value={variable.name}
                      onChange={(e) => setVariable(index, { name: toSnakeCase(e.target.value) })}
                      placeholder={t('variableNamePlaceholder')}
                      aria-label={t('variableNameLabel', { n: index + 1 })}
                    />
                  </Field>
                  <Field error={fieldError(`variables.${index}.example`)}>
                    <input
                      className={inputClass}
                      value={variable.example}
                      onChange={(e) => setVariable(index, { example: e.target.value })}
                      placeholder={t('variableExamplePlaceholder')}
                      aria-label={t('variableExampleLabel', { n: index + 1 })}
                    />
                  </Field>
                </div>
              ))}
              <p className="text-[11px] text-text-tertiary">{t('variablesHint')}</p>
            </div>
          )}

          <Field label={t('footerLabel')} hint={t('footerHint')} error={fieldError('footer')}>
            <input
              className={inputClass}
              value={draft.footer ?? ''}
              maxLength={TEMPLATE_DRAFT_LIMITS.footer}
              onChange={(e) => update({ footer: e.target.value })}
            />
          </Field>

          <div className="space-y-2">
            <p className={labelClass}>{t('buttonsLabel')}</p>
            {buttons.map((button, index) => (
              <div key={index} className="space-y-2 rounded-xl border border-border p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-text-secondary">{t(`buttonTypes.${button.type}`)}</span>
                  <button
                    type="button"
                    onClick={() => update({ buttons: buttons.filter((_, i) => i !== index) })}
                    aria-label={t('removeButton')}
                    className="rounded-lg p-1 text-text-tertiary hover:bg-[var(--surface-tint)]"
                  >
                    <X size={14} />
                  </button>
                </div>
                <Field error={fieldError(`buttons.${index}.text`)}>
                  <input
                    className={inputClass}
                    value={button.text}
                    maxLength={TEMPLATE_DRAFT_LIMITS.buttonText}
                    onChange={(e) => setButton(index, { ...button, text: e.target.value })}
                    placeholder={t('buttonTextPlaceholder')}
                  />
                </Field>
                {button.type === 'URL' && (
                  <Field error={fieldError(`buttons.${index}.url`)}>
                    <input
                      className={inputClass}
                      value={button.url}
                      onChange={(e) => setButton(index, { ...button, url: e.target.value })}
                      placeholder="https://"
                    />
                  </Field>
                )}
                {button.type === 'PHONE_NUMBER' && (
                  <Field error={fieldError(`buttons.${index}.phoneNumber`)}>
                    <input
                      className={inputClass}
                      value={button.phoneNumber}
                      onChange={(e) => setButton(index, { ...button, phoneNumber: e.target.value })}
                      placeholder="+525512345678"
                    />
                  </Field>
                )}
              </div>
            ))}
            {fieldError('buttons') && (
              <p className="text-[11px] text-[var(--danger-text-adaptive)]">{fieldError('buttons')}</p>
            )}
            {buttons.length < TEMPLATE_DRAFT_LIMITS.buttons && (
              <div className="flex flex-wrap gap-2">
                <AddButton icon={Reply} label={t('buttonTypes.QUICK_REPLY')} onClick={() => addButton('QUICK_REPLY')} />
                {count('URL') < TEMPLATE_DRAFT_LIMITS.urlButtons && (
                  <AddButton icon={ExternalLink} label={t('buttonTypes.URL')} onClick={() => addButton('URL')} />
                )}
                {count('PHONE_NUMBER') < TEMPLATE_DRAFT_LIMITS.phoneButtons && (
                  <AddButton icon={Phone} label={t('buttonTypes.PHONE_NUMBER')} onClick={() => addButton('PHONE_NUMBER')} />
                )}
              </div>
            )}
          </div>
        </div>

        <div className="md:sticky md:top-0 md:self-start">
          <p className={labelClass}>{t('previewTitle')}</p>
          <TemplatePreview
            draft={draft}
            headerImageUrl={headerFormat === 'IMAGE' ? headerImageUrl : null}
            emptyBody={t('previewEmpty')}
          />
          <p className="mt-2 text-[11px] text-text-tertiary">{t('previewHint')}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
        {showErrors && validation.errors.length > 0 && (
          <p className="mr-auto text-xs text-[var(--danger-text-adaptive)]">
            {t('fixErrors', { count: validation.errors.length })}
          </p>
        )}
        <button type="button" className={btnGhost} onClick={onCancel}>
          {t('cancel')}
        </button>
        <button
          type="button"
          className={btnPrimary}
          onClick={handleSubmit}
          disabled={submission.isPending}
        >
          {submission.isPending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
          {editing ? t('editSubmit', { source: sourceLabel }) : t('submit', { source: sourceLabel })}
        </button>
      </div>
    </div>
  );
}

function Field({
  label,
  hint,
  error,
  children,
}: {
  label?: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      {label && <label className={labelClass}>{label}</label>}
      {children}
      {error ? (
        <p className="mt-1 text-[11px] text-[var(--danger-text-adaptive)]">{error}</p>
      ) : (
        hint && <p className="mt-1 text-[11px] text-text-tertiary">{hint}</p>
      )}
    </div>
  );
}

function AddButton({ icon: Icon, label, onClick }: { icon: typeof Plus; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-border px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary"
    >
      <Plus size={13} />
      <Icon size={13} />
      {label}
    </button>
  );
}

/** Cómo la verá el contacto, con los ejemplos en lugar de `{{n}}`. */
function TemplatePreview({
  draft,
  headerImageUrl,
  emptyBody,
}: {
  draft: WhatsAppTemplateDraft;
  headerImageUrl: string | null;
  emptyBody: string;
}) {
  const body = draft.body.replace(/\{\{\s*(\d+)\s*\}\}/g, (match, n: string) => {
    const example = draft.variables[Number(n) - 1]?.example.trim();
    return example || match;
  });
  const buttons = draft.buttons ?? [];
  const icon = { QUICK_REPLY: Reply, URL: ExternalLink, PHONE_NUMBER: Phone } as const;

  return (
    <div className="rounded-2xl bg-[var(--surface-tint)] p-3">
      <div className="rounded-xl rounded-tl-sm border border-border bg-surface px-3 py-2 shadow-sm">
        {draft.headerFormat === 'IMAGE' ? (
          <div className="-mx-2 -mt-1 mb-2 aspect-[1.91/1] overflow-hidden rounded-lg bg-[var(--surface-tint)]">
            {headerImageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- imagen privada servida por el gateway
              <img src={headerImageUrl} alt="" className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-text-tertiary">
                <ImageIcon size={20} />
              </div>
            )}
          </div>
        ) : draft.header?.trim() && (
          <p className="mb-1 text-sm font-semibold text-text-primary">{draft.header.trim()}</p>
        )}
        <p className="whitespace-pre-wrap break-words text-sm text-text-primary">
          {body.trim() || <span className="text-text-tertiary">{emptyBody}</span>}
        </p>
        {draft.footer?.trim() && <p className="mt-1 text-[11px] text-text-tertiary">{draft.footer.trim()}</p>}
      </div>
      {buttons.map((button, index) => {
        const Icon = icon[button.type];
        return (
          <div
            key={index}
            className="mt-1 flex items-center justify-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-1.5 text-xs font-medium text-[var(--info-text-adaptive)]"
          >
            <Icon size={12} />
            <span className="truncate">{button.text.trim() || '…'}</span>
          </div>
        );
      })}
    </div>
  );
}
