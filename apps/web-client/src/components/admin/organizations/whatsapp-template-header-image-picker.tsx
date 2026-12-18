'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ImagePlus, Loader2, RefreshCw } from 'lucide-react';
import { DATASET_IMAGE_ACCEPTED_MIME_TYPES, DATASET_IMAGE_UPLOAD_MAX_BYTES } from '@tesseract/types';
import RootApi from '@/lib/api/endpoints/root-api';
import { useAdminWhatsappTemplateMutations } from '@/hooks/messaging/use-admin-whatsapp-config';
import { useApiErrorMessage } from '@/hooks/shared/use-api-error-message';

interface Props {
  organizationId: string;
  configId: string;
  /** La imagen actual, si ya hay una subida. */
  imageId?: string | null;
  /** Se llama con el id de la imagen recién subida. */
  onUploaded: (imageId: string) => void | Promise<void>;
  /** Mientras quien la usa termina algo con la imagen (p. ej. asignarla a la plantilla). */
  busy?: boolean;
  compact?: boolean;
}

/**
 * Sube la imagen del header de una plantilla. Acepta lo mismo que las imágenes de los catálogos:
 * el gateway la revisa por sus bytes y la vuelve a generar como JPEG, que es lo que Meta pide.
 */
export function WhatsappTemplateHeaderImagePicker({
  organizationId,
  configId,
  imageId,
  onUploaded,
  busy = false,
  compact = false,
}: Props) {
  const t = useTranslations('Admin.WhatsappTemplatesModal.HeaderImage');
  const getApiErrorMessage = useApiErrorMessage();
  const { uploadHeaderImage } = useAdminWhatsappTemplateMutations(organizationId, configId);
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  // La que se acaba de elegir se muestra desde el archivo local: no hace falta pedirla de vuelta.
  const [localPreview, setLocalPreview] = useState<string | null>(null);

  useEffect(() => () => {
    if (localPreview) URL.revokeObjectURL(localPreview);
  }, [localPreview]);

  const preview =
    localPreview ??
    (imageId
      ? RootApi.getInstance().getWhatsappConfigAdminApi().templateHeaderImageUrl(organizationId, configId, imageId)
      : null);

  const upload = async (file: File) => {
    setError(null);
    // Lo mismo que rechazaría el gateway, dicho antes de esperar la subida.
    if (!(DATASET_IMAGE_ACCEPTED_MIME_TYPES as readonly string[]).includes(file.type)) {
      setError(t('invalidType'));
      return;
    }
    if (file.size > DATASET_IMAGE_UPLOAD_MAX_BYTES) {
      setError(t('tooLarge'));
      return;
    }
    try {
      const uploadedId = await uploadHeaderImage.mutateAsync(file);
      setLocalPreview(URL.createObjectURL(file));
      await onUploaded(uploadedId);
    } catch (caught) {
      // Un error con código (la imagen no se pudo leer, no existe) dice qué hacer; sin código, el
      // genérico de la subida es más útil que "error inesperado".
      setError((caught as { errorCode?: string })?.errorCode ? getApiErrorMessage(caught) : t('uploadError'));
    }
  };

  const working = uploadHeaderImage.isPending || busy;

  return (
    <div className={compact ? 'flex items-center gap-2' : 'flex items-start gap-3'}>
      <div
        className={`${compact ? 'h-10 w-10' : 'h-20 w-20'} shrink-0 overflow-hidden rounded-lg border border-border bg-[var(--surface-tint)]`}
      >
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element -- imagen privada servida por el gateway
          <img src={preview} alt={t('previewAlt')} className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-text-tertiary">
            <ImagePlus size={compact ? 14 : 20} />
          </div>
        )}
      </div>
      <div className="min-w-0 space-y-1">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={working}
          className="inline-flex items-center gap-1.5 rounded-xl border border-border px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary disabled:opacity-60"
        >
          {working ? <Loader2 size={13} className="animate-spin" /> : preview ? <RefreshCw size={13} /> : <ImagePlus size={13} />}
          {preview ? t('replace') : t('upload')}
        </button>
        {!compact && <p className="text-[11px] text-text-tertiary">{t('hint')}</p>}
        {error && <p className="text-[11px] text-[var(--danger-text-adaptive)]">{error}</p>}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={DATASET_IMAGE_ACCEPTED_MIME_TYPES.join(',')}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void upload(file);
        }}
      />
    </div>
  );
}
