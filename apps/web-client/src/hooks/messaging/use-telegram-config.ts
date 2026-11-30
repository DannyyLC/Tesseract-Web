import RootApi from '@/lib/api/endpoints/root-api';
import type {
  CreateTelegramConfigDto,
  UpdateTelegramConfigDto,
} from '@/lib/api/endpoints/messaging/telegram-config/telegram-config';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

const TELEGRAM_LIST_KEY = ['telegram', 'list'] as const;

const telegramApi = () => RootApi.getInstance().getTelegramConfigApi();

export function useTelegramMutations() {
  const queryClient = useQueryClient();
  const refreshList = () => queryClient.invalidateQueries({ queryKey: TELEGRAM_LIST_KEY });

  const setIsActiveStatus = useMutation({
    mutationFn: ({ id, data }: { id: string; data: boolean }) =>
      telegramApi().updateIsActiveStatus(id, data),
    onSuccess: refreshList,
  });

  const deleteTelegramConfig = useMutation({
    mutationFn: (id: string) => telegramApi().deleteTelegramConfiguration(id),
    onSuccess: refreshList,
  });

  const addTelegramConfiguration = useMutation({
    mutationFn: (data: CreateTelegramConfigDto) => telegramApi().addTelegramConfiguration(data),
    onSuccess: refreshList,
  });

  const updateTelegramConfiguration = useMutation({
    mutationFn: ({ id, ...data }: UpdateTelegramConfigDto & { id: string }) =>
      telegramApi().updateTelegramConfiguration(id, data),
    onSuccess: refreshList,
  });

  const registerWebhook = useMutation({
    mutationFn: (id: string) => telegramApi().registerWebhook(id),
    // También al fallar: el backend deja `connectionError` guardado y la tarjeta lo muestra.
    onSettled: refreshList,
  });

  const unregisterWebhook = useMutation({
    mutationFn: (id: string) => telegramApi().unregisterWebhook(id),
    onSuccess: refreshList,
  });

  return {
    setIsActiveStatus,
    deleteTelegramConfig,
    addTelegramConfiguration,
    updateTelegramConfiguration,
    registerWebhook,
    unregisterWebhook,
  };
}

export function useTelegramBots(workflowId: string) {
  return useQuery({
    queryKey: [...TELEGRAM_LIST_KEY, workflowId],
    queryFn: () => telegramApi().getTelegramConfigurationsByWorkflowId(workflowId),
    enabled: !!workflowId,
  });
}
