import { useQuery } from '@tanstack/react-query';
import RootApi from '@/lib/api/endpoints/root-api';
import type { AdminAuditLogsQuery } from '@/lib/api/endpoints/platform/audit/audit-logs-admin-api';

export function useAdminAuditLogs(query: AdminAuditLogsQuery = {}) {
  return useQuery({
    queryKey: ['admin-audit-logs', query],
    queryFn: async () => RootApi.getInstance().getAuditLogsAdminApi().list(query),
    // Conserva la página anterior mientras llega la nueva: sin esto, cada filtro parpadea al
    // loader de pantalla completa.
    placeholderData: (previous) => previous,
    retry: false,
    staleTime: 5000,
  });
}
