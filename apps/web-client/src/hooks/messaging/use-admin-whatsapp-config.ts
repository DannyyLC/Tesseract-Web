import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import RootApi from '@/lib/api/endpoints/root-api';
import type { WhatsAppTemplateDraft } from '@tesseract/types';
import type {
  CreateTemplateAdminInput,
  CreateWhatsappConfigAdminInput,
  UpdateTemplateAdminInput,
  UpdateWhatsappConfigAdminInput,
} from '@/lib/api/endpoints/messaging/whatsapp-config/whatsapp-config-admin-api';

const KEY = 'admin-whatsapp-config';
const api = () => RootApi.getInstance().getWhatsappConfigAdminApi();

export function useAdminWhatsappNumbers(organizationId: string) {
  return useQuery({
    queryKey: [KEY, 'list', organizationId],
    queryFn: async () => api().list(organizationId),
    enabled: !!organizationId,
    retry: false,
  });
}

export function useAdminWhatsappMutations(organizationId: string) {
  const queryClient = useQueryClient();
  const invalidateList = () =>
    queryClient.invalidateQueries({ queryKey: [KEY, 'list', organizationId] });

  const createConfig = useMutation({
    mutationFn: async (data: CreateWhatsappConfigAdminInput) => api().create(organizationId, data),
    onSuccess: invalidateList,
  });

  const updateConfig = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: UpdateWhatsappConfigAdminInput }) =>
      api().update(organizationId, id, data),
    onSuccess: invalidateList,
  });

  const deleteConfig = useMutation({
    mutationFn: async (id: string) => api().remove(organizationId, id),
    onSuccess: invalidateList,
  });

  const setActive = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) =>
      api().setActive(organizationId, id, isActive),
    onSuccess: invalidateList,
  });

  const approve = useMutation({
    mutationFn: async (id: string) => api().approve(organizationId, id),
    onSuccess: invalidateList,
  });

  return { createConfig, updateConfig, deleteConfig, setActive, approve };
}

export function useAdminWhatsappTemplates(organizationId: string, configId: string | null) {
  return useQuery({
    queryKey: [KEY, 'templates', configId],
    queryFn:
      organizationId && configId
        ? async () => api().listTemplates(organizationId, configId)
        : skipToken,
    retry: false,
  });
}

export function useAdminWhatsappTemplateMutations(organizationId: string, configId: string) {
  const queryClient = useQueryClient();
  // Los conteos por estado de la lista de números cambian con cualquier alta o revisión.
  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: [KEY, 'templates', configId] }),
      queryClient.invalidateQueries({ queryKey: [KEY, 'list'] }),
    ]);

  const createTemplate = useMutation({
    mutationFn: async (data: CreateTemplateAdminInput) =>
      api().createTemplate(organizationId, configId, data),
    onSuccess: invalidate,
  });

  const updateTemplate = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: UpdateTemplateAdminInput }) =>
      api().updateTemplate(organizationId, id, data),
    onSuccess: invalidate,
  });

  const deleteTemplate = useMutation({
    mutationFn: async (id: string) => api().deleteTemplate(organizationId, id),
    onSuccess: invalidate,
  });

  const importTemplates = useMutation({
    mutationFn: async () => api().importTemplates(organizationId, configId),
    onSuccess: invalidate,
  });

  const createRemoteTemplate = useMutation({
    mutationFn: async (draft: WhatsAppTemplateDraft) =>
      api().createRemoteTemplate(organizationId, configId, draft),
    onSuccess: invalidate,
  });

  const editRemoteTemplate = useMutation({
    mutationFn: async ({ id, draft }: { id: string; draft: WhatsAppTemplateDraft }) =>
      api().editRemoteTemplate(organizationId, id, draft),
    onSuccess: invalidate,
  });

  const refreshStatuses = useMutation({
    mutationFn: async () => api().refreshTemplateStatuses(organizationId, configId),
    onSuccess: invalidate,
  });

  /** Solo sube: devuelve el id, que va en el borrador o en `setHeaderImage`. */
  const uploadHeaderImage = useMutation({
    mutationFn: async (file: Blob) => api().uploadTemplateHeaderImage(organizationId, configId, file),
  });

  const setHeaderImage = useMutation({
    mutationFn: async ({ id, imageId }: { id: string; imageId: string }) =>
      api().setTemplateHeaderImage(organizationId, id, imageId),
    onSuccess: invalidate,
  });

  return {
    createTemplate,
    updateTemplate,
    deleteTemplate,
    importTemplates,
    createRemoteTemplate,
    editRemoteTemplate,
    refreshStatuses,
    uploadHeaderImage,
    setHeaderImage,
  };
}
