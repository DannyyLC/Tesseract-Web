'use client';

import { Link } from '@/i18n/routing';
import { getApiErrorMessage } from '@/lib/api/api-error';
import { isValidTelegramBotToken } from '@/lib/messaging/telegram-bot-token';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { CHANNEL_INPUT_CLASSES, ChannelFormField } from './channel-form';

export interface TelegramBotFormValues {
  displayName: string;
  description: string;
  botToken: string;
}

interface TelegramBotFormProps {
  /** En `edit` el token es opcional: vacío significa "conserva el actual". */
  mode: 'create' | 'edit';
  initialValues?: Pick<TelegramBotFormValues, 'displayName' | 'description'>;
  cancelHref: string;
  /** Guarda los datos ya normalizados; si lanza, el formulario muestra el error. */
  onSave: (values: TelegramBotFormValues) => Promise<unknown>;
  isSaving: boolean;
  onSaved: () => void;
}

export function TelegramBotForm({
  mode,
  initialValues,
  cancelHref,
  onSave,
  isSaving,
  onSaved,
}: TelegramBotFormProps) {
  const t = useTranslations('TelegramBotForm');
  const isCreate = mode === 'create';
  const [displayName, setDisplayName] = useState(initialValues?.displayName ?? '');
  const [description, setDescription] = useState(initialValues?.description ?? '');
  const [botToken, setBotToken] = useState('');

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const token = botToken.trim();

    if (isCreate && !token) {
      toast.error(t('tokenRequiredError'));
      return;
    }
    if (token && !isValidTelegramBotToken(token)) {
      toast.error(t('tokenFormatError'));
      return;
    }

    try {
      await onSave({
        displayName: displayName.trim(),
        description: description.trim(),
        botToken: token,
      });
      toast.success(t(isCreate ? 'createSuccess' : 'updateSuccess'));
      // El token no debe quedarse en memoria del formulario más de lo necesario.
      setBotToken('');
      onSaved();
    } catch (caught) {
      toast.error(getApiErrorMessage(caught, t(isCreate ? 'createError' : 'updateError')));
      console.error(caught);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {isCreate ? (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-tint)] p-4">
          <p className="text-sm font-semibold text-text-primary">{t('stepsTitle')}</p>
          <ol className="mt-2 list-inside list-decimal space-y-1 text-sm text-text-secondary">
            <li>
              {t.rich('stepOpenBotFather', {
                bot: (chunks) => <span className="font-medium text-text-primary">{chunks}</span>,
              })}
            </li>
            <li>{t('stepCreateBot')}</li>
            <li>{t('stepCopyToken')}</li>
          </ol>
        </div>
      ) : (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-tint)] p-4">
          <p className="text-sm font-semibold text-text-primary">{t('credentialsTitle')}</p>
          <p className="mt-1 text-sm text-text-secondary">{t('credentialsIntro')}</p>
        </div>
      )}

      <ChannelFormField
        id="bot-token"
        label={t('botTokenLabel')}
        suffix={isCreate ? undefined : t('unchangedSuffix')}
        hint={t('botTokenHint')}
      >
        <input
          id="bot-token"
          type="password"
          autoComplete="off"
          value={botToken}
          onChange={(e) => setBotToken(e.target.value)}
          className={`font-mono ${CHANNEL_INPUT_CLASSES}`}
          placeholder={t('botTokenPlaceholder')}
        />
      </ChannelFormField>

      <ChannelFormField
        id="display-name"
        label={t('displayNameLabel')}
        suffix={t('optionalSuffix')}
      >
        <input
          id="display-name"
          type="text"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          className={CHANNEL_INPUT_CLASSES}
          placeholder={t('displayNamePlaceholder')}
        />
      </ChannelFormField>

      <ChannelFormField id="description" label={t('descriptionLabel')} suffix={t('optionalSuffix')}>
        <textarea
          id="description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={3}
          className={`resize-none ${CHANNEL_INPUT_CLASSES}`}
          placeholder={t('descriptionPlaceholder')}
        />
      </ChannelFormField>

      <div className="flex gap-3 pt-4">
        <Link
          href={cancelHref}
          className="flex-1 rounded-xl border border-border bg-surface-elevated px-4 py-2 text-center text-sm font-medium text-text-primary transition-colors hover:bg-[var(--surface-tint)]"
        >
          {t('cancelButton')}
        </Link>
        <button
          type="submit"
          disabled={isSaving}
          className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSaving ? t('savingButton') : t(isCreate ? 'createButton' : 'saveButton')}
        </button>
      </div>
    </form>
  );
}
