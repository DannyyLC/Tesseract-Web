'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ImageOff, Loader2, Trash2, Upload } from 'lucide-react';
import {
  DATASET_IMAGE_ACCEPTED_EXTENSIONS,
  DATASET_IMAGE_ACCEPTED_MIME_TYPES,
  DATASET_IMAGE_UPLOAD_MAX_BYTES,
  DatasetField,
  DatasetRecordDto,
} from '@tesseract/types';
import { getApiErrorMessage } from '@/lib/api/api-error';
import type { DatasetMediaApi } from '@/lib/api/endpoints/automation/datasets/dataset-media-api';
import { DownloadImageButton } from '@/components/datasets/image-viewer';

const IMAGE_ACTION_CLASS =
  'flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-text-secondary hover:bg-[var(--surface-tint)] disabled:opacity-50';

/**
 * Nombre de la descarga: el campo y el primer texto de la fila (el nombre del producto, casi
 * siempre), para no bajar diez archivos que se llamen igual.
 */
function downloadCaption(record: DatasetRecordDto, field: DatasetField, imageId: string) {
  const firstText = Object.entries(record.data ?? {}).find(
    ([key, value]) => key !== field.key && typeof value === 'string' && value.trim() && value !== imageId,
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

/** Miniatura para la fila de la rejilla. */
export function ImageThumb({
  record,
  field,
  media,
}: {
  record: DatasetRecordDto;
  field: DatasetField;
  media: DatasetMediaApi;
}) {
  const imageId = imageIdOf(record, field);
  if (!imageId) return <span className="text-text-tertiary">—</span>;

  return (
    <DatasetImage
      src={media.imageUrl(record.id, field.key, imageId)}
      alt={field.label}
      className="h-8 w-8 rounded-md"
    />
  );
}

/**
 * La imagen en el panel de la fila, con sus acciones. Subir o quitar se guarda en el momento, no
 * con el botón de guardar de la fila: el archivo no forma parte del borrador.
 */
export function ImageField({
  record,
  field,
  media,
  canEdit,
  onChanged,
}: {
  record: DatasetRecordDto;
  field: DatasetField;
  media: DatasetMediaApi;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations('Datasets');
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const imageId = imageIdOf(record, field);

  const upload = async (file: File) => {
    setError(null);

    // Lo mismo que rechazaría el Gateway, dicho antes de esperar la subida. Él lo vuelve a revisar
    // por contenido; aquí solo se mira lo que declara el archivo.
    if (!(DATASET_IMAGE_ACCEPTED_MIME_TYPES as readonly string[]).includes(file.type)) {
      setError(t('imageInvalidType'));
      return;
    }
    if (file.size > DATASET_IMAGE_UPLOAD_MAX_BYTES) {
      setError(t('imageTooLarge'));
      return;
    }

    setBusy('upload');
    try {
      await media.setImage(record.id, field.key, file);
      onChanged();
    } catch (caught) {
      setError(getApiErrorMessage(caught, t('imageUploadError')));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setError(null);
    setBusy('remove');
    try {
      await media.removeImage(record.id, field.key);
      onChanged();
    } catch (caught) {
      setError(getApiErrorMessage(caught, t('imageRemoveError')));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2 pt-1">
      {imageId ? (
        <DatasetImage
          src={media.imageUrl(record.id, field.key, imageId)}
          alt={field.label}
          className="max-h-48 max-w-full rounded-lg border border-border !object-contain"
        />
      ) : (
        <span className="block text-text-tertiary">—</span>
      )}

      {/* Descargar no es editar: lo tiene quien puede ver la imagen. */}
      {imageId && !canEdit && (
        <DownloadImageButton
          src={media.imageUrl(record.id, field.key, imageId)}
          caption={downloadCaption(record, field, imageId)}
          label
          className={IMAGE_ACTION_CLASS}
        />
      )}

      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            accept={[
              ...DATASET_IMAGE_ACCEPTED_MIME_TYPES,
              ...DATASET_IMAGE_ACCEPTED_EXTENSIONS,
            ].join(',')}
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void upload(file);
            }}
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={busy !== null}
            className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-text-secondary hover:bg-[var(--surface-tint)] disabled:opacity-50"
          >
            {busy === 'upload' ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Upload size={12} />
            )}
            {imageId ? t('imageReplace') : t('imageUpload')}
          </button>
          {imageId && (
            <DownloadImageButton
              src={media.imageUrl(record.id, field.key, imageId)}
              caption={downloadCaption(record, field, imageId)}
              label
              className={IMAGE_ACTION_CLASS}
            />
          )}
          {imageId && (
            <button
              type="button"
              onClick={() => void remove()}
              disabled={busy !== null}
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-text-secondary hover:bg-[var(--surface-tint)] hover:text-[var(--danger-text-adaptive)] disabled:opacity-50"
            >
              {busy === 'remove' ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Trash2 size={12} />
              )}
              {t('imageRemove')}
            </button>
          )}
          <span className="text-xs text-text-tertiary">{t('imageLimitsHint')}</span>
        </div>
      )}

      {error && <p className="text-xs text-[var(--danger-text-adaptive)]">{error}</p>}
    </div>
  );
}
