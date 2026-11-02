import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import RootApi from '@/lib/api/endpoints/root-api';
import type {
  CreateTelegramConfigAdminInput,
  UpdateTelegramConfigAdminInput,
} from '@/lib/api/endpoints/messaging/telegram-config/telegram-config-admin-api';

const KEY = 'admin-telegram-config';
const api = () => RootApi.getInstance().getTelegramConfigAdminApi();

export function useAdminTelegramBots(organizationId: string) {
  return useQuery({
    queryKey: [KEY, 'list', organizationId],
    queryFn: () => api().list(organizationId),
    enabled: !!organizationId,
    retry: false,
  });
}

export function useAdminTelegramMutations(organizationId: string) {
  const queryClient = useQueryClient();
  const invalidateList = () =>
    queryClient.invalidateQueries({ queryKey: [KEY, 'list', organizationId] });

  const createBot = useMutation({
    mutationFn: (data: CreateTelegramConfigAdminInput) => api().create(organizationId, data),
    onSuccess: invalidateList,
  });

  const updateBot = useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateTelegramConfigAdminInput }) =>
      api().update(organizationId, id, data),
    onSuccess: invalidateList,
  });

  const deleteBot = useMutation({
    mutationFn: (id: string) => api().remove(organizationId, id),
    onSuccess: invalidateList,
  });

  const setActive = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      api().setActive(organizationId, id, isActive),
    onSuccess: invalidateList,
  });

  const approve = useMutation({
    mutationFn: (id: string) => api().approve(organizationId, id),
    onSuccess: invalidateList,
  });

  const registerWebhook = useMutation({
    mutationFn: (id: string) => api().registerWebhook(organizationId, id),
    // También al fallar: el backend deja `connectionError` guardado en la fila.
    onSettled: invalidateList,
  });

  return { createBot, updateBot, deleteBot, setActive, approve, registerWebhook };
}
