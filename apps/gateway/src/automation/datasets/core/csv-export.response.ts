import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { HttpStatus } from '@nestjs/common';
import { Response } from 'express';

/**
 * Escribe una exportación de CSV en la respuesta, pedazo por pedazo conforme sale de la base.
 *
 * La comparten el dashboard y el panel de super admin para que las dos descargas sean idénticas.
 * Se llama después de cargar el dataset: si no existe o es de otra organización, el 404 sale antes
 * de escribir cabeceras y no se descarga un archivo vacío.
 */
export async function sendCsvExport(
  res: Response,
  datasetName: string,
  chunks: AsyncGenerator<string>,
): Promise<void> {
  res.status(HttpStatus.OK);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', csvContentDisposition(datasetName));
  res.setHeader('Cache-Control', 'no-store');

  try {
    for await (const chunk of chunks) {
      if (!res.write(chunk)) await once(res, 'drain');
    }
    res.end();
  } catch (error) {
    // Las cabeceras ya salieron: no queda forma de responder un error. Se corta la conexión para
    // que el navegador no guarde un archivo a medias como si estuviera completo.
    res.destroy(error instanceof Error ? error : undefined);
  }
}

/**
 * `Content-Disposition` con el nombre del catálogo. `filename` lleva una versión ASCII para
 * navegadores viejos y `filename*` el nombre real con acentos (RFC 6266).
 */
export function csvContentDisposition(datasetName: string, extension = 'csv'): string {
  const base = datasetName.trim() || 'dataset';
  const ascii = base
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\w .-]/g, '_');
  return `attachment; filename="${ascii}.${extension}"; filename*=UTF-8''${encodeURIComponent(`${base}.${extension}`)}`;
}

/**
 * La exportación con imágenes: el ZIP sale tal como se va armando. Si algo falla a la mitad, la
 * conexión se corta para que el navegador no guarde un ZIP incompleto como si estuviera bien.
 */
export async function sendZipExport(
  res: Response,
  datasetName: string,
  stream: Readable,
): Promise<void> {
  res.status(HttpStatus.OK);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', csvContentDisposition(datasetName, 'zip'));
  res.setHeader('Cache-Control', 'no-store');

  try {
    await pipeline(stream, res);
  } catch (error) {
    res.destroy(error instanceof Error ? error : undefined);
  }
}
