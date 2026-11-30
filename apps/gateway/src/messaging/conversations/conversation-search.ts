import { Prisma } from '@tesseract/database';

/** Menos que esto no filtra nada útil y obliga a recorrer todas las conversaciones. */
export const MIN_SEARCH_LENGTH = 2;
/** Tope defensivo: ningún identificador real se acerca, y evita `ILIKE` con textos enormes. */
export const MAX_SEARCH_LENGTH = 100;

/**
 * Dígitos con los que se busca un teléfono. Un número mexicano llega guardado como `+52…` o
 * `+521…` (con o sin el `1` de móvil, según quién lo escribió), y la persona lo teclea como le
 * da la gana: "449 123 4567", "+52 1 449…". Los últimos 10 dígitos son el número nacional en
 * cualquiera de esas formas, así que un `contains` sobre ellos encuentra todas.
 */
const PHONE_TAIL_LENGTH = 10;

/** Solo dígitos y los separadores con que se escribe un teléfono (o un PSID/chat id). */
const NUMERIC_QUERY = /^\+?[\d\s\-().]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Limpia el término que llega por query string. Devuelve `undefined` si no alcanza para
 * buscar, que el llamador trata igual que "sin búsqueda".
 */
export function normalizeConversationSearch(raw: string | null | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const term = raw.trim().slice(0, MAX_SEARCH_LENGTH);
  return term.length >= MIN_SEARCH_LENGTH ? term : undefined;
}

const icontains = (value: string) => ({ contains: value, mode: 'insensitive' as const });

/**
 * Filtro del buscador del listado de conversaciones.
 *
 * Busca por el identificador del interlocutor, no por el contenido de los mensajes. Cada canal
 * guarda ese identificador en un lugar distinto:
 *
 * - WhatsApp: el teléfono del cliente (`phoneNumberSender`, y `endUser.phoneNumber`).
 * - Messenger: el PSID (`messengerSenderId`); el nombre del remitente vive en `endUser.name`.
 * - Telegram: el nombre en `endUser.name` y el chat id dentro de `endUser.externalId`
 *   (`telegram:<bot>:<chatId>`, ver `telegramExternalId`); el `contains` lo encuentra.
 * - Panel: el usuario interno que la abrió (`user.name`, `user.email`).
 * - Web / API: `endUser.email` y `endUser.externalId` (el id del sistema del cliente).
 *
 * Los campos de nombre, email y título se buscan en todos los canales: cada columna solo está
 * llena en los canales que la usan, así que no hace falta acotarlos por `channel`. Lo único que
 * depende de la forma del término son los campos numéricos.
 *
 * Al agregar un canal, su identificador va en los campos de texto o en los numéricos, y el
 * placeholder del buscador en el front (`SEARCH_PLACEHOLDER_KEYS`) dice qué se puede buscar.
 */
export function buildConversationSearchWhere(term: string): Prisma.ConversationWhereInput {
  const textFields: Prisma.ConversationWhereInput[] = [
    { title: icontains(term) },
    { endUser: { is: { name: icontains(term) } } },
    { endUser: { is: { email: icontains(term) } } },
    { endUser: { is: { externalId: icontains(term) } } },
    { user: { is: { name: icontains(term) } } },
    { user: { is: { email: icontains(term) } } },
  ];

  const or = [...textFields];

  if (NUMERIC_QUERY.test(term)) {
    const digits = term.replace(/\D/g, '');
    if (digits.length >= MIN_SEARCH_LENGTH) {
      const phoneTail = digits.slice(-PHONE_TAIL_LENGTH);
      or.push(
        { phoneNumberSender: { contains: phoneTail } },
        { endUser: { is: { phoneNumber: { contains: phoneTail } } } },
        // El PSID no tiene lada: se busca con todos sus dígitos.
        { messengerSenderId: { contains: digits } },
      );
    }
  }

  // Pegar el id de una conversación (de un log, de soporte) la encuentra directo.
  if (UUID.test(term)) {
    or.push({ id: term.toLowerCase() });
  }

  return { OR: or };
}
