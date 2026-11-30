-- Eventos programados (docs/plans/eventos-programados.md).
--
-- Al aplicar a mano en producción (Cloud SQL Studio):
--   * El índice parcial de abajo es sobre una tabla nueva y vacía: no hace falta CONCURRENTLY.
--   * El llenado de "lastInboundAt" recorre "messages" una vez. Es seguro correrlo de nuevo.
--   * Registrar la migración en "_prisma_migrations" con el sha256 de este archivo.

-- CreateEnum
CREATE TYPE "ScheduledEventLevel" AS ENUM ('PLATFORM_INTERNAL', 'PLATFORM_ENFORCED', 'ORGANIZATION', 'WORKFLOW', 'CONVERSATION');

-- CreateEnum
CREATE TYPE "ScheduledEventStatus" AS ENUM ('PENDING', 'QUEUED', 'RUNNING', 'DONE', 'EXPIRED', 'FAILED', 'PAUSED');

-- CreateEnum
CREATE TYPE "ScheduledEventActorType" AS ENUM ('USER', 'AGENT', 'SYSTEM');

-- AlterTable
-- Valores por defecto de organización que nunca tuvieron forma de escribirse (siempre NULL) y que
-- nada leía, salvo `defaultInactivityHours`: el cierre por inactividad se ajusta por workflow o
-- usa el valor de plataforma.
ALTER TABLE "organizations" DROP COLUMN "defaultInactivityHours",
DROP COLUMN "defaultMaxCostPerConv",
DROP COLUMN "defaultMaxMessages",
ADD COLUMN     "customMaxEventHorizonDays" INTEGER,
ADD COLUMN     "customMaxPendingEventsPerConversation" INTEGER;

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "lastInboundAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "whatsapp_templates" ADD COLUMN     "body" TEXT;

-- CreateTable
CREATE TABLE "scheduled_events" (
    "id" TEXT NOT NULL,
    "level" "ScheduledEventLevel" NOT NULL,
    "action" TEXT NOT NULL,
    "systemKey" TEXT,
    "organizationId" TEXT,
    "workflowId" TEXT,
    "conversationId" TEXT,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "recurrence" TEXT,
    "recurrenceTimezone" TEXT,
    "notes" TEXT,
    "toleranceMinutes" INTEGER,
    "status" "ScheduledEventStatus" NOT NULL DEFAULT 'PENDING',
    "version" INTEGER NOT NULL DEFAULT 1,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "result" JSONB,
    "createdByType" "ScheduledEventActorType" NOT NULL,
    "createdById" TEXT,
    "updatedByType" "ScheduledEventActorType",
    "updatedById" TEXT,
    "queuedAt" TIMESTAMP(3),
    "executedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scheduled_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "scheduled_events_systemKey_key" ON "scheduled_events"("systemKey");

-- CreateIndex
CREATE INDEX "scheduled_events_conversationId_status_idx" ON "scheduled_events"("conversationId", "status");

-- CreateIndex
CREATE INDEX "scheduled_events_organizationId_status_idx" ON "scheduled_events"("organizationId", "status");

-- CreateIndex
CREATE INDEX "scheduled_events_workflowId_status_idx" ON "scheduled_events"("workflowId", "status");

-- CreateIndex
CREATE INDEX "scheduled_events_status_executedAt_idx" ON "scheduled_events"("status", "executedAt");

-- AddForeignKey
ALTER TABLE "scheduled_events" ADD CONSTRAINT "scheduled_events_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_events" ADD CONSTRAINT "scheduled_events_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_events" ADD CONSTRAINT "scheduled_events_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Índice del despachador: solo recorre eventos vivos, así la tabla puede crecer con eventos
-- terminados sin que la consulta se vuelva lenta.
CREATE INDEX "scheduled_events_live_dueAt_idx" ON "scheduled_events"("dueAt")
  WHERE "status" IN ('PENDING', 'QUEUED');

-- Hora del último mensaje del cliente en conversaciones existentes, para que la ventana de 24 h
-- de WhatsApp/Messenger funcione desde el primer evento.
UPDATE "conversations" AS c
SET "lastInboundAt" = m."lastInboundAt"
FROM (
  SELECT "conversationId", MAX("createdAt") AS "lastInboundAt"
  FROM "messages"
  WHERE "role" = 'USER'
  GROUP BY "conversationId"
) AS m
WHERE m."conversationId" = c."id"
  AND c."lastInboundAt" IS NULL;

-- Tool del sistema "scheduled_events" (mismo bloque que seed.sql).
INSERT INTO "tool_catalog" ("id", "toolName", "displayName", "description", "displayNameEn", "descriptionEn", "provider", "category", "icon", "isActive", "isInBeta", "createdAt", "updatedAt")
VALUES (gen_random_uuid(), 'scheduled_events', 'Eventos programados', 'Permite al agente programar seguimientos y recordatorios en la conversacion, y responderlos cuando llegan.', 'Scheduled events', 'Lets the agent schedule follow-ups and reminders in the conversation, and answer them when they fire.', 'platform', 'productivity', 'mdi:calendar-clock', true, false, now(), now())
ON CONFLICT ("toolName") DO UPDATE SET
  "displayName" = EXCLUDED."displayName",
  "description" = EXCLUDED."description",
  "displayNameEn" = EXCLUDED."displayNameEn",
  "descriptionEn" = EXCLUDED."descriptionEn",
  "provider" = EXCLUDED."provider",
  "category" = EXCLUDED."category",
  "icon" = EXCLUDED."icon",
  "isActive" = EXCLUDED."isActive",
  "isInBeta" = EXCLUDED."isInBeta",
  "updatedAt" = now();

DELETE FROM "tool_functions"
WHERE "toolCatalogId" = (SELECT "id" FROM "tool_catalog" WHERE "toolName" = 'scheduled_events')
  AND "functionName" NOT IN ('listar_eventos', 'crear_evento', 'editar_evento', 'eliminar_evento', 'responder_evento');

INSERT INTO "tool_functions" ("id", "toolCatalogId", "functionName", "displayName", "description", "displayNameEn", "descriptionEn", "icon", "category", "dangerLevel", "oauthScopes", "isActive", "isInBeta", "createdAt", "updatedAt")
VALUES (gen_random_uuid(), (SELECT "id" FROM "tool_catalog" WHERE "toolName" = 'scheduled_events'), 'listar_eventos', 'Listar eventos', 'Lista los eventos pendientes de la conversacion.', 'List events', 'Lists the conversation''s pending events.', 'mdi:format-list-bulleted', 'read', 'SAFE', ARRAY[]::text[], true, false, now(), now())
ON CONFLICT ("toolCatalogId", "functionName") DO UPDATE SET
  "displayName" = EXCLUDED."displayName",
  "description" = EXCLUDED."description",
  "displayNameEn" = EXCLUDED."displayNameEn",
  "descriptionEn" = EXCLUDED."descriptionEn",
  "icon" = EXCLUDED."icon",
  "category" = EXCLUDED."category",
  "dangerLevel" = EXCLUDED."dangerLevel",
  "oauthScopes" = EXCLUDED."oauthScopes",
  "isActive" = true,
  "isInBeta" = false,
  "updatedAt" = now();

INSERT INTO "tool_functions" ("id", "toolCatalogId", "functionName", "displayName", "description", "displayNameEn", "descriptionEn", "icon", "category", "dangerLevel", "oauthScopes", "isActive", "isInBeta", "createdAt", "updatedAt")
VALUES (gen_random_uuid(), (SELECT "id" FROM "tool_catalog" WHERE "toolName" = 'scheduled_events'), 'crear_evento', 'Crear evento', 'Programa un seguimiento o recordatorio en la conversacion.', 'Create event', 'Schedules a follow-up or reminder in the conversation.', 'mdi:calendar-plus', 'write', 'SAFE', ARRAY[]::text[], true, false, now(), now())
ON CONFLICT ("toolCatalogId", "functionName") DO UPDATE SET
  "displayName" = EXCLUDED."displayName",
  "description" = EXCLUDED."description",
  "displayNameEn" = EXCLUDED."displayNameEn",
  "descriptionEn" = EXCLUDED."descriptionEn",
  "icon" = EXCLUDED."icon",
  "category" = EXCLUDED."category",
  "dangerLevel" = EXCLUDED."dangerLevel",
  "oauthScopes" = EXCLUDED."oauthScopes",
  "isActive" = true,
  "isInBeta" = false,
  "updatedAt" = now();

INSERT INTO "tool_functions" ("id", "toolCatalogId", "functionName", "displayName", "description", "displayNameEn", "descriptionEn", "icon", "category", "dangerLevel", "oauthScopes", "isActive", "isInBeta", "createdAt", "updatedAt")
VALUES (gen_random_uuid(), (SELECT "id" FROM "tool_catalog" WHERE "toolName" = 'scheduled_events'), 'editar_evento', 'Editar evento', 'Cambia la fecha o la nota de un evento pendiente.', 'Edit event', 'Changes the date or the note of a pending event.', 'mdi:calendar-edit', 'write', 'SAFE', ARRAY[]::text[], true, false, now(), now())
ON CONFLICT ("toolCatalogId", "functionName") DO UPDATE SET
  "displayName" = EXCLUDED."displayName",
  "description" = EXCLUDED."description",
  "displayNameEn" = EXCLUDED."displayNameEn",
  "descriptionEn" = EXCLUDED."descriptionEn",
  "icon" = EXCLUDED."icon",
  "category" = EXCLUDED."category",
  "dangerLevel" = EXCLUDED."dangerLevel",
  "oauthScopes" = EXCLUDED."oauthScopes",
  "isActive" = true,
  "isInBeta" = false,
  "updatedAt" = now();

INSERT INTO "tool_functions" ("id", "toolCatalogId", "functionName", "displayName", "description", "displayNameEn", "descriptionEn", "icon", "category", "dangerLevel", "oauthScopes", "isActive", "isInBeta", "createdAt", "updatedAt")
VALUES (gen_random_uuid(), (SELECT "id" FROM "tool_catalog" WHERE "toolName" = 'scheduled_events'), 'eliminar_evento', 'Eliminar evento', 'Elimina un evento pendiente de la conversacion.', 'Delete event', 'Deletes a pending event from the conversation.', 'mdi:calendar-remove', 'delete', 'SAFE', ARRAY[]::text[], true, false, now(), now())
ON CONFLICT ("toolCatalogId", "functionName") DO UPDATE SET
  "displayName" = EXCLUDED."displayName",
  "description" = EXCLUDED."description",
  "displayNameEn" = EXCLUDED."displayNameEn",
  "descriptionEn" = EXCLUDED."descriptionEn",
  "icon" = EXCLUDED."icon",
  "category" = EXCLUDED."category",
  "dangerLevel" = EXCLUDED."dangerLevel",
  "oauthScopes" = EXCLUDED."oauthScopes",
  "isActive" = true,
  "isInBeta" = false,
  "updatedAt" = now();

INSERT INTO "tool_functions" ("id", "toolCatalogId", "functionName", "displayName", "description", "displayNameEn", "descriptionEn", "icon", "category", "dangerLevel", "oauthScopes", "isActive", "isInBeta", "createdAt", "updatedAt")
VALUES (gen_random_uuid(), (SELECT "id" FROM "tool_catalog" WHERE "toolName" = 'scheduled_events'), 'responder_evento', 'Responder evento', 'Unica salida cuando un evento despierta al agente: enviar un mensaje, llenar la plantilla o no enviar nada.', 'Answer event', 'The only output when an event wakes the agent: send a message, fill in the template or send nothing.', 'mdi:send-clock', 'write', 'SAFE', ARRAY[]::text[], true, false, now(), now())
ON CONFLICT ("toolCatalogId", "functionName") DO UPDATE SET
  "displayName" = EXCLUDED."displayName",
  "description" = EXCLUDED."description",
  "displayNameEn" = EXCLUDED."displayNameEn",
  "descriptionEn" = EXCLUDED."descriptionEn",
  "icon" = EXCLUDED."icon",
  "category" = EXCLUDED."category",
  "dangerLevel" = EXCLUDED."dangerLevel",
  "oauthScopes" = EXCLUDED."oauthScopes",
  "isActive" = true,
  "isInBeta" = false,
  "updatedAt" = now();
