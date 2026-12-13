/**
 * Imágenes de los catálogos: una por celda, en las columnas de tipo `image`.
 *
 * Los topes viven aquí, y no solo en el Gateway, porque el navegador los necesita para avisar
 * **antes** de subir nada: un archivo que se va a rechazar por pesado no debe costarle al cliente
 * la espera de mandarlo. El Gateway vuelve a aplicarlos; lo que diga el navegador nunca cuenta.
 *
 * Son de la plataforma, iguales para todos: el catálogo se puede consultar desde cualquier canal y
 * WhatsApp es el más estricto (JPEG o PNG de hasta 5 MB). Cada imagen se vuelve a generar al
 * subirla, así que lo que se guarda siempre cabe en cualquier canal.
 */

/** Lo más que se acepta por archivo antes de procesarlo. Lo guardado pesa mucho menos. */
export const DATASET_IMAGE_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

/** Lado mayor, en píxeles, de la imagen que se guarda. Basta para verla bien en un teléfono. */
export const DATASET_IMAGE_MAX_DIMENSION = 1600;

/**
 * Píxeles máximos del archivo original. Un PNG de 1 MB puede declarar 30 000 × 30 000 píxeles y,
 * al abrirlo, ocupar gigas de memoria; este tope lo rechaza antes. 50 MP cubre la cámara de
 * cualquier teléfono.
 */
export const DATASET_IMAGE_MAX_INPUT_PIXELS = 50_000_000;

/** Formatos que se aceptan al subir. Se comprueban por contenido, no por extensión. */
export const DATASET_IMAGE_ACCEPTED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export const DATASET_IMAGE_ACCEPTED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'] as const;

/** Imágenes que el agente puede mandar en una sola respuesta. */
export const MAX_DATASET_IMAGES_PER_TURN = 5;

/** Nombre del CSV dentro del ZIP que genera la exportación. */
export const DATASET_EXPORT_CSV_NAME = 'datos.csv';

/** Carpeta de las imágenes dentro del ZIP. Es la única donde las busca la importación. */
export const DATASET_EXPORT_IMAGES_DIR = 'imagenes';

/**
 * Convierte lo que trae una celda (o el nombre de un archivo del paquete) en la clave con la que se
 * empatan: solo el nombre, en minúsculas.
 *
 * Acepta `foto.jpg` y `imagenes/foto.jpg`, porque las dos formas son naturales al escribirlo a
 * mano. Cualquier otra carpeta devuelve `null`: las imágenes se buscan solo en `imagenes/`, y
 * aceptar subcarpetas abriría la puerta a dos archivos distintos con el mismo nombre.
 *
 * Vive aquí porque el navegador (que decide qué archivos del paquete subir) y el Gateway (que
 * decide qué celda recibe cada uno) tienen que llegar exactamente al mismo nombre.
 */
export function normalizeDatasetImageName(value: string): string | null {
  let name = value.trim().replace(/\\/g, '/').replace(/^\.\//, '');

  const prefix = `${DATASET_EXPORT_IMAGES_DIR}/`;
  if (name.toLowerCase().startsWith(prefix)) {
    name = name.slice(prefix.length);
  }

  if (!name || name.includes('/') || name === '.' || name === '..') {
    return null;
  }

  return name.toLowerCase();
}

/** `true` si la extensión es de un formato que se acepta. El contenido se valida en el Gateway. */
export function hasAcceptedImageExtension(name: string): boolean {
  const lower = name.toLowerCase();
  return DATASET_IMAGE_ACCEPTED_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

// ============================================
// Descripción de cada imagen
// ============================================

/**
 * Lo más que puede medir la descripción de una imagen. Basta para decir qué se ve; el agente la lee
 * en cada resultado de búsqueda, así que un texto largo se paga en todas las consultas.
 */
export const DATASET_IMAGE_DESCRIPTION_MAX_LENGTH = 300;

/**
 * Llave con la que la descripción de una imagen se guarda en la fila, junto a la celda de la imagen.
 *
 * La escribe una persona y es lo único que el agente sabe de la imagen, porque nunca la ve. Vive en
 * la misma fila para que imagen y descripción se guarden, se borren y se exporten juntas. Empieza
 * con guion bajo, que ninguna `key` de columna puede llevar al inicio, así que no choca con ninguna.
 *
 * `apps/agents/src/tools/dataset.py` usa la misma llave.
 */
export function datasetImageDescriptionKey(fieldKey: string): string {
  return `_desc_${fieldKey}`;
}

/** La descripción de una imagen, o `null` si la celda no la tiene. */
export function datasetImageDescriptionOf(
  data: Record<string, unknown> | null | undefined,
  fieldKey: string,
): string | null {
  const value = data?.[datasetImageDescriptionKey(fieldKey)];
  return typeof value === 'string' && value.trim() ? value : null;
}

/** Encabezado de la columna de descripciones en el CSV: lo escribe la exportación y lo lee la importación. */
export function datasetImageDescriptionHeader(label: string): string {
  return `${label} (descripción)`;
}

// ============================================
// Importación con imágenes
// ============================================

/** Un archivo del paquete, tal como lo ve el navegador. Solo el nombre y el tamaño. */
export interface DatasetImportFileInfo {
  name: string;
  size: number;
}

export interface DatasetImportPrepareRequest {
  csv: string;
  /** Las imágenes que trae el ZIP o la carpeta. Vacío si se importa un CSV solo. */
  files?: DatasetImportFileInfo[];
}

/** Una celda de imagen que no se va a poder llenar, con su motivo (o sus motivos). */
export interface DatasetImportImageIssue {
  /** Número de fila del archivo, 1-indexado y contando el encabezado. */
  row: number;
  /** Nombre visible de la columna. */
  column: string;
  /** El nombre que traía la celda. */
  name: string;
  message: string;
}

/**
 * Lo que el Gateway revisó antes de que se suba una sola imagen. Las filas todavía no se guardan:
 * eso pasa en el commit, todo junto.
 */
export interface DatasetImportPrepareResponse {
  /**
   * Identifica la importación al subir cada imagen y al confirmar. `null` si no hay ninguna imagen
   * que subir: entonces se confirma directo.
   */
  importId: string | null;
  validRows: number;
  failedRows: number;
  errors: { row: number; message: string }[];
  ignoredColumns: string[];
  /** Los archivos que hay que subir, por nombre normalizado. Ninguno más será aceptado. */
  imagesToUpload: string[];
  /** Celdas sin descripción, o que nombran un archivo que no viene o pesa de más. Las primeras 50. */
  imageIssues: DatasetImportImageIssue[];
  imageIssueCount: number;
}

export interface DatasetImportCommitRequest {
  csv: string;
  importId?: string;
}

export interface DatasetImportImagesResult {
  imported: number;
  failed: number;
  issues: DatasetImportImageIssue[];
}

// ============================================
// Imágenes enviadas en una conversación
// ============================================

/**
 * Una imagen del catálogo que el agente mandó, guardada en la metadata de su mensaje.
 *
 * Es una referencia, no una copia: si después se borra la fila o se vacía el catálogo, el panel
 * muestra que ya no está disponible. `caption` guarda qué era, para que el historial siga
 * diciendo algo aunque la imagen ya no exista.
 */
export interface MessageImage {
  datasetId: string;
  recordId: string;
  fieldKey: string;
  imageId: string;
  caption: string;
}
