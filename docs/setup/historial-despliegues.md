---
title: 'Historial de despliegues'
description: 'Qué se desplegó a producción, cuándo y qué se hizo a mano (migraciones, secretos, permisos).'
---

Bitácora de cada despliegue a producción: el commit de `main` que quedó sirviendo y lo que se hizo a
mano alrededor (migraciones, secretos, permisos). Sirve para retomar el contexto, **no** para saber
qué migraciones faltan:

- **Migraciones:** la fuente de verdad es la tabla `_prisma_migrations` de producción. Para saber qué
  falta: `pnpm run db:pendientes` y pegar la consulta en Cloud SQL Studio (0 filas = al día). El
  procedimiento completo está en "Antes de cualquier deploy" de `CLAUDE.md`.
- **Código:** el commit que sirve el gateway va en la etiqueta de su imagen:

  ```bash
  gcloud run services describe gateway --region=us-central1 \
    --format='value(spec.template.spec.containers[0].image,status.traffic)'
  ```

Agregar una entrada arriba en cada despliegue.

---

## 2026-12-09 — Alta de números por Embedded Signup de YCloud

- **`main`:** `72cdec97` (merge de `develop`). Revisión `gateway-00073-ptb` al 100 %.
- **Migraciones** (a mano en Cloud SQL Studio, registradas con su sha256, antes del push):
  - `20261204120000_whatsapp_embedded_signup`
  - `20261207120000_whatsapp_config_soft_delete`: índice único parcial
    `whatsapp_configs_phoneNumber_live_key` con `CONCURRENTLY` (`indisvalid = true`) y después
    `DROP INDEX "whatsapp_configs_phoneNumber_key"`.
  - `20261207130000_custom_max_whatsapp_numbers`
- **Secretos nuevos:** `Y_CLOUD_PARTNER_WEBHOOK_SECRET` y `Y_CLOUD_PARTNER_CUSTOMER_ID`, con
  `roles/secretmanager.secretAccessor` para `tesseract-gateway-sa` secreto por secreto (esa cuenta
  no tiene el rol a nivel proyecto).
- **Verificado:** imagen con el commit correcto, sin errores en logs, el webhook de partner responde
  401 a una firma falsa con `reason: mismatch` (el secreto está cargado).
- **Rollback:** una vez que haya números borrados (`whatsapp_configs."deletedAt"` no nulo), volver a
  una versión anterior no es seguro: el código viejo no ignora los borrados. Revisar antes:
  `SELECT count(*) FROM whatsapp_configs WHERE "deletedAt" IS NOT NULL;`

## 2026-12-04 — Imágenes en catálogos y ajustes del panel

- **`main`:** `021316ab` (avance directo, sin merge). Sin migraciones.

## 2026-11-30 — Eventos programados, Telegram, invitaciones de super admin

- **`main`:** `a1c06cbf` y `3c707bd1` (merges de `develop`), `1bb1a70c`.
- **Migraciones:** `20261121021811_audit_log_actor_role`, `20261124155304_super_admin_invitations`,
  `20261125120000_scheduled_events`, `20261126150000_add_telegram_channel`,
  `20261128224852_tool_functions_is_required`.
- `scheduled_events` se registró al final a propósito: su `DROP COLUMN` de `organizations` corrió
  después de que la revisión nueva estuvo al 100 %. Por eso en `_prisma_migrations` aparece después de
  `tool_functions_is_required` si se ordena por `started_at`.
- Job `tesseract-events-dispatcher` reanudado (cada hora).
