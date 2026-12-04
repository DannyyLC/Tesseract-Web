import { BadRequestException } from '@nestjs/common';
import { Request, Response } from 'express';
import { Readable } from 'stream';

/**
 * El archivo que mandó el navegador como cuerpo binario (`application/octet-stream`).
 *
 * El parser de `main.ts` ya cortó la lectura si se pasaba del tope, así que aquí solo queda
 * comprobar que llegó algo. Con otro `Content-Type` el cuerpo no se parsea y llega vacío.
 */
export function uploadedImageOf(req: Request): Buffer {
  const body: unknown = req.body;
  if (!Buffer.isBuffer(body) || body.length === 0) {
    throw new BadRequestException('No llegó ningún archivo');
  }
  return body;
}

/**
 * Sirve una imagen guardada.
 *
 * Las cabeceras se fijan antes de que llegue el primer byte, pero no se envían hasta entonces: si
 * GCS responde que el objeto no existe, todavía se puede contestar un 404 limpio en lugar de cortar
 * una respuesta a medias. `nosniff` impide que el navegador la interprete como otra cosa que una
 * imagen, aunque alguien lograra colar bytes raros (no debería: todo se vuelve a generar al subir).
 */
export function sendStoredImage(res: Response, stream: Readable): void {
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  // Privada: lleva datos de una organización y no debe quedar en cachés compartidas. Inmutable:
  // la URL incluye el id de la imagen, que cambia cuando la imagen se reemplaza.
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');

  stream.once('error', () => {
    if (!res.headersSent) {
      res.removeHeader('Cache-Control');
      res.status(404).json({ success: false, message: 'Imagen no encontrada' });
    } else {
      res.destroy();
    }
  });

  stream.pipe(res);
}
