import ApiRequestManager from '../../../api-request-manager';
import {
  ApiResponse,
  DatasetImportFileInfo,
  DatasetImportPrepareResponse,
  DatasetImportResultDto,
  DatasetRecordDto,
} from '@tesseract/types';

const API_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3000/api';

/**
 * Lo que tiene que ver con archivos de un catálogo: las imágenes de cada celda, la importación en
 * tres pasos y la exportación. Es igual para el dashboard y para el super admin; solo cambia la
 * ruta base (`/datasets/:id` o `/admin/organizations/:org/datasets/:id`), así que una sola clase
 * sirve a los dos.
 *
 * Los archivos viajan como cuerpo binario (`application/octet-stream`), uno por petición: el
 * Gateway corta cualquiera que pase de 10 MB sin leerlo entero.
 */
export class DatasetMediaApi {
  private readonly api = ApiRequestManager.getInstance();

  /** `path` sin el `/api` del principio, p. ej. `/datasets/<id>`. */
  constructor(private readonly path: string) {}

  /**
   * URL de la imagen de una celda, para un `<img>`. La cookie de sesión viaja sola; el id de la
   * imagen va en la ruta, así que al reemplazarla cambia la URL y el navegador no sirve la vieja.
   */
  imageUrl(recordId: string, fieldKey: string, imageId: string): string {
    return `${API_URL}${this.path}/records/${recordId}/images/${encodeURIComponent(fieldKey)}/${imageId}`;
  }

  /** URL de la exportación, para descargarla navegando en vez de cargarla en memoria. */
  exportUrl(): string {
    return `${API_URL}${this.path}/export`;
  }

  /** Sube la imagen con su descripción, obligatoria: las dos se guardan juntas o ninguna. */
  async setImage(
    recordId: string,
    fieldKey: string,
    file: Blob,
    description: string,
  ): Promise<DatasetRecordDto | null> {
    const result = await this.api.put<ApiResponse<DatasetRecordDto>>(
      `${this.path}/records/${recordId}/images/${encodeURIComponent(fieldKey)}?description=${encodeURIComponent(description)}`,
      file,
      { headers: { 'Content-Type': 'application/octet-stream' }, timeout: 120_000 },
    );
    return result.data.data ?? null;
  }

  async removeImage(recordId: string, fieldKey: string): Promise<DatasetRecordDto | null> {
    const result = await this.api.delete<ApiResponse<DatasetRecordDto>>(
      `${this.path}/records/${recordId}/images/${encodeURIComponent(fieldKey)}`,
    );
    return result.data.data ?? null;
  }

  /**
   * Revisa el archivo sin guardar nada: filas válidas, errores, el tope de filas y qué imágenes
   * hacen falta. Solo viajan los nombres y tamaños de las imágenes, no los archivos.
   */
  async prepareImport(
    csv: string,
    fileName: string,
    files: DatasetImportFileInfo[],
  ): Promise<DatasetImportPrepareResponse> {
    const result = await this.api.post<ApiResponse<DatasetImportPrepareResponse>>(
      `${this.path}/import/prepare`,
      { csv, fileName, files },
      { timeout: 300_000 },
    );
    if (!result.data.data) throw new Error('No data received from import prepare');
    return result.data.data;
  }

  async uploadImportImage(
    importId: string,
    name: string,
    file: Blob,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.api.put<ApiResponse<null>>(
      `${this.path}/import/${importId}/images?name=${encodeURIComponent(name)}`,
      file,
      { headers: { 'Content-Type': 'application/octet-stream' }, timeout: 120_000, signal },
    );
  }

  /**
   * Guarda las filas. Timeout largo: valida el archivo entero otra vez y copia cada imagen a su
   * fila. Cortar aquí no cancela nada en el servidor, y el cliente vería un error sobre filas que
   * sí se guardaron.
   */
  async commitImport(
    csv: string,
    fileName: string,
    importId: string | null,
  ): Promise<DatasetImportResultDto> {
    const result = await this.api.post<ApiResponse<DatasetImportResultDto>>(
      `${this.path}/import/commit`,
      { csv, fileName, ...(importId ? { importId } : {}) },
      { timeout: 600_000 },
    );
    if (!result.data.data) throw new Error('No data received from import commit');
    return result.data.data;
  }
}
