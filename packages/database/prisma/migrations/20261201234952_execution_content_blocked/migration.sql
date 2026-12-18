-- Bloqueo de seguridad del proveedor en una ejecución (docs/plans/router-proveedores-llm.md,
-- Fase 9). No es un error: la ejecución queda COMPLETED, se cobra y el cliente recibe el
-- mensaje que configuró el workflow. Las columnas permiten verlas en el panel y en analíticas.
--
-- Aditiva: columnas con default, el código anterior no las lee.
--
-- Escrita a mano: la base local estaba apagada al crearla. Mismo SQL que genera Prisma para
-- estos tipos.

-- AlterTable
ALTER TABLE "executions" ADD COLUMN     "contentBlockReason" TEXT,
ADD COLUMN     "contentBlocked" BOOLEAN NOT NULL DEFAULT false;
