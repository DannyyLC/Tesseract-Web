/**
 * Entrega un archivo descargado con el cliente HTTP al navegador, desde un blob temporal.
 *
 * Para endpoints que exigen el token de sesión: va en la cabecera, así que un `<a href>` directo
 * no sirve.
 */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}

/** Nombre de archivo para un catálogo, sin los caracteres que Windows no acepta. */
export function safeFileName(name: string, extension: string): string {
  return `${name.trim().replace(/[\\/:*?"<>|]/g, '_') || 'dataset'}.${extension}`;
}
