/** @type {import('jest').Config} */
module.exports = {
  displayName: 'web-client',
  testEnvironment: '<rootDir>/jest.environment.js',
  transform: {
    '^.+\\.(t|j)sx?$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/tsconfig.test.json',
      },
    ],
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@tesseract/types$': '<rootDir>/../../packages/types/src',
    // Stub static assets
    '\\.(css|less|scss|sass)$': '<rootDir>/__mocks__/styleMock.js',
    '\\.(jpg|jpeg|png|gif|webp|svg)$': '<rootDir>/__mocks__/fileMock.js',
  },
  // next-intl 4 y lo que trae (use-intl, intl-messageformat, @formatjs) solo se publican como
  // ESM: Jest debe transformarlos.
  // El patrón contempla la ruta de pnpm (node_modules/.pnpm/<paquete>@<versión>/...).
  transformIgnorePatterns: ['/node_modules/(?!(\\.pnpm/)?(next-intl|use-intl|intl-messageformat|@formatjs)[@/+])'],
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  testMatch: ['<rootDir>/src/**/*.spec.{ts,tsx}', '<rootDir>/src/**/*.test.{ts,tsx}'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
  coverageDirectory: '../../coverage/apps/web-client',
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/**/*.spec.{ts,tsx}', '!src/**/*.d.ts'],
};
