# Tesseract

Monorepo pnpm (workspaces). `apps/gateway` (NestJS), `apps/web-client` (Next.js),
`packages/{database,types,contracts}`.

## Builds

Usa siempre los scripts de la raíz:

```bash
pnpm run build:web        # front
pnpm run build:gateway    # gateway
pnpm run build:all        # database -> types -> gateway -> web
```

**No construyas el front con `next build` ni con `pnpm --filter @tesseract/web-client build`.** El `.env` del
proyecto define `NODE_ENV=development` para desarrollo local, y `build:web` lo neutraliza
anteponiendo `NODE_ENV=production`. Sin ese prefijo, `next build` genera un bundle de
servidor que mezcla los runtimes de desarrollo y producción de React, y muere al
prerenderizar la ruta interna `/_global-error` con
`Cannot read properties of null (reading 'useContext')`.

Ese error despista: apunta a una ruta que no existe en el repo, no menciona `NODE_ENV` y
sobrevive a limpiar `.next`. No es un bug de Next. Detalle completo en el commit `b09bb78b`.

## Tests

```bash
pnpm --filter @tesseract/gateway test                            # suite completa
pnpm --filter @tesseract/gateway test --testPathPattern=identity   # sin `--`: pnpm lo pasa tal cual y Jest ignora el filtro
```

## Base de datos

Prisma vive en `packages/database`. Tras tocar el schema:

```bash
cd packages/database
pnpm exec prisma migrate dev --name <nombre> --create-only   # revisa el SQL
pnpm exec prisma migrate dev                                 # aplícalo
pnpm exec prisma generate
```

El Postgres local se levanta con `make db-up` (el compose vive en `infrastructure/local/`).

### Antes de cualquier deploy

El pipeline **no** corre `prisma migrate deploy`: las migraciones se aplican a mano en **Cloud SQL
Studio** (Cloud SQL es privado; no se alcanza desde local ni desde Cloud Shell). La fuente de verdad
de hasta dónde va producción es su tabla `_prisma_migrations`, **no** la rama `main` ni una copia
local. Lo que se ha desplegado y lo hecho a mano en cada ocasión queda en
`docs/setup/historial-despliegues.md`.

**1. Qué falta.** `pnpm run db:pendientes` imprime una consulta que compara cada carpeta de
`packages/database/prisma/migrations/` (nombre y checksum) contra `_prisma_migrations`. Se pega en
Studio. **0 filas = producción al día.** Cada fila es una migración con problema:

- `A MEDIAS` (`finished_at` NULL) → **bloquea todas las siguientes** hasta resolverla. Va primero.
- `PENDIENTE` → si sus objetos ya existen en la base, se aplicó a mano sin registrar: solo
  **registrarla** (el INSERT de abajo), no re-aplicarla. Si no existen, aplicarla.
- `ARCHIVO EDITADO DESPUÉS DE APLICARSE` → el `migration.sql` cambió después de aplicarse en
  producción; revisar el diff antes de seguir. Editar una migración **antes** de aplicarla no
  importa: el checksum se toma del archivo final.
- `EN PRODUCCIÓN PERO NO EN EL REPO` → se renombró o se borró una carpeta ya aplicada.

El `checksum` es el `sha256` de cada `migration.sql` (`sha256sum <ruta>`), migración por migración:
no depende de cuándo ni en qué orden se aplicó. Prisma lo usa para detectar archivos editados.

**2. Aplicar**, en orden y antes del push a `main`. Cada migración va como **un solo** bloque `DO`,
que hace su SQL y su registro juntos: o queda todo o no queda nada. Studio **no** conserva un
`BEGIN`/`COMMIT` repartido en ejecuciones separadas, así que no sirve para esto.

```sql
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE migration_name = '<nombre>') THEN
    RAISE EXCEPTION 'La migración <nombre> ya está registrada';
  END IF;

  -- contenido de migration.sql

  INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count)
  VALUES (gen_random_uuid()::text, '<sha256 del migration.sql>', clock_timestamp(), '<nombre>',
          clock_timestamp(), 1);
END
$$;
```

Sin el INSERT, un futuro `migrate deploy` intentaría recrear lo que ya existe. Conviene probar los
bloques antes contra una base desechable con las migraciones de `origin/main` y comparar su esquema
(`pg_dump --schema-only`) con el de aplicar los `migration.sql` originales.

Para índices en producción, usar `CREATE INDEX CONCURRENTLY` (no bloquea escrituras) y **fuera de
una transacción**, así que no cabe en el `DO`: va sola antes, y el `DO` lleva el resto y el registro.
Si falla a medias deja el índice en estado inválido y Postgres nunca lo usa sin avisar; se verifica
con `SELECT indisvalid FROM pg_index WHERE indexrelid = '"<nombre>"'::regclass;` antes de borrar un
índice viejo al que reemplace.

**3. Secretos nuevos.** `tesseract-gateway-sa` no tiene `secretAccessor` a nivel proyecto: cada
secreto nuevo de `--set-secrets` necesita su permiso, o el paso de Cloud Run falla.

```bash
gcloud secrets add-iam-policy-binding <SECRETO> \
  --member="serviceAccount:tesseract-gateway-sa@fractal-tesseract.iam.gserviceaccount.com" \
  --role="roles/secretmanager.secretAccessor"
```

**4. Push y verificación.** `git push origin main` sin `git pull` antes (`pull.rebase=true` aplana
el merge). Al terminar el build, la imagen del gateway debe llevar el commit de `main`:
`gcloud run services describe gateway --region=us-central1 --format='value(spec.template.spec.containers[0].image,status.traffic)'`.
Anotar el despliegue en `docs/setup/historial-despliegues.md`.

## Convenciones

- Zonas horarias: la fuente de verdad es `Organization.timezone` (IANA, default
  `America/Mexico_City`). `Workflow.timezone` en NULL significa "hereda de la organización";
  un valor explícito es un override. Resuelve siempre con `resolveTimezone()`
  (`platform/common/utils/resolve-timezone.ts`), nunca con `?? 'UTC'`.
- Agrupar por día/hora local: las columnas `DateTime` son `timestamp(3)` **sin** zona, así que
  hace falta la doble conversión `("startedAt" AT TIME ZONE 'UTC') AT TIME ZONE $tz`. Con una
  sola, Postgres lee el valor como hora local y desplaza la serie el offset entero. En TS, las
  claves equivalentes se generan con `platform/common/utils/zoned-dates.ts`; los getters nativos
  de `Date` usan la zona del proceso (UTC en Cloud Run) y no coinciden con el SQL.

- Emails: se normalizan a minúsculas y sin espacios en el borde (transform del DTO), no en
  cada consulta. Util: `platform/common/utils/normalize-email.ts`.
- Segundo factor: toda verificación pasa por `TwoFactorService.verifySecondFactor()`. No
  valides códigos por tu cuenta en un servicio.
