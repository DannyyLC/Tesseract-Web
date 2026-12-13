import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@tesseract/database';
import {
  DatasetField,
  DatasetFieldValuesResponse,
  DatasetRecordDto,
  DatasetSearchRequest,
  DatasetSearchResponse,
  MAX_DATASET_FIELDS,
  datasetImageDescriptionKey,
} from '@tesseract/types';
import { PrismaService } from '../../../platform/database/prisma.service';
import { liveFields } from './dataset-schema.validator';

/**
 * Traduce una búsqueda sobre un dataset a SQL contra la columna JSONB.
 *
 * Toda la consulta se arma con `Prisma.sql` y valores parametrizados: las únicas partes que se
 * interpolan como texto son las `key` de las columnas, que ya pasaron por `validateFields()` y solo
 * pueden contener `[a-z0-9_]`.
 *
 * **Por qué `@>` y no `->>` para los `select`:** el índice de `dataset_records` es
 * `GIN (data jsonb_path_ops)`, que solo acelera el operador de contención. Un
 * `data->>'marca' = 'Toyota'` daría el mismo resultado pero ignorando el índice.
 */

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

// Tope de palabras del texto libre: como cada una se compara contra cada columna de texto, el
// peor caso razonable es una palabra por columna posible. Se ata a `MAX_DATASET_FIELDS` (el
// límite real de columnas por dataset) en vez de un número inventado.
const MAX_QUERY_TOKENS = MAX_DATASET_FIELDS;

/**
 * `translate(lower(...))` en vez de `unaccent()`: evita depender de una extensión de Postgres
 * (riesgo de permisos en Cloud SQL). Se aplica la MISMA función a columna y a patrón para que la
 * normalización sea simétrica por construcción.
 */
function normalized(expr: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`translate(lower(${expr}), 'áéíóúñü', 'aeiounu')`;
}

/** Equivalente en TS de `normalized()`, para comparar contra las opciones de un `select`. */
function fold(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

@Injectable()
export class DatasetQueryService {
  constructor(private readonly prismaService: PrismaService) {}

  async search(
    datasetId: string,
    fields: DatasetField[],
    request: DatasetSearchRequest,
  ): Promise<DatasetSearchResponse> {
    const where = this.buildWhere(datasetId, fields, request);
    const limit = Math.min(Math.max(request.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const offset = Math.max(request.offset ?? 0, 0);

    const [countRows, items] = await Promise.all([
      this.prismaService.$queryRaw<{ count: bigint }[]>(
        Prisma.sql`SELECT COUNT(*)::bigint AS count FROM "dataset_records" WHERE ${where}`,
      ),
      this.prismaService.$queryRaw<DatasetRecordDto[]>(
        Prisma.sql`
          SELECT "id", "data", "createdAt", "updatedAt"
          FROM "dataset_records"
          WHERE ${where}
          ORDER BY ${this.buildOrderBy(fields, request.sortBy)}
          LIMIT ${limit} OFFSET ${offset}
        `,
      ),
    ]);

    return { total: Number(countRows[0]?.count ?? 0), items };
  }

  /**
   * Valores distintos de una columna, con su conteo.
   *
   * Es lo que contesta "¿qué marcas manejan?" y lo que desatasca los `select` con demasiadas
   * opciones para caber en la firma de la tool.
   */
  async fieldValues(
    datasetId: string,
    fields: DatasetField[],
    fieldKey: string,
    limit = 100,
  ): Promise<DatasetFieldValuesResponse> {
    const field = liveFields(fields).find((candidate) => candidate.key === fieldKey);

    if (!field) {
      throw new BadRequestException(`La columna "${fieldKey}" no existe en este dataset`);
    }

    // Los valores de una columna de imagen son ids de archivo: listarlos no le dice nada a nadie.
    if (field.type === 'image') {
      throw new BadRequestException(`La columna "${field.label}" es de imágenes y no se puede listar`);
    }

    const rows = await this.prismaService.$queryRaw<{ value: string; count: bigint }[]>(
      Prisma.sql`
        SELECT "data"->>${field.key} AS value, COUNT(*)::bigint AS count
        FROM "dataset_records"
        WHERE "datasetId" = ${datasetId} AND "data"->>${field.key} IS NOT NULL
        GROUP BY 1
        ORDER BY count DESC, value ASC
        LIMIT ${Math.min(limit, 500)}
      `,
    );

    return {
      field: field.key,
      values: rows.map((row) => ({ value: row.value, count: Number(row.count) })),
    };
  }

  private buildWhere(
    datasetId: string,
    fields: DatasetField[],
    request: DatasetSearchRequest,
  ): Prisma.Sql {
    const live = liveFields(fields);
    const byKey = new Map(live.map((field) => [field.key, field]));
    const conditions: Prisma.Sql[] = [Prisma.sql`"datasetId" = ${datasetId}`];

    for (const [key, values] of Object.entries(request.select ?? {})) {
      const field = byKey.get(key);

      if (field?.type !== 'select' || values.length === 0) {
        continue;
      }

      // `@>` compara exacto, pero el modelo manda a veces "toyota" o "Camión " en vez de la
      // opción tal cual. Se lleva cada valor a su opción canónica antes de armar la contención;
      // uno que no corresponde a ninguna viaja igual y da cero filas, que es la respuesta honesta.
      const canonical = new Map((field.options ?? []).map((option) => [fold(option), option]));
      const resolved = [...new Set(values.map((value) => canonical.get(fold(value)) ?? value))];

      // Un OR de contenciones en vez de `@> ANY(...)`: así el planner puede combinar una lectura
      // de índice por valor (BitmapOr), que con ANY sobre un array no siempre consigue.
      const alternatives = resolved.map(
        (value) => Prisma.sql`"data" @> ${JSON.stringify({ [key]: value })}::jsonb`,
      );

      conditions.push(Prisma.sql`(${Prisma.join(alternatives, ' OR ')})`);
    }

    for (const [key, range] of Object.entries(request.range ?? {})) {
      const field = byKey.get(key);

      if (!field || (field.type !== 'number' && field.type !== 'date')) {
        continue;
      }

      // Las fechas se guardan como `YYYY-MM-DD`, que ordena y compara bien como texto: se evita
      // castear a date y con ello el riesgo de reventar contra un valor mal formado.
      const column =
        field.type === 'number'
          ? Prisma.sql`("data"->>${field.key})::numeric`
          : Prisma.sql`("data"->>${field.key})`;

      if (range.min !== undefined && range.min !== null) {
        const bound =
          field.type === 'number'
            ? Prisma.sql`${Number(range.min)}::numeric`
            : Prisma.sql`${String(range.min)}`;
        conditions.push(Prisma.sql`${column} >= ${bound}`);
      }

      if (range.max !== undefined && range.max !== null) {
        const bound =
          field.type === 'number'
            ? Prisma.sql`${Number(range.max)}::numeric`
            : Prisma.sql`${String(range.max)}`;
        conditions.push(Prisma.sql`${column} <= ${bound}`);
      }
    }

    const query = request.query?.trim();

    if (query) {
      // Las columnas `select` también entran: son texto, y quien busca "toyota" en el buscador o
      // el modelo que mete la marca en `query` no tienen por qué saber que "Marca" es un select.
      // De una columna de imagen entra su descripción: es lo que dice qué se ve en ella.
      const textKeys = live.flatMap((field) => {
        if (field.type === 'image') return [datasetImageDescriptionKey(field.key)];
        return field.type === 'text' || field.type === 'select' ? [field.key] : [];
      });

      if (textKeys.length > 0) {
        // "BYD M9" busca "BYD" y "M9" por separado (AND entre palabras) en vez de la frase
        // completa: si "BYD" y "M9" viven en columnas distintas (marca/modelo), la frase completa
        // nunca matchea ninguna columna aunque la fila sea la correcta.
        const tokens = query.split(/\s+/).filter(Boolean).slice(0, MAX_QUERY_TOKENS);

        const tokenConditions = tokens.map((token) => {
          const escaped = token.replace(/[%_\\]/g, (char) => `\\${char}`);
          const pattern = `%${escaped}%`;

          const matches = textKeys.map(
            (key) =>
              Prisma.sql`${normalized(Prisma.sql`"data"->>${key}`)} LIKE ${normalized(Prisma.sql`${pattern}`)}`,
          );

          return Prisma.sql`(${Prisma.join(matches, ' OR ')})`;
        });

        conditions.push(Prisma.sql`(${Prisma.join(tokenConditions, ' AND ')})`);
      }
    }

    return Prisma.join(conditions, ' AND ');
  }

  /**
   * `precio` asciende, `-precio` desciende. Un `sortBy` que no corresponda a una columna ordenable
   * cae al orden de captura en vez de fallar: el modelo lo manda a veces mal y una consulta que
   * devuelve resultados en otro orden es mucho mejor que un error que corta la conversación.
   */
  private buildOrderBy(fields: DatasetField[], sortBy?: string): Prisma.Sql {
    const fallback = Prisma.sql`"createdAt" DESC`;

    if (!sortBy) {
      return fallback;
    }

    const descending = sortBy.startsWith('-');
    const key = descending ? sortBy.slice(1) : sortBy;
    const field = liveFields(fields).find((candidate) => candidate.key === key);

    if (!field) {
      return fallback;
    }

    const column =
      field.type === 'number'
        ? Prisma.sql`("data"->>${field.key})::numeric`
        : Prisma.sql`("data"->>${field.key})`;

    // NULLS LAST en ambas direcciones: una fila sin precio nunca debe encabezar "el más barato".
    return descending
      ? Prisma.sql`${column} DESC NULLS LAST`
      : Prisma.sql`${column} ASC NULLS LAST`;
  }
}
