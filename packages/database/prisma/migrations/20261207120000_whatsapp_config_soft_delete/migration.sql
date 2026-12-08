-- Soft delete de números de WhatsApp. Hasta ahora eliminar un número borraba la fila: sus
-- plantillas se iban en cascada y las conversaciones perdían el número por el que llegaron.
-- Desde aquí se marca `deletedAt` y el teléfono solo es único entre los números vivos.
--
-- `deletedAt` ya existía (nunca se escribía), así que hoy todas las filas tienen NULL y el índice
-- parcial se crea sobre los mismos datos que cumplían el único actual: no puede fallar por
-- duplicados.
--
-- En producción, crear el índice nuevo ANTES de borrar el viejo, para que el teléfono nunca quede
-- sin unicidad. Si se quiere sin bloquear escrituras: CREATE UNIQUE INDEX CONCURRENTLY, fuera de
-- una transacción, y verificar `indisvalid` (ver CLAUDE.md).

-- CreateIndex (partial unique: un teléfono no se repite entre números vivos)
CREATE UNIQUE INDEX "whatsapp_configs_phoneNumber_live_key" ON "whatsapp_configs"("phoneNumber") WHERE "deletedAt" IS NULL;

-- DropIndex
DROP INDEX "whatsapp_configs_phoneNumber_key";
