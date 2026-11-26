'use client';

import PermissionGuard from '@/components/auth/permission-guard';
import { useTelegramBots, useTelegramMutations } from '@/hooks/messaging/use-telegram-config';
import { Link, useRouter } from '@/i18n/routing';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useParams } from 'next/navigation';
import { ChannelFormCard, ChannelPageHeader } from '../../../../../_components/channel-form';
import { TelegramBotForm } from '../../../../../_components/telegram-bot-form';

export default function WorkflowTelegramEditPage() {
  const params = useParams();
  const workflowId = params.id as string;
  const configId = params.configId as string;
  const t = useTranslations('TelegramChannelEdit');
  const router = useRouter();
  const workflowHref = `/workflows/${workflowId}`;

  // La lista del workflow ya está en caché desde el detalle, así que abrir la edición
  // no dispara una consulta nueva; entrar por URL directa la resuelve igual.
  const { data: bots, isLoading } = useTelegramBots(workflowId);
  const bot = bots?.find((candidate) => candidate.id === configId);
  const { updateTelegramConfiguration } = useTelegramMutations();

  return (
    <PermissionGuard permissions="channels:manage" redirect={true} fallbackRoute="/workflows">
      <div className="flex h-full flex-col overflow-y-auto">
        <ChannelPageHeader
          backHref={workflowHref}
          title={t('title')}
          description={t('description')}
        />

        <ChannelFormCard>
          {isLoading ? (
            <div className="flex min-h-40 items-center justify-center">
              <Loader2 size={20} className="animate-spin text-text-secondary" />
            </div>
          ) : !bot ? (
            <div className="flex min-h-40 flex-col items-center justify-center gap-3 text-center">
              <p className="font-semibold text-text-primary">{t('notFoundTitle')}</p>
              <p className="max-w-md text-sm text-text-secondary">{t('notFoundBody')}</p>
              <Link
                href={workflowHref}
                className="rounded-xl border border-border bg-surface-elevated px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-[var(--surface-tint)]"
              >
                {t('backToWorkflow')}
              </Link>
            </div>
          ) : (
            <TelegramBotForm
              mode="edit"
              initialValues={{
                displayName: bot.displayName ?? '',
                description: bot.description ?? '',
              }}
              cancelHref={workflowHref}
              isSaving={updateTelegramConfiguration.isPending}
              onSave={(values) =>
                updateTelegramConfiguration.mutateAsync({
                  id: configId,
                  displayName: values.displayName,
                  description: values.description,
                  // Vacío significa "no la toques", así que ni se manda.
                  botToken: values.botToken || undefined,
                })
              }
              onSaved={() => router.push(workflowHref)}
            />
          )}
        </ChannelFormCard>
      </div>
    </PermissionGuard>
  );
}
