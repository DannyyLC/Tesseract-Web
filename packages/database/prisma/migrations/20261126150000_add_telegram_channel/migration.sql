-- CreateEnum
CREATE TYPE "TelegramConnectionStatus" AS ENUM ('DISCONNECTED', 'CONNECTED', 'ERROR');

-- AlterEnum
ALTER TYPE "ConversationChannel" ADD VALUE 'TELEGRAM';

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "telegramChatId" TEXT,
ADD COLUMN     "telegramConfigId" TEXT;

-- CreateTable
CREATE TABLE "telegram_configs" (
    "id" TEXT NOT NULL,
    "botUsername" TEXT,
    "displayName" TEXT,
    "description" TEXT,
    "botToken" TEXT,
    "webhookSecretToken" TEXT,
    "webhookUrl" TEXT,
    "connectionStatus" "TelegramConnectionStatus" NOT NULL DEFAULT 'DISCONNECTED',
    "lastConnectedAt" TIMESTAMP(3),
    "connectionError" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "approvedAt" TIMESTAMP(3),
    "defaultWorkflowId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "organizationId" TEXT NOT NULL,

    CONSTRAINT "telegram_configs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "telegram_configs_connectionStatus_idx" ON "telegram_configs"("connectionStatus");

-- CreateIndex
CREATE INDEX "telegram_configs_organizationId_idx" ON "telegram_configs"("organizationId");

-- CreateIndex
CREATE INDEX "telegram_configs_deletedAt_idx" ON "telegram_configs"("deletedAt");

-- CreateIndex
CREATE INDEX "conversations_telegramConfigId_idx" ON "conversations"("telegramConfigId");

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_telegramConfigId_fkey" FOREIGN KEY ("telegramConfigId") REFERENCES "telegram_configs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_configs" ADD CONSTRAINT "telegram_configs_defaultWorkflowId_fkey" FOREIGN KEY ("defaultWorkflowId") REFERENCES "workflows"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_configs" ADD CONSTRAINT "telegram_configs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
