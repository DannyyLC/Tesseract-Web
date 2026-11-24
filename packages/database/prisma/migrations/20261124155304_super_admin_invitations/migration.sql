-- Invitaciones al equipo de soporte (super admin). Tabla nueva: no toca datos existentes.
--
-- Prisma vuelve a proponer `DROP INDEX "dataset_records_data_idx"`: ese índice GIN se creó a mano
-- en su migración y no se puede declarar en el schema. Se quitó; no hay que borrarlo.

-- CreateTable
CREATE TABLE "super_admin_invitations" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "invitedById" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "super_admin_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "super_admin_invitations_email_key" ON "super_admin_invitations"("email");

-- CreateIndex
CREATE UNIQUE INDEX "super_admin_invitations_tokenHash_key" ON "super_admin_invitations"("tokenHash");

-- CreateIndex
CREATE INDEX "super_admin_invitations_expiresAt_idx" ON "super_admin_invitations"("expiresAt");

-- AddForeignKey
ALTER TABLE "super_admin_invitations" ADD CONSTRAINT "super_admin_invitations_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
