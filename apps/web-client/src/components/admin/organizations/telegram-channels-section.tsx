'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { BadgeCheck, Pencil, Plug, Plus, Power, PowerOff, Trash2 } from 'lucide-react';
import { ConfirmModal } from '@/components/ui/confirm-modal';
import { LogoLoader } from '@/components/ui/logo-loader';
import { useAdminWorkflows } from '@/hooks/automation/use-admin-workflows';
import {
  useAdminTelegramBots,
  useAdminTelegramMutations,
} from '@/hooks/messaging/use-admin-telegram-config';
import { useApiErrorMessage } from '@/hooks/shared/use-api-error-message';
import { btnPrimary } from '@/app/[locale]/admin/_styles';
import { getApiErrorMessage as backendMessage, isToastHandled } from '@/lib/api/api-error';
import type { TelegramConfigDto } from '@/lib/api/endpoints/messaging/telegram-config/telegram-config';
import { TelegramBotAdminModal, type TelegramBotAdminValues } from './telegram-bot-admin-modal';

interface Props {
  organizationId: string;
}

type PendingConfirmation = { kind: 'approve' | 'delete'; bot: TelegramConfigDto };

const CONNECTION_STYLE: Record<TelegramConfigDto['connectionStatus'], string> = {
  CONNECTED: 'text-success-600',
  ERROR: 'text-danger',
  DISCONNECTED: 'text-warning-600',
};

const ICON_BUTTON =
  'rounded-xl p-2 text-text-secondary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary disabled:opacity-50';

/**
 * Bots de Telegram de la organización, bajo la tarjeta de WhatsApp en la pestaña Canales.
 * Aquí es donde el super admin aprueba los bots que dieron de alta los clientes: hasta
 * entonces no reciben ni envían nada.
 */
export function TelegramChannelsSection({ organizationId }: Props) {
  const t = useTranslations('Admin.TelegramChannels');
  const getApiErrorMessage = useApiErrorMessage();
  const { data: bots, isLoading } = useAdminTelegramBots(organizationId);
  const { data: workflowsPage } = useAdminWorkflows({ organizationId, limit: 100 });
  const { createBot, updateBot, deleteBot, setActive, approve, registerWebhook } =
    useAdminTelegramMutations(organizationId);

  // Un bot no puede rutear a un workflow interno del super admin — el backend ya lo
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
  const [editTarget, setEditTarget] = useState<TelegramConfigDto | null>(null);
  const [confirming, setConfirming] = useState<PendingConfirmation | null>(null);

  const onError = (e: unknown) => !isToastHandled(e) && toast.error(getApiErrorMessage(e));

  const handleCreate = (values: TelegramBotAdminValues) => {
    createBot.mutate(
      {
        botToken: values.botToken,
        workflowId: values.workflowId ?? undefined,
        displayName: values.displayName || undefined,
        description: values.description || undefined,
      },
      {
        onSuccess: (created) => {
          // El alta no falla si el webhook no se pudo registrar: el error queda en la fila.
          if (created?.connectionError) toast.warning(created.connectionError);
          else toast.success(t('createdSuccess'));
          setIsCreateOpen(false);
        },
        onError,
      },
    );
  };

  const handleSaveEdit = (values: TelegramBotAdminValues) => {
    if (!editTarget) return;
    updateBot.mutate(
      {
        id: editTarget.id,
        data: {
          displayName: values.displayName,
          description: values.description,
          workflowId: values.workflowId,
          // Vacío significa "no la toques", así que ni se manda.
          botToken: values.botToken || undefined,
        },
      },
      {
        onSuccess: (saved) => {
          if (saved) toast.success(t('savedSuccess'));
          else toast.error(t('saveError'));
          setEditTarget(null);
        },
        onError,
      },
    );
  };

  const handleRegisterWebhook = (bot: TelegramConfigDto) => {
    registerWebhook.mutate(bot.id, {
      onSuccess: () => toast.success(t('webhookRegistered')),
      onError: (e) => toast.error(backendMessage(e, t('webhookError'))),
    });
  };

  const handleConfirmed = async () => {
    if (!confirming) return;
    const { kind, bot } = confirming;
    try {
      if (kind === 'approve') {
        await approve.mutateAsync(bot.id);
        toast.success(t('approvedSuccess'));
      } else {
        await deleteBot.mutateAsync(bot.id);
        toast.success(t('deletedSuccess'));
      }
    } catch (e) {
      onError(e);
    }
    setConfirming(null);
  };

  const handleOf = (bot: TelegramConfigDto) => (bot.botUsername ? `@${bot.botUsername}` : bot.id);

  return (
    <section className="rounded-2xl border border-border p-6">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-text-primary">{t('title')}</h2>
          <p className="mt-1 text-xs text-text-secondary">{t('subtitle')}</p>
        </div>
        <button className={btnPrimary} onClick={() => setIsCreateOpen(true)}>
          <Plus size={14} /> {t('addBot')}
        </button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-10">
          <LogoLoader text={t('loading')} />
        </div>
      ) : !bots?.length ? (
        <p className="px-2 py-8 text-center text-sm text-text-secondary">{t('empty')}</p>
      ) : (
        <ul className="-mx-3 space-y-1">
          {bots.map((bot) => {
            const workflowName = bot.defaultWorkflowId
              ? (workflowNameById.get(bot.defaultWorkflowId) ?? t('deletedWorkflow'))
              : null;
            const isPending = !bot.approvedAt;
            return (
              <li
                key={bot.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-transparent px-3 py-3 transition-all duration-200 hover:border-border hover:bg-surface-panel hover:shadow-sm"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-medium text-text-primary">
                      {bot.displayName || handleOf(bot)}
                    </span>
                    {bot.displayName && bot.botUsername && (
                      <span className="text-xs text-text-secondary">{handleOf(bot)}</span>
                    )}
                    {isPending && (
                      <span className="text-xs font-medium text-warning-500">
                        {t('pendingBadge')}
                      </span>
                    )}
                    {!bot.isActive && (
                      <span className="text-xs text-danger">{t('inactiveBadge')}</span>
                    )}
                  </div>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
                    <span className={CONNECTION_STYLE[bot.connectionStatus]}>
                      {t(`webhook.${bot.connectionStatus}`)}
                    </span>
                    <span>
                      {workflowName
                        ? t('routesTo', { workflow: workflowName })
                        : t('noWorkflowAssigned')}
                    </span>
                  </p>
                  {bot.connectionStatus === 'ERROR' && bot.connectionError && (
                    <p className="mt-1 break-words text-xs text-danger">{bot.connectionError}</p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {isPending && (
                    <button
                      onClick={() => setConfirming({ kind: 'approve', bot })}
                      data-tooltip={t('approveTitle')} aria-label={t('approveTitle')}
                      className={`${ICON_BUTTON} text-[var(--success-text-adaptive)]`}
                    >
                      <BadgeCheck size={16} />
                    </button>
                  )}
                  {bot.connectionStatus !== 'CONNECTED' && (
                    <button
                      onClick={() => handleRegisterWebhook(bot)}
                      disabled={registerWebhook.isPending}
                      data-tooltip={t('registerWebhookTitle')} aria-label={t('registerWebhookTitle')}
                      className={ICON_BUTTON}
                    >
                      <Plug size={16} />
                    </button>
                  )}
                  <button
                    onClick={() => setEditTarget(bot)}
                    data-tooltip={t('editTitle')} aria-label={t('editTitle')}
                    className={ICON_BUTTON}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    onClick={() =>
                      setActive.mutate({ id: bot.id, isActive: !bot.isActive }, { onError })
                    }
                    data-tooltip={bot.isActive ? t('deactivateTitle') : t('activateTitle')} aria-label={bot.isActive ? t('deactivateTitle') : t('activateTitle')}
                    className={ICON_BUTTON}
                  >
                    {bot.isActive ? <PowerOff size={16} /> : <Power size={16} />}
                  </button>
                  <button
                    onClick={() => setConfirming({ kind: 'delete', bot })}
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

      {/* `key` reinicia el estado del formulario al abrir otro bot, sin efectos de sincronización. */}
      {isCreateOpen && (
        <TelegramBotAdminModal
          isOpen
          onClose={() => setIsCreateOpen(false)}
          workflows={workflows}
          isSaving={createBot.isPending}
          onSubmit={handleCreate}
        />
      )}
      {editTarget && (
        <TelegramBotAdminModal
          key={editTarget.id}
          isOpen
          onClose={() => setEditTarget(null)}
          bot={editTarget}
          workflows={workflows}
          isSaving={updateBot.isPending}
          onSubmit={handleSaveEdit}
        />
      )}

      {confirming && (
        <ConfirmModal
          isOpen
          variant={confirming.kind === 'delete' ? 'danger' : 'warning'}
          title={t(`confirm.${confirming.kind}.title`)}
          message={t(`confirm.${confirming.kind}.message`, { bot: handleOf(confirming.bot) })}
          confirmLabel={t(`confirm.${confirming.kind}.confirm`)}
          cancelLabel={t('cancel')}
          onClose={() => setConfirming(null)}
          onConfirm={handleConfirmed}
        />
      )}
    </section>
  );
}
