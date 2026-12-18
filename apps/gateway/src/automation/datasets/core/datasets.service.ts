import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DATASET_EXPORT_CSV_NAME,
  DATASET_EXPORT_IMAGES_DIR,
  DATASET_IMAGE_DESCRIPTION_MAX_LENGTH,
  DATASET_IMAGE_UPLOAD_MAX_BYTES,
  DatasetDto,
  DatasetField,
  DatasetImportImageIssue,
  DatasetImportPrepareResponse,
  DatasetFieldValuesResponse,
  DatasetImportResultDto,
  DatasetImportRowError,
  DatasetRangeFilter,
  DatasetRecordDto,
  DatasetSearchRequest,
  DatasetSearchResponse,
  DatasetSummaryDto,
  DatasetUsageDto,
  datasetImageDescriptionHeader,
  datasetImageDescriptionKey,
  datasetImageDescriptionOf,
  getPlanLimits,
  normalizeDatasetImageName,
} from '@tesseract/types';
import { randomUUID } from 'crypto';
import { once } from 'events';
import { PassThrough, Readable } from 'stream';
import { ZipFile } from 'yazl';
import { Prisma, ToolConnectionStatus } from '@tesseract/database';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { EmailService } from '@/messaging/notifications/email/email.service';
import { maskEmail } from '@/platform/common/utils/mask-email';
import { PrismaService } from '../../../platform/database/prisma.service';
import { fromCsvCell, looksLikeCsvText, matchCsvHeader, parseCsv, toCsvLine } from './csv.util';
import { DatasetImagesService, isImageId } from './dataset-images.service';
import { DatasetQueryService } from './dataset-query.service';
import {
  ComputePlan,
  applyImageDescriptions,
  buildComputePlan,
  fieldsOfType,
  imageCellsOf,
  liveFields,
  mergeFields,
  normalizeImageDescription,
  slugifyKey,
  validateFields,
  validateRecord,
} from './dataset-schema.validator';
import { evaluateFormula, formulaDependencies, parseFormula } from './formula';

/** Techo por importación. Evita que un archivo enorme monopolice una petición. */
const MAX_IMPORT_ROWS = 5000;

/** Filas que la exportación lee por consulta: el catálogo nunca se carga entero en memoria. */
const EXPORT_BATCH_SIZE = 1000;

/**
 * El BOM le dice a Excel que el archivo es UTF-8. Sin él, Excel en Windows lo abre como ANSI y
 * los acentos y la ñ salen rotos. La importación lo quita al leer.
 */
const UTF8_BOM = '\uFEFF';

/**
 * Filas por lote del recálculo de fórmulas.
 *
 * Se leen y se escriben de mil en mil en vez de fila por fila: con decenas de miles de registros,
 * un `UPDATE` por fila son decenas de miles de viajes a la base. Mil filas son 2 000 parámetros,
 * muy por debajo del techo de 65 535 de Postgres.
 */
const RECOMPUTE_BATCH_SIZE = 1000;

/**
 * Una transacción interactiva de Prisma expira **a los 5 segundos** por defecto, y `PrismaService`
 * no configura otra cosa. Recalcular un catálogo grande se pasa de ahí sin despeinarse y moriría
 * con `P2028` a media columna, así que el límite se sube explícitamente.
 *
 * Los 540 s quedan por debajo del `--timeout=600` con el que el Gateway se despliega en Cloud Run:
 * de nada sirve una transacción que sobreviva a la request que la abrió.
 */
const RECOMPUTE_TRANSACTION_OPTIONS = { timeout: 540_000, maxWait: 10_000 };

/** Imágenes que se copian a la vez al confirmar una importación. Son copias dentro de GCS. */
const PROMOTE_CONCURRENCY = 16;

/** Cuántos avisos de imagen se devuelven. Igual que con las filas, los primeros bastan. */
const MAX_REPORTED_ISSUES = 50;

/** Una fila del archivo ya validada, con lo que traían sus celdas de imagen (sin resolver). */
interface ParsedImportRow {
  /** Número de fila del archivo, 1-indexado y contando el encabezado. */
  row: number;
  data: Record<string, string | number | null>;
  imageRefs: { field: DatasetField; name: string; description: string }[];
}

interface ParsedImport {
  valid: ParsedImportRow[];
  errors: DatasetImportRowError[];
  ignoredColumns: string[];
  /** `true` si el archivo trae alguna columna de imagen del catálogo. */
  hasImageColumns: boolean;
}

/** `true` si el catálogo tiene o tuvo columnas de imagen; solo entonces hay archivos que borrar. */
function hasImageFields(fields: DatasetField[]): boolean {
  return fields.some((field) => field.type === 'image');
}

/** Por qué la descripción de una imagen del archivo no sirve, o `null` si está bien. */
function descriptionProblem(description: string): string | null {
  if (!description) return 'Agrega una descripción para importar esta imagen';
  if (description.length > DATASET_IMAGE_DESCRIPTION_MAX_LENGTH) {
    return `La descripción tiene ${description.length} caracteres y el máximo es ${DATASET_IMAGE_DESCRIPTION_MAX_LENGTH}`;
  }
  return null;
}

/** Encabezados de la exportación: cada columna de imagen va seguida de la de sus descripciones. */
function exportHeader(fields: DatasetField[]): string[] {
  return fields.flatMap((field) =>
    field.type === 'image'
      ? [field.label, datasetImageDescriptionHeader(field.label)]
      : [field.label],
  );
}

/** Una fila de la exportación, en el orden de `exportHeader`. `onImage` avisa de cada imagen. */
function exportCells(
  fields: DatasetField[],
  data: Record<string, string | number | null>,
  onImage?: (imageId: string) => void,
): (string | number | null)[] {
  return fields.flatMap((field) => {
    const value = data[field.key];
    if (field.type !== 'image') return [value];
    if (!isImageId(value)) return [null, null];
    onImage?.(value);
    return [`${value}.jpg`, datasetImageDescriptionOf(data, field.key)];
  });
}

/** `toolName` con el que la tool de datasets vive en `ToolCatalog`. */
export const DATASET_TOOL_NAME = 'dataset';

/**
 * Lee el parámetro `filters` del listado de filas. Solo deja pasar la forma que entiende el motor
 * de búsqueda; columnas o tipos que no existen los descarta después `DatasetQueryService`.
 */
function parseRecordFilters(raw?: string): Pick<DatasetSearchRequest, 'select' | 'range'> {
  if (!raw) return {};

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new BadRequestException('filters no es JSON válido');
  }

  const isRecord = (candidate: unknown): candidate is Record<string, unknown> =>
    typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate);

  if (!isRecord(value)) {
    throw new BadRequestException('filters debe ser un objeto');
  }

  const result: Pick<DatasetSearchRequest, 'select' | 'range'> = {};

  if (isRecord(value.select)) {
    const select: Record<string, string[]> = {};
    for (const [key, values] of Object.entries(value.select)) {
      if (Array.isArray(values) && values.every((item) => typeof item === 'string')) {
        select[key] = values;
      }
    }
    if (Object.keys(select).length > 0) result.select = select;
  }

  if (isRecord(value.range)) {
    const range: Record<string, DatasetRangeFilter> = {};
    const isBound = (bound: unknown) =>
      bound === undefined || typeof bound === 'number' || typeof bound === 'string';
    for (const [key, bounds] of Object.entries(value.range)) {
      if (isRecord(bounds) && isBound(bounds.min) && isBound(bounds.max)) {
        range[key] = {
          min: bounds.min,
          max: bounds.max,
        };
      }
    }
    if (Object.keys(range).length > 0) result.range = range;
  }

  return result;
}

@Injectable()
export class DatasetsService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly datasetQueryService: DatasetQueryService,
    private readonly datasetImagesService: DatasetImagesService,
    private readonly emailService: EmailService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {}

  // ==========================================
  // Límites de plan
  // ==========================================

  /**
   * Límites vigentes de la organización.
   *
   * Lee los overrides desde `organizations.customMax*`, que es de donde los toma
   * `BillingService.enforceLimits()`; usar otra fuente dejaría dos verdades sobre el mismo límite.
   */
  private async resolveLimits(organizationId: string) {
    const organization = await this.prismaService.organization.findUnique({
      where: { id: organizationId },
      select: { plan: true, customMaxDatasets: true, customMaxDatasetRows: true },
    });

    if (!organization) {
      throw new NotFoundException('Organización no encontrada');
    }

    const planLimits = getPlanLimits(organization.plan);

    return {
      maxDatasets: organization.customMaxDatasets ?? planLimits.maxDatasets,
      maxDatasetRows: organization.customMaxDatasetRows ?? planLimits.maxDatasetRows,
    };
  }

  private async countRows(organizationId: string): Promise<number> {
    return this.prismaService.datasetRecord.count({
      where: { dataset: { organizationId, deletedAt: null } },
    });
  }

  async getUsage(organizationId: string): Promise<DatasetUsageDto> {
    const limits = await this.resolveLimits(organizationId);

    const [datasets, rows] = await Promise.all([
      this.prismaService.dataset.count({ where: { organizationId, deletedAt: null } }),
      this.countRows(organizationId),
    ]);

    return {
      datasets,
      maxDatasets: limits.maxDatasets,
      rows,
      maxDatasetRows: limits.maxDatasetRows,
      writesBlocked: limits.maxDatasetRows !== -1 && rows >= limits.maxDatasetRows,
    };
  }

  /**
   * Verifica que quepan `rowsToAdd` filas más.
   *
   * **Solo se consulta al escribir.** Si la organización quedó por encima del límite —lo típico es
   * que haya bajado de plan— conserva sus filas y su agente las sigue consultando; lo único que se
   * bloquea es agregar más. Recortar aquí, como se hace con workflows y API keys, significaría
   * borrar datos que el cliente capturó a mano.
   */
  private async assertRowsFit(organizationId: string, rowsToAdd: number): Promise<void> {
    const limits = await this.resolveLimits(organizationId);

    if (limits.maxDatasetRows === -1) {
      return;
    }

    const current = await this.countRows(organizationId);

    if (current + rowsToAdd > limits.maxDatasetRows) {
      throw new ForbiddenException(
        `Tu plan permite ${limits.maxDatasetRows} filas en total y ya tienes ${current}. ` +
          'Tus datos siguen intactos y tu agente los sigue consultando; para agregar más, ' +
          'libera espacio o sube de plan.',
      );
    }
  }

  // ==========================================
  // Datasets
  // ==========================================

  async list(organizationId: string): Promise<DatasetSummaryDto[]> {
    const datasets = await this.prismaService.dataset.findMany({
      where: { organizationId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: {
        workflows: { select: { id: true } },
        _count: { select: { records: true } },
      },
    });

    return datasets.map((dataset) => ({
      id: dataset.id,
      name: dataset.name,
      description: dataset.description,
      fieldCount: liveFields(dataset.fields as unknown as DatasetField[]).length,
      recordCount: dataset._count.records,
      workflowIds: dataset.workflows.map((workflow) => workflow.id),
      createdAt: dataset.createdAt,
      updatedAt: dataset.updatedAt,
    }));
  }

  /** Carga un dataset asegurando que pertenece a la organización que lo pide. */
  private async loadOwned(organizationId: string, datasetId: string) {
    const dataset = await this.prismaService.dataset.findFirst({
      where: { id: datasetId, organizationId, deletedAt: null },
      include: {
        // Con nombre: el detalle lista los workflows conectados, y resolverlos contra el catálogo
        // completo desde el front obligaría a traérselo entero solo para pintar unos cuantos.
        workflows: { select: { id: true, name: true } },
        _count: { select: { records: true } },
      },
    });

    if (!dataset) {
      throw new NotFoundException('Dataset no encontrado');
    }

    return dataset;
  }

  async getById(organizationId: string, datasetId: string): Promise<DatasetDto> {
    const dataset = await this.loadOwned(organizationId, datasetId);
    const fields = liveFields(dataset.fields as unknown as DatasetField[]);

    return {
      id: dataset.id,
      name: dataset.name,
      description: dataset.description,
      fields,
      recordCount: dataset._count.records,
      workflows: dataset.workflows.map((workflow) => ({ id: workflow.id, name: workflow.name })),
      imagesWithoutDescription: await this.countImagesWithoutDescription(datasetId, fields),
      createdAt: dataset.createdAt,
      updatedAt: dataset.updatedAt,
    };
  }

  private async countImagesWithoutDescription(
    datasetId: string,
    fields: DatasetField[],
  ): Promise<number> {
    const imageFields = fieldsOfType(fields, 'image');
    if (imageFields.length === 0) return 0;

    const perField = imageFields.map(
      (field) => Prisma.sql`COUNT(*) FILTER (
        WHERE "data"->>${field.key} IS NOT NULL
          AND "data"->>${datasetImageDescriptionKey(field.key)} IS NULL
      )`,
    );
    const [row] = await this.prismaService.$queryRaw<{ count: bigint }[]>(Prisma.sql`
      SELECT (${Prisma.join(perField, ' + ')})::bigint AS count
      FROM "dataset_records"
      WHERE "datasetId" = ${datasetId}
    `);

    return Number(row?.count ?? 0);
  }

  async create(
    organizationId: string,
    userId: string,
    input: { name: string; description?: string | null; fields: DatasetField[] },
  ): Promise<DatasetDto> {
    const limits = await this.resolveLimits(organizationId);

    if (limits.maxDatasets !== -1) {
      const current = await this.prismaService.dataset.count({
        where: { organizationId, deletedAt: null },
      });

      if (current >= limits.maxDatasets) {
        throw new ForbiddenException(
          `Tu plan permite ${limits.maxDatasets} ${limits.maxDatasets === 1 ? 'dataset' : 'datasets'} ` +
            'y ya lo alcanzaste. Sube de plan para crear otro.',
        );
      }
    }

    const fields = this.normalizeIncomingFields(input.fields);
    validateFields(fields);

    const dataset = await this.prismaService.dataset.create({
      data: {
        organizationId,
        createdByUserId: userId,
        name: input.name.trim(),
        description: input.description?.trim() || null,
        // eslint ve el input Json de Prisma como compatible con DatasetField[]; tsc no.
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
        fields: fields as unknown as object,
      },
    });

    this.logger.info(
      `Dataset creado: ${dataset.id} (${fields.length} columnas) para org ${organizationId}`,
    );

    return {
      id: dataset.id,
      name: dataset.name,
      description: dataset.description,
      fields,
      recordCount: 0,
      workflows: [],
      imagesWithoutDescription: 0,
      createdAt: dataset.createdAt,
      updatedAt: dataset.updatedAt,
    };
  }

  /** Rellena `key` y `order` cuando la UI no los manda, para que el cliente solo escriba el label. */
  private normalizeIncomingFields(fields: DatasetField[]): DatasetField[] {
    return fields.map((field, index) => ({
      ...field,
      key: field.key?.trim() || slugifyKey(field.label ?? ''),
      label: field.label?.trim() ?? '',
      order: index,
      options:
        field.type === 'select'
          ? [...new Set((field.options ?? []).map((option) => option.trim()).filter(Boolean))]
          : undefined,
      // Solo un número se calcula; en cualquier otro tipo la fórmula se descarta, igual que las
      // opciones fuera de un select.
      formula: field.type === 'number' ? field.formula?.trim() || undefined : undefined,
    }));
  }

  async updateMeta(
    organizationId: string,
    datasetId: string,
    input: { name?: string; description?: string | null },
  ): Promise<DatasetDto> {
    const current = await this.loadOwned(organizationId, datasetId);
    const newName = input.name?.trim();

    await this.prismaService.dataset.update({
      where: { id: datasetId },
      data: {
        ...(newName !== undefined ? { name: newName } : {}),
        ...(input.description !== undefined
          ? { description: input.description?.trim() || null }
          : {}),
      },
    });

    // La tool del catálogo se llamó "Datos: <nombre>" al conectarlo y así se ve en Integraciones.
    // El agente no la usa (recibe el nombre del dataset en cada ejecución), pero sin esto el panel
    // seguiría mostrando el nombre viejo.
    if (newName && newName !== current.name) {
      await this.renameTenantTool(organizationId, datasetId, newName);
    }

    return this.getById(organizationId, datasetId);
  }

  /**
   * Reemplaza la definición de columnas respetando la regla aditiva: las que el cliente ya no
   * manda se marcan como borradas en lugar de desaparecer, y sus valores siguen en las filas.
   *
   * Si el cambio afecta a alguna fórmula, aquí se recalcula la columna entera. Es lo que mantiene
   * honesto el diseño: el valor calculado vive guardado en cada fila, así que cambiar la regla
   * obliga a reescribir lo que esa regla producía.
   */
  async updateFields(
    organizationId: string,
    datasetId: string,
    fields: DatasetField[],
  ): Promise<DatasetDto> {
    const dataset = await this.loadOwned(organizationId, datasetId);
    const current = dataset.fields as unknown as DatasetField[];
    const merged = mergeFields(current, this.normalizeIncomingFields(fields));

    if (!this.formulasNeedRecompute(current, merged)) {
      await this.prismaService.dataset.update({
        where: { id: datasetId },
        // eslint ve el input Json de Prisma como compatible con DatasetField[]; tsc no.
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
        data: { fields: merged as unknown as object },
      });

      return this.getById(organizationId, datasetId);
    }

    const plan = buildComputePlan(merged);
    const startedAt = Date.now();
    let updatedRows = 0;

    // El schema nuevo y los valores recalculados se commitean juntos: si se guardaran por separado,
    // entre una escritura y la otra el catálogo anunciaría una fórmula que sus filas todavía no
    // reflejan. Y como los lectores no se bloquean (MVCC), el agente sigue cotizando con los
    // valores viejos hasta el commit en vez de ver una mezcla de precios viejos y nuevos.
    await this.prismaService.$transaction(async (tx) => {
      await tx.dataset.update({
        where: { id: datasetId },
        // eslint ve el input Json de Prisma como compatible con DatasetField[]; tsc no.
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
        data: { fields: merged as unknown as object },
      });

      updatedRows = await this.recomputeRecords(tx, datasetId, merged, plan);
    }, RECOMPUTE_TRANSACTION_OPTIONS);

    this.logger.info(
      `Dataset ${datasetId}: fórmulas recalculadas, ${updatedRows} filas actualizadas en ` +
        `${Date.now() - startedAt} ms`,
    );

    return this.getById(organizationId, datasetId);
  }

  /**
   * Decide si el cambio de schema obliga a recalcular.
   *
   * El diff se hace entre `current` y `merged`, nunca contra lo que mandó el cliente:
   * `normalizeIncomingFields` reescribe key y order, y `mergeFields` agrega de vuelta las columnas
   * borradas, así que solo esos dos arreglos son comparables entre sí.
   *
   * **Quitarle la fórmula a una columna no ensucia nada**: los últimos valores calculados se quedan
   * y la columna vuelve a ser un número que se captura a mano. Recalcular ahí sería vaciar datos
   * sin que nadie lo haya pedido.
   */
  private formulasNeedRecompute(current: DatasetField[], merged: DatasetField[]): boolean {
    const isLive = (field?: DatasetField): boolean => !!field && !field.deletedAt;
    const currentByKey = new Map(current.map((field) => [field.key, field]));
    const mergedByKey = new Map(merged.map((field) => [field.key, field]));

    for (const field of merged) {
      if (!isLive(field) || !field.formula) {
        continue;
      }

      const before = currentByKey.get(field.key);

      // Fórmula nueva, restaurada, o editada sobre una columna que ya la tenía.
      if (!isLive(before) || before?.formula !== field.formula) {
        return true;
      }

      // La fórmula es la misma, pero alguna de las columnas que usa entró o salió del schema vivo.
      // Sus valores no cambian dentro de un `updateFields`, pero su visibilidad sí, y una
      // dependencia borrada vacía el resultado.
      for (const dependency of formulaDependencies(parseFormula(field.formula))) {
        if (isLive(currentByKey.get(dependency)) !== isLive(mergedByKey.get(dependency))) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Reescribe las columnas calculadas de todas las filas del dataset. Devuelve cuántas cambiaron.
   *
   * Se recalculan **todas** las fórmulas, no solo las que se editaron: con un tope de 30 columnas
   * el costo de CPU es ruido frente al de la escritura, y a cambio desaparece toda una clase de
   * errores —haber calculado mal qué columnas dependían de qué— además de repararse solas las filas
   * que hayan quedado rancias por un fallo anterior.
   *
   * El evaluador es el mismo que usa `validateRecord` al guardar una fila. La fórmula NO se traduce
   * a SQL: el `UPDATE` solo recibe pares (id, valores ya calculados). Dos evaluadores que pudieran
   * discrepar entre sí son justo el fallo que las columnas calculadas existen para evitar.
   */
  private async recomputeRecords(
    tx: Prisma.TransactionClient,
    datasetId: string,
    fields: DatasetField[],
    plan: ComputePlan,
  ): Promise<number> {
    // Las columnas que alimentan las fórmulas son las VIVAS que se capturan a mano. No se puede
    // evaluar contra `data` tal cual viene: el borrado de columna es lógico y su valor sigue
    // físicamente dentro del JSON de la fila, así que una fórmula seguiría calculando con una
    // columna que ya no existe para nadie. Es la misma regla que aplica `validateRecord` al guardar.
    const inputKeys = liveFields(fields)
      .filter((field) => !field.formula)
      .map((field) => field.key);

    let cursor = '';
    let updated = 0;

    for (;;) {
      // Paginado por keyset y no con OFFSET: dentro de la transacción el snapshot es estable, así
      // que avanzar por `id` es seguro y no degrada conforme se avanza. Traer las decenas de miles
      // de filas de golpe no cabría cómodo en la memoria del proceso.
      const page = await tx.$queryRaw<{ id: string; data: Record<string, unknown> }[]>(
        Prisma.sql`
          SELECT "id", "data"
          FROM "dataset_records"
          WHERE "datasetId" = ${datasetId} AND "id" > ${cursor}
          ORDER BY "id"
          LIMIT ${RECOMPUTE_BATCH_SIZE}
        `,
      );

      if (page.length === 0) {
        return updated;
      }

      cursor = page[page.length - 1].id;

      const patches: { id: string; patch: Record<string, number | null> }[] = [];

      for (const row of page) {
        // Copia de trabajo con solo los operandos válidos. El plan viene en orden topológico, así
        // que una fórmula encadenada lee el valor recién calculado de la anterior, no el que traía
        // la fila.
        const values: Record<string, unknown> = {};

        for (const key of inputKeys) {
          values[key] = row.data[key] ?? null;
        }

        const patch: Record<string, number | null> = {};
        let changed = false;

        for (const { key, node } of plan) {
          const value = evaluateFormula(node, values);

          values[key] = value;
          patch[key] = value;

          if (value !== (row.data[key] ?? null)) {
            changed = true;
          }
        }

        // Saltarse las filas cuyo resultado no cambió es la mayor economía disponible: `data` tiene
        // un índice GIN, así que cada UPDATE reescribe su entrada e impide un HOT update.
        if (changed) {
          patches.push({ id: row.id, patch });
        }
      }

      if (patches.length > 0) {
        await tx.$executeRaw(
          Prisma.sql`
            UPDATE "dataset_records" AS r
            SET "data" = r."data" || v."patch"::jsonb,
                "updatedAt" = NOW()
            FROM (VALUES ${Prisma.join(
              patches.map(
                ({ id, patch }) => Prisma.sql`(${id}::text, ${JSON.stringify(patch)}::jsonb)`,
              ),
            )}) AS v("id", "patch")
            WHERE r."id" = v."id"
          `,
        );

        updated += patches.length;
      }
    }
  }

  /**
   * Borrado lógico. Desenlaza el dataset de sus workflows para que ningún agente siga anunciando
   * una tool que ya no responde, pero las filas se conservan.
   */
  async remove(organizationId: string, datasetId: string): Promise<void> {
    await this.loadOwned(organizationId, datasetId);

    // La instancia de tool se va con el dataset: dejarla viva anunciaría al agente una búsqueda
    // que ya no responde. El soft delete conserva el histórico de ejecuciones que la usaron.
    const tenantTools = await this.prismaService.tenantTool.findMany({
      where: {
        organizationId,
        deletedAt: null,
        toolCatalog: { toolName: DATASET_TOOL_NAME },
        config: { path: ['dataset_id'], equals: datasetId },
      },
      select: { id: true },
    });

    const now = new Date();

    await this.prismaService.$transaction([
      this.prismaService.dataset.update({
        where: { id: datasetId },
        data: { deletedAt: now, workflows: { set: [] } },
      }),
      // Una por una y no un `updateMany`: desenlazar de los workflows es una escritura anidada
      // sobre la relación, y `updateMany` no las admite.
      //
      // El `set: []` no es cosmético. Marcar `deletedAt` deja la fila de `WorkflowToTenantTool`
      // en pie, y el payload del agente arma sus tools desde esa relación: el tool muerto seguía
      // viajando con `config` a medias —sin `fields`, sin `api_base`, sin token—, así que el
      // runtime lo descartaba y el agente se quedaba sin catálogo. Mismo orden que sigue
      // `TenantToolService.deleteTool()`.
      ...tenantTools.map((tool) =>
        this.prismaService.tenantTool.update({
          where: { id: tool.id },
          data: {
            deletedAt: now,
            isConnected: false,
            status: ToolConnectionStatus.DISCONNECTED,
            workflows: { set: [] },
          },
        }),
      ),
    ]);

    this.logger.info(`Dataset ${datasetId} borrado (lógico) en org ${organizationId}`);
  }

  // ==========================================
  // Enlace con workflows
  // ==========================================

  /**
   * Encuentra —o crea— la `TenantTool` que representa este dataset.
   *
   * El dataset se le entrega al agente como una tool más, así que hereda gratis el pool de tools
   * por workflow, la asignación por agente, `allowedFunctions` y el filtrado del registry: el motor
   * no necesita saber que existen los datasets.
   *
   * El cliente nunca ve esta instancia ni la palabra "tool": para él solo enlazó un catálogo a un
   * workflow.
   *
   * `userId` es opcional a propósito: `updateTenantTool`/`addWorkflowToTenantTool` en
   * `TenantToolService` usan `createdByUserId` como guarda de permisos (solo su creador o un
   * OWNER pueden tocarla). Cuando conecta un miembro real de la organización, se le asigna a él.
   * Cuando conecta el super admin desde el panel — no es miembro de esta organización, vive en
   * `platform` — se deja en `NULL` para no dejar la tool "bloqueada" para el propio cliente.
   */
  private async ensureTenantTool(
    organizationId: string,
    datasetId: string,
    name: string,
    userId?: string,
  ) {
    const existing = await this.prismaService.tenantTool.findFirst({
      where: {
        organizationId,
        deletedAt: null,
        toolCatalog: { toolName: DATASET_TOOL_NAME },
        config: { path: ['dataset_id'], equals: datasetId },
      },
      select: { id: true },
    });

    if (existing) {
      return existing.id;
    }

    const catalog = await this.prismaService.toolCatalog.findUnique({
      where: { toolName: DATASET_TOOL_NAME },
      select: { id: true, functions: { select: { functionName: true } } },
    });

    if (!catalog) {
      throw new BadRequestException(
        'La tool de datasets no está registrada en el catálogo. Corre el seed de tool catalogs.',
      );
    }

    // `tenant_tools` tiene un índice único parcial sobre (organizationId, displayName) entre las
    // activas: dos datasets con el mismo nombre chocarían al enlazarse.
    const displayName = await this.uniqueToolDisplayName(organizationId, name);

    const created = await this.prismaService.tenantTool.create({
      data: {
        organizationId,
        toolCatalogId: catalog.id,
        displayName,
        config: { dataset_id: datasetId },
        allowedFunctions: catalog.functions.map((fn) => fn.functionName),
        createdByUserId: userId,
        // No hay OAuth que completar: la credencial es un token con alcance que el Gateway firma
        // al construir el payload de cada ejecución.
        isConnected: true,
        status: ToolConnectionStatus.CONNECTED,
        connectedAt: new Date(),
      },
      select: { id: true },
    });

    return created.id;
  }

  private async renameTenantTool(organizationId: string, datasetId: string, name: string) {
    const tool = await this.prismaService.tenantTool.findFirst({
      where: {
        organizationId,
        deletedAt: null,
        toolCatalog: { toolName: DATASET_TOOL_NAME },
        config: { path: ['dataset_id'], equals: datasetId },
      },
      select: { id: true },
    });

    // Un catálogo que nunca se conectó a un workflow todavía no tiene tool.
    if (!tool) return;

    await this.prismaService.tenantTool.update({
      where: { id: tool.id },
      data: { displayName: await this.uniqueToolDisplayName(organizationId, name) },
    });
  }

  private async uniqueToolDisplayName(organizationId: string, name: string): Promise<string> {
    const base = `Datos: ${name}`.slice(0, 80);

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = attempt === 0 ? base : `${base} (${attempt + 1})`;
      const clash = await this.prismaService.tenantTool.findFirst({
        where: { organizationId, displayName: candidate, deletedAt: null },
        select: { id: true },
      });

      if (!clash) {
        return candidate;
      }
    }

    return `${base} ${Date.now()}`;
  }

  /**
   * Conecta el dataset a un workflow: el agente pasa a poder consultarlo.
   *
   * `userId` es quien ejecuta la acción — ver el comentario de `ensureTenantTool()`. Se omite
   * (`undefined`) cuando conecta el super admin desde el panel.
   */
  async linkWorkflow(
    organizationId: string,
    datasetId: string,
    workflowId: string,
    userId?: string,
  ): Promise<void> {
    const dataset = await this.loadOwned(organizationId, datasetId);

    const workflow = await this.prismaService.workflow.findFirst({
      where: { id: workflowId, organizationId, deletedAt: null },
      select: { id: true },
    });

    if (!workflow) {
      throw new NotFoundException('linkWorkflow >> Workflow no encontrado');
    }

    const tenantToolId = await this.ensureTenantTool(
      organizationId,
      datasetId,
      dataset.name,
      userId,
    );

    await this.prismaService.$transaction([
      this.prismaService.dataset.update({
        where: { id: datasetId },
        data: { workflows: { connect: { id: workflowId } } },
      }),
      this.prismaService.tenantTool.update({
        where: { id: tenantToolId },
        data: { workflows: { connect: { id: workflowId } } },
      }),
    ]);

    this.logger.info(`Dataset ${datasetId} enlazado al workflow ${workflowId}`);
  }

  async unlinkWorkflow(
    organizationId: string,
    datasetId: string,
    workflowId: string,
  ): Promise<void> {
    await this.loadOwned(organizationId, datasetId);

    const tenantTool = await this.prismaService.tenantTool.findFirst({
      where: {
        organizationId,
        deletedAt: null,
        toolCatalog: { toolName: DATASET_TOOL_NAME },
        config: { path: ['dataset_id'], equals: datasetId },
      },
      select: { id: true },
    });

    await this.prismaService.$transaction([
      this.prismaService.dataset.update({
        where: { id: datasetId },
        data: { workflows: { disconnect: { id: workflowId } } },
      }),
      ...(tenantTool
        ? [
            this.prismaService.tenantTool.update({
              where: { id: tenantTool.id },
              data: { workflows: { disconnect: { id: workflowId } } },
            }),
          ]
        : []),
    ]);
  }

  /**
   * El cliente ya no conecta el workflow él mismo desde este flujo: solo le avisa a soporte, que
   * hace el enlace a mano tras confirmar con él qué necesita. Va a `SUPPORT_EMAIL_TO`, igual que el
   * resto de las solicitudes internas — no a un buzón propio.
   */
  async requestWorkflowConnection(
    organizationId: string,
    datasetId: string,
    workflowIds: string[],
    userName: string,
    userEmail: string,
  ): Promise<boolean> {
    const dataset = await this.loadOwned(organizationId, datasetId);

    const workflows = await this.prismaService.workflow.findMany({
      where: { id: { in: workflowIds }, organizationId, deletedAt: null },
      select: { id: true, name: true },
    });

    if (workflows.length === 0) {
      throw new NotFoundException('requestWorkflowConnection >> Workflow no encontrado');
    }

    const organization = await this.prismaService.organization.findUnique({
      where: { id: organizationId },
      select: { name: true },
    });
    const organizationName = organization?.name ?? 'Organización desconocida';

    const now = new Date();
    const dateString = now.toLocaleDateString('es-ES', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    const dateTime = `${dateString} a las ${now.toLocaleTimeString('es-ES')}`;

    // Uno solo o varios, mismo correo: es justo lo que evita mandar una solicitud por workflow.
    const workflowsList = workflows
      .map((workflow) => `- ${workflow.name} (${workflow.id})`)
      .join('\n');
    const userMessage =
      `Catálogo: ${dataset.name} (${datasetId})\n` + `Workflows solicitados:\n${workflowsList}`;

    try {
      const emailResult = await this.emailService.sendServiceRequestEmail(
        process.env.SMTP_EMAIL_FROM ?? 'no-reply@fractalops.com.mx',
        process.env.SUPPORT_EMAIL_TO ?? 'support@fractalops.com.mx',
        userEmail,
        userName,
        'Solicitud de conexión de workflow a catálogo',
        userMessage,
        organizationName,
        organizationId,
        dateTime,
      );

      if (!emailResult) {
        this.logger.error(
          `Failed to send workflow connection request email for user ${maskEmail(userEmail)}`,
        );
        return false;
      }

      return true;
    } catch (error) {
      this.logger.error('Error sending workflow connection request email', error);
      return false;
    }
  }

  // ==========================================
  // Consulta
  // ==========================================

  /**
   * Búsqueda con verificación de pertenencia. Es la misma que ejecuta la tool del agente: así lo
   * que el cliente prueba desde el dashboard es exactamente lo que su bot va a encontrar.
   */
  async search(
    organizationId: string,
    datasetId: string,
    request: DatasetSearchRequest,
  ): Promise<DatasetSearchResponse> {
    const dataset = await this.loadOwned(organizationId, datasetId);

    return this.datasetQueryService.search(
      datasetId,
      dataset.fields as unknown as DatasetField[],
      request,
    );
  }

  async fieldValues(
    organizationId: string,
    datasetId: string,
    field: string,
    limit = 100,
  ): Promise<DatasetFieldValuesResponse> {
    const dataset = await this.loadOwned(organizationId, datasetId);

    return this.datasetQueryService.fieldValues(
      datasetId,
      dataset.fields as unknown as DatasetField[],
      field,
      limit,
    );
  }

  // ==========================================
  // Filas
  // ==========================================

  async listRecords(
    organizationId: string,
    datasetId: string,
    limit = 50,
    offset = 0,
    query?: string,
    filters?: string,
    sortBy?: string,
  ): Promise<{ total: number; items: DatasetRecordDto[] }> {
    await this.loadOwned(organizationId, datasetId);

    // Con texto libre, filtros u orden, delega al mismo motor que usa el agente (`search_dataset`)
    // en vez de reimplementar el ILIKE: mismo resultado que vería el bot, mismos límites
    // (columnas `text` y `select` para el texto; `number`/`date` se filtran por rango).
    const trimmedQuery = query?.trim();
    const parsed = parseRecordFilters(filters);
    if (trimmedQuery || parsed.select || parsed.range || sortBy) {
      return this.search(organizationId, datasetId, {
        query: trimmedQuery || undefined,
        ...parsed,
        sortBy,
        limit,
        offset,
      });
    }

    const [total, records] = await Promise.all([
      this.prismaService.datasetRecord.count({ where: { datasetId } }),
      this.prismaService.datasetRecord.findMany({
        where: { datasetId },
        orderBy: { createdAt: 'desc' },
        take: Math.min(limit, 200),
        skip: offset,
      }),
    ]);

    return {
      total,
      items: records.map((record) => ({
        id: record.id,
        data: record.data as Record<string, string | number | null>,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      })),
    };
  }

  /** Una fila por id. La usa `get_dataset_item` para devolver la ficha completa. */
  async getRecord(
    organizationId: string,
    datasetId: string,
    recordId: string,
  ): Promise<DatasetRecordDto | null> {
    const record = await this.prismaService.datasetRecord.findFirst({
      where: { id: recordId, datasetId, dataset: { organizationId, deletedAt: null } },
    });

    if (!record) {
      return null;
    }

    return {
      id: record.id,
      data: record.data as Record<string, string | number | null>,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  async createRecord(
    organizationId: string,
    datasetId: string,
    data: Record<string, unknown>,
  ): Promise<DatasetRecordDto> {
    const dataset = await this.loadOwned(organizationId, datasetId);
    await this.assertRowsFit(organizationId, 1);

    const normalized = validateRecord(dataset.fields as unknown as DatasetField[], data);

    const record = await this.prismaService.datasetRecord.create({
      data: { datasetId, data: normalized },
    });

    return {
      id: record.id,
      data: normalized,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  /**
   * Editar no consume cupo: no aumenta el conteo de filas, así que una organización por encima de
   * su límite puede seguir corrigiendo lo que ya tiene (y depurarlo para volver a estar debajo).
   */
  async updateRecord(
    organizationId: string,
    datasetId: string,
    recordId: string,
    data: Record<string, unknown>,
  ): Promise<DatasetRecordDto> {
    const dataset = await this.loadOwned(organizationId, datasetId);
    const existing = await this.prismaService.datasetRecord.findFirst({
      where: { id: recordId, datasetId },
    });

    if (!existing) {
      throw new NotFoundException('Fila no encontrada');
    }

    const fields = dataset.fields as unknown as DatasetField[];
    // Las imágenes no se cambian desde aquí (ver `validateRecord`): se conservan tal cual. Lo que sí
    // se puede corregir es su descripción, sin volver a subir la foto.
    const normalized = {
      ...validateRecord(fields, data),
      ...applyImageDescriptions(
        fields,
        imageCellsOf(fields, existing.data as Record<string, unknown>),
        data,
      ),
    };

    const record = await this.prismaService.datasetRecord.update({
      where: { id: recordId },
      data: { data: normalized },
    });

    return {
      id: record.id,
      data: normalized,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  async deleteRecord(organizationId: string, datasetId: string, recordId: string): Promise<void> {
    const dataset = await this.loadOwned(organizationId, datasetId);

    const deleted = await this.prismaService.datasetRecord.deleteMany({
      where: { id: recordId, datasetId },
    });

    if (deleted.count === 0) {
      throw new NotFoundException('Fila no encontrada');
    }

    if (hasImageFields(dataset.fields as unknown as DatasetField[])) {
      await this.datasetImagesService.deleteForRecords(organizationId, datasetId, [recordId]);
    }
  }

  /**
   * Borra las filas seleccionadas en la rejilla.
   *
   * A diferencia de `deleteRecord`, **no falla si alguna ya no está**. Que el conteo no cuadre es
   * lo normal cuando hay dos pestañas abiertas o alguien más borró esa fila primero, y no es un
   * error de quien pidió el borrado: con un `NotFound` la UI mostraría un fallo justo después de
   * haber borrado filas de verdad. Se devuelve lo que se borró y el front reporta ese número.
   *
   * El `datasetId` del `where` es lo que impide borrar filas de otro catálogo mandando ids ajenos.
   */
  async deleteRecords(
    organizationId: string,
    datasetId: string,
    recordIds: string[],
  ): Promise<{ deleted: number }> {
    const dataset = await this.loadOwned(organizationId, datasetId);

    const { count } = await this.prismaService.datasetRecord.deleteMany({
      where: { id: { in: recordIds }, datasetId },
    });

    // Las imágenes cuelgan de `datasets/{org}/{este dataset}/{fila}/`: un id ajeno no tiene nada
    // bajo ese prefijo, así que no hace falta filtrar antes cuáles eran de este catálogo.
    if (hasImageFields(dataset.fields as unknown as DatasetField[])) {
      await this.datasetImagesService.deleteForRecords(organizationId, datasetId, recordIds);
    }

    return { deleted: count };
  }

  /**
   * Borra todas las filas del dataset. El dataset y su schema se conservan —a diferencia de
   * `remove()`, que da de baja el catálogo entero— así que sigue enlazado a sus workflows y listo
   * para recibir una captura o importación nueva.
   */
  async clearRecords(organizationId: string, datasetId: string): Promise<{ deleted: number }> {
    const dataset = await this.loadOwned(organizationId, datasetId);

    const { count } = await this.prismaService.datasetRecord.deleteMany({
      where: { datasetId },
    });

    // Vaciar es vaciar: las imágenes se van con sus filas. Se espera a que terminen porque Cloud
    // Run deja sin CPU lo que siga corriendo después de responder.
    if (hasImageFields(dataset.fields as unknown as DatasetField[])) {
      await this.datasetImagesService.deleteForDataset(organizationId, datasetId);
    }

    return { deleted: count };
  }

  // ==========================================
  // Imágenes de una celda
  // ==========================================

  private imageFieldOf(dataset: { fields: unknown }, fieldKey: string): DatasetField {
    const field = fieldsOfType(dataset.fields as DatasetField[], 'image').find(
      (candidate) => candidate.key === fieldKey,
    );
    if (!field) {
      throw new BadRequestException(`La columna "${fieldKey}" no es una columna de imagen`);
    }
    return field;
  }

  private toRecordDto(record: {
    id: string;
    data: unknown;
    createdAt: Date;
    updatedAt: Date;
  }): DatasetRecordDto {
    return {
      id: record.id,
      data: record.data as Record<string, string | number | null>,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  /**
   * Pone (o reemplaza) la imagen de una celda junto con su descripción, que es obligatoria. Las dos
   * se escriben con una sola sentencia que toca solo esas llaves del JSON: si alguien edita otra
   * celda de la misma fila al mismo tiempo, ninguno de los dos pisa al otro.
   */
  async setRecordImage(
    organizationId: string,
    datasetId: string,
    recordId: string,
    fieldKey: string,
    file: Buffer,
    rawDescription: string | undefined,
  ): Promise<DatasetRecordDto> {
    const dataset = await this.loadOwned(organizationId, datasetId);
    const field = this.imageFieldOf(dataset, fieldKey);
    // Antes de procesar el archivo: sin descripción no hay nada que guardar.
    const description = normalizeImageDescription(field, rawDescription);

    const existing = await this.prismaService.datasetRecord.findFirst({
      where: { id: recordId, datasetId },
      select: { data: true },
    });
    if (!existing) {
      throw new NotFoundException('Fila no encontrada');
    }

    const jpeg = await this.datasetImagesService.process(file);
    const imageId = await this.datasetImagesService.store(
      organizationId,
      datasetId,
      recordId,
      jpeg,
    );

    const [updated] = await this.prismaService.$queryRaw<
      { id: string; data: unknown; createdAt: Date; updatedAt: Date }[]
    >(Prisma.sql`
      UPDATE "dataset_records"
      SET "data" = "data" || jsonb_build_object(
            ${field.key}::text, ${imageId}::text,
            ${datasetImageDescriptionKey(field.key)}::text, ${description}::text
          ),
          "updatedAt" = NOW()
      WHERE "id" = ${recordId} AND "datasetId" = ${datasetId}
      RETURNING "id", "data", "createdAt", "updatedAt"
    `);

    if (!updated) {
      // La borraron mientras se procesaba la imagen: la imagen nueva sobra.
      await this.datasetImagesService.deleteImage(organizationId, datasetId, recordId, imageId);
      throw new NotFoundException('Fila no encontrada');
    }

    const previous = (existing.data as Record<string, unknown> | null)?.[field.key];
    if (isImageId(previous)) {
      await this.datasetImagesService.deleteImage(organizationId, datasetId, recordId, previous);
    }

    return this.toRecordDto(updated);
  }

  /** Quita la imagen de una celda, con su descripción: sin la foto ya no describe nada. */
  async removeRecordImage(
    organizationId: string,
    datasetId: string,
    recordId: string,
    fieldKey: string,
  ): Promise<DatasetRecordDto> {
    const dataset = await this.loadOwned(organizationId, datasetId);
    const field = this.imageFieldOf(dataset, fieldKey);

    const existing = await this.prismaService.datasetRecord.findFirst({
      where: { id: recordId, datasetId },
      select: { data: true },
    });
    if (!existing) {
      throw new NotFoundException('Fila no encontrada');
    }

    const [updated] = await this.prismaService.$queryRaw<
      { id: string; data: unknown; createdAt: Date; updatedAt: Date }[]
    >(Prisma.sql`
      UPDATE "dataset_records"
      SET "data" = ("data" - ${datasetImageDescriptionKey(field.key)}::text)
            || jsonb_build_object(${field.key}::text, NULL),
          "updatedAt" = NOW()
      WHERE "id" = ${recordId} AND "datasetId" = ${datasetId}
      RETURNING "id", "data", "createdAt", "updatedAt"
    `);

    if (!updated) {
      throw new NotFoundException('Fila no encontrada');
    }

    const previous = (existing.data as Record<string, unknown> | null)?.[field.key];
    if (isImageId(previous)) {
      await this.datasetImagesService.deleteImage(organizationId, datasetId, recordId, previous);
    }

    return this.toRecordDto(updated);
  }

  /**
   * Comprueba, para la tool del agente, que una celda tiene imagen. Los mensajes van dirigidos al
   * modelo: le dicen qué corregir.
   */
  async checkRecordImage(
    organizationId: string,
    datasetId: string,
    recordId: string,
    fieldKey: string,
  ): Promise<{ ok: true; column: string }> {
    const dataset = await this.loadOwned(organizationId, datasetId);
    const imageFields = fieldsOfType(dataset.fields as unknown as DatasetField[], 'image');
    const field = imageFields.find((candidate) => candidate.key === fieldKey);

    if (!field) {
      throw new BadRequestException(
        `"${fieldKey}" no es una columna de imagen. Columnas de imagen: ${imageFields
          .map((candidate) => candidate.key)
          .join(', ')}`,
      );
    }

    const record = await this.prismaService.datasetRecord.findFirst({
      where: { id: recordId, datasetId },
      select: { data: true },
    });

    if (!record) {
      throw new NotFoundException('No existe una fila con ese id en este catálogo');
    }

    if (!isImageId((record.data as Record<string, unknown> | null)?.[field.key])) {
      throw new NotFoundException(`Esa fila no tiene imagen en "${field.label}"`);
    }

    return { ok: true, column: field.label };
  }

  /**
   * El archivo de una celda, para verlo en el panel. Solo si la celda sigue apuntando a esa
   * imagen: así la URL (que lleva el id) se puede guardar en caché para siempre.
   */
  async openRecordImage(
    organizationId: string,
    datasetId: string,
    recordId: string,
    fieldKey: string,
    imageId: string,
  ): Promise<Readable> {
    const dataset = await this.loadOwned(organizationId, datasetId);
    const field = this.imageFieldOf(dataset, fieldKey);

    const record = await this.prismaService.datasetRecord.findFirst({
      where: { id: recordId, datasetId },
      select: { data: true },
    });
    const current = (record?.data as Record<string, unknown> | null)?.[field.key];

    if (!isImageId(imageId) || current !== imageId) {
      throw new NotFoundException('Imagen no encontrada');
    }

    return this.datasetImagesService.openStream(organizationId, datasetId, recordId, imageId);
  }

  /**
   * Lee y valida el archivo sin guardar nada. Es el mismo análisis para la revisión previa y para
   * la confirmación, así que lo que el cliente vio antes de subir sus imágenes es lo que se guarda.
   */
  private parseImport(dataset: { fields: unknown }, csv: string): ParsedImport {
    const allFields = dataset.fields as DatasetField[];
    const fields = liveFields(allFields);

    // Antes de parsear: un .xlsx llega como el mojibake de leer un zip en UTF-8 y, sin este corte,
    // recorrería toda la importación para morir en "ninguna columna coincide" — un mensaje que
    // manda a revisar los encabezados cuando el problema es el formato del archivo.
    if (!looksLikeCsvText(csv)) {
      throw new BadRequestException(
        'El archivo no parece un CSV de texto. Guárdalo como CSV (UTF-8) desde Excel o Google Sheets.',
      );
    }

    const rows = parseCsv(csv);

    if (rows.length < 2) {
      throw new BadRequestException(
        'El archivo necesita una fila de encabezados y al menos una fila de datos',
      );
    }

    const [header, ...body] = rows;

    if (body.length > MAX_IMPORT_ROWS) {
      throw new BadRequestException(
        `El archivo trae ${body.length} filas y el máximo por importación es ${MAX_IMPORT_ROWS}. ` +
          'Divídelo en varios archivos.',
      );
    }

    // El mapeo de encabezados es el mismo que corre el navegador al elegir el archivo (vive en
    // `@tesseract/types`), así que el aviso previo y lo que aquí se importa no pueden discrepar.
    const match = matchCsvHeader(fields, header);
    const { columns, descriptions } = match;

    if (match.recognized.length === 0) {
      throw new BadRequestException(
        `Ninguna columna del archivo coincide con el dataset. Se esperaba alguna de: ${match.missingFields
          .map((field) => field.label)
          .join(', ')}`,
      );
    }

    // Las fórmulas se compilan una vez para todo el archivo, no una vez por fila.
    const plan = buildComputePlan(allFields);

    const errors: DatasetImportRowError[] = [];
    const valid: ParsedImportRow[] = [];

    body.forEach((cells, index) => {
      const raw: Record<string, unknown> = {};
      const imageRefs: ParsedImportRow['imageRefs'] = [];
      const descriptionByField = new Map<string, string>();

      descriptions.forEach((field, columnIndex) => {
        if (!field) return;
        descriptionByField.set(field.key, fromCsvCell(cells[columnIndex] ?? '').trim());
      });

      columns.forEach((field, columnIndex) => {
        if (!field) return;
        // `fromCsvCell`: deshace el apóstrofo con el que la exportación neutraliza fórmulas.
        const value = fromCsvCell(cells[columnIndex] ?? '');
        if (field.type === 'image') {
          if (value.trim()) {
            imageRefs.push({
              field,
              name: value.trim(),
              description: descriptionByField.get(field.key) ?? '',
            });
          }
        } else {
          raw[field.key] = value;
        }
      });

      try {
        valid.push({ row: index + 2, data: validateRecord(allFields, raw, plan), imageRefs });
      } catch (error) {
        errors.push({
          // +2: el encabezado es la fila 1 y el índice arranca en 0.
          row: index + 2,
          message: error instanceof Error ? error.message : 'Fila inválida',
        });
      }
    });

    return {
      valid,
      errors,
      ignoredColumns: match.unknownHeaders,
      hasImageColumns: match.recognized.some((field) => field.type === 'image'),
    };
  }

  /**
   * Primer paso de una importación: revisa el archivo y decide qué imágenes hay que subir.
   *
   * No guarda ninguna fila. Lo que sí deja es el manifiesto de la importación: la lista de los
   * únicos archivos que se van a aceptar después, que son los que nombra alguna celda de imagen
   * de una fila válida, traen descripción, vienen en el paquete y no pesan de más. Todo lo demás del
   * ZIP o de la carpeta nunca sale de la computadora del cliente.
   *
   * El límite de filas se revisa aquí, antes de que el cliente espere a que suban 200 fotos para
   * enterarse de que no le cabían.
   */
  async prepareImport(
    organizationId: string,
    datasetId: string,
    csv: string,
    files: { name: string; size: number }[] = [],
  ): Promise<DatasetImportPrepareResponse> {
    const dataset = await this.loadOwned(organizationId, datasetId);
    const parsed = this.parseImport(dataset, csv);

    if (parsed.valid.length > 0) {
      await this.assertRowsFit(organizationId, parsed.valid.length);
    }

    const sizes = new Map<string, number>();
    for (const file of files) {
      const name = normalizeDatasetImageName(file.name);
      // Si el paquete trae dos archivos con el mismo nombre (cambia solo en mayúsculas), cuenta
      // el primero, igual que en el navegador.
      if (name && !sizes.has(name)) sizes.set(name, file.size);
    }

    const issues: DatasetImportImageIssue[] = [];
    const toUpload = new Set<string>();

    for (const row of parsed.valid) {
      for (const ref of row.imageRefs) {
        const name = normalizeDatasetImageName(ref.name);
        // Todos los motivos juntos, para corregir la celda de una sola vez.
        const problems: string[] = [];

        if (!name) {
          problems.push(
            `Las imágenes se buscan solo dentro de la carpeta ${DATASET_EXPORT_IMAGES_DIR}/`,
          );
        } else if (!sizes.has(name)) {
          problems.push('No viene en el paquete');
        } else if ((sizes.get(name) ?? 0) > DATASET_IMAGE_UPLOAD_MAX_BYTES) {
          problems.push('Pesa más de 10 MB');
        }

        const missing = descriptionProblem(ref.description);
        if (missing) problems.push(missing);

        if (problems.length > 0) {
          issues.push({
            row: row.row,
            column: ref.field.label,
            name: ref.name,
            message: problems.join('. '),
          });
        } else if (name) {
          toUpload.add(name);
        }
      }
    }

    const imagesToUpload = [...toUpload];
    const importId =
      imagesToUpload.length > 0
        ? await this.datasetImagesService.createImport(organizationId, datasetId, imagesToUpload)
        : null;

    return {
      importId,
      validRows: parsed.valid.length,
      failedRows: parsed.errors.length,
      errors: parsed.errors.slice(0, MAX_REPORTED_ISSUES),
      ignoredColumns: parsed.ignoredColumns,
      imagesToUpload,
      imageIssues: issues.slice(0, MAX_REPORTED_ISSUES),
      imageIssueCount: issues.length,
    };
  }

  /**
   * Segundo paso: una imagen de la importación. Solo se acepta si su nombre está en el manifiesto,
   * y se revisa y se vuelve a generar antes de dejarla en espera. Ninguna fila cambia todavía.
   */
  async uploadImportImage(
    organizationId: string,
    datasetId: string,
    importId: string,
    name: string,
    file: Buffer,
  ): Promise<void> {
    await this.loadOwned(organizationId, datasetId);

    const names = await this.importNames(organizationId, datasetId, importId);
    const normalized = normalizeDatasetImageName(name);
    const index = normalized ? names.indexOf(normalized) : -1;

    if (index === -1) {
      throw new BadRequestException('Este archivo no forma parte de la importación');
    }

    const jpeg = await this.datasetImagesService.process(file);
    await this.datasetImagesService.stage(organizationId, datasetId, importId, index, jpeg);
  }

  /**
   * El manifiesto se lee en cada imagen que sube el navegador; con cientos de imágenes por
   * importación, una caché corta en memoria ahorra igual número de descargas de GCS.
   */
  private readonly importNamesCache = new Map<string, { names: string[]; at: number }>();

  private async importNames(
    organizationId: string,
    datasetId: string,
    importId: string,
  ): Promise<string[]> {
    const key = `${organizationId}:${datasetId}:${importId}`;
    const cached = this.importNamesCache.get(key);
    if (cached && Date.now() - cached.at < 60_000) {
      return cached.names;
    }

    const names = await this.datasetImagesService.readImport(organizationId, datasetId, importId);
    this.importNamesCache.set(key, { names, at: Date.now() });
    if (this.importNamesCache.size > 20) {
      const oldest = this.importNamesCache.keys().next();
      if (!oldest.done) this.importNamesCache.delete(oldest.value);
    }
    return names;
  }

  /**
   * Último paso: guarda las filas, todas en una sola sentencia, con las imágenes que sí llegaron.
   *
   * El archivo se vuelve a leer y a validar entero: el navegador lo manda otra vez y nada de lo
   * que diga se da por bueno. Una celda de imagen solo se llena con un archivo que esta misma
   * importación subió y pasó la revisión, y solo si trae descripción; si no, la fila entra igual y
   * la celda queda vacía y reportada, para que una foto mal nombrada no impida actualizar precios.
   *
   * Las imágenes se copian a sus filas **antes** de crear las filas. Si la base falla, las copias
   * se borran y no queda nada a medias; si el cliente nunca confirma, nada cambió.
   */
  async commitImport(
    organizationId: string,
    datasetId: string,
    csv: string,
    importId?: string,
  ): Promise<DatasetImportResultDto> {
    const dataset = await this.loadOwned(organizationId, datasetId);
    const parsed = this.parseImport(dataset, csv);
    const { valid, errors } = parsed;

    const issues: DatasetImportImageIssue[] = [];
    let imagesImported = 0;

    if (valid.length > 0) {
      await this.assertRowsFit(organizationId, valid.length);

      const names = importId
        ? await this.datasetImagesService.readImport(organizationId, datasetId, importId)
        : [];
      const staged = importId
        ? await this.datasetImagesService.stagedIndexes(organizationId, datasetId, importId)
        : new Set<number>();
      const indexByName = new Map(names.map((name, index) => [name, index]));

      // Los ids se generan aquí y no en la base: la ruta de cada imagen cuelga de su fila, así que
      // hay que conocerlos antes de copiar.
      const rows = valid.map((row) => ({ id: randomUUID(), data: { ...row.data } }));
      const copies: {
        rowIndex: number;
        field: DatasetField;
        index: number;
        name: string;
        description: string;
      }[] = [];

      valid.forEach((row, rowIndex) => {
        for (const ref of row.imageRefs) {
          const name = normalizeDatasetImageName(ref.name);
          const index = name ? indexByName.get(name) : undefined;
          const missing = descriptionProblem(ref.description);

          if (!missing && index !== undefined && staged.has(index)) {
            copies.push({
              rowIndex,
              field: ref.field,
              index,
              name: ref.name,
              description: ref.description,
            });
          } else {
            issues.push({
              row: row.row,
              column: ref.field.label,
              name: ref.name,
              message:
                missing ??
                (index === undefined
                  ? 'No viene en el paquete'
                  : 'No se pudo subir: no es una imagen válida o se interrumpió la subida'),
            });
          }
        }
      });

      const promoted: { rowIndex: number; recordId: string }[] = [];
      // Solo hay copias si la importación trae imágenes subidas, y eso implica un `importId`.
      const stagingId = importId ?? '';
      for (let start = 0; start < copies.length; start += PROMOTE_CONCURRENCY) {
        await Promise.all(
          copies.slice(start, start + PROMOTE_CONCURRENCY).map(async (copy) => {
            const record = rows[copy.rowIndex];
            try {
              record.data[copy.field.key] = await this.datasetImagesService.promote(
                organizationId,
                datasetId,
                stagingId,
                copy.index,
                record.id,
              );
              record.data[datasetImageDescriptionKey(copy.field.key)] = copy.description;
              promoted.push({ rowIndex: copy.rowIndex, recordId: record.id });
              imagesImported += 1;
            } catch (error) {
              this.logger.error(
                `Importación ${importId}: no se pudo copiar la imagen ${copy.index}: ${(error as Error).message}`,
              );
              issues.push({
                row: valid[copy.rowIndex].row,
                column: copy.field.label,
                name: copy.name,
                message: 'No se pudo guardar la imagen',
              });
            }
          }),
        );
      }

      try {
        await this.prismaService.datasetRecord.createMany({
          data: rows.map((row) => ({ id: row.id, datasetId, data: row.data })),
        });
      } catch (error) {
        await this.datasetImagesService.deleteForRecords(organizationId, datasetId, [
          ...new Set(promoted.map((entry) => entry.recordId)),
        ]);
        throw error;
      }
    }

    if (importId) {
      await this.datasetImagesService.discardImport(organizationId, datasetId, importId);
    }

    this.logger.info(
      `Importación en dataset ${datasetId}: ${valid.length} filas, ${errors.length} rechazadas, ` +
        `${imagesImported} imágenes, ${issues.length} imágenes sin poner`,
    );

    return {
      imported: valid.length,
      failed: errors.length,
      // Un archivo mal mapeado genera un error por fila; mostrar las primeras basta para
      // entender qué se rompió sin devolver 5000 mensajes iguales.
      errors: errors.slice(0, MAX_REPORTED_ISSUES),
      ignoredColumns: parsed.ignoredColumns,
      ...((parsed.hasImageColumns || imagesImported > 0) && {
        images: {
          imported: imagesImported,
          failed: issues.length,
          issues: issues.sort((a, b) => a.row - b.row).slice(0, MAX_REPORTED_ISSUES),
        },
      }),
    };
  }

  /**
   * Exportación a CSV, para respaldo o para corregir en Excel y volver a importar.
   *
   * Encabezados con el nombre visible de cada columna, que es lo que reconoce la importación, así
   * que el archivo vuelve a entrar tal cual (tras "Vaciar datos", si se quiere reemplazar). Las
   * columnas calculadas salen con su valor y la importación las ignora y las recalcula.
   *
   * Devuelve un generador: el controlador escribe cada pedazo conforme sale de la base, así que un
   * catálogo grande no se arma completo en memoria.
   */
  async exportCsv(
    organizationId: string,
    datasetId: string,
  ): Promise<{ name: string; chunks: AsyncGenerator<string> }> {
    const dataset = await this.loadOwned(organizationId, datasetId);
    const fields = liveFields(dataset.fields as unknown as DatasetField[]);

    return { name: dataset.name, chunks: this.exportChunks(datasetId, fields) };
  }

  /**
   * Exportación con imágenes: un ZIP con `datos.csv` y `imagenes/<id>.jpg`, que es exactamente lo
   * que acepta la importación. `null` si el catálogo no tiene columnas de imagen: entonces se
   * exporta el CSV de siempre.
   *
   * Cada celda de imagen sale con el nombre de su archivo dentro del ZIP, y en la columna de al lado
   * su descripción. El nombre es el id de la imagen, así que nunca hay dos iguales, y viaja con su
   * fila aunque el cliente reordene el CSV.
   *
   * Nada se arma en memoria: las filas se leen por lotes y cada imagen se lee de GCS justo cuando
   * le toca entrar al ZIP. Las imágenes ya son JPEG, así que van sin comprimir (comprimirlas solo
   * gastaría CPU para ganar nada).
   */
  async exportPackage(
    organizationId: string,
    datasetId: string,
  ): Promise<{ name: string; stream: Readable } | null> {
    const dataset = await this.loadOwned(organizationId, datasetId);
    const fields = liveFields(dataset.fields as unknown as DatasetField[]);

    if (!fields.some((field) => field.type === 'image')) {
      return null;
    }

    const zip = new ZipFile();
    const csv = new PassThrough();
    zip.addReadStream(csv, DATASET_EXPORT_CSV_NAME);

    const addImage = (recordId: string, imageId: string) => {
      zip.addReadStreamLazy(
        `${DATASET_EXPORT_IMAGES_DIR}/${imageId}.jpg`,
        { compress: false },
        (callback) => {
          // Si un archivo falta en GCS, su entrada sale vacía en vez de cortar el ZIP entero a la
          // mitad de la descarga. Al reimportarlo se reporta como imagen inválida.
          const output = new PassThrough();
          const source = this.datasetImagesService.openStream(
            organizationId,
            datasetId,
            recordId,
            imageId,
          );
          source.on('error', (error: Error) => {
            this.logger.error(
              `Exportación de ${datasetId}: falta la imagen ${imageId}: ${error.message}`,
            );
            output.end();
          });
          source.pipe(output);
          callback(null, output);
        },
      );
    };

    const fill = async () => {
      if (!csv.write(UTF8_BOM + toCsvLine(exportHeader(fields)))) {
        await once(csv, 'drain');
      }

      let cursor: string | undefined;
      for (;;) {
        const records = await this.prismaService.datasetRecord.findMany({
          where: { datasetId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: EXPORT_BATCH_SIZE,
          ...(cursor && { cursor: { id: cursor }, skip: 1 }),
          select: { id: true, data: true },
        });
        if (records.length === 0) break;

        const lines = records.map((record) => {
          const data = (record.data ?? {}) as Record<string, string | number | null>;
          return toCsvLine(exportCells(fields, data, (imageId) => addImage(record.id, imageId)));
        });

        if (!csv.write(lines.join(''))) {
          await once(csv, 'drain');
        }

        if (records.length < EXPORT_BATCH_SIZE) break;
        cursor = records[records.length - 1].id;
      }

      csv.end();
      zip.end();
    };

    const output = zip.outputStream as unknown as Readable;

    fill().catch((error: Error) => {
      this.logger.error(`Exportación de ${datasetId} interrumpida: ${error.message}`);
      output.destroy(error);
    });

    return { name: dataset.name, stream: output };
  }

  private async *exportChunks(datasetId: string, fields: DatasetField[]): AsyncGenerator<string> {
    yield UTF8_BOM + toCsvLine(exportHeader(fields));

    let cursor: string | undefined;
    for (;;) {
      // Más antiguas primero y desempate por id: el orden es estable aunque varias filas compartan
      // `createdAt` (una importación las crea todas en la misma sentencia).
      const records = await this.prismaService.datasetRecord.findMany({
        where: { datasetId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: EXPORT_BATCH_SIZE,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
        select: { id: true, data: true },
      });
      if (records.length === 0) return;

      yield records
        .map((record) => {
          const data = (record.data ?? {}) as Record<string, string | number | null>;
          return toCsvLine(exportCells(fields, data));
        })
        .join('');

      if (records.length < EXPORT_BATCH_SIZE) return;
      cursor = records[records.length - 1].id;
    }
  }
}
