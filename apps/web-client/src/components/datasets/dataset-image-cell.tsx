'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ImageOff, Loader2, Trash2, Upload } from 'lucide-react';
import {
  DATASET_IMAGE_ACCEPTED_EXTENSIONS,
  DATASET_IMAGE_ACCEPTED_MIME_TYPES,
  DATASET_IMAGE_UPLOAD_MAX_BYTES,
  DatasetField,
  DatasetRecordDto,
} from '@tesseract/types';
import { toast } from 'sonner';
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

/** La imagen con un velo y un spinner encima mientras sube o se quita. */
function BusyOverlay({ children, busy }: { children: ReactNode; busy: boolean }) {
  return (
    <div className="relative inline-block max-w-full" aria-busy={busy}>
      <div className={busy ? 'opacity-40 transition-opacity' : 'transition-opacity'}>{children}</div>
      {busy && (
        <span className="absolute inset-0 flex items-center justify-center">
          <Loader2 size={20} className="animate-spin text-text-primary" />
        </span>
      )}
    </div>
  );
}

/**
 * La imagen en el panel de la fila, fuera del formulario. Subir o quitar se guarda en el momento;
 * por eso se avisa al terminar («Imagen guardada»). Dentro del formulario de la fila se usa
 * `StagedImageField`, que espera a «Guardar» como los demás campos.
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
    const invalid = checkImageFile(file);
    if (invalid) {
      setError(t(invalid));
      return;
    }

    setBusy('upload');
    try {
      await media.setImage(record.id, field.key, file);
      toast.success(t('imageSaved'));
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
      toast.success(t('imageRemoved'));
      onChanged();
    } catch (caught) {
      setError(getApiErrorMessage(caught, t('imageRemoveError')));
    } finally {
      setBusy(null);
    }
  };

  const src = imageId ? media.imageUrl(record.id, field.key, imageId) : null;

  return (
    <div className="space-y-2 pt-1">
      {src ? (
        <BusyOverlay busy={busy !== null}>
          <DatasetImage src={src} alt={field.label} className={PREVIEW_CLASS} />
        </BusyOverlay>
      ) : busy === 'upload' ? (
        <span className="flex items-center gap-1.5 text-xs text-text-secondary">
          <Loader2 size={12} className="animate-spin" /> {t('imageUploading')}
        </span>
      ) : (
        <span className="block text-text-tertiary">—</span>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {canEdit && (
          <>
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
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
              className={IMAGE_ACTION_CLASS}
            >
              {busy === 'upload' ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
              {busy === 'upload'
                ? t('imageUploading')
                : imageId
                  ? t('imageReplace')
                  : t('imageUpload')}
            </button>
          </>
        )}
        {/* Descargar no es editar: lo tiene quien puede ver la imagen. */}
        {src && imageId && (
          <DownloadImageButton
            src={src}
            caption={downloadCaption(record, field, imageId)}
            label
            className={IMAGE_ACTION_CLASS}
          />
        )}
        {canEdit && imageId && (
          <button
            type="button"
            onClick={() => void remove()}
            disabled={busy !== null}
            className={REMOVE_ACTION_CLASS}
          >
            {busy === 'remove' ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
            {busy === 'remove' ? t('imageRemoving') : t('imageRemove')}
          </button>
        )}
        {canEdit && <span className="text-xs text-text-tertiary">{t('imageLimitsHint')}</span>}
      </div>

      {error && <p className="text-xs text-[var(--danger-text-adaptive)]">{error}</p>}
    </div>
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
 */
export function StagedImageField({
  field,
  currentSrc,
  change,
  onChange,
}: {
  field: DatasetField;
  /** La imagen guardada, si la fila ya existe y tiene una. */
  currentSrc: string | null;
  change: ImageChange | undefined;
  onChange: (next: ImageChange | undefined) => void;
}) {
  const t = useTranslations('Datasets');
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
