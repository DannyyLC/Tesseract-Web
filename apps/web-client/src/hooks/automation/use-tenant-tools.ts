import { useLocale } from 'next-intl';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import RootApi from '@/lib/api/endpoints/root-api';
import {
  CreateTenantToolDto,
  DEFAULT_PAGE_SIZE,
  DashboardTenantToolDto,
  UpdateTenantToolDto,
} from '@tesseract/types';

// ─── Dashboard (scroll infinito) ─────────────────────────────────────────────
interface DashboardParams {
  pageSize?: number;
}

export function useInfiniteTenantToolsDashboard(params: DashboardParams = {}) {
  const { pageSize = DEFAULT_PAGE_SIZE } = params;
  // El gateway devuelve el nombre del catálogo según X-Locale: el idioma va en la clave.
  const locale = useLocale();

  return useInfiniteQuery({
    queryKey: ['tenant-tools', 'dashboard', 'infinite', { pageSize }, locale],
    queryFn: async ({ pageParam }) => {
      const api = RootApi.getInstance().getTenantToolsApi();
      return await api.getDashboardData({
        cursor: (pageParam as string | undefined) ?? null,
        action: pageParam ? 'next' : null,
        pageSize,
      });
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) =>
      lastPage.nextPageAvailable ? (lastPage.nextCursor ?? undefined) : undefined,
    retry: false,
    staleTime: 1000 * 60 * 5, // 5 minutos
  });
}

// ─── Detalle de un tenant tool ────────────────────────────────────────────────
export function useTenantTool(id: string) {
  const locale = useLocale();
  return useQuery({
    queryKey: ['tenant-tools', 'detail', id, locale],
    queryFn: async () => {
      const api = RootApi.getInstance().getTenantToolsApi();
      return await api.getById(id);
    },
    enabled: !!id,
    staleTime: 1000 * 60 * 5,
  });
}

// ─── Estado de "WhatsApp Outbound" (tarjeta del catálogo) ────────────────────
export function useWhatsappOutboundStatus() {
  return useQuery({
    queryKey: ['tenant-tools', 'whatsapp-outbound-status'],
    queryFn: async () => {
      const api = RootApi.getInstance().getTenantToolsApi();
      return await api.getWhatsappOutboundStatus();
    },
    staleTime: 1000 * 60,
  });
}

// ─── Mutaciones ───────────────────────────────────────────────────────────────
export function useTenantToolMutations() {
  const queryClient = useQueryClient();

  const invalidateDashboard = () =>
    queryClient.invalidateQueries({ queryKey: ['tenant-tools', 'dashboard'] });

  const createTenantTool = useMutation({
    mutationFn: async (data: CreateTenantToolDto) => {
      const api = RootApi.getInstance().getTenantToolsApi();
      return await api.create(data);
    },
    onSuccess: () => {
      invalidateDashboard();
    },
  });

  const updateTenantTool = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: UpdateTenantToolDto }) => {
      const api = RootApi.getInstance().getTenantToolsApi();
      return await api.update(id, data);
    },
    onSuccess: (_result, variables) => {
      queryClient.invalidateQueries({ queryKey: ['tenant-tools', 'detail', variables.id] });
      invalidateDashboard();
    },
  });

  const setCalendar = useMutation({
    mutationFn: async ({ id, calendarId }: { id: string; calendarId: string | null }) => {
      const api = RootApi.getInstance().getTenantToolsApi();
      return await api.setCalendar(id, { calendarId });
    },
    onSuccess: (_result, variables) => {
      queryClient.invalidateQueries({ queryKey: ['tenant-tools', 'detail', variables.id] });
      invalidateDashboard();
    },
  });

  const addWorkflows = useMutation({
    mutationFn: async ({ id, workflowIds }: { id: string; workflowIds: string[] }) => {
      const api = RootApi.getInstance().getTenantToolsApi();
      return await api.addWorkflows(id, workflowIds);
    },
    onSuccess: (_result, variables) => {
      queryClient.invalidateQueries({ queryKey: ['tenant-tools', 'detail', variables.id] });
    },
  });

  const removeWorkflows = useMutation({
    mutationFn: async ({ id, workflowIds }: { id: string; workflowIds: string[] }) => {
      const api = RootApi.getInstance().getTenantToolsApi();
      return await api.removeWorkflows(id, workflowIds);
    },
    onSuccess: (_result, variables) => {
      queryClient.invalidateQueries({ queryKey: ['tenant-tools', 'detail', variables.id] });
    },
  });

  const linkWhatsappOutboundWorkflows = useMutation({
    mutationFn: async (workflowIds: string[]) => {
      const api = RootApi.getInstance().getTenantToolsApi();
      return await api.linkWhatsappOutboundWorkflows(workflowIds);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tenant-tools', 'whatsapp-outbound-status'] });
      invalidateDashboard();
    },
  });

  const disconnectTool = useMutation({
    mutationFn: async (toolId: string) => {
      const api = RootApi.getInstance().getTenantToolsApi();
      return await api.disconnect(toolId);
    },
    onSuccess: () => {
      invalidateDashboard();
    },
  });

  const deleteTool = useMutation({
    mutationFn: async (toolId: string) => {
      const api = RootApi.getInstance().getTenantToolsApi();
      return await api.deleteTool(toolId);
    },
    onSuccess: () => {
      invalidateDashboard();
    },
  });

  return {
    createTenantTool,
    updateTenantTool,
    setCalendar,
    addWorkflows,
    removeWorkflows,
    linkWhatsappOutboundWorkflows,
    disconnectTool,
    deleteTool,
  };
}

/**
 * Helper para aplanar las páginas en un array plano de tenant tools.
 */
export function flattenTenantTools(
  data: ReturnType<typeof useInfiniteTenantToolsDashboard>['data'],
): DashboardTenantToolDto[] {
  return data?.pages.flatMap((page) => page.items) ?? [];
}
