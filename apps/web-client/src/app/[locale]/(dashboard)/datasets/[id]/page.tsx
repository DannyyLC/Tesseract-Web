'use client';

import { use, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Download, FileUp, Loader2, Pencil, Settings2 } from 'lucide-react';
import { toast } from 'sonner';
import { DatasetField } from '@tesseract/types';
import PermissionGuard from '@/components/auth/permission-guard';
import { DatasetDangerZone } from '@/components/datasets/dataset-danger-zone';
import { MissingDescriptionsNotice } from '@/components/datasets/dataset-image-cell';
import { DatasetDetailsModal } from '@/components/datasets/dataset-details-modal';
import { ImportDatasetModal } from '@/components/datasets/import-dataset-modal';
import { RecordsGrid } from '@/components/datasets/records-grid';
import { RecordsToolbar } from '@/components/datasets/records-toolbar';
import { RowsSummary } from '@/components/datasets/rows-summary';
import { useRecordFilters } from '@/components/datasets/use-record-filters';
import { PagePager } from '@/components/ui/page-pager';
import { usePageSize } from '@/hooks/shared/use-page-size';
import { useRecordSelection } from '@/components/datasets/use-record-selection';
import { ConfirmModal } from '@/components/ui/confirm-modal';
import { Modal } from '@/components/ui/modal';
import { useAuth } from '@/hooks/identity/use-auth';
import { useDebounce } from '@/hooks/use-debounce';
import {
  useDataset,
  useDatasetMedia,
  useDatasetMutations,
  useDatasetRecords,
  useDatasets,
} from '@/hooks/automation/use-datasets';
import { ConnectedWorkflowsSection } from '../_components/connected-workflows-section';
import { SchemaBuilder } from '../_components/schema-builder';

export default function DatasetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const t = useTranslations('Datasets');

  const { data: user } = useAuth();
  const canEdit = user?.role === 'OWNER' || user?.role === 'ADMIN';

  const { data: dataset, isLoading } = useDataset(id);
  // El límite de filas es por organización, no por catálogo: se pide de la misma lista que ya
  // lo trae para la pantalla de "Catálogos" en vez de exponer un endpoint nuevo solo para esto.
  const { data: list } = useDatasets();
  const usage = list?.usage;
  const atRowLimit = !!usage && usage.writesBlocked;

  const { pageSize, setPageSize } = usePageSize('datasets-records');
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounce(searchInput, 400);
  const filterState = useRecordFilters(dataset?.fields);
  // Sin debounce: el panel de cada columna solo cambia los filtros al pulsar "Aplicar".
  const filters = filterState.serialized;

  useEffect(() => {
    setPage(1);
  }, [search, filters, filterState.sortBy]);

  const { data: records } = useDatasetRecords(id, pageSize, (page - 1) * pageSize, search, {
    filters,
    sortBy: filterState.sortBy,
  });
  const {
    updateDataset,
    updateFields,
    clearRecords,
    createRecord,
    updateRecord,
    deleteRecords,
  } = useDatasetMutations();
  const { media, exportPackage, onImagesChanged, onImported } = useDatasetMedia(id);

  // La selección abarca solo la página visible, así que se vacía al paginar o al buscar.
  const selection = useRecordSelection(
    (records?.items ?? []).map((record) => record.id),
    `${page}|${pageSize}|${search}|${filters}|${filterState.sortBy}`,
  );

  const [isEditingDetails, setIsEditingDetails] = useState(false);
  const [isEditingSchema, setIsEditingSchema] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isDeletingSelected, setIsDeletingSelected] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [clearConfirmName, setClearConfirmName] = useState('');
  const [draftFields, setDraftFields] = useState<DatasetField[]>([]);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false);

  useEffect(() => {
    if (dataset) setDraftFields(dataset.fields);
  }, [dataset]);

  if (isLoading || !dataset) {
    return <p className="text-sm text-text-tertiary">{t('loading')}</p>;
  }

  /**
   * Columnas que hoy se capturan a mano y a las que esta edición les pone fórmula.
   *
   * Guardar reemplaza lo capturado por el resultado del cálculo en todas las filas, y eso no se
   * deshace. Editar una fórmula que ya existía no entra aquí: ahí lo que se sobrescribe son valores
   * que la fórmula anterior había generado, que es justo lo que el cliente está pidiendo.
   */
  const columnsLosingManualValues = dataset.recordCount
    ? draftFields
        .filter((draft) => draft.formula)
        .filter((draft) =>
          dataset.fields.some((saved) => saved.key === draft.key && !saved.formula),
        )
        .map((draft) => draft.label || draft.key)
    : [];

  const closeSchemaEditor = () => {
    setIsEditingSchema(false);
    setOverwriteConfirmed(false);
    setSchemaError(null);
  };

  const saveSchema = async () => {
    setSchemaError(null);

    // El primer clic solo avisa; el segundo guarda. Es la única barrera contra perder captura
    // manual, y no hace falta más: el resto de las ediciones de fórmula reemplazan valores que
    // generó una fórmula anterior, no trabajo de alguien.
    if (columnsLosingManualValues.length > 0 && !overwriteConfirmed) {
      setOverwriteConfirmed(true);
      return;
    }

    try {
      await updateFields.mutateAsync({ id, fields: draftFields });
      closeSchemaEditor();
    } catch (caught) {
      setSchemaError(caught instanceof Error ? caught.message : t('saveError'));
    }
  };

  const closeClear = () => {
    setIsClearing(false);
    setClearConfirmName('');
  };

  // Se comparan sin espacios en el borde —copiar y pegar el nombre suele arrastrarlos— pero
  // respetando mayusculas y acentos: es una confirmacion, no una busqueda.
  const canClear = clearConfirmName.trim() === dataset.name.trim();

  const handleClear = async () => {
    if (!canClear) return;

    try {
      await clearRecords.mutateAsync(id);
      closeClear();
    } catch {
      toast.error(t('clearDataError'));
    }
  };

  const handleDeleteSelected = async () => {
    try {
      // El conteo que se reporta es el del servidor, no el de la selección: si otra pestaña ya
      // borró una de esas filas, el número honesto es el que volvió.
      const { deleted } = await deleteRecords.mutateAsync({
        id,
        recordIds: selection.selectedVisibleIds,
      });
      selection.clear();
      setIsDeletingSelected(false);
      toast.success(t('deleteSelectedSuccess', { count: deleted }));
    } catch {
      toast.error(t('deleteSelectedError'));
    }
  };

  const totalPages = Math.max(1, Math.ceil((records?.total ?? 0) / pageSize));

  return (
    <PermissionGuard permissions="datasets:read" redirect fallbackRoute="/dashboard">
      <div className="space-y-8">
        {/* Arriba: qué es el catálogo y cómo entra o sale su contenido. Las columnas van con la
            tabla y lo irreversible (vaciar), en la zona de peligro al final. */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold text-text-primary">{dataset.name}</h1>
              {canEdit && (
                <button
                  onClick={() => setIsEditingDetails(true)}
                  data-tooltip={t('editDetailsTitle')}
                  aria-label={t('editDetailsTitle')}
                  className="rounded-full p-1.5 text-text-tertiary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary"
                >
                  <Pencil size={16} />
                </button>
              )}
            </div>
            {dataset.description && (
              <p className="mt-1 max-w-2xl text-sm text-text-secondary">{dataset.description}</p>
            )}
          </div>

          {canEdit && (
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => setIsImporting(true)}
                disabled={atRowLimit}
                data-tooltip={atRowLimit ? t('writesBlocked') : undefined}
                className="flex items-center gap-2 rounded-xl border border-border px-4 py-2 text-sm font-medium text-text-secondary hover:bg-[var(--surface-tint)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FileUp size={16} />
                {t('import')}
              </button>
              {/* Solo OWNER y ADMIN (este bloque ya lo exige): ver las filas no es lo mismo que
                  llevarse el catálogo entero. El gateway lo registra en la bitácora. */}
              <button
                onClick={() =>
                  exportPackage.mutate(undefined, {
                    onError: () => toast.error(t('exportError')),
                  })
                }
                disabled={exportPackage.isPending}
                data-tooltip={
                  dataset.fields.some((field) => field.type === 'image')
                    ? t('exportHintWithImages')
                    : t('exportHint')
                }
                className="flex items-center gap-2 rounded-xl border border-border px-4 py-2 text-sm font-medium text-text-secondary hover:bg-[var(--surface-tint)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {exportPackage.isPending ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <Download size={16} />
                )}
                {t('export')}
              </button>
            </div>
          )}
        </div>

        <ConnectedWorkflowsSection datasetId={id} workflows={dataset.workflows} canEdit={canEdit} />

        {/* ─── Filas ───────────────────────────────────────────────────────── */}
        <section className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <RowsSummary
              count={records?.total ?? 0}
              filtered={!!search || !!filters}
              usage={usage}
              blockedLabel={t('writesBlocked')}
            />

            <div className="flex shrink-0 items-center gap-3">
              {canEdit && (
                <button
                  onClick={() => setIsEditingSchema(true)}
                  className="flex items-center gap-2 rounded-xl border border-border px-3 py-1.5 text-sm font-medium text-text-secondary hover:bg-[var(--surface-tint)]"
                >
                  <Settings2 size={14} />
                  {t('editColumns')}
                </button>
              )}
              <PagePager
                page={page}
                totalPages={totalPages}
                onPageChange={setPage}
                pageSize={pageSize}
                onPageSizeChange={(size) => {
                  setPageSize(size);
                  setPage(1);
                }}
                prevLabel={t('previous')}
                nextLabel={t('next')}
                emphasis="plain"
              />
            </div>
          </div>

          <RecordsToolbar
            search={searchInput}
            onSearchChange={setSearchInput}
            selectedCount={selection.selectedVisibleIds.length}
            onDeleteSelected={() => setIsDeletingSelected(true)}
            onClearSelection={selection.clear}
          fields={dataset.fields}
          filterState={filterState}
            canDelete={canEdit}
          />

          <MissingDescriptionsNotice count={dataset.imagesWithoutDescription} />

          <RecordsGrid
            fields={dataset.fields}
            records={records?.items ?? []}
          filterState={filterState}
          filtered={!!search || !!filters}
            readOnly={!canEdit}
            createDisabledReason={atRowLimit ? t('writesBlocked') : undefined}
            selection={canEdit ? selection : undefined}
            onCreate={(data) => createRecord.mutateAsync({ id, data })}
            onUpdate={async (recordId, data) => {
              await updateRecord.mutateAsync({ id, recordId, data });
            }}
            media={media}
            onImagesChanged={onImagesChanged}
          />
        </section>

        {canEdit && <DatasetDangerZone onClear={() => setIsClearing(true)} />}
      </div>

      <DatasetDetailsModal
        isOpen={isEditingDetails}
        onClose={() => setIsEditingDetails(false)}
        name={dataset.name}
        description={dataset.description ?? null}
        isSaving={updateDataset.isPending}
        onSave={async (data) => {
          await updateDataset.mutateAsync({ id, data });
        }}
      />

      {/* ─── Editor de columnas ─────────────────────────────────────────────── */}
      <Modal
        isOpen={isEditingSchema}
        onClose={closeSchemaEditor}
        title={t('editColumns')}
        size="lg"
      >
        <div className="space-y-4">
          <p className="text-sm text-text-secondary">{t('editColumnsHint')}</p>

          <SchemaBuilder
            fields={draftFields}
            onChange={setDraftFields}
            savedFields={dataset.fields}
          />

          {overwriteConfirmed && columnsLosingManualValues.length > 0 && (
            <div className="rounded-xl bg-[var(--badge-warning-bg-solid)] px-4 py-3 text-sm text-[var(--badge-warning-text-solid)]">
              {t('formulaOverwriteWarning', {
                columns: columnsLosingManualValues.join(', '),
                count: dataset.recordCount,
              })}
            </div>
          )}

          {schemaError && (
            <div className="rounded-xl border border-[var(--danger-banner-border)] bg-[var(--danger-banner-bg)] px-4 py-3 text-sm text-[var(--danger-text-adaptive)]">
              {schemaError}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              onClick={closeSchemaEditor}
              className="rounded-xl px-4 py-2 text-sm font-medium text-text-secondary hover:bg-[var(--surface-tint)]"
            >
              {t('cancel')}
            </button>
            <button
              onClick={saveSchema}
              disabled={updateFields.isPending}
              className="rounded-xl bg-accent px-4 py-2 text-sm font-medium text-text-inverse disabled:opacity-50"
            >
              {overwriteConfirmed && columnsLosingManualValues.length > 0
                ? t('formulaOverwriteConfirm')
                : t('save')}
            </button>
          </div>
        </div>
      </Modal>

      <ImportDatasetModal
        isOpen={isImporting}
        onClose={() => setIsImporting(false)}
        fields={dataset.fields}
        media={media}
        onImported={onImported}
      />

      <ConfirmModal
        isOpen={isDeletingSelected}
        onClose={() => setIsDeletingSelected(false)}
        onConfirm={handleDeleteSelected}
        title={t('deleteSelectedTitle')}
        message={t('deleteSelectedBody', {
          count: selection.selectedVisibleIds.length,
          name: dataset.name,
        })}
        confirmLabel={t('deleteSelected')}
        cancelLabel={t('cancel')}
        variant="danger"
      />

      <Modal isOpen={isClearing} onClose={closeClear} title={t('clearDataTitle')}>
        <div className="space-y-4">
          <p className="text-sm text-text-secondary">
            {t('clearDataBody', { name: dataset.name, count: records?.total ?? 0 })}
          </p>

          {/* Escribir el nombre es la unica barrera real: las filas se borran sin poder
              deshacerse, y quien llega aqui por inercia no lo teclea. */}
          <div>
            <label className="mb-1 block text-sm font-medium text-text-secondary">
              {t('clearDataConfirmLabel', { name: dataset.name })}
            </label>
            <input
              value={clearConfirmName}
              onChange={(event) => setClearConfirmName(event.target.value)}
              autoComplete="off"
              className="w-full rounded-xl border border-border bg-surface focus:bg-surface-secondary px-3 py-2 text-sm text-text-primary outline-none transition-colors"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              onClick={closeClear}
              className="rounded-xl px-4 py-2 text-sm font-medium text-text-secondary hover:bg-[var(--surface-tint)]"
            >
              {t('cancel')}
            </button>
            <button
              onClick={handleClear}
              disabled={!canClear || clearRecords.isPending}
              className="flex items-center gap-2 rounded-xl bg-danger-600 px-4 py-2 text-sm font-medium text-brand-white disabled:opacity-50"
            >
              {clearRecords.isPending && <Loader2 size={16} className="animate-spin" />}
              {clearRecords.isPending ? t('clearingData') : t('clearData')}
            </button>
          </div>
        </div>
      </Modal>
    </PermissionGuard>
  );
}
