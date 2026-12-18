import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DATASET_IMAGE_MAX_DIMENSION,
  DATASET_IMAGE_MAX_INPUT_PIXELS,
  DatasetField,
  MAX_DATASET_IMAGES_PER_TURN,
  MessageImage,
} from '@tesseract/types';
import { randomUUID } from 'crypto';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import sharp from 'sharp';
import { Readable } from 'stream';
import { Logger } from 'winston';
import { CloudStorageService } from '@/platform/cloud/storage/cloud-storage.service';
import { PrismaService } from '@/platform/database/prisma.service';
import { fieldsOfType, liveFields } from './dataset-schema.validator';

/**
 * Las imágenes de las columnas `image` de los catálogos.
 *
 * ## Dónde vive cada imagen
 *
 * `datasets/{org}/{dataset}/{record}/{imageId}.jpg` en el bucket privado `DATASET_MEDIA_BUCKET`.
 * La celda guarda solo `imageId`; la ruta completa siempre se arma aquí con la organización y el
 * catálogo de quien pregunta, nunca con algo que llegue de afuera. Por eso una celda o un agente no
 * pueden apuntar a la imagen de otra organización: la ruta ni siquiera se puede escribir.
 *
 * Colgar cada imagen de su fila hace que borrar sea barato: borrar filas o vaciar el catálogo es
 * borrar un prefijo, sin tener que leer antes qué imágenes tenía cada fila.
 *
 * ## Qué se guarda
 *
 * Nunca el archivo que subió el cliente. Se revisa que sea un JPEG, PNG o WebP de verdad (por sus
 * primeros bytes), se rechaza si declara más píxeles de los que se pueden abrir sin riesgo, y se
 * vuelve a generar desde los píxeles como un JPEG nuevo de hasta 1600 px. Lo que se escondiera en el
 * archivo original (código pegado al final, metadatos, la ubicación GPS de la foto) no sobrevive.
 * El resultado cabe en cualquier canal: WhatsApp, el más estricto, acepta JPEG de hasta 5 MB.
 *
 * ## Importación
 *
 * Las imágenes de una importación esperan en `staging/{org}/{dataset}/{importId}/` hasta que se
 * confirma; ahí también vive el `manifest.json` con los únicos nombres que esa importación puede
 * subir. Una regla de ciclo de vida del bucket borra `staging/` a las 24 h, así que una
 * importación abandonada no deja nada.
 */

/** Así se ve un id de imagen. Se comprueba antes de armar cualquier ruta con él. */
const IMAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Lo que dura un enlace firmado para que Meta o Telegram descarguen la imagen al enviarla. */
const SIGNED_URL_TTL_SECONDS = 15 * 60;

/** Tiempo para subir las imágenes de una importación. Después hay que volver a empezar. */
const IMPORT_TTL_MS = 2 * 60 * 60 * 1000;

const OUTPUT_QUALITY = 80;

/**
 * Imágenes que se procesan a la vez en esta instancia. Abrir una foto grande ocupa decenas de MB
 * (un PNG de 50 MP, unos 150) mientras dura; con el tope, una importación de 200 fotos no puede
 * sumar esa memoria 200 veces.
 *
 * Una sola: el gateway corre con 1 vCPU y libvips ya reparte cada imagen entre los hilos que haya,
 * así que una segunda en paralelo no termina antes y sí duplica el pico de memoria.
 */
const MAX_CONCURRENT_PROCESSING = 1;

// Sin caché de libvips: cada imagen se procesa una vez y guardarla solo ocuparía memoria.
sharp.cache(false);

let processing = 0;
const waiting: (() => void)[] = [];

async function withProcessingSlot<T>(work: () => Promise<T>): Promise<T> {
  if (processing >= MAX_CONCURRENT_PROCESSING) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  processing += 1;
  try {
    return await work();
  } finally {
    processing -= 1;
    waiting.shift()?.();
  }
}

/** El formato según los primeros bytes. La extensión y el tipo que mande el navegador no cuentan. */
export function detectImageFormat(buffer: Buffer): 'jpeg' | 'png' | 'webp' | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'png';
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

export function isImageId(value: unknown): value is string {
  return typeof value === 'string' && IMAGE_ID_PATTERN.test(value);
}

/** Una referencia que manda el agente: qué celda quiere enviar. Llega del modelo: no se confía. */
interface OutboundImageRequest {
  dataset_id?: unknown;
  record_id?: unknown;
  field?: unknown;
}

@Injectable()
export class DatasetImagesService {
  constructor(
    private readonly storage: CloudStorageService,
    private readonly prismaService: PrismaService,
    private readonly configService: ConfigService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  private get bucket(): string {
    const bucket = this.configService.get<string>('DATASET_MEDIA_BUCKET');
    if (!bucket) {
      throw new ServiceUnavailableException(
        'El almacenamiento de imágenes no está configurado (DATASET_MEDIA_BUCKET).',
      );
    }
    return bucket;
  }

  private datasetPrefix(organizationId: string, datasetId: string): string {
    return `datasets/${organizationId}/${datasetId}/`;
  }

  private recordPrefix(organizationId: string, datasetId: string, recordId: string): string {
    return `${this.datasetPrefix(organizationId, datasetId)}${recordId}/`;
  }

  private objectPath(
    organizationId: string,
    datasetId: string,
    recordId: string,
    imageId: string,
  ): string {
    if (!isImageId(imageId)) {
      throw new NotFoundException('Imagen no encontrada');
    }
    return `${this.recordPrefix(organizationId, datasetId, recordId)}${imageId}.jpg`;
  }

  // ==========================================
  // Procesamiento
  // ==========================================

  /**
   * Revisa un archivo subido y devuelve el JPEG que se va a guardar. Los mensajes de error son para
   * el cliente: dicen qué hacer con el archivo.
   */
  async process(buffer: Buffer): Promise<Buffer> {
    if (!detectImageFormat(buffer)) {
      throw new BadRequestException(
        'El archivo no es una imagen JPG, PNG o WebP. Si es una foto de iPhone (HEIC), conviértela a JPG.',
      );
    }

    return withProcessingSlot(async () => {
      try {
        const image = sharp(buffer, {
          limitInputPixels: DATASET_IMAGE_MAX_INPUT_PIXELS,
          failOn: 'error',
          // Un WebP o GIF animado se queda con su primer cuadro.
          animated: false,
        });

        const metadata = await image.metadata();
        if (!metadata.format || !['jpeg', 'png', 'webp'].includes(metadata.format)) {
          throw new BadRequestException('El archivo no es una imagen JPG, PNG o WebP.');
        }

        return await image
          // Endereza las fotos de teléfono según su orientación EXIF antes de descartar el EXIF.
          .rotate()
          .resize({
            width: DATASET_IMAGE_MAX_DIMENSION,
            height: DATASET_IMAGE_MAX_DIMENSION,
            fit: 'inside',
            withoutEnlargement: true,
          })
          // JPEG no tiene transparencia: lo transparente de un PNG queda blanco y no negro.
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: OUTPUT_QUALITY, mozjpeg: true })
          .toBuffer();
      } catch (error) {
        if (error instanceof BadRequestException) throw error;
        const message = (error as Error).message ?? '';
        if (/pixel limit/i.test(message)) {
          throw new BadRequestException(
            'La imagen es demasiado grande en píxeles. Redúcela a menos de 50 megapíxeles.',
          );
        }
        throw new BadRequestException('No se pudo leer la imagen; puede estar dañada.');
      }
    });
  }

  // ==========================================
  // Imágenes de una fila
  // ==========================================

  /** Guarda una imagen ya procesada para una fila y devuelve su id, que es lo que va en la celda. */
  async store(
    organizationId: string,
    datasetId: string,
    recordId: string,
    jpeg: Buffer,
  ): Promise<string> {
    const imageId = randomUUID();
    await this.storage.upload(
      this.bucket,
      this.objectPath(organizationId, datasetId, recordId, imageId),
      jpeg,
      'image/jpeg',
    );
    return imageId;
  }

  openStream(
    organizationId: string,
    datasetId: string,
    recordId: string,
    imageId: string,
  ): Readable {
    return this.storage.createReadStream(
      this.bucket,
      this.objectPath(organizationId, datasetId, recordId, imageId),
    );
  }

  async signedUrl(
    image: Pick<MessageImage, 'recordId' | 'imageId'> & { datasetId: string },
    organizationId: string,
    ttlSeconds = SIGNED_URL_TTL_SECONDS,
  ): Promise<string> {
    return this.storage.getSignedUrl(
      this.bucket,
      this.objectPath(organizationId, image.datasetId, image.recordId, image.imageId),
      ttlSeconds,
    );
  }

  /**
   * Una imagen que el agente envió, para verla en el historial de la conversación. Solo si la fila
   * sigue existiendo y su celda sigue apuntando a esa misma imagen: si el cliente la reemplazó,
   * borró la fila o vació el catálogo, ya no está, y el panel lo dice en vez de mostrar otra.
   */
  async openSent(organizationId: string, image: MessageImage): Promise<Readable> {
    if (!isImageId(image?.recordId) || !isImageId(image?.imageId) || !isImageId(image?.datasetId)) {
      throw new NotFoundException('Imagen no encontrada');
    }

    const record = await this.prismaService.datasetRecord.findFirst({
      where: {
        id: image.recordId,
        datasetId: image.datasetId,
        dataset: { organizationId },
      },
      select: { data: true },
    });
    const current = (record?.data as Record<string, unknown> | null)?.[image.fieldKey];

    if (current !== image.imageId) {
      throw new NotFoundException('Esta imagen ya no está en el catálogo');
    }

    return this.openStream(organizationId, image.datasetId, image.recordId, image.imageId);
  }

  /**
   * Borrar es "mejor esfuerzo": la fila ya no existe en la base y eso es lo que importa. Un objeto
   * que no se pudo borrar queda huérfano (cuesta centavos), y se registra para poder limpiarlo.
   */
  async deleteImage(
    organizationId: string,
    datasetId: string,
    recordId: string,
    imageId: string,
  ): Promise<void> {
    if (!isImageId(imageId)) return;
    try {
      await this.storage.delete(
        this.bucket,
        this.objectPath(organizationId, datasetId, recordId, imageId),
      );
    } catch (error) {
      this.logger.error(
        `No se pudo borrar la imagen ${imageId} de la fila ${recordId}: ${(error as Error).message}`,
      );
    }
  }

  async deleteForRecords(
    organizationId: string,
    datasetId: string,
    recordIds: string[],
  ): Promise<void> {
    // Solo ids con forma de id: el prefijo se arma con ellos y no debe aceptar nada más.
    for (const recordId of recordIds.filter(isImageId)) {
      try {
        await this.storage.deletePrefix(
          this.bucket,
          this.recordPrefix(organizationId, datasetId, recordId),
        );
      } catch (error) {
        this.logger.error(
          `No se pudieron borrar las imágenes de la fila ${recordId}: ${(error as Error).message}`,
        );
      }
    }
  }

  async deleteForDataset(organizationId: string, datasetId: string): Promise<void> {
    try {
      await this.storage.deletePrefix(this.bucket, this.datasetPrefix(organizationId, datasetId));
    } catch (error) {
      this.logger.error(
        `No se pudieron borrar las imágenes del dataset ${datasetId}: ${(error as Error).message}`,
      );
    }
  }

  /** `true` si hay bucket configurado. Sin él, un catálogo sin columnas de imagen sigue igual. */
  get isConfigured(): boolean {
    return !!this.configService.get<string>('DATASET_MEDIA_BUCKET');
  }

  // ==========================================
  // Importación
  // ==========================================

  private stagingPrefix(organizationId: string, datasetId: string, importId: string): string {
    if (!isImageId(importId)) {
      throw new BadRequestException('Importación no válida');
    }
    return `staging/${organizationId}/${datasetId}/${importId}/`;
  }

  /** Registra qué archivos puede subir una importación. Lo que no esté aquí se rechaza. */
  async createImport(organizationId: string, datasetId: string, names: string[]): Promise<string> {
    const importId = randomUUID();
    const manifest = JSON.stringify({ createdAt: Date.now(), names });
    await this.storage.upload(
      this.bucket,
      `${this.stagingPrefix(organizationId, datasetId, importId)}manifest.json`,
      Buffer.from(manifest),
      'application/json',
    );
    return importId;
  }

  /** Los nombres de la importación. Falla si no existe, es de otro catálogo o ya caducó. */
  async readImport(organizationId: string, datasetId: string, importId: string): Promise<string[]> {
    let raw: Buffer;
    try {
      raw = await this.storage.download(
        this.bucket,
        `${this.stagingPrefix(organizationId, datasetId, importId)}manifest.json`,
      );
    } catch {
      throw new BadRequestException(
        'Esta importación ya no existe o caducó. Vuelve a elegir el archivo.',
      );
    }

    const manifest = JSON.parse(raw.toString('utf8')) as { createdAt: number; names: string[] };
    if (Date.now() - manifest.createdAt > IMPORT_TTL_MS) {
      throw new BadRequestException(
        'Esta importación caducó (hay 2 horas para terminarla). Vuelve a elegir el archivo.',
      );
    }
    return manifest.names;
  }

  async stage(
    organizationId: string,
    datasetId: string,
    importId: string,
    index: number,
    jpeg: Buffer,
  ): Promise<void> {
    await this.storage.upload(
      this.bucket,
      `${this.stagingPrefix(organizationId, datasetId, importId)}${index}.jpg`,
      jpeg,
      'image/jpeg',
    );
  }

  /** Qué archivos de la importación ya se subieron, por su posición en el manifiesto. */
  async stagedIndexes(
    organizationId: string,
    datasetId: string,
    importId: string,
  ): Promise<Set<number>> {
    const prefix = this.stagingPrefix(organizationId, datasetId, importId);
    const names = await this.storage.list(this.bucket, prefix);
    const indexes = new Set<number>();
    for (const name of names) {
      const match = /^(\d+)\.jpg$/.exec(name.slice(prefix.length));
      if (match) indexes.add(Number(match[1]));
    }
    return indexes;
  }

  /** Mueve una imagen ya revisada de la importación a su fila. Devuelve el id para la celda. */
  async promote(
    organizationId: string,
    datasetId: string,
    importId: string,
    index: number,
    recordId: string,
  ): Promise<string> {
    const imageId = randomUUID();
    await this.storage.copy(
      this.bucket,
      `${this.stagingPrefix(organizationId, datasetId, importId)}${index}.jpg`,
      this.objectPath(organizationId, datasetId, recordId, imageId),
    );
    return imageId;
  }

  async discardImport(organizationId: string, datasetId: string, importId: string): Promise<void> {
    try {
      await this.storage.deletePrefix(
        this.bucket,
        this.stagingPrefix(organizationId, datasetId, importId),
      );
    } catch (error) {
      // La regla de ciclo de vida del bucket la borra al día siguiente.
      this.logger.warn(
        `No se pudo limpiar la importación ${importId}: ${(error as Error).message}`,
      );
    }
  }

  // ==========================================
  // Envío desde el agente
  // ==========================================

  /**
   * Convierte lo que pidió el agente en imágenes que sí se pueden mandar.
   *
   * Lo que llega es salida del modelo: se valida todo otra vez contra la base, con la organización
   * y el workflow de la ejecución. Una referencia sobrevive solo si su catálogo es de esta
   * organización, está conectado a este workflow, la columna es de imagen y la celda tiene una.
   * Lo demás se descarta en silencio: el agente ya recibió su error al llamar la tool.
   */
  async resolveOutbound(
    organizationId: string,
    workflowId: string,
    raw: unknown,
  ): Promise<MessageImage[]> {
    if (!Array.isArray(raw) || raw.length === 0) return [];

    const requests: { datasetId: string; recordId: string; field: string }[] = [];
    const seen = new Set<string>();

    for (const item of raw as OutboundImageRequest[]) {
      const datasetId = item?.dataset_id;
      const recordId = item?.record_id;
      const field = item?.field;
      if (!isImageId(datasetId) || !isImageId(recordId) || typeof field !== 'string') continue;

      const key = `${datasetId}:${recordId}:${field}`;
      if (seen.has(key)) continue;
      seen.add(key);

      requests.push({ datasetId, recordId, field });
      if (requests.length === MAX_DATASET_IMAGES_PER_TURN) break;
    }

    if (requests.length === 0) return [];

    const datasets = await this.prismaService.dataset.findMany({
      where: {
        id: { in: [...new Set(requests.map((request) => request.datasetId))] },
        organizationId,
        deletedAt: null,
        workflows: { some: { id: workflowId } },
      },
      select: { id: true, fields: true },
    });
    const fieldsByDataset = new Map(
      datasets.map((dataset) => [
        dataset.id,
        liveFields(dataset.fields as unknown as DatasetField[]),
      ]),
    );

    const records = await this.prismaService.datasetRecord.findMany({
      where: {
        id: { in: requests.map((request) => request.recordId) },
        datasetId: { in: [...fieldsByDataset.keys()] },
      },
      select: { id: true, datasetId: true, data: true },
    });
    const recordsById = new Map(records.map((record) => [record.id, record]));

    const images: MessageImage[] = [];
    for (const request of requests) {
      const fields = fieldsByDataset.get(request.datasetId);
      const record = recordsById.get(request.recordId);
      const field = fields?.find((candidate) => candidate.key === request.field);
      if (!fields || record?.datasetId !== request.datasetId || field?.type !== 'image') {
        continue;
      }

      const data = (record.data ?? {}) as Record<string, unknown>;
      const imageId = data[field.key];
      if (!isImageId(imageId)) continue;

      images.push({
        datasetId: request.datasetId,
        recordId: request.recordId,
        fieldKey: field.key,
        imageId,
        caption: captionFor(fields, data, field),
      });
    }

    return images;
  }

  /** `true` si el workflow tiene conectado algún catálogo con columnas de imagen. */
  async hasCatalogImages(organizationId: string, workflowId: string): Promise<boolean> {
    const datasets = await this.prismaService.dataset.findMany({
      where: { organizationId, deletedAt: null, workflows: { some: { id: workflowId } } },
      select: { fields: true },
    });
    return datasets.some(
      (dataset) => fieldsOfType(dataset.fields as unknown as DatasetField[], 'image').length > 0,
    );
  }

  /**
   * La imagen que el agente eligió para una plantilla o un evento, indicando solo fila y columna.
   *
   * El catálogo se deduce de la fila (su id es único). Se exige lo mismo que en `resolveOutbound`:
   * catálogo de esta organización y conectado a este workflow, columna de imagen y celda con una.
   * La diferencia es que aquí el agente todavía puede corregir, así que cada falla le dice qué está
   * mal. Una fila de otra organización responde igual que una que no existe.
   */
  async resolveReference(
    organizationId: string,
    workflowId: string,
    reference: { recordId: string; field: string },
  ): Promise<MessageImage> {
    const { recordId, field: fieldKey } = reference;
    const record = isImageId(recordId)
      ? await this.prismaService.datasetRecord.findFirst({
          where: {
            id: recordId,
            dataset: { organizationId, deletedAt: null, workflows: { some: { id: workflowId } } },
          },
          select: { id: true, datasetId: true, data: true, dataset: { select: { fields: true } } },
        })
      : null;

    if (!record) {
      throw new NotFoundException(
        'No existe esa fila en los catálogos de este agente. Usa el id tal como viene en los ' +
          'resultados de la búsqueda.',
      );
    }

    const fields = liveFields(record.dataset.fields as unknown as DatasetField[]);
    const imageFields = fieldsOfType(fields, 'image');
    const field = imageFields.find((candidate) => candidate.key === fieldKey);

    if (!field) {
      throw new BadRequestException(
        imageFields.length > 0
          ? `"${fieldKey}" no es una columna de imagen. Columnas de imagen: ${imageFields
              .map((candidate) => candidate.key)
              .join(', ')}`
          : 'El catálogo de esa fila no tiene columnas de imagen',
      );
    }

    const data = (record.data ?? {}) as Record<string, unknown>;
    const imageId = data[field.key];
    if (!isImageId(imageId)) {
      throw new NotFoundException(`Esa fila no tiene imagen en "${field.label}"`);
    }

    return {
      datasetId: record.datasetId,
      recordId: record.id,
      fieldKey: field.key,
      imageId,
      caption: captionFor(fields, data, field),
    };
  }
}

/**
 * Qué es la imagen, en pocas palabras: la columna y el primer texto de la fila ("Foto · Hilux
 * 2024"). Va al historial del panel, para que la conversación siga diciendo qué se mandó aunque la
 * imagen se borre después.
 */
function captionFor(
  fields: DatasetField[],
  data: Record<string, unknown>,
  field: DatasetField,
): string {
  const name = fields
    .filter((candidate) => candidate.type === 'text' || candidate.type === 'select')
    .map((candidate) => data[candidate.key])
    .find((value): value is string => typeof value === 'string' && value.trim() !== '');

  const caption = name ? `${field.label} · ${name.trim()}` : field.label;
  return caption.length > 120 ? `${caption.slice(0, 117)}...` : caption;
}
