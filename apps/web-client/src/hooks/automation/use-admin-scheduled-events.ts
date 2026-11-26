import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import RootApi from '@/lib/api/endpoints/root-api';

const api = () => RootApi.getInstance().getScheduledEventsAdminApi();

export function useAdminWorkflowEventsTool(organizationId: string, workflowId: string) {
  return useQuery({
    queryKey: ['admin', 'scheduled-events', 'tool', workflowId],
    queryFn: async () => api().getTool(organizationId, workflowId),
    enabled: !!organizationId && !!workflowId,
  });
}

export function useAdminWorkflowEvents(organizationId: string, workflowId: string) {
  return useQuery({
    queryKey: ['admin', 'scheduled-events', 'list', workflowId],
    queryFn: async () => api().list({ organizationId, workflowId, take: 50 }),
    enabled: !!organizationId && !!workflowId,
    staleTime: 1000 * 15,
  });
}

export function useAdminScheduledEventsMutations(organizationId: string, workflowId: string) {
  const queryClient = useQueryClient();
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['admin', 'scheduled-events'] });

  const enableTool = useMutation({
    mutationFn: async () => api().enableTool(organizationId, workflowId),
    onSuccess: () => {
      invalidate();
      // La tool nueva aparece en `tenantTools` del workflow (pestaña Integraciones / agentes).
      queryClient.invalidateQueries({ queryKey: ['admin-workflows'] });
    },
  });

  const setTemplate = useMutation({
    mutationFn: async ({ toolId, whatsapp }: { toolId: string; whatsapp: string | null }) =>
      api().setTemplates(organizationId, toolId, { whatsapp }),
    onSuccess: invalidate,
  });

  const dispatchNow = useMutation({
    mutationFn: async () => api().dispatchNow(),
    onSuccess: invalidate,
  });

  return { enableTool, setTemplate, dispatchNow };
}

export function useAdminPlatformEvents() {
  return useQuery({
    queryKey: ['admin', 'scheduled-events', 'platform'],
    queryFn: async () => api().listPlatform(),
    staleTime: 1000 * 15,
  });
}

export function useAdminPlatformEventMutations() {
  const queryClient = useQueryClient();
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['admin', 'scheduled-events', 'platform'] });

  const updateSchedule = useMutation({
    mutationFn: async ({
      id,
      recurrence,
      timezone,
    }: {
      id: string;
      recurrence: string;
      timezone: string;
    }) => api().updatePlatformSchedule(id, { recurrence, timezone }),
    onSuccess: invalidate,
  });

  const pause = useMutation({
    mutationFn: async (id: string) => api().pausePlatform(id),
    onSuccess: invalidate,
  });

  const resume = useMutation({
    mutationFn: async (id: string) => api().resumePlatform(id),
    onSuccess: invalidate,
  });

  const dispatchNow = useMutation({
    mutationFn: async () => api().dispatchNow(),
    onSuccess: invalidate,
  });

  return { updateSchedule, pause, resume, dispatchNow };
}
