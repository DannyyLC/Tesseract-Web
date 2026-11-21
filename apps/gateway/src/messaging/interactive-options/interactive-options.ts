/**
 * Opciones que el agente ofrece al cliente y cómo salen por cada canal.
 *
 * El agente las escribe al final de su respuesta con este formato, que se le enseña en el
 * prompt del workflow (no se inyecta nada automático):
 *
 *   [[opciones: Agendar cita || Ver precios || Hablar con asesor]]
 *   [[opciones: Mantenimiento 20,000 km :: Incluye frenos y suspensión || Afinación]]
 *
 * - `||` separa opciones y `::` separa el título de una descripción opcional. Se eligieron
 *   dobles porque un `|` o un `:` sueltos aparecen en texto normal ("9:00", "Lun | Mar").
 * - El bloque SIEMPRE se quita del texto, en cualquier canal y con la bandera prendida o
 *   apagada: el cliente nunca ve la marca cruda.
 * - Solo se convierte en botones/lista si el workflow tiene `config.whatsappButtons` y la
 *   conversación es de WhatsApp. En cualquier otro caso las opciones salen como lista
 *   numerada en el mismo texto. Esa es la barrera real: el prompt no decide nada.
 */

export interface InteractiveOption {
  /** Estable dentro del mensaje: es lo que WhatsApp devuelve en `button_reply.id`. */
  id: string;
  title: string;
  description?: string;
}

export interface InteractiveMessage {
  kind: 'buttons' | 'list';
  body: string;
  options: InteractiveOption[];
}

export interface AssistantOutput {
  /**
   * Lo que se guarda en el historial y lo que se envía si no hay interactivo: el texto con
   * las opciones numeradas. Aun cuando salen como botones se guarda así, para que el panel
   * muestre qué se ofreció y el LLM recuerde sus propias opciones en el siguiente turno.
   */
  content: string;
  /** Presente solo cuando las opciones salen como botones o lista de WhatsApp. */
  interactive?: InteractiveMessage;
}

/** Límites de la Cloud API de WhatsApp (YCloud reenvía los mismos). */
export const WHATSAPP_LIMITS = {
  maxButtons: 3,
  buttonTitle: 20,
  maxListRows: 10,
  listRowTitle: 24,
  listRowDescription: 72,
  body: 1024,
  listButtonLabel: 20,
} as const;

/** Texto del botón que abre la lista. Fijo en español, como los demás textos del bot. */
export const LIST_BUTTON_LABEL = 'Ver opciones';
/** Cuerpo cuando el agente solo mandó opciones: WhatsApp exige un cuerpo no vacío. */
export const DEFAULT_OPTIONS_BODY = 'Elige una opción:';

const OPTION_SEPARATOR = '||';
const DESCRIPTION_SEPARATOR = '::';
/**
 * Abre con `[[opciones:` (o `[[options:`) y cierra con `]]`. Si el modelo se corta y no
 * cierra, el bloque llega hasta el final del texto: mejor perder el cierre que mostrarle al
 * cliente la marca a medias.
 */
const BLOCK = /\[\[\s*(?:opciones|options)\s*:([\s\S]*?)(?:\]\]|$)/gi;

/** Separa el texto del agente de su bloque de opciones. `options` vacío = no había bloque. */
export function extractOptions(text: string): { body: string; options: InteractiveOption[] } {
  if (!text) return { body: text, options: [] };

  let lastBlock: string | undefined;
  const body = text
    .replace(BLOCK, (_match, inner: string) => {
      lastBlock = inner;
      return '';
    })
    .trim();

  if (lastBlock === undefined) return { body: text, options: [] };

  // Si el modelo escribió más de un bloque, cuenta el último: es su decisión final. Los
  // demás igual se quitan del texto.
  const seen = new Set<string>();
  const options: InteractiveOption[] = [];
  for (const raw of lastBlock.split(OPTION_SEPARATOR)) {
    const separatorAt = raw.indexOf(DESCRIPTION_SEPARATOR);
    const title = (separatorAt === -1 ? raw : raw.slice(0, separatorAt)).trim();
    const description =
      separatorAt === -1 ? undefined : raw.slice(separatorAt + DESCRIPTION_SEPARATOR.length).trim();
    if (!title) continue;

    // WhatsApp rechaza títulos repetidos; dos opciones iguales tampoco le sirven al cliente.
    const key = title.toLocaleLowerCase('es');
    if (seen.has(key)) continue;
    seen.add(key);

    options.push({
      id: `opt_${options.length + 1}`,
      title,
      ...(description && { description }),
    });
  }

  return { body, options };
}

/**
 * El formato interactivo en que caben las opciones, o `null` si no caben en ninguno y hay
 * que mandarlas como texto. 1 a 3 cortas → botones (sin descripción); hasta 10 → lista.
 */
export function planInteractive(
  body: string,
  options: InteractiveOption[],
): InteractiveMessage | null {
  if (options.length === 0) return null;

  const finalBody = body || DEFAULT_OPTIONS_BODY;
  if (finalBody.length > WHATSAPP_LIMITS.body) return null;

  const fitsButtons =
    options.length <= WHATSAPP_LIMITS.maxButtons &&
    options.every((option) => option.title.length <= WHATSAPP_LIMITS.buttonTitle);
  if (fitsButtons) {
    // Los botones no tienen descripción: se descarta en vez de forzar una lista.
    return {
      kind: 'buttons',
      body: finalBody,
      options: options.map(({ id, title }) => ({ id, title })),
    };
  }

  const fitsList =
    options.length <= WHATSAPP_LIMITS.maxListRows &&
    options.every(
      (option) =>
        option.title.length <= WHATSAPP_LIMITS.listRowTitle &&
        (option.description ?? '').length <= WHATSAPP_LIMITS.listRowDescription,
    );
  if (fitsList) return { kind: 'list', body: finalBody, options };

  return null;
}

/** Las opciones como lista numerada debajo del texto: lo que ve un canal sin botones. */
export function renderOptionsAsText(body: string, options: InteractiveOption[]): string {
  if (options.length === 0) return body;
  const lines = options.map(
    (option, index) =>
      `${index + 1}. ${option.title}${option.description ? ` — ${option.description}` : ''}`,
  );
  return [body, lines.join('\n')].filter(Boolean).join('\n\n');
}

/**
 * Convierte la respuesta cruda del agente en lo que se guarda y se envía.
 *
 * `interactiveAllowed` lo decide quien conoce el canal y el workflow: solo WhatsApp con
 * `config.whatsappButtons` encendido.
 */
export function resolveAssistantOutput(
  raw: string,
  { interactiveAllowed }: { interactiveAllowed: boolean },
): AssistantOutput {
  const { body, options } = extractOptions(raw);
  if (options.length === 0) return { content: body };

  const content = renderOptionsAsText(body, options);
  const interactive = interactiveAllowed ? planInteractive(body, options) : null;
  return interactive ? { content, interactive } : { content };
}
