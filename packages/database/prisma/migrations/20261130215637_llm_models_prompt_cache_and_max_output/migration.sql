-- Catálogo de modelos: caché de prompts y tope de salida por llamada.
--
-- Primer paso de los conectores propios por proveedor (docs/plans/router-proveedores-llm.md,
-- Fase 0). Hasta ahora el catálogo solo tenía precio de entrada y de salida, así que el costo
-- con caché salía a precio de lista (un techo, no el valor real).
--
-- - supportsPromptCache + cacheReadPricePer1m + cacheWritePricePer1m: con false, los dos
--   precios van en NULL; con true, el de lectura es obligatorio. El de escritura solo lo cobra
--   Anthropic; esa regla depende del proveedor y la valida el gateway
--   (`llmModelCatalogProblems`, packages/types), no el CHECK.
-- - maxOutputTokens: tope de salida que acepta el proveedor por llamada. Default cuando el
--   agente no define `max_tokens` (Anthropic lo exige en cada llamada).
--
-- NO incluye el "DropIndex ... dataset_records_data_idx" que Prisma propuso al generar este
-- archivo: es el índice GIN de 20260810180135_add_datasets (jsonb_path_ops no se puede
-- declarar en schema.prisma). Diff espurio, ver 20260818173500_add_fiscal_profile_and_cfdi.
--
-- Aditiva para el código anterior: no lee las columnas nuevas. Pero tras aplicarla, el
-- gateway anterior ya no puede crear modelos ni versionar precios (no manda maxOutputTokens,
-- que es NOT NULL): desplegar el gateway nuevo justo después.

-- AlterTable
ALTER TABLE "llm_models" ADD COLUMN     "cacheReadPricePer1m" DECIMAL(19,6),
ADD COLUMN     "cacheWritePricePer1m" DECIMAL(19,6),
ADD COLUMN     "maxOutputTokens" INTEGER,
ADD COLUMN     "supportsPromptCache" BOOLEAN NOT NULL DEFAULT false;

-- Backfill de maxOutputTokens. Valor real de la documentación de cada proveedor (consultada el
-- 2026-11-27): los siete modelos vigentes aceptan 128 000 tokens de salida por llamada. Para
-- cualquier otra fila (modelos retirados o de prueba) no hay dato: se usa contextWindow.
UPDATE "llm_models"
SET "maxOutputTokens" = LEAST(128000, "contextWindow")
WHERE "modelName" IN (
  'gpt-6-luna', 'gpt-6.1-sol', 'gpt-5.4-mini', 'gpt-5.6-luna',
  'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'
);

UPDATE "llm_models"
SET "maxOutputTokens" = "contextWindow"
WHERE "maxOutputTokens" IS NULL;

ALTER TABLE "llm_models" ALTER COLUMN "maxOutputTokens" SET NOT NULL;

-- Integridad en la base, además del gateway: una fila escrita a mano en Cloud SQL Studio
-- tampoco puede quedar con precios de caché incoherentes ni con un tope imposible.
ALTER TABLE "llm_models" ADD CONSTRAINT "llm_models_prompt_cache_prices" CHECK (
  ("supportsPromptCache" AND "cacheReadPricePer1m" IS NOT NULL)
  OR (NOT "supportsPromptCache" AND "cacheReadPricePer1m" IS NULL AND "cacheWritePricePer1m" IS NULL)
);

ALTER TABLE "llm_models" ADD CONSTRAINT "llm_models_max_output_tokens" CHECK (
  "maxOutputTokens" > 0 AND "maxOutputTokens" <= "contextWindow"
);
