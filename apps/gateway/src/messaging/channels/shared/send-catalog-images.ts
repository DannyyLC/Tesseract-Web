import type { MessageImage } from '@tesseract/types';
import type { Logger } from 'winston';
import type { DatasetImagesService } from '@/automation/datasets/core/dataset-images.service';

/** Una imagen lista para que el canal la mande: el proveedor la descarga del enlace. */
export interface CatalogImageLink {
  name: string;
  link: string;
}

/**
 * Manda las imágenes de catálogo de una respuesta, después del texto. Lo comparten los tres
 * workers.
 *
 * Cada enlace es una URL firmada de GCS que caduca en minutos: el proveedor (Meta, Telegram) la
 * descarga al recibir el envío y la guarda de su lado, así que no hace falta que dure más. El
 * bucket nunca se abre.
 *
 * Nunca lanza: el cliente ya tiene su respuesta y la ventana ya se confirmó. Una imagen que no se
 * pudo firmar o enviar queda en el log y el resto sigue.
 */
export async function sendCatalogImages(
  organizationId: string,
  images: MessageImage[] | undefined,
  datasetImages: DatasetImagesService,
  send: (files: CatalogImageLink[]) => Promise<void>,
  logger: Logger,
  logContext: Record<string, unknown>,
): Promise<void> {
  if (!images || images.length === 0) return;

  try {
    const signed = await Promise.allSettled(
      images.map(async (image) => ({
        name: image.caption,
        link: await datasetImages.signedUrl(image, organizationId),
      })),
    );

    const files = signed
      .filter(
        (entry): entry is PromiseFulfilledResult<CatalogImageLink> => entry.status === 'fulfilled',
      )
      .map((entry) => entry.value);

    if (files.length < images.length) {
      logger.error('No se pudieron firmar algunas imágenes de catálogo', {
        ...logContext,
        requested: images.length,
        signed: files.length,
      });
    }

    if (files.length > 0) {
      await send(files);
    }
  } catch (error) {
    logger.error('Falló el envío de imágenes de catálogo', {
      ...logContext,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
