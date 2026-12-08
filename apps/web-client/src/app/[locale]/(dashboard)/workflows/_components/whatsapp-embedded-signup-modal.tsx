'use client';

import { WhatsappIcon } from '@/components/icons/whatsapp-icon';
import { Link } from '@/i18n/routing';
import { Modal } from '@/components/ui/modal';
import {
  EmbeddedSignupPhase,
  useWhatsappEmbeddedSignup,
} from '@/hooks/messaging/use-whatsapp-embedded-signup';
import { WHATSAPP_ONBOARDING_TYPES, type WhatsAppOnboardingType } from '@tesseract/types';
import { CheckCircle2, ChevronDown, Info, Loader2, Smartphone, Webhook } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

interface WhatsappEmbeddedSignupModalProps {
  isOpen: boolean;
  onClose: () => void;
  workflowId: string;
}

const ONBOARDING_OPTIONS: Record<
  WhatsAppOnboardingType,
  {
    icon: typeof Webhook;
    titleKey: string;
    descriptionKey: string;
    /** Se muestra pero no se puede elegir (con la etiqueta "no disponible por ahora"). */
    unavailable?: boolean;
  }
> = {
  WHATSAPP_BUSINESS_PLATFORM: {
    icon: Webhook,
    titleKey: 'whatsappOnboardingPlatformTitle',
    descriptionKey: 'whatsappOnboardingPlatformDescription',
    // Por ahora solo se ofrece la coexistencia.
    unavailable: true,
  },
  WHATSAPP_BUSINESS_APP: {
    icon: Smartphone,
    titleKey: 'whatsappOnboardingAppTitle',
    descriptionKey: 'whatsappOnboardingAppDescription',
  },
};

/** Texto de estado por fase. `idle` no muestra nada. */
const PHASE_MESSAGE: Partial<Record<EmbeddedSignupPhase, string>> = {
  opening: 'whatsappSignupOpening',
  'in-progress': 'whatsappSignupInProgress',
  retrying: 'whatsappSignupRetrying',
  confirming: 'whatsappSignupConfirming',
  unconfirmed: 'whatsappSignupUnconfirmed',
  failed: 'whatsappSignupFailed',
  slow: 'whatsappSignupSlow',
  incomplete: 'whatsappSignupIncomplete',
  closed: 'whatsappSignupClosed',
  'popup-blocked': 'whatsappSignupPopupBlocked',
  error: 'whatsappSignupError',
  'limit-reached': 'whatsappSignupLimitReached',
};

const BUSY_PHASES: EmbeddedSignupPhase[] = ['opening', 'in-progress', 'retrying', 'confirming'];

/**
 * Vincula números de WhatsApp a un workflow con el Embedded Signup de YCloud: el cliente elige
 * el modo de alta e inicia sesión con Meta en la ventana del SDK. Los números aparecen en la
 * lista cuando el gateway recibe la confirmación de YCloud.
 */
export function WhatsappEmbeddedSignupModal({
  isOpen,
  onClose,
  workflowId,
}: WhatsappEmbeddedSignupModalProps) {
  const t = useTranslations('WorkflowDetail');
  const [onboardingType, setOnboardingType] = useState<WhatsAppOnboardingType>(
    'WHATSAPP_BUSINESS_APP',
  );
  const [isCoexistenceInfoOpen, setIsCoexistenceInfoOpen] = useState(false);
  const { phase, session, start, reset } = useWhatsappEmbeddedSignup(workflowId);
  const isBusy = BUSY_PHASES.includes(phase);
  const isConnected = phase === 'connected';

  useEffect(() => {
    if (isConnected) toast.success(t('whatsappSignupConnectedToast'));
  }, [isConnected, t]);

  const handleClose = () => {
    // Con la ventana de Meta abierta o esperando el webhook, cerrar el modal no cancela nada:
    // el alta sigue y la lista se actualiza sola. Solo se limpia el estado al terminar.
    if (!isBusy) reset();
    onClose();
  };

  // Un alta que falló por el tope del plan lo dice; cualquier otro motivo se queda en el mensaje
  // genérico (el gateway no manda el motivo interno).
  const statusKey =
    phase === 'failed' && session?.failureReason === 'number-limit-reached'
      ? 'whatsappSignupLimitReached'
      : PHASE_MESSAGE[phase];
  const assignedWorkflow = session?.assignedWorkflow ?? null;

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title={t('whatsappModalTitle')}>
      {isConnected ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-4">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[var(--success-text-adaptive)]" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-text-primary">
                {t('whatsappSignupConnected')}
              </p>
              {session?.linkedPhoneNumbers.length ? (
                <p className="text-sm text-[var(--text-muted)]">
                  {session.linkedPhoneNumbers.join(', ')}
                </p>
              ) : null}
            </div>
          </div>
          {assignedWorkflow ? (
            <div className="flex items-start gap-3 rounded-xl border border-[var(--border-subtle)] p-4">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning-text-adaptive)]" />
              <div className="space-y-2 text-sm">
                <p className="text-text-primary">
                  {t('whatsappSignupAssignedElsewhere', { workflow: assignedWorkflow.name })}
                </p>
                <Link
                  href={`/workflows/${assignedWorkflow.id}`}
                  onClick={handleClose}
                  className="font-medium text-text-secondary underline underline-offset-2 hover:text-text-primary"
                >
                  {t('whatsappSignupOpenWorkflow', { workflow: assignedWorkflow.name })}
                </Link>
              </div>
            </div>
          ) : null}
          <button
            onClick={handleClose}
            className="w-full rounded-xl bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition-opacity hover:opacity-90"
          >
            {t('whatsappSignupDone')}
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-[var(--text-muted)]">
            {t('whatsappSignupIntro')}
          </p>

          <div
            role="radiogroup"
            aria-label={t('whatsappOnboardingTypeLabel')}
            className="space-y-2"
          >
            {WHATSAPP_ONBOARDING_TYPES.map((type) => {
              const option = ONBOARDING_OPTIONS[type];
              const Icon = option.icon;
              const selected = onboardingType === type;
              return (
                <button
                  key={type}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={isBusy || option.unavailable}
                  onClick={() => setOnboardingType(type)}
                  className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                    selected
                      ? 'border-info-500 bg-[var(--surface-tint)]'
                      : 'border-[var(--border-subtle)] hover:bg-[var(--surface-subtle)]'
                  }`}
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--surface-tint)] text-text-secondary">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="space-y-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-text-primary">
                      {t(option.titleKey)}
                      {option.unavailable ? (
                        <span className="text-xs font-normal text-text-tertiary">
                          · {t('whatsappOnboardingUnavailable')}
                        </span>
                      ) : null}
                    </span>
                    <span className="block text-xs leading-relaxed text-[var(--text-muted)]">
                      {t(option.descriptionKey)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)]">
            <button
              type="button"
              onClick={() => setIsCoexistenceInfoOpen((open) => !open)}
              aria-expanded={isCoexistenceInfoOpen}
              aria-controls="whatsapp-coexistence-info"
              className="flex w-full items-center gap-3 p-3 text-left"
            >
              <Info className="h-4 w-4 shrink-0 text-info-500" aria-hidden />
              <span className="flex-1 text-sm font-medium text-text-primary">
                {t('whatsappCoexistenceInfoTitle')}
              </span>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform ${
                  isCoexistenceInfoOpen ? 'rotate-180' : ''
                }`}
                aria-hidden
              />
            </button>
            {isCoexistenceInfoOpen ? (
              <p
                id="whatsapp-coexistence-info"
                className="px-3 pb-3 pl-10 text-xs leading-relaxed text-[var(--text-muted)]"
              >
                {t('whatsappCoexistenceInfoBody')}
              </p>
            ) : null}
          </div>

          <p role="status" aria-live="polite" className="min-h-5 text-sm text-[var(--text-muted)]">
            {statusKey ? t(statusKey) : null}
          </p>

          <div className="flex gap-3">
            <button
              onClick={handleClose}
              className="flex-1 rounded-xl bg-[var(--surface-tint)] px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-[var(--surface-tint-md)]"
            >
              {t('cancelButton')}
            </button>
            <button
              onClick={() => start(onboardingType)}
              disabled={isBusy}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {isBusy ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <WhatsappIcon className="h-4 w-4" />
              )}
              {t('whatsappContinueWithMeta')}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
