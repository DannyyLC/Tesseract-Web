'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeft, Download, FileUp, Loader2, Pencil, Settings2 } from 'lucide-react';
import { toast } from 'sonner';
import { DatasetField } from '@tesseract/types';
import { DatasetDangerZone } from '@/components/datasets/dataset-danger-zone';
import { MissingDescriptionsNotice } from '@/components/datasets/dataset-image-cell';
import { DatasetDetailsModal } from '@/components/datasets/dataset-details-modal';
import { ImportDatasetModal } from '@/components/datasets/import-dataset-modal';
import { RecordsGrid } from '@/components/datasets/records-grid';
import { RecordsToolbar } from '@/components/datasets/records-toolbar';
import { RowsSummary } from '@/components/datasets/rows-summary';
import { useRecordFilters } from '@/components/datasets/use-record-filters';
import { useRecordSelection } from '@/components/datasets/use-record-selection';
import { ConfirmModal } from '@/components/ui/confirm-modal';
import { PagePager } from '@/components/ui/page-pager';
import { usePageSize } from '@/hooks/shared/use-page-size';
import { LogoLoader } from '@/components/ui/logo-loader';
import { Modal } from '@/components/ui/modal';
import { useDebounce } from '@/hooks/use-debounce';
import {
  useAdminDataset,
  useAdminDatasetMedia,
  useAdminDatasetMutations,
  useAdminDatasetRecords,
  useAdminDatasets,
} from '@/hooks/automation/use-admin-datasets';
import { btnGhost, btnPrimary, inputClass } from '@/app/[locale]/admin/_styles';
import { useApiErrorMessage } from '@/hooks/shared/use-api-error-message';
import { ConnectedWorkflowsSection } from './connected-workflows-section';
import { SchemaBuilder } from './schema-builder';

interface DatasetDetailProps {
  organizationId: string;
  datasetId: string;
  onBack: () => void;
}

/**
 * Detalle de un catálogo, con la misma vista que el cliente ve en su dashboard: columnas, filas y
 * workflows conectados. Clon admin de `(dashboard)/datasets/[id]/page.tsx`.
 */
export function DatasetDetail({ organizationId, datasetId, onBack }: DatasetDetailProps) {
  const t = useTranslations('Datasets');
  const getApiErrorMessage = useApiErrorMessage();
  const { data: dataset, isLoading } = useAdminDataset(organizationId, datasetId);
  // El límite de filas es por organización, no por catálogo: se pide de la misma lista que ya
  // usa la pantalla de "Catálogos" en vez de exponer un endpoint nuevo solo para esto.
  const { data: list } = useAdminDatasets(organizationId);
  const usage = list?.usage;
  const atRowLimit = !!usage && usage.writesBlocked;

  const { pageSize, setPageSize } = usePageSize('admin-catalog-records');
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounce(searchInput, 400);
  const filterState = useRecordFilters(dataset?.fields);
  // Sin debounce: el panel de cada columna solo cambia los filtros al pulsar "Aplicar".
  const filters = filterState.serialized;

  useEffect(() => {
    setPage(1);
  }, [search, filters, filterState.sortBy]);

  const { data: records } = useAdminDatasetRecords(
    organizationId,
    datasetId,
    pageSize,
    (page - 1) * pageSize,
    search,
    { filters, sortBy: filterState.sortBy },
  );
  const {
    updateDataset,
    updateFields,
    deleteDataset,
    clearRecords,
    createRecord,
    updateRecord,
    deleteRecords,
  } = useAdminDatasetMutations();
  const { media, exportPackage, onImagesChanged, onImported } = useAdminDatasetMedia(
    organizationId,
    datasetId,
  );

  const selection = useRecordSelection(
    (records?.items ?? []).map((record) => record.id),
    `${page}|${pageSize}|${search}|${filters}|${filterState.sortBy}`,
  );

  const [isEditingDetails, setIsEditingDetails] = useState(false);
  const [isEditingSchema, setIsEditingSchema] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isDeletingSelected, setIsDeletingSelected] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteConfirmName, setDeleteConfirmName] = useState('');
  const [isClearing, setIsClearing] = useState(false);
  const [clearConfirmName, setClearConfirmName] = useState('');
  const [draftFields, setDraftFields] = useState<DatasetField[]>([]);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false);

  useEffect(() => {
    if (dataset) setDraftFields(dataset.fields);
  }, [dataset]);

  if (isLoading || !dataset) {
    return (
      <div className="flex justify-center py-16">
        <LogoLoader text={t('loadingDataset')} />
      </div>
    );
  }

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
    if (columnsLosingManualValues.length > 0 && !overwriteConfirmed) {
      setOverwriteConfirmed(true);
      return;
    }
    try {
      await updateFields.mutateAsync({ organizationId, id: datasetId, fields: draftFields });
      closeSchemaEditor();
    } catch (caught) {
      setSchemaError(getApiErrorMessage(caught));
    }
  };

  const closeDelete = () => {
    setIsDeleting(false);
    setDeleteConfirmName('');
  };

  const canDelete = deleteConfirmName.trim() === dataset.name.trim();

  const handleDelete = async () => {
    if (!canDelete) return;
    try {
      await deleteDataset.mutateAsync({ organizationId, id: datasetId });
      onBack();
    } catch {
      toast.error(t('deleteDatasetError'));
    }
  };

  const handleDeleteSelected = async () => {
    try {
      const { deleted } = await deleteRecords.mutateAsync({
        organizationId,
        id: datasetId,
        recordIds: selection.selectedVisibleIds,
      });
      selection.clear();
      setIsDeletingSelected(false);
      toast.success(t('deleteSelectedSuccess', { count: deleted }));
    } catch {
      toast.error(t('deleteSelectedError'));
    }
  };

  const closeClear = () => {
    setIsClearing(false);
    setClearConfirmName('');
  };

  const canClear = clearConfirmName.trim() === dataset.name.trim();

  const handleClear = async () => {
    if (!canClear) return;
    try {
      await clearRecords.mutateAsync({ organizationId, id: datasetId });
      closeClear();
    } catch {
      toast.error(t('clearDataError'));
    }
  };

  const totalPages = Math.max(1, Math.ceil((records?.total ?? 0) / pageSize));

  return (
    <div className="w-full space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <button
            onClick={onBack}
            className="mb-2 flex items-center gap-1 text-xs font-medium text-text-secondary hover:text-text-primary"
          >
            <ArrowLeft size={14} /> {t('backToDatasets')}
          </button>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-bold text-text-primary">{dataset.name}</h2>
            <button
              onClick={() => setIsEditingDetails(true)}
              data-tooltip={t('editDetailsTitle')}
              aria-label={t('editDetailsTitle')}
              className="rounded-full p-1.5 text-text-tertiary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary"
            >
              <Pencil size={14} />
            </button>
          </div>
          {dataset.description && (
            <p className="mt-1 max-w-2xl text-sm text-text-secondary">{dataset.description}</p>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            className={btnGhost}
            onClick={() => setIsImporting(true)}
            disabled={atRowLimit}
            data-tooltip={atRowLimit ? t('writesBlocked') : undefined}
          >
            <FileUp size={14} /> {t('import')}
          </button>
          <button
            className={btnGhost}
            disabled={exportPackage.isPending}
            data-tooltip={
              dataset.fields.some((field) => field.type === 'image')
                ? t('exportHintWithImages')
                : t('exportHint')
            }
            onClick={() =>
              exportPackage.mutate(undefined, {
                onError: () => toast.error(t('exportError')),
              })
            }
          >
            {exportPackage.isPending ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Download size={14} />
            )}{' '}
            {t('export')}
          </button>
        </div>
      </div>

      <ConnectedWorkflowsSection
        organizationId={organizationId}
        datasetId={datasetId}
        workflows={dataset.workflows}
      />

      <section className="space-y-3">
        <div className="flex items-start justify-between gap-4">
          <RowsSummary
            count={records?.total ?? 0}
            filtered={!!search || !!filters}
            usage={usage}
            blockedLabel={t('rowsBlockedBadge')}
            headingClassName="text-sm font-semibold text-text-primary"
          />
          <div className="flex shrink-0 items-center gap-3">
            <button className={btnGhost} onClick={() => setIsEditingSchema(true)}>
              <Settings2 size={14} /> {t('editColumns')}
            </button>
            <PagePager
              page={page}
              totalPages={totalPages}
              onPageChange={setPage}
              pageSize={pageSize}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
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
          canDelete
        />

        <MissingDescriptionsNotice count={dataset.imagesWithoutDescription} />

        <RecordsGrid
          fields={dataset.fields}
          records={records?.items ?? []}
          filterState={filterState}
          filtered={!!search || !!filters}
          createDisabledReason={atRowLimit ? t('writesBlocked') : undefined}
          selection={selection}
          onCreate={(data) => createRecord.mutateAsync({ organizationId, id: datasetId, data })}
          onUpdate={async (recordId, data) => {
            await updateRecord.mutateAsync({ organizationId, id: datasetId, recordId, data });
          }}
          media={media}
          onImagesChanged={onImagesChanged}
        />
      </section>

      <DatasetDangerZone
        onClear={() => setIsClearing(true)}
        onDelete={() => setIsDeleting(true)}
      />

      <DatasetDetailsModal
        isOpen={isEditingDetails}
        onClose={() => setIsEditingDetails(false)}
        name={dataset.name}
        description={dataset.description ?? null}
        isSaving={updateDataset.isPending}
        getErrorMessage={getApiErrorMessage}
        onSave={async (data) => {
          await updateDataset.mutateAsync({ organizationId, id: datasetId, data });
        }}
      />

      <Modal
        isOpen={isEditingSchema}
        onClose={closeSchemaEditor}
        title={t('editColumns')}
        size="lg"
      >
        <div className="space-y-4">
          <p className="text-sm text-text-secondary">{t('schemaEditIntro')}</p>

          <SchemaBuilder
            fields={draftFields}
            onChange={setDraftFields}
            savedFields={dataset.fields}
          />

          {overwriteConfirmed && columnsLosingManualValues.length > 0 && (
            <div className="rounded-xl bg-[var(--badge-warning-bg-solid)] px-4 py-3 text-sm text-[var(--badge-warning-text-solid)]">
              {t('schemaOverwriteWarning', {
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
            <button className={btnGhost} onClick={closeSchemaEditor}>
              {t('cancel')}
            </button>
            <button className={btnPrimary} onClick={saveSchema} disabled={updateFields.isPending}>
              {overwriteConfirmed && columnsLosingManualValues.length > 0
                ? t('confirmAndOverwrite')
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

      <Modal isOpen={isDeleting} onClose={closeDelete} title={t('deleteDatasetTitle')}>
        <div className="space-y-4">
          <p className="text-sm text-text-secondary">
            {t('deleteDatasetBody', { name: dataset.name, count: records?.total ?? 0 })}
          </p>
          <input
            value={deleteConfirmName}
            onChange={(e) => setDeleteConfirmName(e.target.value)}
            autoComplete="off"
            className={inputClass}
            placeholder={dataset.name}
          />
          <div className="flex justify-end gap-2">
            <button className={btnGhost} onClick={closeDelete}>
              {t('cancel')}
            </button>
            <button
              onClick={handleDelete}
              disabled={!canDelete || deleteDataset.isPending}
              className="flex items-center gap-2 rounded-xl bg-danger-600 px-4 py-2 text-sm font-medium text-brand-white transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {deleteDataset.isPending && <Loader2 size={16} className="animate-spin" />}
              {deleteDataset.isPending ? t('deletingDataset') : t('delete')}
            </button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={isClearing} onClose={closeClear} title={t('clearDataTitle')}>
        <div className="space-y-4">
          <p className="text-sm text-text-secondary">
            {t('clearDataBody', { name: dataset.name, count: records?.total ?? 0 })}
          </p>
          <input
            value={clearConfirmName}
            onChange={(e) => setClearConfirmName(e.target.value)}
            autoComplete="off"
            className={inputClass}
            placeholder={dataset.name}
          />
          <div className="flex justify-end gap-2">
            <button className={btnGhost} onClick={closeClear}>
              {t('cancel')}
            </button>
            <button
              onClick={handleClear}
              disabled={!canClear || clearRecords.isPending}
              className="flex items-center gap-2 rounded-xl bg-danger-600 px-4 py-2 text-sm font-medium text-brand-white transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {clearRecords.isPending && <Loader2 size={16} className="animate-spin" />}
              {clearRecords.isPending ? t('clearingData') : t('clearData')}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
