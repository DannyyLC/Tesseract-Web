-- Bitácora de auditoría: rol del actor, índices de consulta del panel y conservar los eventos
-- al borrar una organización (SET NULL en vez de CASCADE).
--
-- Índices sin CONCURRENTLY a propósito: `audit_logs` está vacía en producción (nada escribía en
-- ella hasta este cambio), así que se crean al instante y pueden ir en la transacción de Prisma.
--
-- Prisma también proponía `DROP INDEX "dataset_records_data_idx"`: ese índice GIN se creó a mano
-- en su migración y no se puede declarar en el schema. Se quitó de aquí; no hay que borrarlo.

-- DropForeignKey
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_organizationId_fkey";

-- DropIndex
DROP INDEX "audit_logs_organizationId_idx";

-- AlterTable
ALTER TABLE "audit_logs" ADD COLUMN     "actorRole" "UserRole";

-- CreateIndex
CREATE INDEX "audit_logs_organizationId_timestamp_idx" ON "audit_logs"("organizationId", "timestamp" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_actorRole_timestamp_idx" ON "audit_logs"("actorRole", "timestamp" DESC);

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
