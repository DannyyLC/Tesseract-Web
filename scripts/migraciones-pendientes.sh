#!/usr/bin/env bash
#
# Genera la consulta que dice en qué estado está la base de producción respecto a las migraciones
# del repo. Producción no se alcanza desde aquí (Cloud SQL es privado): el script solo imprime el
# SQL, que se pega en Cloud SQL Studio.
#
# La fuente de verdad es la tabla `_prisma_migrations` de producción, no la rama `main` ni una copia
# local: por eso cada migración aplicada a mano se registra ahí con su checksum.
#
# El checksum es el sha256 de cada `migration.sql`, migración por migración: no depende de cuándo ni
# en qué orden se aplicó, solo del contenido del archivo.
#
# Uso:  pnpm run db:pendientes            (o ./scripts/migraciones-pendientes.sh)
#       pnpm run db:pendientes | wl-copy  (directo al portapapeles)
#
# Resultado en Cloud SQL Studio: 0 filas = producción coincide exactamente con el repo. Si no, cada
# fila dice qué migración tiene problema y cuál (ver "Antes de cualquier deploy" en CLAUDE.md).

set -euo pipefail

MIGRATIONS_DIR="$(cd "$(dirname "$0")/../packages/database/prisma/migrations" && pwd)"

values=""
for dir in "$MIGRATIONS_DIR"/*/; do
  name="$(basename "$dir")"
  [[ -f "$dir/migration.sql" ]] || continue
  checksum="$(sha256sum "$dir/migration.sql" | cut -d' ' -f1)"
  values+="${values:+,
}  ('$name', '$checksum')"
done

if [[ -z "$values" ]]; then
  echo "No se encontraron migraciones en $MIGRATIONS_DIR" >&2
  exit 1
fi

cat <<SQL
-- Estado de producción vs. repo (generado por scripts/migraciones-pendientes.sh)
-- 0 filas = producción al día. Cada fila = una migración con problema.
WITH repo(migration_name, checksum) AS (VALUES
$values),
prod AS (
  SELECT migration_name, checksum, finished_at
  FROM "_prisma_migrations"
  WHERE rolled_back_at IS NULL
)
SELECT migration_name,
  CASE
    WHEN p.migration_name IS NULL THEN 'PENDIENTE: no está en producción'
    WHEN r.migration_name IS NULL THEN 'EN PRODUCCIÓN PERO NO EN EL REPO'
    WHEN p.finished_at IS NULL     THEN 'A MEDIAS: bloquea las siguientes'
    WHEN p.checksum <> r.checksum  THEN 'ARCHIVO EDITADO DESPUÉS DE APLICARSE'
  END AS problema
FROM repo r
FULL JOIN prod p USING (migration_name)
WHERE p.migration_name IS NULL
   OR r.migration_name IS NULL
   OR p.finished_at IS NULL
   OR p.checksum <> r.checksum
ORDER BY migration_name;
SQL
