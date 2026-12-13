-- Plantillas de WhatsApp con imagen en el header (solo YCloud por ahora).
-- Solo columnas opcionales: no toca datos. Las plantillas con imagen ya importadas siguen marcadas
-- `header_media` hasta la siguiente importación, que les llena `headerFormat` y las libera.

-- AlterTable
ALTER TABLE "whatsapp_templates" ADD COLUMN     "headerFormat" TEXT,
ADD COLUMN     "headerImageId" TEXT;
