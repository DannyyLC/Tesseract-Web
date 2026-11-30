'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Key, KeyRound, Mail, MonitorX, Shield, ShieldCheck, User as UserIcon } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useAuth } from '@/hooks/identity/use-auth';
import ChangePasswordModal from '@/app/[locale]/(dashboard)/profile/_components/change-password-modal';
import LogoutAllModal from '@/app/[locale]/(dashboard)/profile/_components/logout-all-modal';
import {
  btnGhost,
  btnPrimary,
  pageSubtitleClass,
  pageTitleClass,
  rowClass,
  sectionClass,
  sectionTitleClass,
} from '../_styles';

/**
 * Perfil del super admin. A propósito solo permite cambiar la contraseña y cerrar las sesiones:
 * el 2FA es obligatorio para el rol (no se puede desactivar) y los códigos de respaldo se
 * regeneran a través del administrador de la plataforma. El backend rechaza ambas acciones para
 * este rol (`SUPER_ADMIN_2FA_LOCKED`).
 */
export default function AdminProfilePage() {
  const t = useTranslations('Admin.Profile');
  // El layout de /admin ya garantiza que hay sesión de super admin con 2FA activo.
  const { data: user } = useAuth();

  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const [isLogoutAllOpen, setIsLogoutAllOpen] = useState(false);

  if (!user) return null;

  const hasPassword = user.hasPassword !== false;

  return (
    <div className="w-full max-w-3xl space-y-6">
      <div>
        <h1 className={pageTitleClass}>{t('heading')}</h1>
        <p className={pageSubtitleClass}>{t('description')}</p>
      </div>

      <section className={sectionClass}>
        <div className="border-b border-border px-5 py-4">
          <h2 className={sectionTitleClass}>{t('infoTitle')}</h2>
        </div>
        <div className="space-y-1 p-3">
          <InfoRow icon={UserIcon} label={t('nameLabel')} value={user.name} />
          <InfoRow icon={Mail} label={t('emailLabel')} value={user.email} />
          <InfoRow icon={Shield} label={t('roleLabel')} value={t('roleValue')} />
        </div>
      </section>

      <section className={sectionClass}>
        <div className="border-b border-border px-5 py-4">
          <h2 className={sectionTitleClass}>{t('securityTitle')}</h2>
        </div>
        <div className="space-y-1 p-3">
          <InfoRow
            icon={ShieldCheck}
            iconClassName="text-success-500"
            label={t('twoFALabel')}
            value={t('twoFAValue')}
          />
          <InfoRow
            icon={KeyRound}
            label={t('backupCodesLabel')}
            value={t('backupCodesValue', { count: user.backupCodesRemaining ?? 0 })}
          />

          <ActionRow
            icon={Key}
            label={t('passwordLabel')}
            helper={t('passwordHelper')}
            action={
              <button className={btnPrimary} onClick={() => setIsChangePasswordOpen(true)}>
                {t('changeButton')}
              </button>
            }
          />
          <ActionRow
            icon={MonitorX}
            label={t('sessionsLabel')}
            helper={t('sessionsHelper')}
            action={
              <button className={btnGhost} onClick={() => setIsLogoutAllOpen(true)}>
                {t('closeAllButton')}
              </button>
            }
          />
        </div>
      </section>

      <ChangePasswordModal
        isOpen={isChangePasswordOpen}
        onClose={() => setIsChangePasswordOpen(false)}
        twoFactorEnabled
        hasPassword={hasPassword}
      />
      <LogoutAllModal isOpen={isLogoutAllOpen} onClose={() => setIsLogoutAllOpen(false)} />
    </div>
  );
}

function InfoRow({
  icon: Icon,
  iconClassName = 'text-text-secondary',
  label,
  value,
}: {
  icon: LucideIcon;
  iconClassName?: string;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-start gap-3 px-3 py-2.5">
      <div className="rounded-lg bg-surface-secondary p-2">
        <Icon size={18} className={iconClassName} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-text-secondary">{label}</p>
        <p className="mt-0.5 break-words text-sm text-text-primary">{value}</p>
      </div>
    </div>
  );
}

function ActionRow({
  icon: Icon,
  label,
  helper,
  action,
}: {
  icon: LucideIcon;
  label: string;
  helper: string;
  action: React.ReactNode;
}) {
  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 ${rowClass}`}>
      <div className="flex items-center gap-3">
        <div className="rounded-lg bg-surface-secondary p-2">
          <Icon size={18} className="text-text-secondary" />
        </div>
        <div>
          <p className="text-sm font-medium text-text-primary">{label}</p>
          <p className="text-xs text-text-secondary">{helper}</p>
        </div>
      </div>
      {action}
    </div>
  );
}
