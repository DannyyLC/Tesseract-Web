import type { Config } from 'tailwindcss';

/**
 * Expone un token de tokens.css como color de Tailwind con soporte de opacidad.
 *
 * Con un `var(--x)` a secas, Tailwind v3 no sabe aplicar el modificador `/N` y descarta la
 * clase sin avisar (`bg-danger/10` no generaba CSS). `color-mix` resuelve la opacidad en el
 * navegador, así que funciona aunque el token cambie entre claro y oscuro.
 */
const v = (token: string) =>
  `color-mix(in srgb, var(--${token}) calc(<alpha-value> * 100%), transparent)`;

const config: Config = {
  // Mismo interruptor que tokens.css: el tema lo decide data-theme en <html> (src/lib/theme.ts).
  darkMode: ['selector', '[data-theme="dark"]'],
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
    './src/utils/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    // `colors` va fuera de `extend` a propósito: reemplaza la paleta por defecto de Tailwind, así que
    // `bg-red-500`, `text-white` o `border-gray-300` no existen. Todo color sale de tokens.css.
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      inherit: 'inherit',

      // ---- Tokens de tema (cambian claro/oscuro vía CSS vars en tokens.css) ----
      background: v('background'),
      foreground: v('foreground'),
      surface: {
        DEFAULT: v('surface'),
        primary: v('surface-primary'),
        secondary: v('surface-secondary'),
        elevated: v('surface-elevated'),
        panel: v('surface-panel'),
        popover: v('surface-popover'),
        muted: v('surface-muted'),
        chat: v('surface-chat'),
        message: v('surface-message'),
      },
      dashboard: {
        background: v('dashboard-background'),
      },
      text: {
        primary: v('text-primary'),
        secondary: v('text-secondary'),
        tertiary: v('text-tertiary'),
        inverse: v('text-inverse'),
      },
      accent: {
        DEFAULT: v('accent'),
        hover: v('accent-hover'),
        active: v('accent-active'),
      },
      border: {
        DEFAULT: v('border'),
        hover: v('border-hover'),
        focus: v('border-focus'),
      },
      input: {
        bg: v('input-bg'),
        'bg-hover': v('input-bg-hover'),
        border: v('input-border'),
        'border-focus': v('input-border-focus'),
        placeholder: v('input-placeholder'),
      },
      brand: {
        white: v('brand-white'),
        black: v('brand-black'),
        google: v('brand-google'),
        whatsapp: v('brand-whatsapp'),
        messenger: v('brand-messenger'),
        telegram: v('brand-telegram'),
      },
      avatar: {
        blue: v('avatar-blue'),
        success: v('avatar-success'),
        purple: v('avatar-purple'),
        warning: v('avatar-warning'),
        danger: v('avatar-danger'),
        cyan: v('avatar-cyan'),
        indigo: v('avatar-indigo'),
        pink: v('avatar-pink'),
      },
      chart: {
        active: v('chart-active'),
        success: v('chart-success'),
        danger: v('chart-danger'),
        warning: v('chart-warning'),
        execution: v('chart-execution'),
        axis: v('chart-axis'),
      },
      badge: {
        success: {
          bg: v('badge-success-bg'),
          text: v('badge-success-text'),
        },
        danger: {
          bg: v('badge-danger-bg'),
          text: v('badge-danger-text'),
        },
        warning: {
          bg: v('badge-warning-bg'),
          text: v('badge-warning-text'),
        },
      },

      // ---- Escalas semánticas (constantes; reemplazan a red/emerald/amber/blue/zinc) ----
      danger: {
        DEFAULT: v('danger-500'),
        50: v('danger-50'),
        100: v('danger-100'),
        200: v('danger-200'),
        300: v('danger-300'),
        400: v('danger-400'),
        500: v('danger-500'),
        600: v('danger-600'),
        700: v('danger-700'),
        800: v('danger-800'),
        900: v('danger-900'),
        950: v('danger-950'),
      },
      success: {
        DEFAULT: v('success-500'),
        50: v('success-50'),
        100: v('success-100'),
        200: v('success-200'),
        300: v('success-300'),
        400: v('success-400'),
        500: v('success-500'),
        600: v('success-600'),
        700: v('success-700'),
        800: v('success-800'),
        900: v('success-900'),
        950: v('success-950'),
      },
      warning: {
        DEFAULT: v('warning-500'),
        50: v('warning-50'),
        100: v('warning-100'),
        200: v('warning-200'),
        300: v('warning-300'),
        400: v('warning-400'),
        500: v('warning-500'),
        600: v('warning-600'),
        700: v('warning-700'),
        800: v('warning-800'),
        900: v('warning-900'),
        950: v('warning-950'),
      },
      info: {
        DEFAULT: v('info-500'),
        50: v('info-50'),
        100: v('info-100'),
        200: v('info-200'),
        300: v('info-300'),
        400: v('info-400'),
        500: v('info-500'),
        600: v('info-600'),
        700: v('info-700'),
        800: v('info-800'),
        900: v('info-900'),
        950: v('info-950'),
      },
      neutral: {
        50: v('neutral-50'),
        100: v('neutral-100'),
        200: v('neutral-200'),
        300: v('neutral-300'),
        400: v('neutral-400'),
        500: v('neutral-500'),
        600: v('neutral-600'),
        700: v('neutral-700'),
        800: v('neutral-800'),
        900: v('neutral-900'),
        950: v('neutral-950'),
      },
      // alias plano de compatibilidad (= danger). Migrar a `danger`.
      error: v('error'),
      // Auth: fondo del panel de formulario (adaptativo)
      'auth-form-bg': v('auth-form-bg'),
    },
    extend: {
      backgroundImage: {
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
      },
      animation: {
        'spin-slow': 'spin 20s linear infinite',
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
};

export default config;
