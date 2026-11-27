import { dirname } from 'path';
import { fileURLToPath } from 'url';
import { FlatCompat } from '@eslint/eslintrc';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

// Colores fuera de tokens.css. La paleta por defecto de Tailwind ya no existe en el config, pero
// una clase inexistente no falla: simplemente no genera CSS. Esta regla lo vuelve visible.
const RAW_COLOR = String.raw`(^|[\s'"\[(_:,])#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?)\(\s*\d`;
const DEFAULT_PALETTE = String.raw`\b(bg|text|border|ring|ring-offset|fill|stroke|from|via|to|outline|divide|shadow|decoration|placeholder|caret|accent)-(slate|gray|zinc|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)\b`;
const COLOR_MESSAGE_RAW =
  'Color crudo: defínelo como variable en src/styles/tokens.css y úsalo con su clase o var(--token).';
const COLOR_MESSAGE_PALETTE =
  'Clase de la paleta por defecto de Tailwind: no genera CSS. Usa un token (danger-*, brand-white, text-secondary...).';

const eslintConfig = [
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
  {
    ignores: ['node_modules/**', '.next/**', 'out/**', 'build/**', 'next-env.d.ts'],
  },
  {
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@prisma/client',
              message: 'Do not import Prisma in frontend code.',
            },
            {
              name: '@tesseract/database',
              message: 'Do not import database runtime package in frontend code.',
            },
          ],
        },
      ],
      '@typescript-eslint/no-non-null-assertion': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      // console.error/warn en los catch es el rastro para depurar junto al toast que ve el
      // usuario; console.log de depuración sí se marca.
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'no-restricted-syntax': [
        'error',
        { selector: `Literal[value=/${RAW_COLOR}/]`, message: COLOR_MESSAGE_RAW },
        { selector: `TemplateElement[value.raw=/${RAW_COLOR}/]`, message: COLOR_MESSAGE_RAW },
        { selector: `Literal[value=/${DEFAULT_PALETTE}/]`, message: COLOR_MESSAGE_PALETTE },
        {
          selector: `TemplateElement[value.raw=/${DEFAULT_PALETTE}/]`,
          message: COLOR_MESSAGE_PALETTE,
        },
      ],
    },
  },
  {
    files: ['**/*.spec.ts', '**/*.spec.tsx', '**/*.test.ts', '**/*.test.tsx'],
    rules: {
      // Igual que en el gateway: los specs arman mocks parciales y los pasan donde se espera
      // el tipo real. En el código de la app la regla sigue activa.
      '@typescript-eslint/no-explicit-any': 'off',
      // El mock de next/image en los specs es un <img> plano a propósito.
      '@next/next/no-img-element': 'off',
    },
  },
];

export default eslintConfig;
