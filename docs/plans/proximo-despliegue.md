---
title: 'Próximo despliegue — pasos manuales'
description: 'Lo que hay que hacer a mano cuando develop llegue a main: migraciones, secretos, datos del catálogo y verificaciones que el pipeline no hace.'
---

Lista viva de la próxima versión mayor. Cada rama que necesite algo fuera del flujo normal agrega
aquí su sección. Cuando el despliegue termine, se vacía.

Flujo normal: rama → `develop` → `main`. El push a `main` arranca Cloud Build, que despliega
**primero el motor (`agents`) y después el gateway**. El pipeline **no** corre migraciones.

## Resumen

| Cuándo | Qué | De |
| --- | --- | --- |
| Antes del push a `main` | Consulta de `model_params` y del catálogo | Router de proveedores |
| Antes de que arranque el gateway nuevo | 2 migraciones, con su registro | Router de proveedores |
| Después | Precios de caché en el catálogo | Router de proveedores |
| Después | Probar Calendar y Sheets | Router de proveedores |
| Antes de las migraciones de plantillas | Consulta de plantillas repetidas | Plantillas e imágenes |
| Antes de que arranque el gateway nuevo | 3 migraciones, con su registro | Plantillas e imágenes |
| Después | `wabaId`, eventos de estado, nombres de campos y descripciones | Plantillas e imágenes |
| Solo si se usa Gemini | Secreto `GEMINI_API_KEY` | Router de proveedores |

No hay variables de entorno nuevas. `OPENAI_API_KEY` y `ANTHROPIC_API_KEY` ya existen en Secret
Manager y no cambian.

## Router de proveedores LLM (`feat/router-proveedores-llm`)

Contexto completo: [plan del router](./router-proveedores-llm.md).

### 1. Antes del push a `main`

**Hasta dónde va producción.** Comparar con `packages/database/prisma/migrations/`. Si una fila tiene
`finished_at` y `rolled_back_at` en NULL, resolverla antes de seguir (ver `CLAUDE.md`).

```sql
SELECT migration_name, finished_at, rolled_back_at, applied_steps_count
FROM "_prisma_migrations"
ORDER BY started_at;
```

**Parámetros fuera del contrato.** Solo se aceptan `reasoning_effort` y `verbosity` (OpenAI),
`prompt_cache` (Anthropic) y `thinking_level` (Google). Un workflow con otro parámetro sigue
ejecutándose, pero el conector lo ignora y no se podrá volver a guardar hasta quitarlo.

```sql
SELECT 'workflow' AS origen, w.name, a.key AS agente, a.value->>'model' AS modelo,
       a.value->'model_params' AS params
FROM workflows w
CROSS JOIN LATERAL jsonb_each(w.config->'agents') a
WHERE w."deletedAt" IS NULL AND jsonb_typeof(w.config->'agents') = 'object'
  AND a.value ? 'model_params'
UNION ALL
SELECT 'catalogo', provider, NULL, "modelName", "allowedParams"
FROM llm_models
WHERE "isActive" AND "allowedParams" <> '{}'::jsonb;
```

**Filas del catálogo que estorbarían.** La migración falla si `contextWindow` no es positivo, y un
modelo de un proveedor sin conector ya no se puede ejecutar. Debe salir vacía:

```sql
SELECT id, provider, "modelName", "contextWindow"
FROM llm_models
WHERE "contextWindow" <= 0
   OR ("isActive" AND provider NOT IN ('openai', 'anthropic', 'google'));
```

### 2. Migraciones

| Orden | Migración | Qué hace |
| --- | --- | --- |
| 1 | [`20261130215637_llm_models_prompt_cache_and_max_output`](../../packages/database/prisma/migrations/20261130215637_llm_models_prompt_cache_and_max_output/migration.sql) | `llm_models`: precios de caché y `maxOutputTokens` obligatorio, con relleno y dos CHECK |
| 2 | [`20261201234952_execution_content_blocked`](../../packages/database/prisma/migrations/20261201234952_execution_content_blocked/migration.sql) | `executions`: marca de bloqueo de seguridad |

- Se aplican **antes de que arranque el gateway nuevo**, que falla sin esas columnas. El gateway
  anterior sigue ejecutando con ellas, así que pueden correr durante el build.
- Entre la primera migración y el gateway nuevo **no se pueden crear modelos ni cambiar precios**: el
  gateway anterior no manda `maxOutputTokens`. Hacerlo después.
- En Cloud SQL Studio, correr cada sentencia por separado y en orden, sin `BEGIN`/`COMMIT`.

Registrar cada una solo después de confirmar que su SQL quedó aplicado. Si el `migration.sql` cambió,
recalcular el checksum con `sha256sum`.

```sql
INSERT INTO "_prisma_migrations"
  (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
SELECT gen_random_uuid()::text, v.checksum, v.name, now(), now(), 1
FROM (VALUES
  ('256013bebff15efe34cdc118462c852e0f8ee22eea68d785f6b468a985e4a9e3',
   '20261130215637_llm_models_prompt_cache_and_max_output'),
  ('a0fe16df4b452b233a25792ceef7840123a7da8b2c6082daf23f879a30512199',
   '20261201234952_execution_content_blocked')
) AS v(checksum, name)
WHERE NOT EXISTS (
  SELECT 1 FROM "_prisma_migrations" m WHERE m.migration_name = v.name
)
RETURNING migration_name;
```

Verificación (deben salir 6 columnas):

```sql
SELECT table_name, column_name
FROM information_schema.columns
WHERE (table_name = 'llm_models' AND column_name IN
        ('supportsPromptCache', 'cacheReadPricePer1m', 'cacheWritePricePer1m', 'maxOutputTokens'))
   OR (table_name = 'executions' AND column_name IN ('contentBlocked', 'contentBlockReason'));
```

### 3. Durante el despliegue

El motor nuevo convive unos minutos con el gateway anterior. Es compatible, con dos efectos
pasajeros: los tokens de caché de esas ejecuciones no se cobran, y un bloqueo de seguridad queda sin
respuesta.

### 4. Después

- [ ] **Precios de caché.** En `/admin/llm-models`, "Cambiar precio" de cada modelo en uso, con los
      precios de la página oficial del proveedor. OpenAI cachea solo, así que esto afecta el costo
      desde el primer día: sin precio de lectura se sobreestima, y sin precio de escritura se
      subestima en gpt-5.6 o posterior (fuentes secundarias hablan de 1.25× la entrada; confirmarlo).
- [ ] **Caché de Anthropic.** Apagada por defecto. Para usarla: precios en el catálogo y luego
      `prompt_cache` en el agente.
- [ ] **Google Calendar y Sheets.** Con una cuenta conectada, pedirle a un agente que consulte la
      agenda y lea una hoja. La librería `google-auth` subió de 2.41 a 2.63 y las pruebas automáticas
      no usan una cuenta real.
- [ ] **Mensaje de bloqueo.** Opcional por workflow: en la pestaña de medios del editor, "Mensajes al
      usuario" → "Contenido bloqueado por seguridad". Si queda vacío sale el texto genérico.
- [ ] **Un mensaje real por cliente** en WhatsApp: una sola respuesta, sin preámbulo.
- [ ] **Vigilar las primeras horas** fallas, costos en 0 y bloqueos:

```sql
SELECT w.name, count(*) AS ejecuciones,
       count(*) FILTER (WHERE e.status = 'FAILED') AS fallidas,
       count(*) FILTER (WHERE e.error LIKE '%LLM_CALL_FAILED%') AS falla_modelo,
       count(*) FILTER (WHERE e.status = 'COMPLETED' AND e.cost = 0) AS costo_cero,
       count(*) FILTER (WHERE e."contentBlocked") AS bloqueadas
FROM executions e
JOIN workflows w ON w.id = e."workflowId"
WHERE e."startedAt" > now() - interval '6 hours'
GROUP BY w.name
ORDER BY ejecuciones DESC;
```

Una ejecución atendida por una persona (conversación intervenida) también sale con costo 0.

### 5. Solo si se va a usar Gemini

En este orden, porque un secreto inexistente en `cloudbuild.yaml` tumba el deploy:

1. Crear `GEMINI_API_KEY` en Secret Manager.
2. Dar a `tesseract-agents-sa@` el rol `roles/secretmanager.secretAccessor` sobre ese secreto.
3. Agregar `GEMINI_API_KEY=GEMINI_API_KEY:latest` al `--set-secrets` del paso `deploy-agents` en
   `infrastructure/gcp/cloudbuild.yaml`.
4. Dar de alta el modelo en `/admin/llm-models`.

### Si hay que regresar

Volver a la revisión anterior de Cloud Run en **los dos** servicios. Las columnas nuevas se quedan. Dos
cuidados:

- Para crear modelos con el gateway anterior:
  `ALTER TABLE "llm_models" ALTER COLUMN "maxOutputTokens" DROP NOT NULL;`
- Quitar `prompt_cache` de los agentes que lo hayan encendido: el motor anterior se lo mandaría a
  LiteLLM como un parámetro más.
- Un workflow creado en blanco con el panel nuevo no trae `type` ni `graph.type`, y el
  motor anterior los exige. Antes de regresar, ponerlos en esos workflows (`"type": "agent"` y
  `"graph": {"type": "pipeline", ...}`).

### Limpieza posterior

Con ambos servicios nuevos estables, quitar la compatibilidad con versiones anteriores (Fase 11 del
plan): deducir el proveedor por el nombre, `fallbacks` y `model_params_json`.

## Plantillas de WhatsApp e imágenes de catálogo

Contexto: [importar plantillas](./importar-plantillas-whatsapp.md),
[crear plantillas](./crear-plantillas-whatsapp.md) y
[catálogo de tools](../reference/tools-catalog.md). No hay secretos nuevos: el token de imágenes se
firma con `DATASET_TOKEN_SECRET`, que ya existe.

### 1. Antes de migrar

La primera migración agrega una llave única y falla si hay plantillas repetidas. Debe salir vacía;
si no, decidir a mano cuál se queda:

```sql
SELECT "whatsAppConfigId", name, language, count(*)
FROM whatsapp_templates GROUP BY 1, 2, 3 HAVING count(*) > 1;
```

### 2. Migraciones

En orden, cada una en su bloque `DO` con su registro (ver `CLAUDE.md`). Solo agregan columnas
opcionales y la llave única, así que el gateway anterior sigue funcionando con ellas. El nuevo falla
sin ellas.

| Orden | Migración | Qué hace |
| --- | --- | --- |
| 1 | [`20261209120000_whatsapp_templates_import`](../../packages/database/prisma/migrations/20261209120000_whatsapp_templates_import/migration.sql) | Datos de la plantilla en Meta y llave única por número, nombre e idioma |
| 2 | [`20261209130000_whatsapp_templates_authoring`](../../packages/database/prisma/migrations/20261209130000_whatsapp_templates_authoring/migration.sql) | Componentes, motivo de rechazo y fechas de estado |
| 3 | [`20261210120000_whatsapp_template_header_image`](../../packages/database/prisma/migrations/20261210120000_whatsapp_template_header_image/migration.sql) | Formato del encabezado e imagen predeterminada |

La descripción de las imágenes de catálogo vive en la fila: no lleva migración.

### 3. Durante el despliegue

El motor nuevo convive unos minutos con el gateway anterior. Los envíos con plantilla sin imagen
funcionan igual si tienen capturados los nombres de sus campos. El gateway anterior no manda el texto
de la plantilla, así que una que no los tenga falla hasta que arranque el nuevo. Se ve antes con:

```sql
SELECT c.id AS numero, t.name, t.language, t.variables
FROM whatsapp_templates t JOIN whatsapp_configs c ON c.id = t."whatsAppConfigId"
WHERE t.body LIKE '%{{%' AND coalesce(t.variables->'body', '[]'::jsonb) = '[]'::jsonb;
```

### 4. Después

- [ ] **`wabaId`** de los números con conector `meta` que lo tengan en NULL. Sin él no se puede
      importar ni recibir cambios de estado.
- [ ] **Eventos de estado.** En Meta, suscribir `message_template_status_update` y
      `template_category_update`. En YCloud, `whatsapp.template.reviewed` y
      `whatsapp.template.category_updated` en el endpoint de partner. Revisar `SUPPORT_EMAIL_TO`.
- [ ] **Volver a importar** las plantillas con imagen que ya estaban: hasta entonces siguen marcadas
      como no compatibles.
- [ ] **Nombres de los campos.** En "Editar datos en el panel" de cada plantilla, cambiar
      `variable_1`, `variable_2`… por nombres que se entiendan. El agente los lee para saber qué
      poner. El formulario muestra cada nombre junto a su hueco y no guarda si la cantidad no cuadra
      o hay repetidos.
- [ ] **Descripciones.** Escribir la de las imágenes que no la tienen; el panel las señala.
- [ ] **Prueba real.** Crear en YCloud una plantilla con imagen, esperar su aprobación y enviarla con
      una imagen del catálogo y con la predeterminada. Las pruebas automáticas no llaman a YCloud.
- [ ] **Prompts que citen `template_id` o `variables`.** Siguen funcionando, pero conviene quitarles
      UUID, textos y orden de variables: la tool ya se los da al agente.
