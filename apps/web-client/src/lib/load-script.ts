/** Una promesa por URL: montar dos veces el mismo componente no inserta el script dos veces. */
const pending = new Map<string, Promise<void>>();

/**
 * Carga un script externo una sola vez y resuelve cuando terminó de ejecutarse. Si falla, se
 * olvida la promesa para que el siguiente intento vuelva a probar (p. ej. tras perder la red).
 */
export function loadScript(src: string): Promise<void> {
  const cached = pending.get(src);
  if (cached) return cached;

  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      pending.delete(src);
      script.remove();
      reject(new Error(`No se pudo cargar ${src}`));
    };
    document.head.appendChild(script);
  });

  pending.set(src, promise);
  return promise;
}
