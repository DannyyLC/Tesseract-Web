/**
 * Funciones obligatorias de una tool: las que tienen `isRequired` en el catálogo
 * (`tool_functions`). La tool no funciona sin ellas, así que no se muestran en el panel (no
 * hay nada que decidir) y el gateway las agrega siempre a las funciones habilitadas: al crear
 * la tool y al armar las de cada agente, aunque su lista de funciones las quite.
 *
 * Hoy la única es `scheduled_events.responder_evento`: cuando vence un evento es la única
 * forma en que el agente actúa (mandar un mensaje o decidir no mandarlo).
 */
interface CatalogFunctionLike {
  functionName: string;
  isRequired?: boolean | null;
}

/** Las funciones que el usuario puede elegir: todas menos las obligatorias. */
export function userSelectableFunctions<T extends CatalogFunctionLike>(
  functions: readonly T[],
): T[] {
  return functions.filter((fn) => !fn.isRequired);
}

/**
 * La lista de funciones habilitadas más las obligatorias del catálogo que le falten, sin
 * duplicados y respetando el orden original.
 */
export function withRequiredFunctions(
  catalogFunctions: readonly CatalogFunctionLike[],
  enabled: readonly string[],
): string[] {
  const missing = catalogFunctions
    .filter((fn) => fn.isRequired && !enabled.includes(fn.functionName))
    .map((fn) => fn.functionName);
  return [...enabled, ...missing];
}
