'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Modal } from '@/components/ui/modal';
import { btnGhost, btnPrimary, inputClass, labelClass } from '@/app/[locale]/admin/_styles';
import type { TelegramConfigDto } from '@/lib/api/endpoints/messaging/telegram-config/telegram-config';
import { isValidTelegramBotToken } from '@/lib/messaging/telegram-bot-token';

export const UNASSIGNED = '__unassigned__';

export interface TelegramBotAdminValues {
  botToken: string;
  displayName: string;
  description: string;
  /** `null` = sin workflow (solo al editar). */
  workflowId: string | null;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  /** Sin `bot` el modal da de alta uno nuevo; con `bot` lo edita. */
  bot?: TelegramConfigDto;
  workflows: Array<{ id: string; name: string }>;
  isSaving: boolean;
  onSubmit: (values: TelegramBotAdminValues) => void;
}

/**
 * Alta y edición de un bot desde el panel de super admin. El token nunca se precarga (la
 * API no lo devuelve): al editar, vacío significa "conservar el actual".
 */
export function TelegramBotAdminModal({
  isOpen,
  onClose,
  bot,
  workflows,
  isSaving,
  onSubmit,
}: Props) {
  const t = useTranslations('Admin.TelegramChannels');
  const isEdit = !!bot;
  const [botToken, setBotToken] = useState('');
  const [displayName, setDisplayName] = useState(bot?.displayName ?? '');
  const [description, setDescription] = useState(bot?.description ?? '');
  const [workflowId, setWorkflowId] = useState(
    bot?.defaultWorkflowId ?? (isEdit ? UNASSIGNED : ''),
  );

  const token = botToken.trim();
  const isTokenValid = token === '' ? isEdit : isValidTelegramBotToken(token);
  const canSave = isTokenValid && (isEdit || workflowId !== '');

  const handleSubmit = () => {
    if (!canSave) return;
    onSubmit({
      botToken: token,
      displayName: displayName.trim(),
      description: description.trim(),
      workflowId: workflowId === UNASSIGNED || workflowId === '' ? null : workflowId,
    });
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t(isEdit ? 'editModalTitle' : 'createModalTitle')}
    >
      <div className="space-y-4">
        <div>
          <label className={labelClass}>{t('tokenLabel')}</label>
          <input
            className={`${inputClass} font-mono`}
            type="password"
            value={botToken}
            onChange={(e) => setBotToken(e.target.value)}
            placeholder={isEdit ? t('tokenKeepPlaceholder') : '123456789:ABC…'}
            autoComplete="new-password"
          />
          {token !== '' && !isTokenValid && (
            <p className="mt-1 text-xs text-danger">{t('tokenInvalid')}</p>
          )}
          <p className="mt-1 text-xs text-text-tertiary">
            {t(isEdit ? 'editTokenHint' : 'createTokenHint')}
          </p>
        </div>

        <div>
          <label className={labelClass}>{t('displayNameLabel')}</label>
          <input
            className={inputClass}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </div>

        <div>
          <label className={labelClass}>{t('descriptionLabel')}</label>
          <input
            className={inputClass}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        <div>
          <label className={labelClass}>{t('workflowLabel')}</label>
          <select
            className={inputClass}
            value={workflowId}
            onChange={(e) => setWorkflowId(e.target.value)}
          >
            {isEdit ? (
              <option value={UNASSIGNED}>{t('unassigned')}</option>
            ) : (
              <option value="" disabled>
                {t('selectWorkflow')}
              </option>
            )}
            {workflows.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex justify-end gap-2">
          <button className={btnGhost} onClick={onClose}>
            {t('cancel')}
          </button>
          <button className={btnPrimary} onClick={handleSubmit} disabled={!canSave || isSaving}>
            {isSaving && <Loader2 size={14} className="animate-spin" />}
            {t(isEdit ? 'save' : 'create')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
