'use client';

import PermissionGuard from '@/components/auth/permission-guard';
import { useTelegramMutations } from '@/hooks/messaging/use-telegram-config';
import { useRouter } from '@/i18n/routing';
import { getApiErrorMessage } from '@/lib/api/api-error';
import { useTranslations } from 'next-intl';
import { useParams } from 'next/navigation';
import { toast } from 'sonner';
import { ChannelFormCard, ChannelPageHeader } from '../../../_components/channel-form';
import { TelegramBotForm } from '../../../_components/telegram-bot-form';

export default function WorkflowTelegramPage() {
  const workflowId = useParams().id as string;
  const t = useTranslations('TelegramSetup');
  const router = useRouter();
  const { addTelegramConfiguration, registerWebhook } = useTelegramMutations();
  const workflowHref = `/workflows/${workflowId}`;

  // Registrar el webhook es lo que hace que el bot reciba mensajes, así que se hace aquí
  // mismo en vez de dejarlo como un segundo paso que el usuario no sabe que existe. Si
  // falla, el bot ya quedó creado: se avisa y puede reintentarse desde la tarjeta.
  const createBot = async (values: {
    botToken: string;
    displayName: string;
    description: string;
  }) => {
    const created = await addTelegramConfiguration.mutateAsync({ workflowId, ...values });
    if (!created) return;
    try {
      await registerWebhook.mutateAsync(created.id);
    } catch (error) {
      toast.warning(getApiErrorMessage(error, t('webhookPendingWarning')));
    }
  };

  return (
    <PermissionGuard permissions="channels:manage" redirect={true} fallbackRoute="/workflows">
      <div className="flex h-full flex-col overflow-y-auto">
        <ChannelPageHeader
          backHref={workflowHref}
          title={t('title')}
          description={t('description')}
        />

        <ChannelFormCard>
          <TelegramBotForm
            mode="create"
            cancelHref={workflowHref}
            isSaving={addTelegramConfiguration.isPending || registerWebhook.isPending}
            onSave={createBot}
            onSaved={() => router.push(workflowHref)}
          />
        </ChannelFormCard>
      </div>
    </PermissionGuard>
  );
}
