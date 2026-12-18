/**
 * Fuente de verdad de los datos del seed global (modelos LLM, catálogo de tools y templates de
 * notificación). Sin lógica de Prisma a propósito: la consumen tanto `seed.ts` (local, vía Prisma
 * Client) como `generate-seed-sql.ts` (produce el `.sql` que se corre a mano en prod, igual que
 * las migraciones — ver docs/manuals/migraciones-gcp.md). Un solo lugar donde cambiar un precio o
 * agregar una tool; los dos consumidores nunca pueden desincronizarse entre sí.
 */

export const MODEL_EFFECTIVE_FROM = new Date('2026-01-01T00:00:00.000Z');

export type LlmModelSeed = {
  provider: string;
  modelName: string;
  tier: 'BASIC' | 'STANDARD' | 'PREMIUM';
  category: string;
  inputPricePer1m: number;
  outputPricePer1m: number;
  contextWindow: number;
  recommendedMaxTokens: number;
  /** Tope de salida por llamada, de la documentación del proveedor. Nunca mayor que contextWindow. */
  maxOutputTokens: number;
  /**
   * Caché de prompts. Sin `promptCache` el modelo queda sin caché (precios en NULL). Las reglas
   * (escritura solo si el proveedor la cobra) son las de `llmModelCatalogProblems`.
   */
  promptCache?: { readPricePer1m: number; writePricePer1m?: number };
  /** Default `true` (el de la columna). Los Claude 5.5 rechazan cualquier temperature. */
  supportsTemperature?: boolean;
  /** `model_params` aceptados: `{ param: [valores] }`, lista vacía = cualquier valor. */
  allowedParams?: Record<string, string[]>;
};

/** Columnas de caché de un modelo del seed, igual para `seed.ts` y `generate-seed-sql.ts`. */
export function promptCacheColumns(model: LlmModelSeed): {
  supportsPromptCache: boolean;
  cacheReadPricePer1m: number | null;
  cacheWritePricePer1m: number | null;
} {
  return {
    supportsPromptCache: model.promptCache !== undefined,
    cacheReadPricePer1m: model.promptCache?.readPricePer1m ?? null,
    cacheWritePricePer1m: model.promptCache?.writePricePer1m ?? null,
  };
}

export type ToolFunctionSeed = {
  functionName: string;
  displayName: string;
  description: string;
  icon: string;
  category: string;
  dangerLevel: 'SAFE' | 'WARNING' | 'DANGER';
  oauthScopes?: string[];
  /** La tool no funciona sin ella: no se ofrece para elegir y siempre va habilitada. */
  isRequired?: boolean;
};

export type ToolCatalogSeed = {
  toolName: string;
  displayName: string;
  description: string;
  provider: string;
  category: string;
  icon: string;
  isActive: boolean;
  isInBeta: boolean;
  functions: ToolFunctionSeed[];
};

// Solo plantillas reusables (kind: TEMPLATE, el default de la columna). Los anuncios del
// super admin (kind: ANNOUNCEMENT) se crean uno por uno desde /admin y nunca se siembran aquí.
export type NotificationSeed = {
  code: string;
  version: number;
  titleTemplate: string;
  messageTemplate: string;
  targetRoles: string[];
  isActive: boolean;
};

export const llmModels: LlmModelSeed[] = [
  // Catálogo vigente (octubre 2026). Sin modelos con fecha de retiro: gpt-4o, gpt-4o-mini,
  // gpt-4-turbo, o1, Claude 3 y Gemini 1.5 ya no se siembran; un seed que los incluyera los
  // reactivaría (el upsert pone isActive = true).
  //
  // gpt-5.4-mini y gpt-5.6-luna siguen porque los usan workflows de clientes (rgm.json y
  // workflow-config.json); sin ellos en la BD el validador rechaza esos workflows al guardar.
  {
    provider: 'openai',
    modelName: 'gpt-6-luna',
    tier: 'BASIC',
    category: 'chat',
    inputPricePer1m: 0.1,
    outputPricePer1m: 0.5,
    contextWindow: 1050000,
    recommendedMaxTokens: 128000,
    maxOutputTokens: 128000,
    allowedParams: { reasoning_effort: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] },
  },
  {
    provider: 'openai',
    modelName: 'gpt-6.1-sol',
    tier: 'STANDARD',
    category: 'chat',
    inputPricePer1m: 2.0,
    outputPricePer1m: 10.0,
    contextWindow: 1050000,
    recommendedMaxTokens: 128000,
    maxOutputTokens: 128000,
    // No acepta "none" (verificado contra OpenAI en octubre 2026).
    allowedParams: { reasoning_effort: ['low', 'medium', 'high', 'xhigh'] },
  },
  {
    provider: 'openai',
    modelName: 'gpt-5.4-mini',
    tier: 'BASIC',
    category: 'chat',
    inputPricePer1m: 0.75,
    outputPricePer1m: 4.5,
    contextWindow: 400000,
    recommendedMaxTokens: 128000,
    maxOutputTokens: 128000,
    allowedParams: { reasoning_effort: ['none', 'low', 'medium', 'high', 'xhigh'] },
  },
  {
    provider: 'openai',
    modelName: 'gpt-5.6-luna',
    tier: 'STANDARD',
    category: 'chat',
    inputPricePer1m: 0.2,
    outputPricePer1m: 1.2,
    contextWindow: 1050000,
    recommendedMaxTokens: 128000,
    maxOutputTokens: 128000,
    allowedParams: { reasoning_effort: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] },
  },
  {
    provider: 'anthropic',
    modelName: 'claude-haiku-5-5',
    tier: 'BASIC',
    category: 'chat',
    inputPricePer1m: 0.1,
    outputPricePer1m: 0.5,
    contextWindow: 1000000,
    recommendedMaxTokens: 128000,
    maxOutputTokens: 128000,
    supportsTemperature: false,
  },
  {
    provider: 'anthropic',
    modelName: 'claude-sonnet-5-5',
    tier: 'STANDARD',
    category: 'chat',
    inputPricePer1m: 2.0,
    outputPricePer1m: 10.0,
    contextWindow: 1000000,
    recommendedMaxTokens: 128000,
    maxOutputTokens: 128000,
    supportsTemperature: false,
  },
  {
    provider: 'anthropic',
    modelName: 'claude-opus-5-5',
    tier: 'PREMIUM',
    category: 'chat',
    inputPricePer1m: 4.0,
    outputPricePer1m: 20.0,
    contextWindow: 1000000,
    recommendedMaxTokens: 128000,
    maxOutputTokens: 128000,
    supportsTemperature: false,
  },
];

export const toolCatalogs: ToolCatalogSeed[] = [
  {
    toolName: 'calculator',
    displayName: 'Calculator',
    description:
      'Herramienta de calculo matematico. Soporta operaciones basicas, porcentajes y conversiones de moneda.',
    provider: 'none',
    category: 'utility',
    icon: 'mdi:calculator',
    isActive: true,
    isInBeta: false,
    functions: [
      {
        functionName: 'calculator',
        displayName: 'Calcular expresion',
        description:
          'Evalua expresiones matematicas de forma segura. Soporta +, -, *, /, parentesis, decimales, modulo y potencias.',
        icon: 'mdi:calculator-variant-outline',
        category: 'calculation',
        dangerLevel: 'SAFE',
      },
      {
        functionName: 'percentage',
        displayName: 'Calcular porcentaje',
        description: 'Calcula el porcentaje de un valor.',
        icon: 'mdi:percent-outline',
        category: 'calculation',
        dangerLevel: 'SAFE',
      },
      {
        functionName: 'currency_convert',
        displayName: 'Convertir moneda',
        description: 'Convierte entre monedas (version mock para testing).',
        icon: 'mdi:cash-multiple',
        category: 'conversion',
        dangerLevel: 'SAFE',
      },
    ],
  },
  {
    toolName: 'human_handoff',
    displayName: 'Human Handoff',
    description:
      'Escala la conversacion para atencion humana cuando el agente detecta que se requiere un miembro de la organizacion.',
    provider: 'none',
    category: 'escalation',
    icon: 'mdi:account-arrow-up',
    isActive: true,
    isInBeta: false,
    functions: [
      {
        functionName: 'request_human_handoff',
        displayName: 'Solicitar intervencion humana',
        description:
          'Marca la conversacion para Human in the Loop y notifica a miembros de la organizacion.',
        icon: 'mdi:account-arrow-up-outline',
        category: 'escalation',
        dangerLevel: 'SAFE',
      },
      {
        functionName: 'activate_human_intervention',
        displayName: 'Activar intervencion humana (determinista)',
        description:
          'Igual que "Solicitar intervencion humana", pero invocada desde un nodo del workflow en vez de por decision del LLM: pausa la IA de inmediato y notifica al equipo.',
        icon: 'mdi:account-arrow-up-outline',
        category: 'escalation',
        dangerLevel: 'SAFE',
      },
    ],
  },
  {
    toolName: 'send_bulk_whatsapp',
    displayName: 'WhatsApp Outbound',
    description:
      'Envia mensajes de plantilla de WhatsApp a multiples destinatarios usando templates pre-aprobados por Meta.',
    provider: 'platform',
    category: 'messaging',
    icon: 'logos:whatsapp-icon',
    isActive: true,
    isInBeta: false,
    functions: [
      {
        functionName: 'send_bulk_whatsapp',
        displayName: 'Enviar mensajes masivos',
        description:
          'Envia mensajes de plantilla de WhatsApp a una lista de destinatarios. El numero remitente siempre es determinado por el sistema.',
        icon: 'mdi:whatsapp',
        category: 'write',
        dangerLevel: 'WARNING',
      },
    ],
  },
  {
    toolName: 'http_request',
    displayName: 'HTTP Request',
    description:
      'Consulta cualquier API REST. La URL base, los métodos permitidos y los headers viven en la configuración de la instancia; el modelo solo elige el path y los parámetros.',
    provider: 'none',
    category: 'utility',
    icon: 'mdi:api',
    isActive: true,
    isInBeta: false,
    functions: [
      {
        functionName: 'http_request',
        displayName: 'Petición HTTP',
        description:
          'Ejecuta una petición HTTP (GET, POST, PUT, PATCH o DELETE) contra la API configurada y devuelve la respuesta.',
        icon: 'mdi:api',
        category: 'read',
        dangerLevel: 'WARNING',
      },
    ],
  },
  {
    // Los nombres de funcion son ESTATICOS a proposito. El registry de agents les agrega el
    // sufijo del displayName de cada instancia (search_dataset -> search_dataset_Datos_Vehiculos),
    // asi que un solo juego de funciones sirve para todos los datasets y `allowedFunctions` sigue
    // funcionando sin tocarse. Lo que cambia por instancia es el esquema de argumentos, que se
    // genera de las columnas del dataset al construir el payload.
    toolName: 'dataset',
    displayName: 'Datos propios',
    description:
      'Consulta los catalogos que la organizacion captura en Tesseract: productos, vehiculos, servicios o cualquier tabla propia.',
    provider: 'platform',
    category: 'data',
    icon: 'mdi:database-search',
    isActive: true,
    isInBeta: false,
    functions: [
      {
        functionName: 'search_dataset',
        displayName: 'Buscar en el catalogo',
        description:
          'Busca filas del catalogo combinando filtros por columna y texto libre. Devuelve el total de coincidencias y las primeras filas.',
        icon: 'mdi:table-search',
        category: 'read',
        dangerLevel: 'SAFE',
      },
      {
        functionName: 'get_dataset_item',
        displayName: 'Ver una ficha completa',
        description: 'Devuelve todos los datos de una fila del catalogo a partir de su id.',
        icon: 'mdi:card-account-details-outline',
        category: 'read',
        dangerLevel: 'SAFE',
      },
      {
        functionName: 'list_dataset_values',
        displayName: 'Listar valores de una columna',
        description:
          'Devuelve los valores distintos de una columna con su conteo. Sirve para responder que opciones existen cuando son demasiadas para caber en la firma de la busqueda.',
        icon: 'mdi:format-list-bulleted',
        category: 'read',
        dangerLevel: 'SAFE',
      },
      {
        // Obligatoria para que llegue tambien a las instancias creadas antes de que existiera
        // (su `allowedFunctions` no la nombra). Solo aparece en catalogos con columnas de imagen.
        functionName: 'send_dataset_image',
        displayName: 'Enviar una imagen del catalogo',
        description:
          'Envia al cliente la imagen de una fila del catalogo, despues de la respuesta. Solo existe en catalogos con columnas de imagen.',
        icon: 'mdi:image-move',
        category: 'write',
        dangerLevel: 'SAFE',
        isRequired: true,
      },
    ],
  },
  {
    // Tool especial del sistema, como `dataset`: una instancia por workflow (con la plantilla de
    // cada canal en su `config`) y se asigna por agente. El alcance a la conversación lo da un
    // token firmado por el Gateway; el modelo nunca elige la conversación.
    // Ver docs/plans/eventos-programados.md.
    toolName: 'scheduled_events',
    displayName: 'Eventos programados',
    description:
      'Permite al agente programar seguimientos y recordatorios en la conversacion, y responderlos cuando llegan.',
    provider: 'platform',
    category: 'productivity',
    icon: 'mdi:calendar-clock',
    isActive: true,
    isInBeta: false,
    functions: [
      {
        functionName: 'listar_eventos',
        displayName: 'Listar eventos',
        description: 'Lista los eventos pendientes de la conversacion.',
        icon: 'mdi:format-list-bulleted',
        category: 'read',
        dangerLevel: 'SAFE',
      },
      {
        functionName: 'crear_evento',
        displayName: 'Crear evento',
        description: 'Programa un seguimiento o recordatorio en la conversacion.',
        icon: 'mdi:calendar-plus',
        category: 'write',
        dangerLevel: 'SAFE',
      },
      {
        functionName: 'editar_evento',
        displayName: 'Editar evento',
        description: 'Cambia la fecha o la nota de un evento pendiente.',
        icon: 'mdi:calendar-edit',
        category: 'write',
        dangerLevel: 'SAFE',
      },
      {
        functionName: 'eliminar_evento',
        displayName: 'Eliminar evento',
        description: 'Elimina un evento pendiente de la conversacion.',
        icon: 'mdi:calendar-remove',
        category: 'delete',
        dangerLevel: 'SAFE',
      },
      {
        functionName: 'responder_evento',
        displayName: 'Responder evento',
        description:
          'Unica salida cuando un evento despierta al agente: enviar un mensaje, llenar la plantilla o no enviar nada.',
        icon: 'mdi:send-clock',
        category: 'write',
        dangerLevel: 'SAFE',
        isRequired: true,
      },
    ],
  },
  {
    toolName: 'google_calendar',
    displayName: 'Google Calendar',
    description: 'Gestion de agenda y eventos en Google Calendar.',
    provider: 'google',
    category: 'productivity',
    icon: 'logos:google-calendar',
    isActive: true,
    isInBeta: false,
    functions: [
      {
        functionName: 'check_calendar_availability',
        displayName: 'Verificar disponibilidad',
        description: 'Verifica si un horario esta disponible en el calendario.',
        icon: 'mdi:calendar-check-outline',
        category: 'read',
        dangerLevel: 'SAFE',
        oauthScopes: ['https://www.googleapis.com/auth/calendar.events.freebusy'],
      },
      {
        functionName: 'create_calendar_event',
        displayName: 'Crear evento',
        description: 'Crea un nuevo evento en Google Calendar.',
        icon: 'mdi:calendar-plus',
        category: 'write',
        dangerLevel: 'SAFE',
        oauthScopes: ['https://www.googleapis.com/auth/calendar.events'],
      },
      {
        functionName: 'list_calendar_events',
        displayName: 'Listar eventos',
        description: 'Lista eventos en un rango de fechas.',
        icon: 'mdi:calendar-month-outline',
        category: 'read',
        dangerLevel: 'SAFE',
        oauthScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
      },
      {
        functionName: 'update_calendar_event',
        displayName: 'Actualizar evento',
        description: 'Actualiza un evento existente en Google Calendar.',
        icon: 'mdi:calendar-edit',
        category: 'write',
        dangerLevel: 'WARNING',
        oauthScopes: ['https://www.googleapis.com/auth/calendar.events'],
      },
      {
        functionName: 'delete_calendar_event',
        displayName: 'Eliminar evento',
        description: 'Elimina un evento de Google Calendar.',
        icon: 'mdi:calendar-remove',
        category: 'delete',
        dangerLevel: 'DANGER',
        oauthScopes: ['https://www.googleapis.com/auth/calendar.events'],
      },
      {
        functionName: 'get_calendar_event_details',
        displayName: 'Obtener detalle de evento',
        description: 'Obtiene los detalles completos de un evento.',
        icon: 'mdi:calendar-text-outline',
        category: 'read',
        dangerLevel: 'SAFE',
        oauthScopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
      },
    ],
  },
  {
    toolName: 'google_sheets',
    displayName: 'Google Sheets',
    description: 'Gestión y manipulación de hojas de cálculo en Google Sheets.',
    provider: 'google',
    category: 'productivity',
    icon: 'selfhst:google-sheets',
    isActive: true,
    isInBeta: false,
    functions: [
      {
        functionName: 'read_sheet',
        displayName: 'Leer hoja de cálculo',
        description: 'Lee datos de una hoja de cálculo en Google Sheets.',
        icon: 'mdi:table-search',
        category: 'read',
        dangerLevel: 'SAFE',
        oauthScopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
      },
      {
        functionName: 'append_row',
        displayName: 'Añadir fila',
        description: 'Añade una fila al final de una hoja de cálculo.',
        icon: 'mdi:table-row-plus-after',
        category: 'write',
        dangerLevel: 'SAFE',
        oauthScopes: ['https://www.googleapis.com/auth/spreadsheets'],
      },
      {
        functionName: 'update_sheet_range',
        displayName: 'Actualizar rango',
        description: 'Actualiza o sobrescribe un rango de celdas.',
        icon: 'mdi:table-edit',
        category: 'write',
        dangerLevel: 'WARNING',
        oauthScopes: ['https://www.googleapis.com/auth/spreadsheets'],
      },
      {
        functionName: 'create_spreadsheet',
        displayName: 'Crear spreadsheet',
        description: 'Crea un nuevo archivo de hoja de cálculo.',
        icon: 'mdi:file-table-outline',
        category: 'write',
        dangerLevel: 'SAFE',
        oauthScopes: ['https://www.googleapis.com/auth/spreadsheets'],
      },
      {
        functionName: 'add_sheet',
        displayName: 'Añadir pestaña',
        description: 'Añade una nueva pestaña dentro del spreadsheet.',
        icon: 'mdi:tab-plus',
        category: 'write',
        dangerLevel: 'SAFE',
        oauthScopes: ['https://www.googleapis.com/auth/spreadsheets'],
      },
      {
        functionName: 'delete_sheet',
        displayName: 'Eliminar pestaña',
        description: 'Elimina una pestaña completa del spreadsheet.',
        icon: 'mdi:tab-remove',
        category: 'delete',
        dangerLevel: 'DANGER',
        oauthScopes: ['https://www.googleapis.com/auth/spreadsheets'],
      },
      {
        functionName: 'clear_sheet_range',
        displayName: 'Limpiar rango',
        description: 'Limpia el contenido de un rango.',
        icon: 'mdi:eraser',
        category: 'delete',
        dangerLevel: 'DANGER',
        oauthScopes: ['https://www.googleapis.com/auth/spreadsheets'],
      },
      {
        functionName: 'format_cells',
        displayName: 'Formatear celdas',
        description: 'Aplica formatos (color, estilos, etc) a un rango.',
        icon: 'mdi:format-paint',
        category: 'write',
        dangerLevel: 'SAFE',
        oauthScopes: ['https://www.googleapis.com/auth/spreadsheets'],
      },
    ],
  },
];

export const notifications: NotificationSeed[] = [
  {
    code: '0000-0001',
    version: 1,
    titleTemplate: 'Subscripcion',
    messageTemplate:
      'Felicidades, de ahora en adelante cuentas con la subscripcion %s, la cual comienza hoy %s. El proximo pago se realizara automaticamente el %s en caso de que desee continuar con los beneficios del paquete. Estamos muy contentos de tenerte en nuestra aplicacion ya que formas parte fundamental de ella. Gracias por tu confianza.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0010',
    version: 1,
    titleTemplate: 'Invitacion De Email.',
    messageTemplate:
      'La invitacion para %s fue exitosamente enviada, tan pronto como el email invitado acepte la invitacion, te lo haremos saber a traves de una notificacion.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0011',
    version: 1,
    titleTemplate: 'Cancelacion De Invitacion.',
    messageTemplate:
      'La invitacion para %s ha sido reenviada exitosamente, por favor revisa tu correo electronico.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0100',
    version: 1,
    titleTemplate: 'Cancelacion De Subscripcion.',
    messageTemplate:
      'La subscripcion %s ha sido cancelada. Muchas gracias por la preferencia, sigue disfrutando nuestros servicios en el plan free.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0101',
    version: 1,
    titleTemplate: 'Cambio De Subscripcion.',
    messageTemplate:
      'La subscripcion %s ha sido cambiada (aun asi los beneficios de esta no seran cancelados hasta el inicio de la siguiente subscripcion). Muchas gracias por la preferencia, sigue disfrutando nuestros servicios en el plan %s a partir de %s al %s.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0110',
    version: 1,
    titleTemplate: 'Aviso De Creditos Bajos.',
    messageTemplate: 'Tu organizacion tiene pocos creditos disponibles. Te quedan %s creditos.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0111',
    version: 1,
    titleTemplate: 'Reenvio De Invitacion.',
    messageTemplate:
      'La invitacion para %s ha sido exitosamente reenviada, una vez que sea aceptada recibiras una notificacion.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0112',
    version: 1,
    titleTemplate: 'Sin Creditos Disponibles.',
    messageTemplate:
      'Tu organizacion se ha quedado sin creditos disponibles. Adquiere creditos o actualiza tu plan para continuar ejecutando workflows.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0113',
    version: 1,
    titleTemplate: 'Limite De Overage Alcanzado.',
    messageTemplate:
      'No se puede ejecutar el workflow porque se alcanzo el limite de overage (%s/%s).',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0114',
    version: 1,
    titleTemplate: 'Intervencion Humana Requerida.',
    messageTemplate: 'La conversacion %s del workflow %s requiere atencion humana. Motivo: %s.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0115',
    version: 1,
    titleTemplate: 'Conversacion Requiere Seguimiento.',
    messageTemplate:
      'La conversacion %s del workflow %s quedo marcada para seguimiento. Motivo: %s.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0116',
    version: 1,
    titleTemplate: 'Integracion Sin Acceso.',
    messageTemplate:
      'La integracion %s (%s) perdio el acceso y tu agente ya no puede usarla. Alguien revoco el permiso o cambio la contrasena de la cuenta. La conecto %s; para restablecerla hay que volver a conectarla desde Integraciones.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0117',
    version: 1,
    titleTemplate: 'Pago Fallido.',
    messageTemplate:
      'No pudimos cobrar tu suscripcion. Tienes %s dias para actualizar tu metodo de pago antes de que se suspenda la ejecucion de tus workflows.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0118',
    version: 1,
    titleTemplate: 'Servicio Suspendido Por Falta De Pago.',
    messageTemplate:
      'Tu suscripcion sigue sin pagarse y ya no puedes ejecutar workflows. Tu saldo de creditos no se perdio: se reactivara en cuanto actualices tu metodo de pago.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-0119',
    version: 1,
    titleTemplate: 'Recarga De Creditos.',
    messageTemplate: 'Se agregaron %s creditos a tu organizacion tras tu compra.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
  {
    code: '0000-1000',
    version: 1,
    titleTemplate: 'Aceptacion De Invitacion.',
    messageTemplate:
      'La invitacion para %s ha sido exitosamente procesada y aceptada por lo que ahora es parte de tu organizacion. Puedes gestionar su informacion desde el panel de administracion.',
    targetRoles: ['OWNER', 'ADMIN'],
    isActive: true,
  },
];
