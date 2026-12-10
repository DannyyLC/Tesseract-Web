import { toApiError } from '@/lib/api/api-error';
import { WHATSAPP_NUMBER_LIMIT_REACHED } from '@/lib/api/api-request-manager';
import RootApi from '@/lib/api/endpoints/root-api';
import { loadYCloudOnboardingSdk } from '@/lib/messaging/ycloud-onboarding-sdk';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  WhatsAppEmbeddedSignupLink,
  WhatsAppOnboardingSessionView,
  WhatsAppOnboardingType,
  YCloudOnboardingLocale,
} from '@tesseract/types';
import { useLocale } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Fases del alta, en el orden en que se recorren:
 * - `opening`: pidiendo el link al gateway y cargando el SDK.
 * - `in-progress`: la ventana de YCloud/Meta está abierta.
 * - `retrying`: YCloud reportó un fallo reintentable; el cliente sigue en la ventana.
 * - `confirming`: YCloud dijo CONNECTED y la WABA ya se reportó al gateway; se espera el webhook.
 * - `unconfirmed`: YCloud dijo CONNECTED pero no se pudo reportar la WABA (sin `wabaId` o el
 *   gateway no respondió): el alta no se puede ligar sola, hace falta soporte.
 * - `connected` / `failed`: lo que confirmó el webhook.
 * - `slow`: el webhook no llegó en `CONFIRM_TIMEOUT_MS`; el número aparecerá cuando llegue.
 * - `incomplete` / `closed` / `popup-blocked` / `error`: el flujo no terminó; se puede reintentar.
 * - `limit-reached`: la organización ya tiene el máximo de números de su plan; no se abre Meta.
 */
export type EmbeddedSignupPhase =
  | 'idle'
  | 'opening'
  | 'in-progress'
  | 'retrying'
  | 'confirming'
  | 'unconfirmed'
  | 'connected'
  | 'failed'
  | 'slow'
  | 'incomplete'
  | 'closed'
  | 'popup-blocked'
  | 'error'
  | 'limit-reached';

const POLL_INTERVAL_MS = 3_000;
const CONFIRM_TIMEOUT_MS = 3 * 60_000;
/** Intentos de reportar la WABA: es la única pista que liga el alta con la sesión. */
const CLAIM_ATTEMPTS = 3;
const CLAIM_RETRY_DELAY_MS = 1_500;
/** Margen para no abrir un link que caduque a mitad del flujo. */
const LINK_EXPIRY_MARGIN_MS = 5 * 60_000;

/** Idioma de la app → idioma de la página de YCloud (solo acepta los suyos). */
const YCLOUD_LOCALE: Record<string, YCloudOnboardingLocale> = {
  es: 'es_ES',
  en: 'en_US',
  pt: 'pt_BR',
};

/**
 * Alta de números de WhatsApp por Embedded Signup (botón del SDK de YCloud) para un workflow.
 * Pide el link al gateway, abre el SDK y, cuando YCloud confirma en el navegador, reporta la WABA
 * y consulta la sesión hasta que el webhook la cierre. Al conectar, refresca la lista de números.
 *
 * Los callbacks siguen el snippet de YCloud: un fallo con `retryable: true` deja el flujo abierto
 * (el cliente reintenta dentro de la ventana); cualquier otro lo da por terminado.
 */
export function useWhatsappEmbeddedSignup(workflowId: string) {
  const queryClient = useQueryClient();
  const locale = useLocale();
  const [phase, setPhase] = useState<EmbeddedSignupPhase>('idle');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [confirmStartedAt, setConfirmStartedAt] = useState<number | null>(null);
  // Un link sirve hasta que se vincula una WABA o caduca: reusarlo hace que el reintento tras
  // un popup bloqueado abra la ventana en el mismo clic, sin esperar la red.
  const links = useRef(new Map<WhatsAppOnboardingType, WhatsAppEmbeddedSignupLink>());

  const isConfirming = phase === 'confirming';
  const { data: session } = useQuery<WhatsAppOnboardingSessionView>({
    queryKey: ['whatsapp', 'embedded-signup', sessionId],
    queryFn: sessionId
      ? () => RootApi.getInstance().getWhatsappConfigApi().getEmbeddedSignupSession(sessionId)
      : skipToken,
    enabled: isConfirming,
    refetchInterval: isConfirming ? POLL_INTERVAL_MS : false,
  });

  // Cierre del alta, según lo que confirmó el webhook.
  useEffect(() => {
    if (!isConfirming || !session) return;
    if (session.status === 'CONNECTED') {
      links.current.clear();
      setPhase('connected');
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'list'] });
    } else if (session.status === 'FAILED') {
      links.current.clear();
      setPhase('failed');
    }
  }, [isConfirming, session, queryClient]);

  // Sin webhook a tiempo se deja de consultar; el alta sigue y la lista se refresca al volver.
  useEffect(() => {
    if (!isConfirming || confirmStartedAt === null) return;
    const timer = setTimeout(
      () => setPhase('slow'),
      CONFIRM_TIMEOUT_MS - (Date.now() - confirmStartedAt),
    );
    return () => clearTimeout(timer);
  }, [isConfirming, confirmStartedAt]);

  const getLink = useCallback(
    async (onboardingType: WhatsAppOnboardingType) => {
      const cached = links.current.get(onboardingType);
      if (cached && new Date(cached.expiresAt).getTime() - Date.now() > LINK_EXPIRY_MARGIN_MS) {
        return cached;
      }
      const link = await RootApi.getInstance()
        .getWhatsappConfigApi()
        .createEmbeddedSignupLink({
          workflowId,
          onboardingType,
          locale: YCLOUD_LOCALE[locale] ?? 'en_US',
        });
      links.current.set(onboardingType, link);
      return link;
    },
    [workflowId, locale],
  );

  /** Reporta la WABA y el número elegido a la sesión, con reintentos cortos ante un fallo de red. */
  const claimWaba = useCallback(
    async (session: string, wabaId: string, phoneNumberId: string): Promise<boolean> => {
      const api = RootApi.getInstance().getWhatsappConfigApi();
      for (let attempt = 1; attempt <= CLAIM_ATTEMPTS; attempt++) {
        try {
          await api.claimEmbeddedSignupWaba(session, { wabaId, phoneNumberId });
          return true;
        } catch (error) {
          console.error(error);
          if (attempt < CLAIM_ATTEMPTS) {
            await new Promise((resolve) => setTimeout(resolve, CLAIM_RETRY_DELAY_MS));
          }
        }
      }
      return false;
    },
    [],
  );

  const start = useCallback(
    async (onboardingType: WhatsAppOnboardingType) => {
      setPhase('opening');
      let link: WhatsAppEmbeddedSignupLink;
      let sdk: Awaited<ReturnType<typeof loadYCloudOnboardingSdk>>;
      try {
        [link, sdk] = await Promise.all([getLink(onboardingType), loadYCloudOnboardingSdk()]);
      } catch (error) {
        console.error(error);
        // El gateway revisa el tope de números del plan antes de crear el link.
        const errorCode = toApiError(error).response?.data?.errorCode;
        setPhase(errorCode === WHATSAPP_NUMBER_LIMIT_REACHED ? 'limit-reached' : 'error');
        return;
      }

      setSessionId(link.sessionId);
      setPhase('in-progress');
      try {
        sdk.open({
          onboardingUrl: link.onboardingUrl,
          onStatus: (result) => {
            if (result.state !== 'CONNECTED') {
              setPhase(result.retryable === true ? 'retrying' : 'incomplete');
              return;
            }
            // El link ya vinculó una WABA: no sirve para otra.
            links.current.delete(onboardingType);
            // Sin el número elegido no se sabe cuál dar de alta (la WABA puede tener otros).
            if (!result.wabaId || !result.phoneNumberId) {
              console.error('YCloud reportó CONNECTED sin wabaId o phoneNumberId', {
                requestId: result.requestId,
              });
              setPhase('unconfirmed');
              return;
            }
            void claimWaba(link.sessionId, result.wabaId, result.phoneNumberId).then((claimed) => {
              if (claimed) {
                setConfirmStartedAt(Date.now());
                setPhase('confirming');
              } else {
                setPhase('unconfirmed');
              }
            });
          },
          onError: (error) => {
            if (error.code === 'INVALID_ONBOARDING_URL') links.current.delete(onboardingType);
            setPhase(error.code === 'POPUP_BLOCKED' ? 'popup-blocked' : 'error');
          },
          onClose: () =>
            setPhase((current) =>
              current === 'in-progress' || current === 'retrying' ? 'closed' : current,
            ),
        });
      } catch (error) {
        // El SDK puede lanzar en vez de llamar a onError (p. ej. un link mal formado).
        console.error(error);
        links.current.delete(onboardingType);
        setPhase('error');
      }
    },
    [getLink, claimWaba],
  );

  const reset = useCallback(() => {
    setPhase('idle');
    setSessionId(null);
    setConfirmStartedAt(null);
  }, []);

  return { phase, session, start, reset };
}
