-- CreateEnum
CREATE TYPE "WhatsAppOnboardingType" AS ENUM ('WHATSAPP_BUSINESS_PLATFORM', 'WHATSAPP_BUSINESS_APP');

-- CreateEnum
CREATE TYPE "WhatsAppOnboardingStatus" AS ENUM ('PENDING', 'CONNECTED', 'FAILED');

-- AlterTable
ALTER TABLE "whatsapp_configs" ADD COLUMN     "wabaId" TEXT;

-- CreateTable
CREATE TABLE "whatsapp_onboarding_sessions" (
    "id" TEXT NOT NULL,
    "onboardingType" "WhatsAppOnboardingType" NOT NULL,
    "status" "WhatsAppOnboardingStatus" NOT NULL DEFAULT 'PENDING',
    "wabaId" TEXT,
    "linkedPhoneNumbers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "error" TEXT,
    "completedAt" TIMESTAMP(3),
    "linkExpiresAt" TIMESTAMP(3) NOT NULL,
    "claimedWabaId" TEXT,
    "claimedPhoneNumberId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "requestedByUserId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "whatsapp_onboarding_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "whatsapp_onboarding_sessions_organizationId_idx" ON "whatsapp_onboarding_sessions"("organizationId");

-- CreateIndex
CREATE INDEX "whatsapp_onboarding_sessions_wabaId_idx" ON "whatsapp_onboarding_sessions"("wabaId");

-- CreateIndex
CREATE INDEX "whatsapp_onboarding_sessions_claimedWabaId_status_idx" ON "whatsapp_onboarding_sessions"("claimedWabaId", "status");

-- CreateIndex
CREATE INDEX "whatsapp_configs_wabaId_idx" ON "whatsapp_configs"("wabaId");

-- AddForeignKey
ALTER TABLE "whatsapp_onboarding_sessions" ADD CONSTRAINT "whatsapp_onboarding_sessions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "whatsapp_onboarding_sessions" ADD CONSTRAINT "whatsapp_onboarding_sessions_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
