-- Crear y monitorear plantillas de WhatsApp desde el superadmin
-- (docs/plans/crear-plantillas-whatsapp.md). Solo columnas opcionales: no toca datos.

-- AlterTable
ALTER TABLE "whatsapp_templates" ADD COLUMN     "components" JSONB,
ADD COLUMN     "rejectionReason" TEXT,
ADD COLUMN     "statusUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "submittedAt" TIMESTAMP(3);

