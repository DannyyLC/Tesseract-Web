import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import RootApi from '@/lib/api/endpoints/root-api';
import type {
  CreateScheduledEventInput,
  UpdateScheduledEventInput,
} from '@/lib/api/endpoints/automation/scheduled-events/scheduled-events-api';

const api = () => RootApi.getInstance().getScheduledEventsApi();

/** Eventos de una conversación (vivos y terminados recientes). */
export function useConversationEvents(conversationId: string, enabled = true) {
  return useQuery({
    queryKey: ['scheduled-events', 'conversation', conversationId],
    queryFn: async () => api().listForConversation(conversationId),
    enabled: !!conversationId && enabled,
    // El agente puede crear o mover eventos en cualquier turno: no se cachea mucho.
    staleTime: 1000 * 15,
  });
}

export function useScheduledEventLimits(enabled = true) {
  return useQuery({
    queryKey: ['scheduled-events', 'limits'],
    queryFn: async () => api().limits(),
    enabled,
    staleTime: 1000 * 60 * 5,
  });
}

export function useScheduledEventMutations(conversationId: string) {
  const queryClient = useQueryClient();
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['scheduled-events', 'conversation', conversationId] });

  const createEvent = useMutation({
    mutationFn: async (input: Omit<CreateScheduledEventInput, 'conversationId'>) =>
      api().create({ ...input, conversationId }),
    onSuccess: invalidate,
  });

  const updateEvent = useMutation({
    mutationFn: async ({ id, input }: { id: string; input: UpdateScheduledEventInput }) =>
      api().update(id, input),
    onSuccess: invalidate,
  });

  const deleteEvent = useMutation({
    mutationFn: async (id: string) => api().remove(id),
    onSuccess: invalidate,
  });

  return { createEvent, updateEvent, deleteEvent };
}
