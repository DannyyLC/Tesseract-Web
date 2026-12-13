import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiResponseBuilder, DatasetField, MAX_PAGE_SIZE, UserRole } from '@tesseract/types';
import { HttpStatusCode } from 'axios';
import { Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '@/identity/auth/decorators/current-user.decorator';
import { Roles } from '@/identity/auth/decorators/roles.decorator';
import { JwtAuthGuard } from '@/identity/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/identity/auth/guards/roles.guard';
import { UserPayload } from '@/platform/common/types/jwt-payload.type';
import { sendCsvExport, sendZipExport } from '../../core/csv-export.response';
import { sendStoredImage, uploadedImageOf } from '../../core/image-response';
import { DatasetsService } from '../../core/datasets.service';
import { DatasetFieldsDto } from '../../dto/dataset-field.dto';
import {
  BulkDeleteDatasetRecordsDto,
  CommitDatasetImportDto,
  CreateDatasetDto,
  PrepareDatasetImportDto,
  ListDatasetRecordsQueryDto,
  RequestWorkflowConnectionDto,
  UpdateDatasetDto,
  UpsertDatasetRecordDto,
} from '../../dto/dataset.dto';
import { SearchDatasetDto } from '../../dto/search-dataset.dto';
import { Audit } from '@/platform/audit/audit.decorator';

/**
 * Superficie de dashboard de los datasets.
 *
 * VIEWER puede leer; crear, editar el schema y capturar filas queda en OWNER/ADMIN, igual que el
 * resto de la configuración del workspace.
 */
@Controller('datasets')
@UseGuards(JwtAuthGuard, RolesGuard)
export class DatasetsController {
  constructor(private readonly datasetsService: DatasetsService) {}

  @Get()
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async list(@CurrentUser() user: UserPayload, @Res() res: Response) {
    const [datasets, usage] = await Promise.all([
      this.datasetsService.list(user.organizationId),
      this.datasetsService.getUsage(user.organizationId),
    ]);

    const apiResponse = new ApiResponseBuilder<{ datasets: typeof datasets; usage: typeof usage }>()
      .setData({ datasets, usage })
      .setMessage('Datasets retrieved successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Post()
  @Audit('create', 'datasets')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async create(
    @CurrentUser() user: UserPayload,
    @Body() body: CreateDatasetDto,
    @Res() res: Response,
  ) {
    const dataset = await this.datasetsService.create(user.organizationId, user.sub, {
      name: body.name,
      description: body.description,
      fields: body.fields as unknown as DatasetField[],
    });

    const apiResponse = new ApiResponseBuilder<typeof dataset>()
      .setData(dataset)
      .setMessage('Dataset created successfully')
      .setSuccess(true)
      .setStatusCode(HttpStatusCode.Created);

    return res.status(HttpStatusCode.Created).json(apiResponse.build());
  }

  @Get(':id')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async getById(@CurrentUser() user: UserPayload, @Param('id') id: string, @Res() res: Response) {
    const dataset = await this.datasetsService.getById(user.organizationId, id);

    const apiResponse = new ApiResponseBuilder<typeof dataset>()
      .setData(dataset)
      .setMessage('Dataset retrieved successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Put(':id')
  @Audit('update', 'datasets')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async update(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() body: UpdateDatasetDto,
    @Res() res: Response,
  ) {
    const dataset = await this.datasetsService.updateMeta(user.organizationId, id, body);

    const apiResponse = new ApiResponseBuilder<typeof dataset>()
      .setData(dataset)
      .setMessage('Dataset updated successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  /**
   * Reemplaza la definición de columnas. Lo que se omite no se borra de verdad: queda marcado y
   * sus valores siguen en las filas, así que un borrado por error se deshace volviéndolo a mandar.
   */
  @Put(':id/fields')
  @Audit('update', 'datasets/fields')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async updateFields(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() body: DatasetFieldsDto,
    @Res() res: Response,
  ) {
    const dataset = await this.datasetsService.updateFields(
      user.organizationId,
      id,
      body.fields as unknown as DatasetField[],
    );

    const apiResponse = new ApiResponseBuilder<typeof dataset>()
      .setData(dataset)
      .setMessage('Dataset schema updated successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  // Sin DELETE `:id` a propósito: el cliente no elimina catálogos, solo vacía sus datos. Un
  // catálogo borrado se desconecta de sus workflows y uno nuevo no se reconecta solo (con varios
  // agentes no hay forma de saber a cuál), así que sustituirlo lo hace el equipo desde el panel de
  // super admin (`DatasetsAdminController`).

  /**
   * No enlaza nada: le avisa a soporte por correo para que lo haga a mano. Acepta varios IDs para
   * que pedir la conexión de varios workflows a la vez sea un correo, no uno por workflow — mismo
   * límite de 1/min que `requestServiceInfoByEmail`, para que no se pueda usar como spam hacia ese
   * buzón.
   *
   * Va **antes** de `linkWorkflow`: Nest resuelve las rutas de un controlador en el orden en que
   * se declaran, y `:id/workflows/:workflowId` haría match con el segmento literal
   * `request-connection` (tomándolo como si fuera un `workflowId`) si quedara declarada primero.
   */
  @Post(':id/workflows/request-connection')
  @Audit('request-connection', 'datasets/workflows')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @Throttle({ default: { limit: 1, ttl: 60000 } })
  async requestWorkflowConnection(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() body: RequestWorkflowConnectionDto,
    @Res() res: Response,
  ) {
    const sent = await this.datasetsService.requestWorkflowConnection(
      user.organizationId,
      id,
      body.workflowIds,
      user.name,
      user.email,
    );

    const apiResponse = new ApiResponseBuilder<boolean>()
      .setData(sent)
      .setMessage(sent ? 'Request sent successfully' : 'Could not send the request')
      .setSuccess(sent);

    return res
      .status(sent ? HttpStatusCode.Ok : HttpStatusCode.InternalServerError)
      .json(apiResponse.build());
  }

  /**
   * Conecta el dataset a un workflow. Por detrás se crea o reutiliza la instancia de tool que el
   * agente consulta; el cliente solo ve que enlazó un catálogo.
   */
  @Post(':id/workflows/:workflowId')
  @Audit('link', 'datasets/workflows')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async linkWorkflow(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Param('workflowId') workflowId: string,
    @Res() res: Response,
  ) {
    await this.datasetsService.linkWorkflow(user.organizationId, id, workflowId, user.sub);

    const apiResponse = new ApiResponseBuilder<null>()
      .setMessage('Dataset linked to workflow successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Delete(':id/workflows/:workflowId')
  @Audit('unlink', 'datasets/workflows')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async unlinkWorkflow(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Param('workflowId') workflowId: string,
    @Res() res: Response,
  ) {
    await this.datasetsService.unlinkWorkflow(user.organizationId, id, workflowId);

    const apiResponse = new ApiResponseBuilder<null>()
      .setMessage('Dataset unlinked from workflow successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  // ==========================================
  // Filas
  // ==========================================

  @Get(':id/records')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async listRecords(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Query() query: ListDatasetRecordsQueryDto,
    @Res() res: Response,
  ) {
    const result = await this.datasetsService.listRecords(
      user.organizationId,
      id,
      query.limit ?? 50,
      query.offset ?? 0,
      query.query,
      query.filters,
      query.sortBy,
    );

    const apiResponse = new ApiResponseBuilder<typeof result>()
      .setData(result)
      .setMessage('Records retrieved successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Post(':id/records')
  @Audit('create', 'datasets/records')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async createRecord(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() body: UpsertDatasetRecordDto,
    @Res() res: Response,
  ) {
    const record = await this.datasetsService.createRecord(user.organizationId, id, body.data);

    const apiResponse = new ApiResponseBuilder<typeof record>()
      .setData(record)
      .setMessage('Record created successfully')
      .setSuccess(true)
      .setStatusCode(HttpStatusCode.Created);

    return res.status(HttpStatusCode.Created).json(apiResponse.build());
  }

  @Put(':id/records/:recordId')
  @Audit('update', 'datasets/records', { resourceIdParam: 'recordId' })
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async updateRecord(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Param('recordId') recordId: string,
    @Body() body: UpsertDatasetRecordDto,
    @Res() res: Response,
  ) {
    const record = await this.datasetsService.updateRecord(
      user.organizationId,
      id,
      recordId,
      body.data,
    );

    const apiResponse = new ApiResponseBuilder<typeof record>()
      .setData(record)
      .setMessage('Record updated successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Delete(':id/records/:recordId')
  @Audit('delete', 'datasets/records', { resourceIdParam: 'recordId' })
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async deleteRecord(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Param('recordId') recordId: string,
    @Res() res: Response,
  ) {
    await this.datasetsService.deleteRecord(user.organizationId, id, recordId);

    const apiResponse = new ApiResponseBuilder<null>()
      .setMessage('Record deleted successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  /**
   * Borra las filas seleccionadas en la rejilla.
   *
   * `POST` y no `DELETE` por dos razones: el borrado en lote necesita mandar la lista de ids en el
   * body, y `DELETE :id/records/:recordId` ya ocupa esa forma de URL — un `DELETE :id/records/bulk`
   * entraría por ahí con `recordId = 'bulk'`.
   */
  @Post(':id/records/bulk-delete')
  @Audit('bulk-delete', 'datasets/records')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async deleteRecords(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() body: BulkDeleteDatasetRecordsDto,
    @Res() res: Response,
  ) {
    const result = await this.datasetsService.deleteRecords(
      user.organizationId,
      id,
      body.recordIds,
    );

    const apiResponse = new ApiResponseBuilder<typeof result>()
      .setData(result)
      .setMessage('Records deleted successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  /** Borra todas las filas del dataset; el catálogo y sus columnas se conservan. */
  @Delete(':id/records')
  @Audit('clear', 'datasets/records')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async clearRecords(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const result = await this.datasetsService.clearRecords(user.organizationId, id);

    const apiResponse = new ApiResponseBuilder<typeof result>()
      .setData(result)
      .setMessage('Dataset records cleared successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  /**
   * Descarga el catálogo completo en CSV.
   *
   * Solo OWNER y ADMIN: VIEWER puede ver las filas, pero llevarse el catálogo entero es otra cosa.
   * Queda en la bitácora igual que vaciar e importar, las otras acciones sensibles sobre las filas.
   * El archivo se escribe por partes conforme sale de la base.
   */
  @Get(':id/export')
  @Audit('export', 'datasets/records')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async exportCsv(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    // Con columnas de imagen sale un ZIP (CSV + imágenes), que es lo que acepta la importación.
    const zip = await this.datasetsService.exportPackage(user.organizationId, id);
    if (zip) {
      await sendZipExport(res, zip.name, zip.stream);
      return;
    }

    const { name, chunks } = await this.datasetsService.exportCsv(user.organizationId, id);
    await sendCsvExport(res, name, chunks);
  }

  /**
   * Importación en tres pasos cuando hay imágenes: revisar, subir cada imagen, confirmar. Ver
   * `DatasetsService.prepareImport`. Sin imágenes, el navegador confirma directo tras revisar.
   */
  @Post(':id/import/prepare')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async prepareImport(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() body: PrepareDatasetImportDto,
    @Res() res: Response,
  ) {
    const result = await this.datasetsService.prepareImport(
      user.organizationId,
      id,
      body.csv,
      body.files,
    );

    return res
      .status(HttpStatusCode.Ok)
      .json(
        new ApiResponseBuilder<typeof result>()
          .setData(result)
          .setMessage('Import prepared')
          .setSuccess(true)
          .build(),
      );
  }

  /**
   * Una imagen de la importación, como cuerpo binario. El límite global de 20 peticiones por
   * minuto cortaría una importación de 200 fotos a la mitad, así que esta ruta tiene el suyo.
   */
  @Put(':id/import/:importId/images')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @Throttle({ default: { limit: 600, ttl: 60000 } })
  async uploadImportImage(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Param('importId', ParseUUIDPipe) importId: string,
    @Query('name') name: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    await this.datasetsService.uploadImportImage(
      user.organizationId,
      id,
      importId,
      name ?? '',
      uploadedImageOf(req),
    );

    return res
      .status(HttpStatusCode.Ok)
      .json(new ApiResponseBuilder<null>().setData(null).setMessage('Image staged').setSuccess(true).build());
  }

  @Post(':id/import/commit')
  @Audit('import', 'datasets/records')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async commitImport(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() body: CommitDatasetImportDto,
    @Res() res: Response,
  ) {
    const result = await this.datasetsService.commitImport(
      user.organizationId,
      id,
      body.csv,
      body.importId,
    );

    return res
      .status(HttpStatusCode.Ok)
      .json(
        new ApiResponseBuilder<typeof result>()
          .setData(result)
          .setMessage(`Se importaron ${result.imported} filas`)
          .setSuccess(true)
          .build(),
      );
  }

  /**
   * Pone o reemplaza la imagen de una celda. El archivo llega como cuerpo binario y su descripción,
   * obligatoria, en la URL: así las dos se guardan juntas o no se guarda ninguna.
   */
  @Put(':id/records/:recordId/images/:fieldKey')
  @Audit('update', 'datasets/records')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async setRecordImage(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Param('recordId') recordId: string,
    @Param('fieldKey') fieldKey: string,
    @Query('description') description: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const record = await this.datasetsService.setRecordImage(
      user.organizationId,
      id,
      recordId,
      fieldKey,
      uploadedImageOf(req),
      description,
    );

    return res
      .status(HttpStatusCode.Ok)
      .json(
        new ApiResponseBuilder<typeof record>()
          .setData(record)
          .setMessage('Image saved')
          .setSuccess(true)
          .build(),
      );
  }

  @Delete(':id/records/:recordId/images/:fieldKey')
  @Audit('update', 'datasets/records')
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async removeRecordImage(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Param('recordId') recordId: string,
    @Param('fieldKey') fieldKey: string,
    @Res() res: Response,
  ) {
    const record = await this.datasetsService.removeRecordImage(
      user.organizationId,
      id,
      recordId,
      fieldKey,
    );

    return res
      .status(HttpStatusCode.Ok)
      .json(
        new ApiResponseBuilder<typeof record>()
          .setData(record)
          .setMessage('Image removed')
          .setSuccess(true)
          .build(),
      );
  }

  /**
   * La imagen de una celda, para el `<img>` del panel (la cookie de sesión viaja sola). La URL
   * lleva el id de la imagen, que cambia si se reemplaza, así que el navegador la guarda en caché
   * para siempre. Una página de la rejilla pide decenas a la vez: de ahí su propio límite.
   */
  @Get(':id/records/:recordId/images/:fieldKey/:imageId')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  @Throttle({ default: { limit: 1200, ttl: 60000 } })
  async recordImage(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Param('recordId') recordId: string,
    @Param('fieldKey') fieldKey: string,
    @Param('imageId') imageId: string,
    @Res() res: Response,
  ) {
    const stream = await this.datasetsService.openRecordImage(
      user.organizationId,
      id,
      recordId,
      fieldKey,
      imageId,
    );
    sendStoredImage(res, stream);
  }

  /**
   * Búsqueda desde el dashboard, con el mismo motor que usa el agente. Sirve para que el cliente
   * compruebe qué va a encontrar su bot antes de conectarlo.
   */
  @Post(':id/search')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async search(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Body() body: SearchDatasetDto,
    @Res() res: Response,
  ) {
    const result = await this.datasetsService.search(user.organizationId, id, body);

    const apiResponse = new ApiResponseBuilder<typeof result>()
      .setData(result)
      .setMessage('Search completed successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }

  @Get(':id/values')
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.VIEWER)
  async fieldValues(
    @CurrentUser() user: UserPayload,
    @Param('id') id: string,
    @Query('field') field: string,
    @Query('limit', new DefaultValuePipe(MAX_PAGE_SIZE), ParseIntPipe) limit: number,
    @Res() res: Response,
  ) {
    const result = await this.datasetsService.fieldValues(user.organizationId, id, field, limit);

    const apiResponse = new ApiResponseBuilder<typeof result>()
      .setData(result)
      .setMessage('Field values retrieved successfully')
      .setSuccess(true);

    return res.status(HttpStatusCode.Ok).json(apiResponse.build());
  }
}
