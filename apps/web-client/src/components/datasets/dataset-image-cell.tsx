'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, ImageOff, Trash2, Upload } from 'lucide-react';
import {
  DATASET_IMAGE_ACCEPTED_EXTENSIONS,
  DATASET_IMAGE_ACCEPTED_MIME_TYPES,
  DATASET_IMAGE_DESCRIPTION_MAX_LENGTH,
  DATASET_IMAGE_UPLOAD_MAX_BYTES,
  DatasetField,
  DatasetRecordDto,
  datasetImageDescriptionKey,
  datasetImageDescriptionOf,
} from '@tesseract/types';
import type { DatasetMediaApi } from '@/lib/api/endpoints/automation/datasets/dataset-media-api';
import { DownloadImageButton } from '@/components/datasets/image-viewer';

const IMAGE_ACTION_CLASS =
  'flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-text-secondary hover:bg-[var(--surface-tint)] disabled:opacity-50';

/**
 * Nombre de la descarga: el campo y el primer texto de la fila (el nombre del producto, casi
 * siempre), para no bajar diez archivos que se llamen igual.
 */
function downloadCaption(record: DatasetRecordDto, field: DatasetField, imageId: string) {
  const descriptionKey = datasetImageDescriptionKey(field.key);
  const firstText = Object.entries(record.data ?? {}).find(
    ([key, value]) =>
      key !== field.key &&
      key !== descriptionKey &&
      typeof value === 'string' &&
      value.trim() &&
      value !== imageId,
  )?.[1] as string | undefined;
  return firstText ? `${field.label} ${firstText}` : field.label;
}

/** Lo que guarda una celda de imagen: el id de la imagen, o nada. */
export const imageIdOf = (record: DatasetRecordDto | undefined, field: DatasetField) => {
  const value = record?.data?.[field.key];
  return typeof value === 'string' && value ? value : null;
};

/**
 * Una imagen del catálogo servida por el Gateway con la cookie de sesión. Si ya no existe (se
 * borró la fila en otra pestaña) o falla, queda un ícono en su lugar en vez del ícono roto.
 */
export function DatasetImage({
  src,
  alt,
  className,
}: {
  src: string;
  alt: string;
  className: string;
}) {
  const t = useTranslations('Datasets');
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <span
        className={`${className} flex items-center justify-center bg-[var(--surface-tint)] text-text-tertiary`}
        data-tooltip={t('imageUnavailable')}
      >
        <ImageOff size={14} />
      </span>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element -- la sirve el Gateway con la cookie; next/image no la reenviaría.
    <img
      src={src}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      className={`${className} object-cover`}
    />
  );
}

/** Miniatura para la fila de la rejilla, con un aviso si le falta la descripción. */
export function ImageThumb({
  record,
  field,
  media,
}: {
  record: DatasetRecordDto;
  field: DatasetField;
  media: DatasetMediaApi;
}) {
  const t = useTranslations('Datasets');
  const imageId = imageIdOf(record, field);
  if (!imageId) return <span className="text-text-tertiary">—</span>;

  const description = datasetImageDescriptionOf(record.data, field.key);

  return (
    <span className="flex items-center gap-1.5">
      <DatasetImage
        src={media.imageUrl(record.id, field.key, imageId)}
        alt={description ?? field.label}
        className="h-8 w-8 rounded-md"
      />
      {!description && (
        <span
          data-tooltip={t('imageDescriptionMissing')}
          aria-label={t('imageDescriptionMissing')}
          className="text-[var(--badge-warning-text-solid)]"
        >
          <AlertTriangle size={14} />
        </span>
      )}
    </span>
  );
}

/** Lo mismo que rechazaría el Gateway, dicho antes de esperar la subida. Él lo vuelve a revisar por
 * contenido; aquí solo se mira lo que declara el archivo. Devuelve la clave del error, o null. */
function checkImageFile(file: File): 'imageInvalidType' | 'imageTooLarge' | null {
  if (!(DATASET_IMAGE_ACCEPTED_MIME_TYPES as readonly string[]).includes(file.type)) {
    return 'imageInvalidType';
  }
  if (file.size > DATASET_IMAGE_UPLOAD_MAX_BYTES) return 'imageTooLarge';
  return null;
}

const ACCEPT = [...DATASET_IMAGE_ACCEPTED_MIME_TYPES, ...DATASET_IMAGE_ACCEPTED_EXTENSIONS].join(',');

const PREVIEW_CLASS = 'max-h-48 max-w-full rounded-lg border border-border !object-contain';

const REMOVE_ACTION_CLASS =
  'flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-text-secondary hover:bg-[var(--surface-tint)] hover:text-[var(--danger-text-adaptive)] disabled:opacity-50';

/**
 * La imagen guardada, en el panel de la fila: se ve y se descarga, con su descripción al lado.
 * Subirla, cambiarla o quitarla se hace en el formulario de la fila (`StagedImageField`), para que
 * la imagen y su descripción se guarden siempre juntas.
 */
export function SavedImage({
  record,
  field,
  media,
}: {
  record: DatasetRecordDto;
  field: DatasetField;
  media: DatasetMediaApi;
}) {
  const imageId = imageIdOf(record, field);
  if (!imageId) return <span className="block pt-1 text-text-tertiary">—</span>;

  const src = media.imageUrl(record.id, field.key, imageId);
  const description = datasetImageDescriptionOf(record.data, field.key);

  return (
    <div className="space-y-2 pt-1">
      <DatasetImage src={src} alt={description ?? field.label} className={PREVIEW_CLASS} />
      {description ? (
        <p className="max-w-prose whitespace-pre-wrap break-words text-sm text-text-primary">
          {description}
        </p>
      ) : (
        <MissingDescription />
      )}
      {/* Descargar no es editar: lo tiene quien puede ver la imagen. */}
      <DownloadImageButton
        src={src}
        caption={downloadCaption(record, field, imageId)}
        label
        className={IMAGE_ACTION_CLASS}
      />
    </div>
  );
}

/** Aviso de una imagen que se guardó antes de que la descripción fuera obligatoria. */
function MissingDescription() {
  const t = useTranslations('Datasets');
  return (
    <p className="flex items-start gap-1.5 text-xs text-[var(--badge-warning-text-solid)]">
      <AlertTriangle size={12} className="mt-0.5 shrink-0" />
      {t('imageDescriptionMissing')}
    </p>
  );
}

/** Cuántas imágenes del catálogo siguen sin descripción. No pinta nada si no falta ninguna. */
export function MissingDescriptionsNotice({ count }: { count: number }) {
  const t = useTranslations('Datasets');
  if (count === 0) return null;
  return (
    <p className="flex items-start gap-2 text-sm text-[var(--badge-warning-text-solid)]">
      <AlertTriangle size={16} className="mt-0.5 shrink-0" />
      {t('imagesWithoutDescription', { count })}
    </p>
  );
}

/**
 * Lo que el formulario de la fila hará con una imagen al guardar: subir un archivo nuevo (`File`) o
 * quitar la actual (`null`). Sin entrada, la imagen se queda como está.
 */
export type ImageChange = File | null;

/**
 * La imagen dentro del formulario de la fila (crear o editar). Se comporta como los demás campos:
 * elegir o quitar solo cambia lo que se ve; se sube con «Guardar» y se descarta con «Cancelar».
 *
 * Debajo va la descripción, obligatoria: es lo único que el agente sabe de la imagen, porque nunca la
 * ve. La escribe una persona. Al cambiar de foto se vacía, para que no quede describiendo la anterior.
 */
export function StagedImageField({
  field,
  currentSrc,
  change,
  onChange,
  description,
  onDescriptionChange,
  descriptionError,
}: {
  field: DatasetField;
  /** La imagen guardada, si la fila ya existe y tiene una. */
  currentSrc: string | null;
  change: ImageChange | undefined;
  onChange: (next: ImageChange | undefined) => void;
  description: string;
  onDescriptionChange: (next: string) => void;
  /** Se intentó guardar sin ella. */
  descriptionError: boolean;
}) {
  const t = useTranslations('Datasets');
  const descriptionId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const previewUrl = useObjectUrl(change instanceof File ? change : null);

  // Lo que se verá al guardar: el archivo elegido, nada si se quitó, o la guardada.
  const shown = change === undefined ? currentSrc : previewUrl;

  const pick = (file: File) => {
    const invalid = checkImageFile(file);
    if (invalid) {
      setError(t(invalid));
      return;
    }
    setError(null);
    onChange(file);
  };

  return (
    <div className="space-y-2 pt-1">
      {shown ? (
        // eslint-disable-next-line @next/next/no-img-element -- vista previa local (blob:) o la guardada, servida con la cookie.
        <img src={shown} alt={field.label} className={`${PREVIEW_CLASS} object-contain`} />
      ) : (
        <span className="block text-text-tertiary">—</span>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) pick(file);
          }}
        />
        <button type="button" onClick={() => inputRef.current?.click()} className={IMAGE_ACTION_CLASS}>
          <Upload size={12} />
          {shown ? t('imageReplace') : t('imageUpload')}
        </button>
        {shown && (
          <button
            type="button"
            // Sin imagen al guardar: si había una guardada se marca para borrar; si no, no queda nada.
            onClick={() => onChange(currentSrc ? null : undefined)}
            className={REMOVE_ACTION_CLASS}
          >
            <Trash2 size={12} />
            {t('imageRemove')}
          </button>
        )}
        {change !== undefined && currentSrc && (
          <button
            type="button"
            onClick={() => onChange(undefined)}
            className="rounded-lg px-2.5 py-1 text-xs font-medium text-text-secondary hover:bg-[var(--surface-tint)]"
          >
            {t('imageUndo')}
          </button>
        )}
        <span className="text-xs text-text-tertiary">
          {change !== undefined ? t('imagePendingHint') : t('imageLimitsHint')}
        </span>
      </div>

      {error && <p className="text-xs text-[var(--danger-text-adaptive)]">{error}</p>}

      {shown && (
        <div className="space-y-1">
          <label
            htmlFor={descriptionId}
            className="block text-xs font-medium text-text-secondary"
          >
            {t('imageDescriptionLabel')}
          </label>
          <textarea
            id={descriptionId}
            rows={2}
            value={description}
            maxLength={DATASET_IMAGE_DESCRIPTION_MAX_LENGTH}
            placeholder={t('imageDescriptionPlaceholder')}
            onChange={(event) => onDescriptionChange(event.target.value)}
            aria-invalid={descriptionError}
            className={`w-full rounded-lg border bg-surface px-2 py-1 text-sm text-text-primary outline-none transition-colors focus:bg-surface-secondary ${
              descriptionError ? 'border-[var(--danger-banner-border)]' : 'border-border'
            }`}
          />
          <p
            className={`text-xs ${
              descriptionError ? 'text-[var(--danger-text-adaptive)]' : 'text-text-tertiary'
            }`}
          >
            {descriptionError
              ? t('imageDescriptionRequired')
              : t('imageDescriptionHint', {
                  used: description.length,
                  max: DATASET_IMAGE_DESCRIPTION_MAX_LENGTH,
                })}
          </p>
        </div>
      )}
    </div>
  );
}

/** URL local para previsualizar un archivo; se libera al cambiar o desmontar. */
function useObjectUrl(file: File | null) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url;
}
