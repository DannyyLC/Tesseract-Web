/**
 * Descarga un archivo del Gateway navegando a su URL, sin pasarlo por la memoria de la página.
 *
 * La sesión va en una cookie, así que viaja sola. El Gateway responde con
 * `Content-Disposition: attachment`, de modo que el navegador guarda el archivo y la página se
 * queda donde estaba. Es lo que permite bajar un catálogo con miles de imágenes: cargarlo en un
 * blob, como se hacía con el CSV, lo metería entero en memoria.
 */
export function downloadFromUrl(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
