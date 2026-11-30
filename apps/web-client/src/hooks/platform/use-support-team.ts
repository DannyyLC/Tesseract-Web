import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import RootApi from '@/lib/api/endpoints/root-api';

const KEY = ['admin-support-team'];
const api = () => RootApi.getInstance().getSupportTeamApi();

export function useSupportTeam() {
  return useQuery({ queryKey: KEY, queryFn: async () => api().getTeam(), retry: false });
}

export function useSupportTeamMutations() {
  const queryClient = useQueryClient();
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: KEY });

  return {
    invite: useMutation({
      mutationFn: ({ email, name }: { email: string; name: string }) => api().invite(email, name),
      onSuccess,
    }),
    cancelInvitation: useMutation({ mutationFn: (id: string) => api().cancelInvitation(id), onSuccess }),
    deactivate: useMutation({ mutationFn: (userId: string) => api().deactivate(userId), onSuccess }),
    reactivate: useMutation({ mutationFn: (userId: string) => api().reactivate(userId), onSuccess }),
    remove: useMutation({ mutationFn: (userId: string) => api().remove(userId), onSuccess }),
  };
}
