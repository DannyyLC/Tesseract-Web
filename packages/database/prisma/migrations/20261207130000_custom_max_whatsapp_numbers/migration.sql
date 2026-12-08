-- Override por organización del tope de números de WhatsApp vivos (null = valor del plan).
-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "customMaxWhatsappNumbers" INTEGER;
