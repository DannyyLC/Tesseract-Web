'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  AlertTriangle,
  Check,
  FileText,
  FileUp,
  FolderOpen,
  Image as ImageIcon,
  X,
} from 'lucide-react';
import {
  CsvHeaderMatch,
  DATASET_EXPORT_IMAGES_DIR,
  DatasetField,
  DatasetImportImageIssue,
  DatasetImportPrepareResponse,
  DatasetImportResultDto,
  datasetImageDescriptionHeader,
  matchCsvHeader,
  normalizeDatasetImageName,
  parseCsvFirstRow,
} from '@tesseract/types';
import { Modal } from '@/components/ui/modal';
import { getApiErrorMessage, toApiError } from '@/lib/api/api-error';
import type { DatasetMediaApi } from '@/lib/api/endpoints/automation/datasets/dataset-media-api';
import { checkCsvContent, CsvFileProblem } from './csv-file-check';
import {
  filesFromDrop,
  ImportPackage,
  ImportPackageError,
  ImportPackageProblem,
  openImportPackage,
  packageFileInfo,
} from './import-package';

/**
 * Importación de filas: un CSV solo, o el ZIP (o su carpeta descomprimida) que genera la
 * exportación, con las imágenes en `imagenes/`.
 *
 * Va en pasos para que el cliente sepa qué va a pasar antes de esperar nada:
 *
 * 1. **Revisión.** El navegador lee el CSV y la lista de imágenes (nombres y tamaños, sin abrirlas)
 *    y el Gateway dice cuántas filas entran, cuáles tienen errores, si caben en el plan y qué
 *    imágenes faltan. Nada se guarda todavía.
 * 2. **Subida.** Solo las imágenes que alguna fila nombra, de una en una por petición y tres a la
 *    vez, con su progreso. Cada una se valida y se vuelve a generar en el Gateway.
 * 3. **Confirmación.** Se guardan todas las filas juntas; una imagen que no llegó deja su celda
 *    vacía y se reporta, sin detener la fila.
 *
 * El navegador nunca decide qué se guarda: el Gateway vuelve a validar el archivo entero al
 * confirmar. Aquí solo se adelanta lo que se puede saber para avisar antes.
 */

interface ImportDatasetModalProps {
  isOpen: boolean;
  onClose: () => void;
  fields: DatasetField[];
  media: DatasetMediaApi;
  /** Para refrescar las filas y el consumo del plan tras guardar. */
  onImported: () => void;
}

/** Imágenes que se suben a la vez: suficiente para no esperar, poco para no saturar al Gateway. */
const UPLOAD_CONCURRENCY = 3;
/** Reintentos ante un 429 o un corte de red antes de dar la imagen por perdida. */
const UPLOAD_ATTEMPTS = 4;

type Stage =
  | { kind: 'pick' }
  | { kind: 'reading' }
  | { kind: 'checking' }
  | { kind: 'review'; prepared: DatasetImportPrepareResponse }
  | { kind: 'uploading'; total: number; done: number; failed: number }
  | { kind: 'saving' }
  | { kind: 'done'; result: DatasetImportResultDto };

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });

export function ImportDatasetModal({
  isOpen,
  onClose,
  fields,
  media,
  onImported,
}: ImportDatasetModalProps) {
  const t = useTranslations('Datasets');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const packageRef = useRef<ImportPackage | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [stage, setStage] = useState<Stage>({ kind: 'pick' });
  const [sourceName, setSourceName] = useState('');
  const [imageCount, setImageCount] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [headerMatch, setHeaderMatch] = useState<CsvHeaderMatch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadErrors, setUploadErrors] = useState<Map<string, string>>(new Map());
  const [draggingOver, setDraggingOver] = useState(false);

  const imageFields = fields.filter((field) => field.type === 'image' && !field.deletedAt);
  const expectedHeaders = fields.filter((field) => !field.formula);

  // El ZIP queda abierto mientras dura la importación; se cierra al salir del modal.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      void packageRef.current?.close();
    },
    [],
  );

  const reset = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    void packageRef.current?.close();
    packageRef.current = null;
    setStage({ kind: 'pick' });
    setSourceName('');
    setImageCount(0);
    setProblem(null);
    setHeaderMatch(null);
    setError(null);
    setUploadErrors(new Map());
  };

  const csvProblemMessage = (current: CsvFileProblem): string => {
    switch (current.kind) {
      case 'emptyContent':
        return t('importEmptyContent');
      case 'notCsvContent':
        return t('importNotCsvContent');
      case 'noDataRows':
        return t('importNoDataRows');
    }
  };

  const packageProblemMessage = (current: ImportPackageProblem): string => {
    switch (current.kind) {
      case 'noCsv':
        return t('importPackageNoCsv');
      case 'manyCsv':
        return t('importPackageManyCsv', { names: current.names.join(', ') });
      case 'unreadableZip':
        return t('importPackageUnreadableZip');
      case 'unsupported':
        return t('importPackageUnsupported', { name: current.fileName });
    }
  };

  const handleFiles = async (files: File[]) => {
    if (files.length === 0) return;
    reset();

    const first = files[0];
    setSourceName(
      first.webkitRelativePath ? `${first.webkitRelativePath.split('/')[0]}/` : first.name,
    );
    setStage({ kind: 'reading' });

    let pkg: ImportPackage;
    try {
      pkg = await openImportPackage(files);
    } catch (caught) {
      setStage({ kind: 'pick' });
      setProblem(
        caught instanceof ImportPackageError
          ? packageProblemMessage(caught.problem)
          : t('importFileReadError'),
      );
      return;
    }

    packageRef.current = pkg;
    setImageCount(pkg.images.size);

    const contentProblem = checkCsvContent(pkg.csv);
    if (contentProblem) {
      setStage({ kind: 'pick' });
      setProblem(csvProblemMessage(contentProblem));
      return;
    }

    setHeaderMatch(matchCsvHeader(fields, parseCsvFirstRow(pkg.csv)));

    // La revisión corre sola: no guarda nada, y es lo que dice si el archivo cabe en el plan.
    setStage({ kind: 'checking' });
    try {
      const prepared = await media.prepareImport(pkg.csv, pkg.csvName, packageFileInfo(pkg));
      setStage({ kind: 'review', prepared });
    } catch (caught) {
      setStage({ kind: 'pick' });
      setError(getApiErrorMessage(caught, t('importError')));
    }
  };

  /** Sube una imagen; reintenta si el Gateway pide calma (429) o se cayó la red. */
  const uploadOne = async (importId: string, name: string, signal: AbortSignal) => {
    const image = packageRef.current?.images.get(name);
    if (!image) throw new Error(t('importImageNotInPackage'));
    const file = await image.read();

    for (let attempt = 1; ; attempt += 1) {
      try {
        await media.uploadImportImage(importId, name, file, signal);
        return;
      } catch (caught) {
        const status = toApiError(caught).response?.status;
        const retryable = status === 429 || status === undefined;
        if (!retryable || attempt >= UPLOAD_ATTEMPTS || signal.aborted) throw caught;
        await wait(status === 429 ? 5_000 * attempt : 1_500 * attempt, signal);
      }
    }
  };

  const uploadImages = async (
    importId: string,
    names: string[],
    signal: AbortSignal,
  ): Promise<Map<string, string>> => {
    const queue = [...names];
    const failures = new Map<string, string>();
    let done = 0;

    const worker = async () => {
      for (;;) {
        if (signal.aborted) return;
        const name = queue.shift();
        if (name === undefined) return;

        try {
          await uploadOne(importId, name, signal);
        } catch (caught) {
          if (signal.aborted) return;
          failures.set(name, getApiErrorMessage(caught, t('importImageUploadFailed')));
        }

        done += 1;
        setStage({ kind: 'uploading', total: names.length, done, failed: failures.size });
      }
    };

    setStage({ kind: 'uploading', total: names.length, done: 0, failed: 0 });
    await Promise.all(Array.from({ length: UPLOAD_CONCURRENCY }, worker));
    return failures;
  };

  const handleImport = async () => {
    const pkg = packageRef.current;
    if (stage.kind !== 'review' || !pkg) return;
    const { prepared } = stage;

    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);

    // Cancelar a media subida no guarda nada: se vuelve a la revisión y se puede reintentar. Las
    // imágenes que ya subieron se quedan en espera y caducan solas.
    const cancelled = () => {
      setStage({ kind: 'review', prepared });
      setError(t('importCancelled'));
    };

    try {
      if (prepared.importId && prepared.imagesToUpload.length > 0) {
        const failures = await uploadImages(
          prepared.importId,
          prepared.imagesToUpload,
          controller.signal,
        );
        if (controller.signal.aborted) return cancelled();
        setUploadErrors(failures);
      }

      setStage({ kind: 'saving' });
      const result = await media.commitImport(pkg.csv, pkg.csvName, prepared.importId);
      setStage({ kind: 'done', result });
      void pkg.close();
      packageRef.current = null;
      onImported();
    } catch (caught) {
      if (controller.signal.aborted) return cancelled();
      setStage({ kind: 'review', prepared });
      setError(getApiErrorMessage(caught, t('importError')));
    } finally {
      abortRef.current = null;
    }
  };

  const busy = stage.kind === 'uploading' || stage.kind === 'saving';

  const close = () => {
    // Cerrar a media subida la cancela: las imágenes en espera caducan solas y no se guarda nada.
    reset();
    onClose();
  };

  /** El error de subida de una imagen, si lo hubo, explica mejor que el genérico del reporte. */
  const describeIssue = (issue: DatasetImportImageIssue) => {
    const name = normalizeDatasetImageName(issue.name);
    return (name && uploadErrors.get(name)) || issue.message;
  };

  const pickers = (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,text/csv,.zip,application/zip"
        className="hidden"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // Sin esto, volver a elegir el mismo archivo tras quitarlo no dispara `change`.
          event.target.value = '';
          void handleFiles(files);
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        className="hidden"
        // React no tipa estos atributos; el selector de carpetas existe en todos los navegadores.
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          void handleFiles(files);
        }}
      />
    </>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={busy ? () => undefined : close}
      title={t('importTitle')}
      size="lg"
    >
      <div className="space-y-4">
        {pickers}

        {(stage.kind === 'pick' || stage.kind === 'reading') && (
          <>
            <p className="text-sm text-text-secondary">{t('importDescription')}</p>

            <div className="rounded-xl bg-[var(--surface-tint)] p-3">
              <p className="mb-1 text-xs font-medium text-text-secondary">
                {t('importExpectedHeader')}
              </p>
              <code className="block overflow-x-auto whitespace-nowrap text-xs text-text-primary">
                {expectedHeaders
                  .flatMap((field) =>
                    field.type === 'image'
                      ? [field.label, datasetImageDescriptionHeader(field.label)]
                      : [field.label],
                  )
                  .join(',')}
              </code>
              {fields.some((field) => field.formula) && (
                <p className="mt-2 text-xs text-text-tertiary">{t('importIgnoresCalculated')}</p>
              )}
              {imageFields.length > 0 && (
                <p className="mt-2 text-xs text-text-tertiary">
                  {t('importImagesHint', { folder: DATASET_EXPORT_IMAGES_DIR })}
                </p>
              )}
            </div>

            <div className="flex items-start gap-2 rounded-xl bg-[var(--badge-warning-bg-solid)] px-4 py-3 text-xs text-[var(--badge-warning-text-solid)]">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{t('importHeaderExactWarning')}</span>
            </div>

            <div
              role="button"
              tabIndex={0}
              aria-label={t('importChooseOrDrop')}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragEnter={(event) => {
                event.preventDefault();
                setDraggingOver(true);
              }}
              onDragOver={(event) => {
                // Sin `preventDefault` el navegador abre el archivo y se sale de la aplicación.
                event.preventDefault();
                setDraggingOver(true);
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setDraggingOver(false);
                }
              }}
              onDrop={(event) => {
                event.preventDefault();
                setDraggingOver(false);
                const transfer = event.dataTransfer;
                void filesFromDrop(transfer)
                  .then(handleFiles)
                  .catch(() => setProblem(t('importFileReadError')));
              }}
              className={`flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border py-6 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                draggingOver
                  ? 'border-accent bg-[var(--surface-tint)] text-text-primary'
                  : 'border-dashed border-border text-text-secondary hover:border-accent hover:text-text-primary'
              }`}
            >
              <FileUp size={18} />
              {stage.kind === 'reading'
                ? t('importReading')
                : draggingOver
                  ? t('importDropHere')
                  : t('importChooseOrDrop')}
              <span className="text-xs font-normal text-text-tertiary">
                {imageFields.length > 0 ? t('importAcceptedWithImages') : t('importOnlyCsv')}
              </span>
            </div>

            {imageFields.length > 0 && (
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                className="flex items-center gap-2 text-xs font-medium text-text-secondary hover:text-text-primary"
              >
                <FolderOpen size={14} />
                {t('importChooseFolder')}
              </button>
            )}
          </>
        )}

        {stage.kind !== 'pick' && stage.kind !== 'reading' && (
          <SourceLine
            name={sourceName}
            images={imageCount}
            removable={stage.kind === 'review' || stage.kind === 'checking'}
            onRemove={reset}
          />
        )}

        {problem && <Danger>{problem}</Danger>}

        {stage.kind === 'checking' && (
          <p className="text-sm text-text-secondary">{t('importChecking')}</p>
        )}

        {stage.kind === 'review' && (
          <ReviewSummary prepared={stage.prepared} headerMatch={headerMatch} />
        )}

        {stage.kind === 'uploading' && (
          <div className="space-y-2">
            <div className="flex justify-between text-sm text-text-secondary">
              <span>{t('importUploadingImages', { done: stage.done, total: stage.total })}</span>
              {stage.failed > 0 && (
                <span className="text-[var(--badge-warning-text-solid)]">
                  {t('importUploadFailedCount', { count: stage.failed })}
                </span>
              )}
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-tint)]">
              <div
                className="h-full rounded-full bg-accent transition-[width]"
                style={{ width: `${Math.round((stage.done / Math.max(stage.total, 1)) * 100)}%` }}
              />
            </div>
            <p className="text-xs text-text-tertiary">{t('importUploadingHint')}</p>
          </div>
        )}

        {stage.kind === 'saving' && <p className="text-sm text-text-secondary">{t('importing')}</p>}

        {error && <Danger>{error}</Danger>}

        {stage.kind === 'done' && (
          <div className="space-y-2">
            <div className="rounded-xl bg-[var(--badge-success-bg-solid)] px-4 py-3 text-sm text-[var(--badge-success-text-solid)]">
              {t('importSummary', { imported: stage.result.imported, failed: stage.result.failed })}
              {stage.result.images &&
                stage.result.images.imported + stage.result.images.failed > 0 && (
                  <span className="mt-1 block">
                    {t('importImagesSummary', {
                      imported: stage.result.images.imported,
                      failed: stage.result.images.failed,
                    })}
                  </span>
                )}
            </div>

            {/* Lo que el servidor ignoró, dicho en voz alta: es la única señal de que una columna
                entera no entró aunque la importación se reporte exitosa. */}
            {stage.result.ignoredColumns && stage.result.ignoredColumns.length > 0 && (
              <Warning>
                {t('importIgnoredColumns', { columns: stage.result.ignoredColumns.join(', ') })}
              </Warning>
            )}

            <RowErrors errors={stage.result.errors} />
            <ImageIssues
              issues={stage.result.images?.issues ?? []}
              total={stage.result.images?.failed ?? 0}
              describe={describeIssue}
            />
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button
            onClick={() => (busy ? abortRef.current?.abort() : close())}
            disabled={stage.kind === 'saving'}
            className="rounded-xl px-4 py-2 text-sm font-medium text-text-secondary hover:bg-[var(--surface-tint)] disabled:opacity-50"
          >
            {stage.kind === 'done' ? t('close') : t('cancel')}
          </button>

          {stage.kind !== 'done' && (
            <button
              onClick={handleImport}
              disabled={stage.kind !== 'review' || stage.prepared.validRows === 0}
              data-tooltip={stage.kind === 'pick' ? t('importPickFileFirst') : undefined}
              className="rounded-xl bg-accent px-4 py-2 text-sm font-medium text-text-inverse disabled:opacity-50"
            >
              {busy
                ? t('importing')
                : stage.kind === 'review'
                  ? t('importConfirm', { count: stage.prepared.validRows })
                  : t('import')}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function SourceLine({
  name,
  images,
  removable,
  onRemove,
}: {
  name: string;
  images: number;
  removable: boolean;
  onRemove: () => void;
}) {
  const t = useTranslations('Datasets');
  return (
    <div className="flex items-center gap-2 rounded-xl border border-border px-3 py-2 text-sm text-text-primary">
      <FileText size={16} className="shrink-0 text-text-tertiary" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {images > 0 && (
        <span className="flex shrink-0 items-center gap-1 text-xs text-text-tertiary">
          <ImageIcon size={12} />
          {t('importPackageImages', { count: images })}
        </span>
      )}
      {removable && (
        <button
          type="button"
          aria-label={t('importRemoveFile')}
          data-tooltip={t('importRemoveFile')}
          onClick={onRemove}
          className="rounded-full p-1 text-text-tertiary hover:bg-[var(--surface-tint)] hover:text-text-primary"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}

/** Lo que dijo la revisión, antes de subir nada. */
function ReviewSummary({
  prepared,
  headerMatch,
}: {
  prepared: DatasetImportPrepareResponse;
  headerMatch: CsvHeaderMatch | null;
}) {
  const t = useTranslations('Datasets');
  const hasHeaderWarnings =
    !!headerMatch &&
    (headerMatch.unknownHeaders.length > 0 || headerMatch.missingFields.length > 0);

  return (
    <div className="space-y-3">
      <div className="space-y-1 rounded-xl border border-border p-3 text-sm">
        <p className="flex items-center gap-2 text-text-primary">
          <Check size={14} className="shrink-0 text-[var(--badge-success-text-solid)]" />
          {t('importReviewRows', { count: prepared.validRows })}
        </p>
        {prepared.failedRows > 0 && (
          <p className="flex items-center gap-2 text-[var(--badge-warning-text-solid)]">
            <AlertTriangle size={14} className="shrink-0" />
            {t('importReviewFailedRows', { count: prepared.failedRows })}
          </p>
        )}
        {prepared.imagesToUpload.length > 0 && (
          <p className="flex items-center gap-2 text-text-primary">
            <ImageIcon size={14} className="shrink-0 text-text-tertiary" />
            {t('importReviewImages', { count: prepared.imagesToUpload.length })}
          </p>
        )}
        {prepared.imageIssueCount > 0 && (
          <p className="flex items-center gap-2 text-[var(--badge-warning-text-solid)]">
            <AlertTriangle size={14} className="shrink-0" />
            {t('importReviewImageIssues', { count: prepared.imageIssueCount })}
          </p>
        )}
        {prepared.validRows === 0 && (
          <p className="pt-1 text-xs text-text-tertiary">{t('importReviewNothing')}</p>
        )}
      </div>

      {hasHeaderWarnings && headerMatch && (
        <div className="space-y-2 rounded-xl border border-border p-3">
          <p className="text-xs font-medium text-text-secondary">{t('importHeaderCheckTitle')}</p>
          {headerMatch.unknownHeaders.length > 0 && (
            <HeaderList
              label={t('importHeaderUnknown', { count: headerMatch.unknownHeaders.length })}
              items={headerMatch.unknownHeaders}
            />
          )}
          {headerMatch.missingFields.length > 0 && (
            <HeaderList
              label={t('importHeaderMissing', { count: headerMatch.missingFields.length })}
              items={headerMatch.missingFields.map((field) => field.label)}
            />
          )}
          <p className="text-xs text-text-tertiary">{t('importHeaderWarningHint')}</p>
        </div>
      )}

      <RowErrors errors={prepared.errors} total={prepared.failedRows} />
      <ImageIssues issues={prepared.imageIssues} total={prepared.imageIssueCount} />

      {prepared.imageIssueCount > 0 && (
        <p className="text-xs text-text-tertiary">{t('importImageIssuesHint')}</p>
      )}
    </div>
  );
}

function RowErrors({
  errors,
  total,
}: {
  errors: { row: number; message: string }[];
  total?: number;
}) {
  const t = useTranslations('Datasets');
  if (errors.length === 0) return null;

  return (
    <div className="max-h-48 overflow-y-auto rounded-xl border border-border">
      {errors.map((rowError) => (
        <div
          key={rowError.row}
          className="flex items-start gap-2 border-b border-border px-3 py-2 text-xs text-text-secondary last:border-b-0"
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning-500" />
          <span>
            <strong className="text-text-primary">{t('importRow', { row: rowError.row })}</strong>{' '}
            {rowError.message}
          </span>
        </div>
      ))}
      {total !== undefined && total > errors.length && (
        <p className="px-3 py-2 text-xs text-text-tertiary">
          {t('importMoreIssues', { count: total - errors.length })}
        </p>
      )}
    </div>
  );
}

function ImageIssues({
  issues,
  total,
  describe,
}: {
  issues: DatasetImportImageIssue[];
  total: number;
  describe?: (issue: DatasetImportImageIssue) => string;
}) {
  const t = useTranslations('Datasets');
  if (issues.length === 0) return null;

  return (
    <div className="max-h-48 overflow-y-auto rounded-xl border border-border">
      {issues.map((issue, index) => (
        <div
          key={`${issue.row}-${issue.column}-${index}`}
          className="flex items-start gap-2 border-b border-border px-3 py-2 text-xs text-text-secondary last:border-b-0"
        >
          <ImageIcon size={14} className="mt-0.5 shrink-0 text-warning-500" />
          <span className="min-w-0 break-words">
            <strong className="text-text-primary">
              {t('importImageIssueWhere', { row: issue.row, column: issue.column })}
            </strong>{' '}
            «{issue.name}»: {describe ? describe(issue) : issue.message}
          </span>
        </div>
      ))}
      {total > issues.length && (
        <p className="px-3 py-2 text-xs text-text-tertiary">
          {t('importMoreIssues', { count: total - issues.length })}
        </p>
      )}
    </div>
  );
}

function HeaderList({ label, items }: { label: string; items: string[] }) {
  return (
    <div className="text-xs">
      <p className="font-medium text-[var(--badge-warning-text-solid)]">{label}</p>
      <p className="mt-0.5 break-words text-text-secondary">{items.join(', ')}</p>
    </div>
  );
}

function Danger({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-[var(--danger-banner-border)] bg-[var(--danger-banner-bg)] px-4 py-3 text-sm text-[var(--danger-text-adaptive)]">
      {children}
    </div>
  );
}

function Warning({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-[var(--badge-warning-bg-solid)] px-4 py-3 text-xs text-[var(--badge-warning-text-solid)]">
      {children}
    </div>
  );
}
