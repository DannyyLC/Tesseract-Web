'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { Download, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';

/**
 * Nombre legible para descargar: la descripción sin acentos ni símbolos. Las imágenes del
 * catálogo se recodifican al subirse, así que casi siempre son JPEG.
 */
function downloadName(caption: string, type: string) {
  const base =
    caption
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'imagen';
  const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
  return `${base}.${ext}`;
}

/**
 * Descarga una imagen que sirve el Gateway con la cookie de sesión.
 *
 * El atributo `download` de un enlace no sirve con la URL directa: panel y API son orígenes
 * distintos y el navegador lo ignora. Se baja con la sesión y se guarda desde un blob local, que
 * sí respeta el nombre.
 */
export async function downloadImage(src: string, caption: string) {
  const res = await fetch(src, { credentials: 'include' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = downloadName(caption, blob.type);
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function DownloadImageButton({
  src,
  caption,
  className,
  label,
}: {
  src: string;
  caption: string;
  className: string;
  /** Sin texto: botón de solo ícono, con el texto como tooltip. */
  label?: boolean;
}) {
  const t = useTranslations('ImageViewer');
  const [busy, setBusy] = useState(false);

  const handle = async () => {
    setBusy(true);
    try {
      await downloadImage(src, caption);
    } catch {
      toast.error(t('downloadError'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handle}
      disabled={busy}
      className={className}
      aria-label={t('download')}
      data-tooltip={label ? undefined : t('download')}
    >
      {busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
      {label && t('download')}
    </button>
  );
}

/**
 * Una imagen en grande sobre la página. Se cierra con la X, con clic afuera o con Esc, y se
 * puede descargar.
 */
export function ImageViewer({
  src,
  caption,
  onClose,
}: {
  src: string;
  caption: string;
  onClose: () => void;
}) {
  const t = useTranslations('ImageViewer');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={caption || t('title')}
      className="fixed inset-0 z-[90] flex flex-col items-center justify-center gap-3 bg-[var(--lightbox-backdrop)] p-6 backdrop-blur-sm"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="absolute right-4 top-4 flex items-center gap-2">
        <DownloadImageButton
          src={src}
          caption={caption}
          label
          className="inline-flex items-center gap-1.5 rounded-lg bg-brand-white px-3 py-1.5 text-xs font-medium text-brand-black transition-opacity hover:opacity-90 disabled:opacity-60"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label={t('close')}
          className="rounded-lg p-1.5 text-[var(--lightbox-text)] transition-colors hover:bg-[var(--lightbox-hover)] hover:text-brand-white"
        >
          <X size={18} />
        </button>
      </div>

      {/* eslint-disable-next-line @next/next/no-img-element -- la sirve el Gateway con la cookie; next/image no la reenviaría. */}
      <img
        src={src}
        alt={caption}
        className="max-h-[80vh] max-w-full rounded-xl object-contain shadow-2xl"
      />
      {caption && <p className="max-w-2xl text-center text-sm text-[var(--lightbox-text)]">{caption}</p>}
    </div>,
    document.body,
  );
}
