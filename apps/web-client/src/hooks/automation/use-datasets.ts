import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import RootApi from '@/lib/api/endpoints/root-api';
import { DEFAULT_PAGE_SIZE, DatasetField, DatasetSearchRequest } from '@tesseract/types';
import { DatasetMediaApi } from '@/lib/api/endpoints/automation/datasets/dataset-media-api';
import { downloadFromUrl } from '@/lib/download-file';

const api = () => RootApi.getInstance().getDatasetsApi();

// ─── Listado y detalle ────────────────────────────────────────────────────────

export function useDatasets() {
  return useQuery({
    queryKey: ['datasets', 'list'],
    queryFn: async () => api().list(),
    staleTime: 1000 * 60,
  });
}

export function useDataset(id: string) {
  return useQuery({
    queryKey: ['datasets', 'detail', id],
    queryFn: async () => api().getById(id),
    enabled: !!id,
    staleTime: 1000 * 60,
  });
}

export function useDatasetRecords(
  id: string,
  limit = DEFAULT_PAGE_SIZE,
  offset = 0,
  query = '',
  { filters, sortBy }: { filters?: string; sortBy?: string } = {},
) {
  return useQuery({
    queryKey: ['datasets', 'records', id, limit, offset, query, filters, sortBy],
    queryFn: async () =>
      api().listRecords(id, { limit, offset, query: query || undefined, filters, sortBy }),
    enabled: !!id,
    // Las filas cambian cada vez que el cliente edita una celda: no vale la pena cachearlas.
    staleTime: 0,
  });
}

// ─── Mutaciones ───────────────────────────────────────────────────────────────

export function useDatasetMutations() {
  const queryClient = useQueryClient();

  const invalidateList = () => queryClient.invalidateQueries({ queryKey: ['datasets', 'list'] });

  const invalidateDetail = (id?: string) => {
    if (id) {
      queryClient.invalidateQueries({ queryKey: ['datasets', 'detail', id] });
    }
  };

  const invalidateRecords = (id?: string) => {
    if (id) {
      queryClient.invalidateQueries({ queryKey: ['datasets', 'records', id] });
      // El detalle cuenta las filas y las imágenes sin descripción.
      invalidateDetail(id);
    }
  };

  const createDataset = useMutation({
    mutationFn: async (data: { name: string; description?: string; fields: DatasetField[] }) =>
      api().create(data),
    onSuccess: invalidateList,
  });

  const updateDataset = useMutation({
    mutationFn: async ({
      id,
      data,
    }: {
      id: string;
      data: { name?: string; description?: string | null };
    }) => api().update(id, data),
    onSuccess: (_result, variables) => {
      invalidateDetail(variables.id);
      invalidateList();
    },
  });

  const updateFields = useMutation({
    mutationFn: async ({ id, fields }: { id: string; fields: DatasetField[] }) =>
      api().updateFields(id, fields),
    onSuccess: (_result, variables) => {
      invalidateDetail(variables.id);
      // Un cambio de columnas cambia la forma de todas las filas mostradas.
      invalidateRecords(variables.id);
      invalidateList();
    },
  });

  const clearRecords = useMutation({
    mutationFn: async (id: string) => api().clearRecords(id),
    onSuccess: (_result, id) => {
      invalidateRecords(id);
      invalidateList();
    },
  });

  const createRecord = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      api().createRecord(id, data),
    onSuccess: (_result, variables) => {
      invalidateRecords(variables.id);
      invalidateList();
    },
  });

  const updateRecord = useMutation({
    mutationFn: async ({
      id,
      recordId,
      data,
    }: {
      id: string;
      recordId: string;
      data: Record<string, unknown>;
    }) => api().updateRecord(id, recordId, data),
    onSuccess: (_result, variables) => invalidateRecords(variables.id),
  });

  const deleteRecord = useMutation({
    mutationFn: async ({ id, recordId }: { id: string; recordId: string }) =>
      api().deleteRecord(id, recordId),
    onSuccess: (_result, variables) => {
      invalidateRecords(variables.id);
      invalidateList();
    },
  });

  const deleteRecords = useMutation({
    mutationFn: async ({ id, recordIds }: { id: string; recordIds: string[] }) =>
      api().deleteRecords(id, recordIds),
    onSuccess: (_result, variables) => {
      invalidateRecords(variables.id);
      // El consumo de filas sale del listado, no del detalle: sin esto el banner de uso se queda
      // marcando las filas que se acaban de borrar.
      invalidateList();
    },
  });

  const linkWorkflow = useMutation({
    mutationFn: async ({ id, workflowId }: { id: string; workflowId: string }) =>
      api().linkWorkflow(id, workflowId),
    onSuccess: (_result, variables) => {
      invalidateDetail(variables.id);
      invalidateList();
    },
  });

  const unlinkWorkflow = useMutation({
    mutationFn: async ({ id, workflowId }: { id: string; workflowId: string }) =>
      api().unlinkWorkflow(id, workflowId),
    onSuccess: (_result, variables) => {
      invalidateDetail(variables.id);
      invalidateList();
    },
  });

  // No enlaza nada: solo le avisa a soporte. Sin invalidación porque no cambia ningún dato.
  const requestWorkflowConnection = useMutation({
    mutationFn: async ({ id, workflowIds }: { id: string; workflowIds: string[] }) =>
      api().requestWorkflowConnection(id, workflowIds),
  });

  const search = useMutation({
    mutationFn: async ({ id, request }: { id: string; request: DatasetSearchRequest }) =>
      api().search(id, request),
  });

  return {
    createDataset,
    updateDataset,
    updateFields,
    clearRecords,
    createRecord,
    updateRecord,
    deleteRecord,
    deleteRecords,
    linkWorkflow,
    unlinkWorkflow,
    requestWorkflowConnection,
    search,
  };
}

// ─── Imágenes, importación y exportación ──────────────────────────────────────

/**
 * Lo que tiene archivos: imágenes de las celdas, importación en pasos y exportación. Ver
 * `DatasetMediaApi`.
 */
export function useDatasetMedia(id: string) {
  const queryClient = useQueryClient();
  const media = useMemo(() => new DatasetMediaApi(`/datasets/${id}`), [id]);

  // El detalle cuenta las filas y las imágenes sin descripción.
  const invalidateRecords = () => {
    void queryClient.invalidateQueries({ queryKey: ['datasets', 'records', id] });
    void queryClient.invalidateQueries({ queryKey: ['datasets', 'detail', id] });
  };

  /**
   * Antes de navegar a la descarga se hace una petición normal: si la sesión venció, el cliente
   * HTTP la renueva ahí. La navegación no pasa por él, y sin esto el navegador mostraría un 401
   * en lugar de bajar el archivo.
   */
  const exportPackage = useMutation({
    mutationFn: async () => {
      await api().getById(id);
      downloadFromUrl(media.exportUrl());
    },
  });

  return {
    media,
    exportPackage,
    onImagesChanged: invalidateRecords,
    onImported: () => {
      invalidateRecords();
      void queryClient.invalidateQueries({ queryKey: ['datasets', 'list'] });
    },
  };
}
