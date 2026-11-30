'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { LogOut, ShieldAlert } from 'lucide-react';
import Enable2FAModal from '@/app/[locale]/(dashboard)/profile/_components/enable-2fa-modal';

/**
 * Pantalla que reemplaza al panel mientras el super admin no tenga el segundo factor activo. El
 * backend ya rechaza toda ruta de admin sin 2FA (`SUPER_ADMIN_2FA_REQUIRED`); esto evita que la
 * persona vea un panel lleno de errores y le da la única salida: activarlo aquí mismo.
 *
 * Al terminar el alta, el modal invalida `['auth', 'me']` y el layout vuelve a mostrar el panel.
 */
export function SuperAdminTwoFactorGate({ onLogout }: { onLogout: () => void }) {
  const t = useTranslations('Admin.TwoFactorGate');
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="flex min-h-screen items-center justify-center bg-dashboard-background px-4">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-border bg-surface p-6 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-secondary">
          <ShieldAlert size={26} className="text-warning-600" />
        </div>
        <div className="space-y-2">
          <h1 className="text-xl font-bold text-text-primary">{t('title')}</h1>
          <p className="text-sm text-text-secondary">{t('description')}</p>
        </div>
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-text-inverse transition-opacity hover:opacity-90"
        >
          {t('enable')}
        </button>
        <button
          type="button"
          onClick={onLogout}
          className="inline-flex items-center gap-2 text-sm text-text-secondary transition-colors hover:text-text-primary"
        >
          <LogOut size={14} />
          {t('logout')}
        </button>
      </div>
      <Enable2FAModal isOpen={isOpen} onClose={() => setIsOpen(false)} />
    </div>
  );
}
