/**
 * Tema de la interfaz: claro, oscuro o el del sistema.
 *
 * La preferencia se guarda por dispositivo (como el idioma) y se traduce a `data-theme` en
 * <html>, que es lo único que leen tokens.css y la variante `dark:` de Tailwind. "Sistema" no
 * se guarda: es la ausencia de preferencia, y se resuelve con `prefers-color-scheme`.
 */

export type ThemePreference = 'light' | 'dark' | 'system';

export const THEME_PREFERENCES: readonly ThemePreference[] = ['light', 'dark', 'system'];

const STORAGE_KEY = 'theme';
const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)';

/** Avisa a los selectores de la misma pestaña (el evento `storage` solo llega a las demás). */
export const THEME_CHANGE_EVENT = 'tesseract:theme-change';

export function readThemePreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    // Almacenamiento bloqueado (modo privado estricto): se sigue al sistema.
    return 'system';
  }
}

export function setThemePreference(preference: ThemePreference): void {
  try {
    if (preference === 'system') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // Sin almacenamiento el cambio vale para esta visita.
  }
  applyTheme(preference);
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

function applyTheme(preference: ThemePreference): void {
  const dark =
    preference === 'dark' ||
    (preference === 'system' && window.matchMedia(SYSTEM_DARK_QUERY).matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

/**
 * Vuelve a poner en <html> el tema guardado. Hace falta porque el layout raíz cuelga de
 * `[locale]`: al cambiar de idioma se vuelve a montar, React toma de nuevo <html> y le quita los
 * atributos que él no puso, entre ellos el `data-theme` del script de arranque, que no vuelve a
 * correr. Sin esto la página quedaba en claro hasta refrescar.
 */
export function applyStoredTheme(): void {
  applyTheme(readThemePreference());
}

/**
 * Corre en <head> antes de que se pinte nada, para que la página no parpadee con el tema
 * equivocado. Repite la resolución de `setThemePreference` porque se ejecuta antes de que
 * cargue cualquier bundle. Además mantiene el tema al día si cambia el del sistema (con
 * "Sistema" elegido) o si se elige otro en una pestaña distinta.
 */
export const THEME_INIT_SCRIPT = `(function () {
  var key = ${JSON.stringify(STORAGE_KEY)};
  var query = window.matchMedia(${JSON.stringify(SYSTEM_DARK_QUERY)});
  function apply() {
    var stored = null;
    try { stored = localStorage.getItem(key); } catch (e) {}
    var dark = stored === 'dark' || (stored !== 'light' && query.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }
  apply();
  query.addEventListener('change', apply);
  window.addEventListener('storage', function (e) { if (e.key === key) apply(); });
})();`;
