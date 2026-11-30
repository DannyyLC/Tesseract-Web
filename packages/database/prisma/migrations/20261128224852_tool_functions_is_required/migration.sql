-- Funciones obligatorias del catálogo de tools.
--
-- Una función con "isRequired" = true no se ofrece para elegir en el panel y el gateway la
-- agrega siempre a las funciones habilitadas (al crear la tool y al ejecutar cada agente).
-- El default false deja todas las funciones existentes como estaban.
--
-- Hoy la única obligatoria es scheduled_events.responder_evento: cuando vence un evento es la
-- única forma en que el agente actúa (mandar un mensaje o decidir no mandarlo). Sin ella todos
-- los eventos terminan en FAILED ("El agente no llamó responder_evento").
--
-- Aditiva y compatible con el código anterior, que no lee la columna.

-- AlterTable
ALTER TABLE "tool_functions" ADD COLUMN "isRequired" BOOLEAN NOT NULL DEFAULT false;

UPDATE "tool_functions"
SET "isRequired" = true
WHERE "functionName" = 'responder_evento'
  AND "toolCatalogId" IN (SELECT "id" FROM "tool_catalog" WHERE "toolName" = 'scheduled_events');
