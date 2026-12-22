import type { PrismaService } from '@/platform/database/prisma.service';
import { Prisma, SubscriptionPlan } from '@tesseract/database';
import { PLATFORM_ORG_SLUG } from '@/platform/common/constants/platform-org.constant';

export const PLATFORM_ORG_NAME = 'Platform';

/**
 * La organización de plataforma, donde viven las cuentas de super admin. Se crea si no existe:
 * el bootstrap de variables de entorno y la aceptación de una invitación al equipo de soporte
 * pueden ser los primeros en necesitarla.
 */
export async function ensurePlatformOrganization(
  prisma: Pick<PrismaService, 'organization'>,
): Promise<{ id: string; slug: string }> {
  return prisma.organization.upsert({
    where: { slug: PLATFORM_ORG_SLUG },
    update: {},
    create: {
      name: PLATFORM_ORG_NAME,
      slug: PLATFORM_ORG_SLUG,
      plan: SubscriptionPlan.FREE,
      isActive: true,
      allowOverages: false,
    },
    select: { id: true, slug: true },
  });
}
