'use client';

import { Suspense, useEffect, useState } from 'react';
import Image from 'next/image';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ArrowRight, Eye, EyeOff, Loader2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useRouter } from '@/i18n/routing';
import { LogoLoader } from '@/components/ui/logo-loader';
import RootApi from '@/lib/api/endpoints/root-api';
import { toApiError } from '@/lib/api/api-error';

/** Igual que `SUPER_ADMIN_MIN_PASSWORD_LENGTH` del gateway. */
const MIN_PASSWORD_LENGTH = 12;

const inputClass =
  'w-full rounded-xl border-2 border-transparent bg-input-bg px-4 py-3.5 pr-12 text-text-primary outline-none transition-all focus:border-input-border-focus focus:bg-input-bg-hover';

type State =
  | { kind: 'loading' }
  | { kind: 'invalid' }
  | { kind: 'ready'; email: string; name: string };

/**
 * Aceptar una invitación al equipo de soporte de Tesseract. El token llega en la URL desde el
 * correo; aquí se valida, se define la contraseña y se manda al login, donde el panel pedirá
 * activar el segundo factor antes de dejar entrar.
 */
function SupportInvitationForm() {
  const t = useTranslations('SupportInvitation');
  const router = useRouter();
  const token = useSearchParams().get('token') ?? '';
  const api = RootApi.getInstance().getSupportInvitationsApi();

  const [state, setState] = useState<State>({ kind: 'loading' });
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!token) {
      setState({ kind: 'invalid' });
      return;
    }
    let cancelled = false;
    api
      .preview(token)
      .then((invitation) => !cancelled && setState({ kind: 'ready', ...invitation }))
      .catch(() => !cancelled && setState({ kind: 'invalid' }));
    return () => {
      cancelled = true;
    };
  }, [api, token]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (state.kind !== 'ready') return;
    if (password.length < MIN_PASSWORD_LENGTH) {
      toast.error(t('passwordTooShort', { min: MIN_PASSWORD_LENGTH }));
      return;
    }
    if (password !== confirmPassword) {
      toast.error(t('passwordsMismatch'));
      return;
    }

    setIsSubmitting(true);
    try {
      await api.accept(token, state.email, password);
      toast.success(t('successToast'));
      router.push('/login');
    } catch (caught) {
      const status = toApiError(caught).response?.status;
      if (status === 400 || status === 409) setState({ kind: 'invalid' });
      else toast.error(t('errorToast'));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (state.kind === 'loading') return <LogoLoader text={t('loading')} />;

  if (state.kind === 'invalid') {
    return (
      <div className="flex max-w-md flex-col items-center space-y-4 text-center">
        <div className="rounded-full bg-surface-secondary p-3">
          <ShieldAlert className="h-8 w-8 text-danger" />
        </div>
        <h2 className="text-xl font-semibold text-text-primary">{t('invalidHeading')}</h2>
        <p className="text-text-secondary">{t('invalidDescription')}</p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="w-full max-w-md space-y-6">
      <div className="space-y-2 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-secondary">
          <ShieldCheck className="h-6 w-6 text-accent" />
        </div>
        <h2 className="text-2xl font-bold tracking-tight text-text-primary">
          {t('heading', { name: state.name })}
        </h2>
        <p className="text-sm text-text-secondary">
          {t('description')}
          <span className="mt-1 block font-medium text-text-primary">{state.email}</span>
        </p>
      </div>

      <div className="space-y-4">
        <div className="space-y-2">
          <label className="block text-sm font-medium text-text-primary" htmlFor="password">
            {t('passwordLabel')}
          </label>
          <div className="relative">
            <input
              id="password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t('passwordPlaceholder', { min: MIN_PASSWORD_LENGTH })}
              autoComplete="new-password"
              className={inputClass}
              required
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-4 top-1/2 -translate-y-1/2 text-text-tertiary transition-colors hover:text-text-primary"
              aria-label={showPassword ? t('hidePassword') : t('showPassword')}
            >
              {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
            </button>
          </div>
        </div>
        <div className="space-y-2">
          <label className="block text-sm font-medium text-text-primary" htmlFor="confirm-password">
            {t('confirmPasswordLabel')}
          </label>
          <input
            id="confirm-password"
            type={showPassword ? 'text' : 'password'}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            autoComplete="new-password"
            className={inputClass}
            required
          />
        </div>
        <p className="text-xs text-text-tertiary">{t('twoFactorNote')}</p>
      </div>

      <button
        type="submit"
        disabled={isSubmitting}
        className="group flex w-full items-center justify-center gap-2 rounded-xl bg-accent py-4 font-semibold text-text-inverse transition-all hover:bg-accent-hover disabled:opacity-60"
      >
        {isSubmitting ? (
          <>
            <Loader2 size={20} className="animate-spin" />
            {t('processing')}
          </>
        ) : (
          <>
            {t('submitButton')}
            <ArrowRight size={20} className="transition-transform group-hover:translate-x-1" />
          </>
        )}
      </button>
    </form>
  );
}

export default function SupportInvitationPage() {
  const t = useTranslations('SupportInvitation');
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-auth-form-bg p-8">
      <div className="mb-10 flex items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-accent">
          <Image
            src="/favicon.svg"
            alt="Tesseract"
            width={28}
            height={28}
            className="object-contain invert"
          />
        </div>
        <span className="text-xl font-bold text-text-primary">Tesseract</span>
      </div>
      <Suspense fallback={<LogoLoader text={t('loading')} />}>
        <SupportInvitationForm />
      </Suspense>
    </div>
  );
}
