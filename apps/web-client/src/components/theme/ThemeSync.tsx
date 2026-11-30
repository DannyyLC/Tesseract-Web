'use client';

import { useLayoutEffect } from 'react';
import { applyStoredTheme } from '@/lib/theme';

/**
 * Reaplica el tema cada vez que se monta el layout raíz (ver `applyStoredTheme`). En la primera
 * carga no cambia nada: el script de <head> ya lo puso. `useLayoutEffect` para que corra antes de
 * pintar y no se alcance a ver el tema claro.
 */
export function ThemeSync({ locale }: { locale: string }) {
  // Depende del idioma por si el layout solo se re-renderiza en vez de montarse de nuevo.
  useLayoutEffect(() => {
    applyStoredTheme();
  }, [locale]);
  return null;
}
