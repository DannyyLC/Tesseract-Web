-- Importación de plantillas de WhatsApp desde la WABA (docs/plans/importar-plantillas-whatsapp.md).
--
-- ANTES de aplicarla en producción: la llave única falla si ya hay plantillas repetidas (se
-- capturaban a mano). Revisar con
--   SELECT "whatsAppConfigId", name, language, count(*)
--   FROM whatsapp_templates GROUP BY 1, 2, 3 HAVING count(*) > 1;
-- y resolver lo que salga antes de seguir.

-- AlterTable
ALTER TABLE "whatsapp_templates" ADD COLUMN     "category" TEXT,
ADD COLUMN     "externalId" TEXT,
ADD COLUMN     "parameterFormat" TEXT,
ADD COLUMN     "status" TEXT,
ADD COLUMN     "syncedAt" TIMESTAMP(3),
ADD COLUMN     "unsupportedReason" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_templates_whatsAppConfigId_name_language_key" ON "whatsapp_templates"("whatsAppConfigId", "name", "language");

