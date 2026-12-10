import { loadScript } from '@/lib/load-script';

/**
 * Tipos y carga del SDK de alta de YCloud (Partner Direct Link, botón del SDK). Documentado en
 * https://docs.ycloud.com/en/partner-center/technical-development-partners/partner-direct-link-tp-lite
 *
 * Los callbacks solo informan al navegador: el resultado que cuenta es el webhook del gateway.
 */
export const YCLOUD_ONBOARDING_SDK_URL = 'https://connect.ycloud.com/open/sdk/v1.js';

export interface YCloudOnboardingStatus {
  /** `CONNECTED` = éxito; cualquier otro valor (p. ej. `RETRYABLE_FAILED`) = incompleto o fallido. */
  state: string;
  wabaId?: string;
  phoneNumberId?: string;
  errorCode?: string;
  retryable?: boolean;
  requestId?: string;
}

export interface YCloudOnboardingError {
  code: 'POPUP_BLOCKED' | 'INVALID_ONBOARDING_URL' | string;
}

export interface YCloudOnboardingClose {
  reason: 'USER_CLOSED' | string;
}

export interface YCloudOnboardingOptions {
  onboardingUrl: string;
  onStatus?: (result: YCloudOnboardingStatus) => void;
  onError?: (error: YCloudOnboardingError) => void;
  /** Solo si el cliente cierra la ventana antes de un resultado final. */
  onClose?: (event: YCloudOnboardingClose) => void;
}

interface YCloudOnboardingGlobal {
  open(options: YCloudOnboardingOptions): void;
}

declare global {
  interface Window {
    YCloudOnboarding?: YCloudOnboardingGlobal;
  }
}

/** Carga el SDK (una vez) y devuelve su global. Lanza si el script no cargó o no expuso el global. */
export async function loadYCloudOnboardingSdk(): Promise<YCloudOnboardingGlobal> {
  await loadScript(YCLOUD_ONBOARDING_SDK_URL);
  if (!window.YCloudOnboarding) {
    throw new Error('El SDK de YCloud cargó pero no expuso YCloudOnboarding');
  }
  return window.YCloudOnboarding;
}
