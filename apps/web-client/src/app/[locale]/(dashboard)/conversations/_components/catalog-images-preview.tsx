'use client';

import type { MessageMetadata } from '@tesseract/types';
import { DatasetImage } from '@/components/datasets/dataset-image-cell';

const API_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3000/api';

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

export function CatalogImagesPreview({
  conversationId,
  messageId,
  captions,
}: {
  conversationId: string;
  messageId: string;
  captions: string[];
}) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {captions.map((caption, index) => (
        <figure key={index} className="w-40">
          <DatasetImage
            src={`${API_URL}/conversations/${conversationId}/messages/${messageId}/images/${index}`}
            alt={caption}
            className="h-40 w-40 rounded-xl border border-border"
          />
          {caption && (
            <figcaption className="mt-1 truncate text-xs text-text-tertiary" data-tooltip={caption}>
              {caption}
            </figcaption>
          )}
        </figure>
      ))}
    </div>
  );
}
