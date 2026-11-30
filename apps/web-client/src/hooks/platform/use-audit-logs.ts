import { useQuery } from '@tanstack/react-query';
import RootApi from '@/lib/api/endpoints/root-api';
import type { AuditLogsQuery } from '@/lib/api/endpoints/platform/audit/audit-logs-api';

/** Bitácora de la organización de la sesión (OWNER/ADMIN). */
export function useAuditLogs(query: AuditLogsQuery = {}) {
  return useQuery({
    queryKey: ['audit-logs', query],
    queryFn: async () => RootApi.getInstance().getAuditLogsApi().list(query),
    placeholderData: (previous) => previous,
    retry: false,
    staleTime: 5000,
  });
}
