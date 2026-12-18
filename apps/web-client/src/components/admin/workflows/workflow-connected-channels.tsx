'use client';

import type { ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { KeyRound, Loader2, Send } from 'lucide-react';
import { MessengerIcon } from '@/components/icons';
import { useAdminWorkflowChannels } from '@/hooks/automation/use-admin-workflows';
import type { AdminChannelConnectionStatus } from '@/lib/api/endpoints/automation/workflows/workflows-admin-api';

interface Props {
  workflowId: string;
}

const CONNECTION_STYLE: Record<AdminChannelConnectionStatus, string> = {
  CONNECTED: 'text-success-600',
  DISCONNECTED: 'text-warning-600',
  ERROR: 'text-danger',
};

/**
 * Messenger, Telegram y API keys del workflow, para saber de un vistazo por dónde le
 * pueden llegar mensajes o llamadas. Solo lectura a propósito: Messenger y las API keys
 * se administran desde el panel del cliente, y Telegram desde la pestaña Canales de la
 * organización (donde también se aprueba).
 */
export function WorkflowConnectedChannels({ workflowId }: Props) {
  const t = useTranslations('Admin.WorkflowChannelsSection');
  const format = useFormatter();
  const { data, isLoading, isError } = useAdminWorkflowChannels(workflowId);

  if (isLoading) {
    return (
      <div className="flex justify-center py-4">
        <Loader2 size={16} className="animate-spin text-text-tertiary" />
      </div>
    );
  }
  if (isError || !data) {
    return <p className="text-xs text-danger">{t('loadError')}</p>;
  }

  const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium' });
  const now = Date.now();

  return (
    <>
      <ChannelGroup
        icon={<MessengerIcon width={14} height={14} />}
        title={t('messengerTitle')}
        empty={t('messengerEmpty')}
        total={data.totals.messengerPages}
      >
        {data.messengerPages.map((page) => (
          <ChannelRow
            key={page.id}
            name={page.pageName || page.pageId}
            detail={page.pageName ? t('pageId', { id: page.pageId }) : undefined}
            status={
              <span className={CONNECTION_STYLE[page.connectionStatus]}>
                {t(`connection.${page.connectionStatus}`)}
              </span>
            }
            inactive={!page.isActive}
            error={page.connectionStatus === 'ERROR' ? page.connectionError : null}
          />
        ))}
      </ChannelGroup>

      <ChannelGroup
        icon={<Send size={14} className="text-text-tertiary" />}
        title={t('telegramTitle')}
        empty={t('telegramEmpty')}
        total={data.totals.telegramBots}
      >
        {data.telegramBots.map((bot) => (
          <ChannelRow
            key={bot.id}
            name={bot.displayName || (bot.botUsername ? `@${bot.botUsername}` : t('unnamedBot'))}
            detail={bot.displayName && bot.botUsername ? `@${bot.botUsername}` : undefined}
            status={
              bot.approvedAt ? (
                <span className={CONNECTION_STYLE[bot.connectionStatus]}>
                  {t(`connection.${bot.connectionStatus}`)}
                </span>
              ) : (
                <span className="text-warning-600">{t('pendingApproval')}</span>
              )
            }
            inactive={!bot.isActive}
            error={bot.connectionStatus === 'ERROR' ? bot.connectionError : null}
          />
        ))}
      </ChannelGroup>

      <ChannelGroup
        icon={<KeyRound size={14} className="text-text-tertiary" />}
        title={t('apiKeysTitle')}
        empty={t('apiKeysEmpty')}
        total={data.totals.apiKeys}
      >
        {data.apiKeys.map((key) => {
          const expired = !!key.expiresAt && new Date(key.expiresAt).getTime() <= now;
          return (
            <ChannelRow
              key={key.id}
              name={key.name}
              detail={key.description ?? undefined}
              status={
                <span className="text-text-secondary">
                  {key.lastUsedAt ? t('lastUsed', { date: date(key.lastUsedAt) }) : t('neverUsed')}
                  {key.expiresAt && (
                    <span className={expired ? 'text-danger' : undefined}>
                      {' · '}
                      {expired
                        ? t('expired', { date: date(key.expiresAt) })
                        : t('expires', { date: date(key.expiresAt) })}
                    </span>
                  )}
                </span>
              }
              inactive={!key.isActive}
            />
          );
        })}
      </ChannelGroup>
    </>
  );
}

/**
 * `total` es lo que hay en la base; `children` puede traer menos (el servidor corta en 50).
 * La cifra del encabezado es siempre el total, y si se muestran menos se dice.
 */
function ChannelGroup({
  icon,
  title,
  empty,
  total,
  children,
}: {
  icon: ReactNode;
  title: string;
  empty: string;
  total: number;
  children: ReactNode[];
}) {
  const t = useTranslations('Admin.WorkflowChannelsSection');
  return (
    <div className="border-t border-border pt-3">
      <p className="flex items-center gap-1.5 text-xs font-medium text-text-primary">
        {icon}
        {title}
        {total > 0 && <span className="text-text-tertiary">· {total}</span>}
      </p>
      {children.length === 0 ? (
        <p className="mt-1 text-xs text-text-secondary">{empty}</p>
      ) : (
        <ul className="mt-1.5 space-y-1.5">{children}</ul>
      )}
      {total > children.length && (
        <p className="mt-1.5 text-xs text-warning-600">
          {t('showingPartial', { shown: children.length, total })}
        </p>
      )}
    </div>
  );
}

function ChannelRow({
  name,
  detail,
  status,
  inactive,
  error,
}: {
  name: string;
  detail?: string;
  status: ReactNode;
  inactive: boolean;
  error?: string | null;
}) {
  const t = useTranslations('Admin.WorkflowChannelsSection');
  return (
    <li className="text-sm text-text-primary">
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="truncate">{name}</span>
        {detail && <span className="truncate text-xs text-text-secondary">{detail}</span>}
        <span className="text-xs">{status}</span>
        {inactive && <span className="text-xs text-danger">{t('inactiveBadge')}</span>}
      </div>
      {error && <p className="mt-0.5 truncate text-xs text-danger">{error}</p>}
    </li>
  );
}
