import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import { DatasetImagesService, isImageId } from '@/automation/datasets/core/dataset-images.service';
import { CloudStorageService } from '@/platform/cloud/storage/cloud-storage.service';

/**
 * Lo que dura el enlace del ejemplo al crear o editar una plantilla. Meta lo descarga en cuanto
 * recibe la plantilla, así que basta poco.
 */
export const HEADER_IMAGE_SAMPLE_TTL_SECONDS = 15 * 60;

/**
 * Lo que dura el enlace de la imagen al enviar. Meta la descarga al entregar el mensaje, no al
 * recibirlo, y YCloud encola los envíos: con 15 minutos un mensaje encolado podría llegar sin
 * imagen. Una hora cubre esa cola sin dejar el enlace vivo días.
 */
export const HEADER_IMAGE_SEND_TTL_SECONDS = 60 * 60;

/**
 * Imágenes del header de las plantillas de WhatsApp. Viven en el bucket privado de medios
 * (`DATASET_MEDIA_BUCKET`), en `whatsapp-templates/{configId}/{imageId}.jpg`, y salen siempre
 * por enlace firmado: Meta las descarga para revisar la plantilla y otra vez en cada envío.
 *
 * El archivo se revisa y se vuelve a generar como JPEG con el mismo proceso que las imágenes de
 * los catálogos (`DatasetImagesService.process`): queda muy por debajo de los 5 MB que acepta Meta
 * y nunca se guarda lo que mandó el navegador tal cual.
 */
@Injectable()
export class TemplateHeaderImageService {
  constructor(
    private readonly storage: CloudStorageService,
    private readonly datasetImages: DatasetImagesService,
    private readonly configService: ConfigService,
  ) {}

  private get bucket(): string {
    const bucket = this.configService.get<string>('DATASET_MEDIA_BUCKET');
    if (!bucket) {
      throw new ServiceUnavailableException(
        'Image storage is not configured (DATASET_MEDIA_BUCKET).',
      );
    }
    return bucket;
  }

  /** El id llega del cliente: solo un UUID arma una ruta, así que no se sale de la carpeta del número. */
  private objectPath(configId: string, imageId: string): string {
    if (!isImageId(imageId)) throw new NotFoundException('Image not found');
    return `whatsapp-templates/${configId}/${imageId}.jpg`;
  }

  /** Revisa y guarda una imagen para las plantillas de este número. Devuelve su id. */
  async store(configId: string, file: Buffer): Promise<string> {
    const jpeg = await this.datasetImages.process(file);
    const imageId = randomUUID();
    await this.storage.upload(this.bucket, this.objectPath(configId, imageId), jpeg, 'image/jpeg');
    return imageId;
  }

  /**
   * Comprueba que la imagen exista antes de usarla. Sin esto, un id equivocado llegaría a Meta como
   * un enlace roto y el rechazo no diría por qué.
   */
  async assertExists(configId: string, imageId: string): Promise<void> {
    const found = await this.storage.exists(this.bucket, this.objectPath(configId, imageId));
    if (!found) throw new BadRequestException('The header image was not found; upload it again');
  }

  /** Enlace firmado para que Meta (vía YCloud) descargue la imagen. */
  async signedUrl(configId: string, imageId: string, ttlSeconds: number): Promise<string> {
    return this.storage.getSignedUrl(this.bucket, this.objectPath(configId, imageId), ttlSeconds);
  }

  /** La imagen para verla en el panel. */
  stream(configId: string, imageId: string): Readable {
    return this.storage.createReadStream(this.bucket, this.objectPath(configId, imageId));
  }
}
