'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Eye, EyeOff, ArrowRight, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { motion } from 'framer-motion';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/routing';
import { useResetPasswordStepTwo } from '@/hooks/identity/use-auth';
import { toApiError } from '@/lib/api/api-error';

export default function ResetPasswordScreen() {
  const t = useTranslations('ResetPasswordScreen');
  const router = useRouter();
  const { mutateAsync: resetPassword, isPending } = useResetPasswordStepTwo();

  const searchParams = useSearchParams();
  // Llega prellenado desde "olvidé mi contraseña"; editable por si se abrió la pantalla directo.
  const [email, setEmail] = useState(searchParams.get('email') ?? '');
  const [verificationCode, setVerificationCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      toast.error(t('passwordsMismatch'));
      return;
    }
    if (newPassword.length < 8) {
      toast.error(t('passwordTooShort'));
      return;
    }
    if (verificationCode.length !== 6) {
      toast.error(t('codeLengthError'));
      return;
    }

    try {
      await resetPassword({ email: email.trim(), verificationCode, newPassword });
      toast.success(t('successToast'));
      router.push('/login');
    } catch (caught) {
      const error = toApiError(caught);
      toast.error(error.message || t('errorToast'));
    }
  };

  return (
    <div className="flex h-screen overflow-hidden bg-brand-black">
      {/* SECCIÓN IZQUIERDA - BRANDING */}
      <div className="from-gradient-start via-gradient-mid to-gradient-end relative hidden overflow-hidden bg-gradient-to-br lg:flex lg:w-1/2">
        <div className="absolute inset-0 z-0 bg-gradient-to-r from-brand-black via-brand-black to-brand-black" />
        <div
          className="pointer-events-none absolute inset-y-0 right-0 z-20"
          style={{
            width: '100%',
            opacity: 'var(--auth-branding-seam-opacity)',
            background:
              'linear-gradient(to right, transparent 0%, transparent 50%, var(--gradient-start) 100%)',
          }}
        />
        <div
          className="z-5 absolute inset-0"
          style={{ opacity: 'var(--auth-branding-grid-opacity)' }}
        >
          <div className="absolute inset-0 bg-[linear-gradient(var(--auth-branding-grid-line)_1px,transparent_1px),linear-gradient(90deg,var(--auth-branding-grid-line)_1px,transparent_1px)] bg-[size:50px_50px] [mask-image:radial-gradient(ellipse_80%_80%_at_50%_50%,black,transparent)]" />
        </div>

        {/* Floating Geometric Elements */}
        <div
          className="absolute left-20 top-20 z-10 h-32 w-32 rotate-45 animate-[spin_20s_linear_infinite] rounded-lg border"
          style={{ borderColor: 'var(--auth-branding-float-border)' }}
        />
        <div
          className="absolute bottom-32 right-32 z-10 h-24 w-24 -rotate-12 animate-[spin_15s_linear_infinite_reverse] rounded-lg border"
          style={{ borderColor: 'var(--auth-branding-float-border-faint)' }}
        />
        <div
          className="absolute left-1/4 top-1/2 z-10 h-16 w-16 rotate-[30deg] animate-pulse rounded-lg border"
          style={{ borderColor: 'var(--auth-branding-float-border)' }}
        />

        <div className="relative z-30 flex w-full flex-col items-center justify-center p-12">
          <div className="mb-16 flex items-center gap-4">
            <div className="group relative">
              <div className="relative h-32 w-32">
                <Image
                  src="/favicon.svg"
                  alt="Tesseract Logo"
                  fill
                  className="object-contain transition-transform duration-500 group-hover:scale-110"
                  style={{ filter: 'var(--auth-branding-logo-filter)' }}
                />
              </div>
            </div>
            <div>
              <h1 className="text-5xl font-bold tracking-tight text-brand-white">Tesseract</h1>
              <p
                className="mt-1 text-sm uppercase tracking-widest"
                style={{ color: 'var(--auth-branding-text-label)' }}
              >
                {t('automationPlatform')}
              </p>
            </div>
          </div>
          <div className="max-w-lg space-y-4 text-center">
            <h2 className="text-3xl font-semibold leading-tight text-brand-white">
              {t('brandingHeading')}
            </h2>
            <p
              className="text-lg leading-relaxed"
              style={{ color: 'var(--auth-branding-text-desc)' }}
            >
              {t('brandingTagline')}
            </p>
          </div>
        </div>
        <div className="pointer-events-none absolute inset-0 z-10 bg-[radial-gradient(circle_at_50%_50%,var(--auth-branding-glow),transparent_50%)]" />
      </div>

      {/* SECCIÓN DERECHA - FORMULARIO */}
      <div className="h-full flex-1 overflow-y-auto bg-auth-form-bg transition-colors duration-300">
        <div className="flex min-h-full flex-col items-center justify-center p-8 py-20">
          <motion.div
            className="w-full max-w-md space-y-8"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: 'spring', stiffness: 300, damping: 30 }}
          >
            {/* Mobile Logo */}
            <div className="mb-12 flex items-center gap-3 lg:hidden">
              <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-accent">
                <Image
                  src="/favicon.svg"
                  alt="Tesseract Logo"
                  width={32}
                  height={32}
                  className="h-28 w-28 object-contain invert"
                />
              </div>
              <span className="text-xl font-bold text-text-primary">Tesseract</span>
            </div>

            <div className="w-full max-w-md space-y-8">
              <div className="space-y-2 text-center">
                <h2 className="text-3xl font-bold text-text-primary">{t('heading')}</h2>
                <p className="text-text-secondary">{t('description')}</p>
              </div>

              <form onSubmit={handleSubmit} className="space-y-5">
                <div className="space-y-2">
                  <label className="block text-sm font-medium text-text-primary">
                    {t('emailLabel')}
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={t('emailPlaceholder')}
                    className="w-full rounded-xl border-2 border-transparent bg-input-bg px-4 py-3.5 text-text-primary outline-none transition-all focus:border-input-border-focus focus:bg-input-bg-hover"
                    required
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-text-primary">
                    {t('verificationCodeLabel')}
                  </label>
                  <input
                    type="text"
                    value={verificationCode}
                    onChange={(e) => {
                      const value = e.target.value.replace(/\D/g, '').slice(0, 6);
                      setVerificationCode(value);
                    }}
                    placeholder={t('codePlaceholder')}
                    className="w-full rounded-xl border-2 border-transparent bg-input-bg px-4 py-3.5 text-center font-mono text-2xl tracking-widest text-text-primary outline-none transition-all focus:border-input-border-focus focus:bg-input-bg-hover"
                    required
                    maxLength={6}
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-text-primary">
                    {t('newPasswordLabel')}
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder={t('passwordPlaceholder')}
                      className="w-full rounded-xl border-2 border-transparent bg-input-bg px-4 py-3.5 pr-12 text-text-primary outline-none transition-all focus:border-input-border-focus focus:bg-input-bg-hover"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-4 top-1/2 -translate-y-1/2 text-text-tertiary transition-colors hover:text-text-primary"
                    >
                      {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-text-primary">
                    {t('confirmPasswordLabel')}
                  </label>
                  <div className="relative">
                    <input
                      type={showConfirmPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder={t('passwordPlaceholder')}
                      className="w-full rounded-xl border-2 border-transparent bg-input-bg px-4 py-3.5 pr-12 text-text-primary outline-none transition-all focus:border-input-border-focus focus:bg-input-bg-hover"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      className="absolute right-4 top-1/2 -translate-y-1/2 text-text-tertiary transition-colors hover:text-text-primary"
                    >
                      {showConfirmPassword ? <EyeOff size={20} /> : <Eye size={20} />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={
                    isPending ||
                    !email.trim() ||
                    verificationCode.length !== 6 ||
                    newPassword.length < 8
                  }
                  className="group flex w-full items-center justify-center gap-2 rounded-xl bg-accent py-4 font-semibold text-text-inverse transition-all hover:bg-accent-hover"
                >
                  {isPending ? (
                    <>
                      <Loader2 size={20} className="animate-spin" />
                      {t('resetting')}
                    </>
                  ) : (
                    <>
                      {t('updateButton')}
                      <ArrowRight
                        size={20}
                        className="transition-transform group-hover:translate-x-1"
                      />
                    </>
                  )}
                </button>
              </form>
            </div>
          </motion.div>
        </div>
      </div>
    </div>
  );
}
