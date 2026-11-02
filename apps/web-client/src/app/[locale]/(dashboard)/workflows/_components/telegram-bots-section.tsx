'use client';

import { useTelegramBots, useTelegramMutations } from '@/hooks/messaging/use-telegram-config';
import { getApiErrorMessage } from '@/lib/api/api-error';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { TelegramBotCard, type TelegramBotCardActions } from './telegram-bot-card';

interface TelegramBotsSectionProps {
  workflowId: string;
}

/** Lista de bots de Telegram del workflow y las acciones de cada tarjeta. */
export function TelegramBotsSection({ workflowId }: TelegramBotsSectionProps) {
  const t = useTranslations('TelegramBotsSection');
  const { data: bots, isLoading } = useTelegramBots(workflowId);
  const { deleteTelegramConfig, setIsActiveStatus, registerWebhook, unregisterWebhook } =
    useTelegramMutations();

  // Todas las acciones se resuelven igual: toast de éxito, o el mensaje del backend si falla.
  // El backend explica el porqué (p. ej. el rechazo de Telegram al registrar el webhook).
  const run = async (
    action: () => Promise<boolean>,
    messages: { success: string; error: string },
  ) => {
    try {
      if (await action()) {
        toast.success(messages.success);
      } else {
        toast.error(messages.error);
      }
    } catch (error) {
      toast.error(getApiErrorMessage(error, messages.error));
      console.error(error);
    }
  };

  const actions: TelegramBotCardActions = {
    onDelete: (id) =>
      run(() => deleteTelegramConfig.mutateAsync(id), {
        success: t('deleteSuccess'),
        error: t('deleteError'),
      }),
    onSetActiveStatus: (id, isActive) =>
      run(() => setIsActiveStatus.mutateAsync({ id, data: isActive }), {
        success: isActive ? t('resumeSuccess') : t('pauseSuccess'),
        error: isActive ? t('resumeError') : t('pauseError'),
      }),
    onRegisterWebhook: (id) =>
      run(() => registerWebhook.mutateAsync(id), {
        success: t('registerWebhookSuccess'),
        error: t('registerWebhookError'),
      }),
    onUnregisterWebhook: (id) =>
      run(() => unregisterWebhook.mutateAsync(id), {
        success: t('unregisterWebhookSuccess'),
        error: t('unregisterWebhookError'),
      }),
  };

  return (
    <div className="mb-8 rounded-2xl border border-border bg-[var(--surface-subtle)] p-4">
      <h3 className="ml-1 text-sm font-semibold text-text-primary">{t('title')}</h3>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        {isLoading ? (
          <div className="flex min-h-28 items-center justify-center rounded-2xl border border-border bg-surface-elevated">
            <Loader2 size={20} className="animate-spin text-text-secondary" />
          </div>
        ) : bots && bots.length > 0 ? (
          bots.map((bot, index) => (
            <div
              key={bot.id}
              className={bots.length % 2 !== 0 && index === bots.length - 1 ? 'lg:col-span-2' : ''}
            >
              <TelegramBotCard bot={bot} index={index} workflowId={workflowId} {...actions} />
            </div>
          ))
        ) : (
          <p className="ml-1 text-sm text-[var(--text-muted)]">{t('empty')}</p>
        )}
      </div>
    </div>
  );
}
