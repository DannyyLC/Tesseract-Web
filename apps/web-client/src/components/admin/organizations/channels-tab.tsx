'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  BadgeCheck,
  Loader2,
  MessageSquareText,
  Pencil,
  Plus,
  Power,
  PowerOff,
  Trash2,
} from 'lucide-react';
import { Modal } from '@/components/ui/modal';
import { LogoLoader } from '@/components/ui/logo-loader';
import { useAdminWorkflows } from '@/hooks/automation/use-admin-workflows';
import {
  useAdminWhatsappMutations,
  useAdminWhatsappNumbers,
} from '@/hooks/messaging/use-admin-whatsapp-config';
import { useApiErrorMessage } from '@/hooks/shared/use-api-error-message';
import type { WhatsAppConfig } from '@tesseract/types';
import { btnGhost, btnPrimary, inputClass, labelClass } from '@/app/[locale]/admin/_styles';
import { TelegramChannelsSection } from './telegram-channels-section';
import { WhatsappTemplatesAdminModal } from './whatsapp-templates-admin-modal';
import {
  EMPTY_PROVIDER_VALUE,
  WhatsappProviderFields,
  isProviderValueComplete,
  toProviderPayload,
} from './whatsapp-provider-fields';
import { isToastHandled } from '@/lib/api/api-error';

interface Props {
  organizationId: string;
}

const WHATSAPP_PHONE_REGEX = /^\+\d{8,15}$/;
const UNASSIGNED = '__unassigned__';

/** El id de una WABA es numérico. Vacío también vale: el campo es opcional. */
const WABA_ID_REGEX = /^\d{5,25}$/;
const isWabaIdValid = (value: string) => value.trim() === '' || WABA_ID_REGEX.test(value.trim());

/**
 * WABA del número. Opcional: sin ella el número funciona igual, pero no se pueden importar sus
 * plantillas. Los números de Embedded Signup la traen solos.
 */
function WabaIdField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useTranslations('Admin.ChannelsTab');
  return (
    <div>
      <label className={labelClass}>{t('wabaIdLabel')}</label>
      <input
        className={inputClass}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
        placeholder="123456789012345"
        inputMode="numeric"
        maxLength={25}
      />
      {isWabaIdValid(value) ? (
        <p className="mt-1 text-xs text-text-tertiary">{t('wabaIdHint')}</p>
      ) : (
        <p className="mt-1 text-xs text-danger">{t('wabaIdInvalid')}</p>
      )}
    </div>
  );
}

const CONNECTION_STYLE: Record<string, string> = {
  CONNECTED: 'text-success-600',
  ERROR: 'text-danger',
  DISCONNECTED: 'text-warning-600',
  PENDING: 'text-text-tertiary',
};

/**
 * Canales de WhatsApp de la organización. El número nace ligado a un workflow (acá, o
 * desde la pestaña Ajustes del workflow mismo — ver `workflow-channels-section.tsx`),
 * pero a diferencia de antes se puede reasignar sin perder sus templates: la única forma
 * de "mover" un número solía ser borrarlo y crearlo de nuevo.
 */
export function ChannelsTab({ organizationId }: Props) {
  const t = useTranslations('Admin.ChannelsTab');
  const getApiErrorMessage = useApiErrorMessage();
  const { data: configs, isLoading } = useAdminWhatsappNumbers(organizationId);
  const { data: workflowsPage } = useAdminWorkflows({ organizationId, limit: 100 });
  const { createConfig, updateConfig, deleteConfig, setActive, approve } =
    useAdminWhatsappMutations(organizationId);

  // Un número no puede rutear a un workflow interno del super admin — el backend ya lo
  // rechaza, esto es solo para no ofrecerlo en el selector.
  const workflows = useMemo(
    () => (workflowsPage?.data ?? []).filter((w) => !w.isInternal),
    [workflowsPage],
  );
  const workflowNameById = useMemo(
    () => new Map(workflows.map((w) => [w.id, w.name])),
    [workflows],
  );

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [phoneNumber, setPhoneNumber] = useState('');
  const [createDisplayName, setCreateDisplayName] = useState('');
  const [createDescription, setCreateDescription] = useState('');
  // Vacío = "elige un workflow", a propósito distinto de UNASSIGNED: al crear, el
  // workflow es obligatorio (ver create-config.dto.ts); UNASSIGNED solo tiene sentido
  // al editar, para desasignar uno que ya existía.
  const [createWorkflowId, setCreateWorkflowId] = useState('');
  const [createProvider, setCreateProvider] = useState(EMPTY_PROVIDER_VALUE);
  const [createWabaId, setCreateWabaId] = useState('');

  const [editTarget, setEditTarget] = useState<WhatsAppConfig | null>(null);
  const [editPhoneNumber, setEditPhoneNumber] = useState('');
  // Credenciales de Meta. Los secretos arrancan vacíos a propósito: la API no los devuelve, y
  // vacío significa "conservar el actual".
  const [editPhoneNumberId, setEditPhoneNumberId] = useState('');
  const [editAppSecret, setEditAppSecret] = useState('');
  const [editAccessToken, setEditAccessToken] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editWorkflowId, setEditWorkflowId] = useState(UNASSIGNED);
  const [editWabaId, setEditWabaId] = useState('');

  const [templatesTarget, setTemplatesTarget] = useState<WhatsAppConfig | null>(null);

  const isPhoneValid = WHATSAPP_PHONE_REGEX.test(phoneNumber);
  const isCreateWabaValid = isWabaIdValid(createWabaId);
  const canCreate =
    isPhoneValid &&
    createWorkflowId !== '' &&
    isProviderValueComplete(createProvider) &&
    isCreateWabaValid;

  const editWabaIdTrimmed = editWabaId.trim();
  const isEditWabaValid = isWabaIdValid(editWabaId);
  const isEditWabaChanged = !!editTarget && editWabaIdTrimmed !== (editTarget.wabaId ?? '');

  const isEditPhoneChanged = !!editTarget && editPhoneNumber !== editTarget.phoneNumber;
  // Solo se valida si cambió: una fila guardada antes con otro formato (sin `+`, por ejemplo)
  // no debe bloquear editar su nombre o su workflow.
  const isEditPhoneValid = !isEditPhoneChanged || WHATSAPP_PHONE_REGEX.test(editPhoneNumber);

  const isEditMeta = editTarget?.provider === 'meta';
  const editPhoneNumberIdTrimmed = editPhoneNumberId.trim();
  const isEditPhoneNumberIdChanged =
    isEditMeta &&
    editPhoneNumberIdTrimmed !== '' &&
    editPhoneNumberIdTrimmed !== (editTarget?.credentials?.phoneNumberId ?? '');
  // Un Phone number ID guardado no se puede dejar en blanco: sin él no se puede enviar nada.
  const isEditPhoneNumberIdInvalid =
    isEditMeta && !!editTarget?.credentials?.phoneNumberId && editPhoneNumberIdTrimmed === '';

  const closeCreate = () => {
    setIsCreateOpen(false);
    setPhoneNumber('');
    setCreateDisplayName('');
    setCreateDescription('');
    setCreateWorkflowId('');
    setCreateProvider(EMPTY_PROVIDER_VALUE);
    setCreateWabaId('');
  };

  const openEdit = (config: WhatsAppConfig) => {
    setEditTarget(config);
    setEditPhoneNumber(config.phoneNumber);
    setEditPhoneNumberId(config.credentials?.phoneNumberId ?? '');
    setEditAppSecret('');
    setEditAccessToken('');
    setEditDisplayName(config.displayName ?? '');
    setEditDescription(config.description ?? '');
    setEditWorkflowId(config.defaultWorkflowId ?? UNASSIGNED);
    setEditWabaId(config.wabaId ?? '');
  };

  const handleCreate = () => {
    if (!canCreate) return;
    createConfig.mutate(
      {
        phoneNumber,
        workflowId: createWorkflowId,
        displayName: createDisplayName.trim() || undefined,
        description: createDescription.trim() || undefined,
        ...(createWabaId.trim() && { wabaId: createWabaId.trim() }),
        ...toProviderPayload(createProvider),
      },
      {
        onSuccess: () => {
          toast.success(t('createdSuccess'));
          closeCreate();
        },
        onError: (e) => !isToastHandled(e) && toast.error(getApiErrorMessage(e)),
      },
    );
  };

  const handleSaveEdit = () => {
    if (!editTarget || !isEditPhoneValid || isEditPhoneNumberIdInvalid || !isEditWabaValid) return;
    updateConfig.mutate(
      {
        id: editTarget.id,
        data: {
          // Solo si cambió: el número es la llave del webhook, no se reescribe de gratis.
          ...(isEditPhoneChanged && { phoneNumber: editPhoneNumber }),
          ...(isEditPhoneNumberIdChanged && { phoneNumberId: editPhoneNumberIdTrimmed }),
          ...(isEditMeta && editAppSecret.trim() && { appSecret: editAppSecret.trim() }),
          ...(isEditMeta && editAccessToken.trim() && { accessToken: editAccessToken.trim() }),
          displayName: editDisplayName,
          description: editDescription,
          workflowId: editWorkflowId === UNASSIGNED ? null : editWorkflowId,
          // Vacío borra el que había; sin cambios no se manda.
          ...(isEditWabaChanged && { wabaId: editWabaIdTrimmed || null }),
        },
      },
      {
        onSuccess: () => {
          toast.success(t('savedSuccess'));
          setEditTarget(null);
        },
        onError: (e) => !isToastHandled(e) && toast.error(getApiErrorMessage(e)),
      },
    );
  };

  const handleDelete = (config: WhatsAppConfig) => {
    deleteConfig.mutate(config.id, {
      onSuccess: () => toast.success(t('deletedSuccess')),
      onError: (e) => !isToastHandled(e) && toast.error(getApiErrorMessage(e)),
    });
  };

  const handleApprove = (config: WhatsAppConfig) => {
    approve.mutate(config.id, {
      onSuccess: () => toast.success(t('approvedSuccess')),
      onError: (e) => !isToastHandled(e) && toast.error(getApiErrorMessage(e)),
    });
  };

  const handleToggleActive = (config: WhatsAppConfig) => {
    setActive.mutate(
      { id: config.id, isActive: !config.isActive },
      { onError: (e) => !isToastHandled(e) && toast.error(getApiErrorMessage(e)) },
    );
  };

  return (
    <div className="w-full space-y-6">
      <section className="rounded-2xl border border-border p-6">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-text-primary">{t('title')}</h2>
            <p className="mt-1 text-xs text-text-secondary">{t('subtitle')}</p>
          </div>
          <button className={btnPrimary} onClick={() => setIsCreateOpen(true)}>
            <Plus size={14} /> {t('addNumber')}
          </button>
        </div>

        {isLoading ? (
          <div className="flex justify-center py-10">
            <LogoLoader text={t('loading')} />
          </div>
        ) : !configs?.length ? (
          <p className="px-2 py-8 text-center text-sm text-text-secondary">{t('empty')}</p>
        ) : (
          <ul className="-mx-3 space-y-1">
            {configs.map((config) => {
              const workflowName = config.defaultWorkflowId
                ? (workflowNameById.get(config.defaultWorkflowId) ?? t('deletedWorkflow'))
                : null;
              return (
                <li
                  key={config.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-transparent px-3 py-3 transition-all duration-200 hover:border-border hover:bg-surface-panel hover:shadow-sm"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-text-primary">
                        {config.displayName || config.phoneNumber}
                      </span>
                      {config.displayName && (
                        <span className="text-xs text-text-secondary">{config.phoneNumber}</span>
                      )}
                      {!config.approvedAt && (
                        <span className="text-xs font-medium text-warning-500">
                          {t('pendingBadge')}
                        </span>
                      )}
                      {!config.isActive && (
                        <span className="text-xs text-danger">{t('inactiveBadge')}</span>
                      )}
                    </div>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
                      <span
                        className={
                          CONNECTION_STYLE[config.connectionStatus] ?? 'text-text-tertiary'
                        }
                      >
                        {config.connectionStatus}
                      </span>
                      <span>{t(config.provider === 'meta' ? 'providerMeta' : 'providerYcloud')}</span>
                      <span>
                        {workflowName
                          ? t('routesTo', { workflow: workflowName })
                          : t('noWorkflowAssigned')}
                      </span>
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {!config.approvedAt && (
                      <button
                        onClick={() => handleApprove(config)}
                        disabled={approve.isPending}
                        data-tooltip={t('approveTitle')} aria-label={t('approveTitle')}
                        className="rounded-xl p-2 text-[var(--success-text-adaptive)] transition-colors hover:bg-[var(--surface-tint)] disabled:opacity-50"
                      >
                        <BadgeCheck size={16} />
                      </button>
                    )}
                    <button
                      onClick={() => setTemplatesTarget(config)}
                      data-tooltip={t('templatesTitle')} aria-label={t('templatesTitle')}
                      className="rounded-xl p-2 text-text-secondary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary"
                    >
                      <MessageSquareText size={16} />
                    </button>
                    <button
                      onClick={() => openEdit(config)}
                      data-tooltip={t('editTitle')} aria-label={t('editTitle')}
                      className="rounded-xl p-2 text-text-secondary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary"
                    >
                      <Pencil size={16} />
                    </button>
                    <button
                      onClick={() => handleToggleActive(config)}
                      data-tooltip={config.isActive ? t('deactivateTitle') : t('activateTitle')} aria-label={config.isActive ? t('deactivateTitle') : t('activateTitle')}
                      className="rounded-xl p-2 text-text-secondary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary"
                    >
                      {config.isActive ? <PowerOff size={16} /> : <Power size={16} />}
                    </button>
                    <button
                      onClick={() => handleDelete(config)}
                      data-tooltip={t('deleteTitle')} aria-label={t('deleteTitle')}
                      className="rounded-xl p-2 text-danger transition-colors hover:bg-[var(--danger-tint-hover)]"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <TelegramChannelsSection organizationId={organizationId} />

      {/* Crear */}
      <Modal isOpen={isCreateOpen} onClose={closeCreate} title={t('createModalTitle')}>
        <div className="space-y-4">
          <WhatsappProviderFields value={createProvider} onChange={setCreateProvider} />

          <div>
            <label className={labelClass}>{t('phoneNumberLabel')}</label>
            <input
              className={inputClass}
              value={phoneNumber}
              onChange={(e) =>
                setPhoneNumber(e.target.value.replace(/(?!^)\+/g, '').replace(/[^+\d]/g, ''))
              }
              placeholder="+52234567890"
              inputMode="tel"
              maxLength={16}
            />
            {phoneNumber.length > 11 && !isPhoneValid && (
              <p className="mt-1 text-xs text-danger">{t('phoneInvalid')}</p>
            )}
          </div>

          <div>
            <label className={labelClass}>{t('displayNameLabel')}</label>
            <input
              className={inputClass}
              value={createDisplayName}
              onChange={(e) => setCreateDisplayName(e.target.value)}
              placeholder={t('displayNamePlaceholder')}
            />
          </div>

          <div>
            <label className={labelClass}>{t('descriptionLabel')}</label>
            <input
              className={inputClass}
              value={createDescription}
              onChange={(e) => setCreateDescription(e.target.value)}
            />
          </div>

          <WabaIdField value={createWabaId} onChange={setCreateWabaId} />

          <div>
            <label className={labelClass}>{t('workflowLabel')}</label>
            <select
              className={inputClass}
              value={createWorkflowId}
              onChange={(e) => setCreateWorkflowId(e.target.value)}
            >
              <option value="" disabled>
                {t('selectWorkflow')}
              </option>
              {workflows.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-text-tertiary">{t('createWorkflowHint')}</p>
          </div>

          <div className="flex justify-end gap-2">
            <button className={btnGhost} onClick={closeCreate}>
              {t('cancel')}
            </button>
            <button
              className={btnPrimary}
              onClick={handleCreate}
              disabled={!canCreate || createConfig.isPending}
            >
              {createConfig.isPending && <Loader2 size={14} className="animate-spin" />}
              {t('create')}
            </button>
          </div>
        </div>
      </Modal>

      {/* Editar */}
      <Modal isOpen={!!editTarget} onClose={() => setEditTarget(null)} title={t('editModalTitle')}>
        {editTarget && (
          <div className="space-y-4">
            <div>
              <label className={labelClass}>{t('phoneNumberLabel')}</label>
              <input
                className={inputClass}
                value={editPhoneNumber}
                onChange={(e) =>
                  setEditPhoneNumber(e.target.value.replace(/(?!^)\+/g, '').replace(/[^+\d]/g, ''))
                }
                placeholder="+52234567890"
                inputMode="tel"
                maxLength={16}
              />
              {!isEditPhoneValid ? (
                <p className="mt-1 text-xs text-danger">{t('phoneInvalid')}</p>
              ) : (
                isEditPhoneChanged && (
                  <p className="mt-1 text-xs text-warning-600">{t('editPhoneChangeWarning')}</p>
                )
              )}
            </div>
            <div>
              <label className={labelClass}>{t('editDisplayNameLabel')}</label>
              <input
                className={inputClass}
                value={editDisplayName}
                onChange={(e) => setEditDisplayName(e.target.value)}
              />
            </div>
            <div>
              <label className={labelClass}>{t('editDescriptionLabel')}</label>
              <input
                className={inputClass}
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
              />
            </div>
            <WabaIdField value={editWabaId} onChange={setEditWabaId} />
            <div>
              <label className={labelClass}>{t('workflowLabel')}</label>
              <select
                className={inputClass}
                value={editWorkflowId}
                onChange={(e) => setEditWorkflowId(e.target.value)}
              >
                <option value={UNASSIGNED}>{t('unassigned')}</option>
                {workflows.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-text-tertiary">{t('editWorkflowHint')}</p>
            </div>

            {isEditMeta && (
              <div className="space-y-4 rounded-lg border border-border p-3">
                <p className="text-xs text-text-secondary">{t('editMetaCredentialsHint')}</p>
                <div>
                  <label className={labelClass}>{t('metaPhoneNumberIdLabel')}</label>
                  <input
                    className={inputClass}
                    value={editPhoneNumberId}
                    onChange={(e) => setEditPhoneNumberId(e.target.value.replace(/\D/g, ''))}
                    inputMode="numeric"
                    autoComplete="off"
                  />
                  {isEditPhoneNumberIdInvalid && (
                    <p className="mt-1 text-xs text-danger">{t('phoneNumberIdRequired')}</p>
                  )}
                </div>
                <div>
                  <label className={labelClass}>{t('metaAppSecretLabel')}</label>
                  <input
                    className={inputClass}
                    type="password"
                    value={editAppSecret}
                    onChange={(e) => setEditAppSecret(e.target.value)}
                    placeholder={
                      editTarget.credentials?.hasAppSecret ? t('secretKeepPlaceholder') : t('secretNotSet')
                    }
                    autoComplete="new-password"
                  />
                </div>
                <div>
                  <label className={labelClass}>{t('metaAccessTokenLabel')}</label>
                  <input
                    className={inputClass}
                    type="password"
                    value={editAccessToken}
                    onChange={(e) => setEditAccessToken(e.target.value)}
                    placeholder={
                      editTarget.credentials?.hasAccessToken ? t('secretKeepPlaceholder') : t('secretNotSet')
                    }
                    autoComplete="new-password"
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button className={btnGhost} onClick={() => setEditTarget(null)}>
                {t('cancel')}
              </button>
              <button
                className={btnPrimary}
                onClick={handleSaveEdit}
                disabled={
                  !isEditPhoneValid ||
                  isEditPhoneNumberIdInvalid ||
                  !isEditWabaValid ||
                  updateConfig.isPending
                }
              >
                {updateConfig.isPending && <Loader2 size={14} className="animate-spin" />}
                {t('save')}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {templatesTarget && (
        <WhatsappTemplatesAdminModal
          isOpen={!!templatesTarget}
          onClose={() => setTemplatesTarget(null)}
          organizationId={organizationId}
          configId={templatesTarget.id}
          configLabel={templatesTarget.displayName || templatesTarget.phoneNumber}
          provider={templatesTarget.provider}
          wabaId={templatesTarget.wabaId}
        />
      )}
    </div>
  );
}
