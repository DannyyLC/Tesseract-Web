/**
 * Puente entre el interceptor de Axios (fuera del árbol de React) y el modal que pide el código
 * del segundo factor.
 *
 * Cuando el backend responde que una acción crítica necesita confirmación
 * (`SECOND_FACTOR_REQUIRED`) o que el código no sirvió (`SECOND_FACTOR_INVALID`), el interceptor
 * pide el código por aquí y reintenta la misma petición con el header `X-Second-Factor`. Así
 * ninguna pantalla tiene que saber qué acciones son críticas: lo decide el backend.
 */

/** Códigos de error del backend (`ErrorCode` en el gateway). */
export const SUPER_ADMIN_2FA_REQUIRED = 'AUTH_1011';
export const SECOND_FACTOR_REQUIRED = 'AUTH_1012';
export const SECOND_FACTOR_INVALID = 'AUTH_1013';

export const SECOND_FACTOR_HEADER = 'X-Second-Factor';

export type SecondFactorReason = 'required' | 'invalid';

/** Devuelve el código tecleado, o `null` si la persona canceló. */
type SecondFactorPrompt = (reason: SecondFactorReason) => Promise<string | null>;

let prompt: SecondFactorPrompt | null = null;

/** Lo llama el modal al montarse; devuelve con qué darse de baja al desmontarse. */
export function registerSecondFactorPrompt(next: SecondFactorPrompt): () => void {
  prompt = next;
  return () => {
    if (prompt === next) prompt = null;
  };
}

export function hasSecondFactorPrompt(): boolean {
  return prompt !== null;
}

export function requestSecondFactor(reason: SecondFactorReason): Promise<string | null> {
  return prompt ? prompt(reason) : Promise.resolve(null);
}
