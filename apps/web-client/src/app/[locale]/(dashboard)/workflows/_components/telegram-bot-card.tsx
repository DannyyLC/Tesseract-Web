'use client';

import PermissionGuard from '@/components/auth/permission-guard';
import { ConfirmModal } from '@/components/ui/confirm-modal';
import { Link } from '@/i18n/routing';
import type { TelegramConfigDto } from '@/lib/api/endpoints/messaging/telegram-config/telegram-config';
import { motion } from 'framer-motion';
import { MoreVertical, Pause, Pencil, Play, Plug, Trash2, Unplug } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { FaTelegram } from 'react-icons/fa6';

export interface TelegramBotCardActions {
  onDelete: (id: string) => Promise<void>;
  onSetActiveStatus: (id: string, isActive: boolean) => Promise<void>;
  onRegisterWebhook: (id: string) => Promise<void>;
  onUnregisterWebhook: (id: string) => Promise<void>;
}

interface TelegramBotCardProps extends TelegramBotCardActions {
  bot: TelegramConfigDto;
  index?: number;
  /** Necesario para armar la ruta de edición, que cuelga del workflow. */
  workflowId: string;
}

type ConfirmableAction = 'delete' | 'unregisterWebhook' | 'pause';

// Fuera del componente, donde no hay hooks: guarda la clave de traducción y el texto se
// resuelve dentro, con `t`.
const WEBHOOK_STATUS_STYLES: Record<
  TelegramConfigDto['connectionStatus'],
  { dot: string; label: string; textKey: string }
> = {
  CONNECTED: {
    dot: 'bg-success-500',
    label: 'bg-success-500/10 text-[var(--badge-success-text-strong)]',
    textKey: 'webhookRegistered',
  },
  ERROR: {
    dot: 'bg-danger',
    label: 'bg-danger/10 text-[var(--badge-danger-text-strong)]',
    textKey: 'webhookError',
  },
  DISCONNECTED: {
    dot: 'bg-warning-500',
    label: 'bg-warning-500/10 text-[var(--badge-warning-text-strong)]',
    textKey: 'webhookNotRegistered',
  },
};

const MENU_ITEM_CLASSES =
  'flex w-full items-center gap-3 whitespace-nowrap px-4 py-2.5 text-sm text-text-secondary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary';
const DANGER_ITEM_CLASSES =
  'flex w-full items-center gap-3 px-4 py-2.5 text-sm text-[var(--danger-text-adaptive)] transition-colors hover:bg-[var(--danger-tint-hover)]';

function Badge({ dot, label, children }: { dot: string; label: string; children: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${label}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      {children}
    </span>
  );
}

export function TelegramBotCard({
  bot,
  index = 0,
  workflowId,
  onDelete,
  onSetActiveStatus,
  onRegisterWebhook,
  onUnregisterWebhook,
}: TelegramBotCardProps) {
  const t = useTranslations('TelegramBotCard');
  const locale = useLocale();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirming, setConfirming] = useState<ConfirmableAction | null>(null);

  const isPendingApproval = bot.approvedAt === null;
  const isWebhookRegistered = bot.connectionStatus === 'CONNECTED';
  const webhookStatus = WEBHOOK_STATUS_STYLES[bot.connectionStatus];
  const createdDate = new Date(bot.createdAt).toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const handle = bot.botUsername ? `@${bot.botUsername}` : null;

  // Lo que el usuario debe hacer a continuación, en una sola línea.
  const nextStepHint = isPendingApproval
    ? t('hintPendingApproval')
    : !isWebhookRegistered
      ? t('hintRegisterWebhook')
      : null;

  const closeMenuThen = (action: () => void) => () => {
    setMenuOpen(false);
    action();
  };

  const confirmations: Record<
    ConfirmableAction,
    { run: () => Promise<void>; variant: 'danger' | 'warning' }
  > = {
    delete: { run: () => onDelete(bot.id), variant: 'danger' },
    unregisterWebhook: { run: () => onUnregisterWebhook(bot.id), variant: 'warning' },
    pause: { run: () => onSetActiveStatus(bot.id, false), variant: 'warning' },
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.06 }}
      className="group relative flex h-full w-full items-start gap-3 rounded-2xl border border-border bg-surface-elevated p-4 transition-shadow hover:shadow-md"
    >
      <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl bg-[var(--surface-tint)]">
        <FaTelegram className="h-6 w-6 text-brand-telegram" />
      </div>

      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold text-text-primary">
          {bot.displayName || handle || t('unnamedBot')}
        </p>
        <p className="truncate text-xs text-text-tertiary">
          {bot.displayName && handle ? handle : t('subtitle')}
        </p>
        <p className="mt-0.5 text-xs text-text-tertiary">{t('addedOn', { date: createdDate })}</p>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {/* Mientras está pendiente, el resto de estados no dicen nada útil: el bot no
              opera hasta que el equipo lo apruebe. */}
          {isPendingApproval ? (
            <Badge
              dot="bg-warning-500"
              label="bg-warning-500/10 text-[var(--badge-warning-text-strong)]"
            >
              {t('pendingApproval')}
            </Badge>
          ) : (
            <>
              <Badge dot={webhookStatus.dot} label={webhookStatus.label}>
                {t(webhookStatus.textKey)}
              </Badge>
              <Badge
                dot={bot.isActive ? 'bg-success-500' : 'bg-danger'}
                label={
                  bot.isActive
                    ? 'bg-success-500/10 text-[var(--badge-success-text-strong)]'
                    : 'bg-danger/10 text-[var(--badge-danger-text-strong)]'
                }
              >
                {bot.isActive ? t('active') : t('paused')}
              </Badge>
            </>
          )}
        </div>

        {nextStepHint && <p className="mt-2 text-xs text-text-secondary">{nextStepHint}</p>}
        {bot.connectionStatus === 'ERROR' && bot.connectionError && (
          <p className="mt-2 break-words text-xs text-[var(--danger-text-adaptive)]">
            {bot.connectionError}
          </p>
        )}
      </div>

      {/* Sin permiso de gestión el menú quedaría vacío: se oculta entero. */}
      <PermissionGuard permissions="channels:manage">
        <div className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((open) => !open)}
            aria-label={t('menuAriaLabel')}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-text-tertiary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-secondary"
          >
            <MoreVertical size={16} />
          </button>

          {menuOpen && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
              <div className="absolute right-0 top-full z-20 mt-1 w-60 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-surface-popover shadow-xl">
                <Link
                  href={`/workflows/${workflowId}/telegram/${bot.id}/edit`}
                  onClick={() => setMenuOpen(false)}
                  className={MENU_ITEM_CLASSES}
                >
                  <Pencil size={14} />
                  {t('edit')}
                </Link>

                <div className="mx-3 my-1 h-px bg-surface-secondary" />

                {isWebhookRegistered ? (
                  <button
                    type="button"
                    onClick={closeMenuThen(() => setConfirming('unregisterWebhook'))}
                    className={MENU_ITEM_CLASSES}
                  >
                    <Unplug size={14} />
                    {t('unregisterWebhook')}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={closeMenuThen(() => void onRegisterWebhook(bot.id))}
                    className={MENU_ITEM_CLASSES}
                  >
                    <Plug size={14} />
                    {t('registerWebhook')}
                  </button>
                )}

                {bot.isActive ? (
                  <button
                    type="button"
                    onClick={closeMenuThen(() => setConfirming('pause'))}
                    className={MENU_ITEM_CLASSES}
                  >
                    <Pause size={14} />
                    {t('pause')}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={closeMenuThen(() => void onSetActiveStatus(bot.id, true))}
                    className={MENU_ITEM_CLASSES}
                  >
                    <Play size={14} />
                    {t('resume')}
                  </button>
                )}

                <div className="mx-3 my-1 h-px bg-surface-secondary" />

                <button
                  type="button"
                  onClick={closeMenuThen(() => setConfirming('delete'))}
                  className={DANGER_ITEM_CLASSES}
                >
                  <Trash2 size={14} />
                  {t('delete')}
                </button>
              </div>
            </>
          )}
        </div>
      </PermissionGuard>

      {confirming && (
        <ConfirmModal
          isOpen
          variant={confirmations[confirming].variant}
          title={t(`confirm.${confirming}.title`)}
          message={t(`confirm.${confirming}.message`)}
          confirmLabel={t(`confirm.${confirming}.confirm`)}
          cancelLabel={t('cancelButton')}
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            await confirmations[confirming].run();
            setConfirming(null);
          }}
        />
      )}
    </motion.div>
  );
}

export default TelegramBotCard;
