'use client';

import { useState } from 'react';
import type { MessageMetadata } from '@tesseract/types';
import { DatasetImage } from '@/components/datasets/dataset-image-cell';
import { ImageViewer } from '@/components/datasets/image-viewer';

const API_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3000/api';

/** URL de la imagen `index` de un mensaje, en el panel de usuario. */
export const conversationImageUrl =
  (conversationId: string, messageId: string) => (index: number) =>
    `${API_URL}/conversations/${conversationId}/messages/${messageId}/images/${index}`;

/** La misma imagen para el super admin, que no es de la organización del cliente. */
export const adminConversationImageUrl =
  (organizationId: string, conversationId: string, messageId: string) => (index: number) =>
    `${API_URL}/admin/conversations/${conversationId}/messages/${messageId}/images/${index}?organizationId=${encodeURIComponent(organizationId)}`;

/**
 * Las descripciones de las imágenes de catálogo que mandó el agente en un mensaje.
 *
 * El detalle de la conversación solo trae la descripción de cada una; la imagen se pide por su
 * posición en el mensaje y el Gateway vuelve a validar que siga existiendo y sea de esta
 * organización. Si la fila se borró o el catálogo se vació, queda el aviso de no disponible y la
 * descripción sigue diciendo qué era.
 */
export function readCatalogImageCaptions(
  metadata: MessageMetadata | undefined,
  role: string,
): string[] | undefined {
  if (role.toLowerCase() !== 'assistant' || !Array.isArray(metadata?.images)) return undefined;
  // Sin filtrar: la posición de cada una es la que se pide al Gateway.
  const captions = metadata.images.map((image) =>
    typeof image?.caption === 'string' ? image.caption : '',
  );
  return captions.length > 0 ? captions : undefined;
}

/**
 * Miniaturas de las imágenes de un mensaje. Cada una ocupa su tamaño desde el principio, así que
 * al terminar de cargar no empuja el chat; con clic se abre en grande, con opción de descargar.
 */
export function CatalogImagesPreview({
  imageUrl,
  captions,
}: {
  imageUrl: (index: number) => string;
  captions: string[];
}) {
  const [open, setOpen] = useState<number | null>(null);

  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {captions.map((caption, index) => (
        <figure key={index} className="w-40">
          <button
            type="button"
            onClick={() => setOpen(index)}
            className="block cursor-zoom-in rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <DatasetImage
              src={imageUrl(index)}
              alt={caption}
              className="h-40 w-40 rounded-xl border border-border"
            />
          </button>
          {caption && (
            <figcaption className="mt-1 truncate text-xs text-text-tertiary" data-tooltip={caption}>
              {caption}
            </figcaption>
          )}
        </figure>
      ))}
      {open !== null && (
        <ImageViewer
          src={imageUrl(open)}
          caption={captions[open] ?? ''}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
