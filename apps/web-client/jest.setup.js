import '@testing-library/jest-dom';

// Textos reales en español para los componentes que usan next-intl sin simularlo. Una suite
// que simula `next-intl` por su cuenta (jest.mock en el archivo) tiene prioridad sobre esto.
jest.mock('next-intl', () => {
  const actual = jest.requireActual('next-intl');
  const { createTranslator } = jest.requireActual('use-intl');
  const messages = jest.requireActual('./messages/es.json');
  return {
    ...actual,
    useLocale: () => 'es',
    useTranslations: (namespace) => createTranslator({ locale: 'es', messages, namespace }),
  };
});

// Navegación localizada (createNavigation de next-intl) sobre `next/navigation` y `next/link`,
// que las pruebas simulan. Fuera de la app no hay contexto de idioma que la sostenga.
// `require` al momento de usarse, no `import`: así toma la simulación de cada prueba.
/* eslint-disable @typescript-eslint/no-require-imports */
jest.mock('@/i18n/routing', () => ({
  routing: { locales: ['es', 'en'], defaultLocale: 'es' },
  Link: (props) => require('next/link').default(props),
  useRouter: () => require('next/navigation').useRouter(),
  usePathname: () => require('next/navigation').usePathname(),
  redirect: (...args) => require('next/navigation').redirect(...args),
  getPathname: ({ href }) => (typeof href === 'string' ? href : href.pathname),
}));
/* eslint-enable @typescript-eslint/no-require-imports */
