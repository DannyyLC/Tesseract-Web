'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ShieldCheck } from 'lucide-react';
import { Modal } from '@/components/ui/modal';
import { TwoFactorCodeInput, isTwoFactorCodeComplete } from '@/components/ui/two-factor-code-input';
import {
  SecondFactorReason,
  registerSecondFactorPrompt,
} from '@/lib/api/second-factor-prompt';

/**
 * Modal que confirma una acción crítica con el código del segundo factor. No lo abre ninguna
 * pantalla: lo abre el interceptor de Axios cuando el backend lo pide, y reintenta la petición
 * con el código que se teclee aquí.
 */
export function SecondFactorPrompt() {
  const t = useTranslations('Admin.SecondFactorPrompt');
  const [reason, setReason] = useState<SecondFactorReason | null>(null);
  const [code, setCode] = useState('');
  const resolver = useRef<((value: string | null) => void) | null>(null);

  useEffect(
    () =>
      registerSecondFactorPrompt(
        (nextReason) =>
          new Promise<string | null>((resolve) => {
            // Una petición nueva mientras el modal sigue abierto reemplaza a la anterior: la
            // anterior se da por cancelada en vez de quedarse esperando para siempre.
            resolver.current?.(null);
            resolver.current = resolve;
            setCode('');
            setReason(nextReason);
          }),
      ),
    [],
  );

  const finish = (value: string | null) => {
    resolver.current?.(value);
    resolver.current = null;
    setReason(null);
    setCode('');
  };

  const submit = () => {
    if (isTwoFactorCodeComplete(code)) finish(code);
  };

  return (
    <Modal isOpen={reason !== null} onClose={() => finish(null)} title={t('title')} size="md">
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <ShieldCheck size={20} className="mt-0.5 shrink-0 text-accent" />
          <p className="text-sm text-text-secondary">{t('description')}</p>
        </div>

        <TwoFactorCodeInput
          value={code}
          onChange={setCode}
          onSubmit={submit}
          autoFocus
          variant="modal"
          allowBackupCode
        />

        {reason === 'invalid' && <p className="text-sm text-danger">{t('invalid')}</p>}

        <div className="flex justify-end gap-3 pt-1">
          <button
            type="button"
            onClick={() => finish(null)}
            className="rounded-xl border border-border px-4 py-2 text-sm font-medium text-text-secondary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary"
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!isTwoFactorCodeComplete(code)}
            className="rounded-xl bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {t('confirm')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
