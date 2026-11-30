import type { Metadata, Viewport } from 'next';
import { Inter, Geist_Mono } from 'next/font/google';
import '@/styles/globals.css';
import QueryProvider from '@/providers/query-provider';
import { Analytics } from '@vercel/analytics/react';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import { Toaster } from 'sonner';
import { TooltipLayer } from '@/components/ui/tooltip-layer';
import { THEME_INIT_SCRIPT } from '@/lib/theme';
import { ThemeSync } from '@/components/theme/ThemeSync';

const inter = Inter({
  variable: '--font-inter',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

export const metadata: Metadata = {
  title: 'Tesseract',
  description: 'Tesseract Client Panel',
  manifest: '/site.webmanifest',
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any', media: '(prefers-color-scheme: light)' },
      { url: '/favicon-white.ico', sizes: 'any', media: '(prefers-color-scheme: dark)' },
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon-96x96.png', sizes: '96x96', type: 'image/png' },
      { url: '/web-app-manifest-192x192.png', sizes: '192x192', type: 'image/png' },
      { url: '/web-app-manifest-512x512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
    other: [
      {
        rel: 'apple-touch-icon',
        url: '/apple-touch-icon.png',
      },
    ],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Tesseract',
  },
};

// <meta name="theme-color"> no resuelve var(--token): necesita el valor literal (= --brand-black).
// eslint-disable-next-line no-restricted-syntax
const THEME_COLOR = '#000000';

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: THEME_COLOR },
    { media: '(prefers-color-scheme: dark)', color: THEME_COLOR },
  ],
};

export default async function RootLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}>) {
  const { locale } = await params;
  const messages = await getMessages();

  return (
    // suppressHydrationWarning: el script de tema pone data-theme en <html> antes de hidratar.
    <html lang={locale} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className={`${inter.variable} ${geistMono.variable} antialiased`}>
        <ThemeSync locale={locale} />
        <NextIntlClientProvider messages={messages}>
          <QueryProvider>{children}</QueryProvider>
        </NextIntlClientProvider>
        <TooltipLayer />
        <Analytics />
        <Toaster
          position="bottom-right"
          theme="system"
          className="toaster group"
          toastOptions={{
            classNames: {
              toast:
                'group toast group-[.toaster]:bg-surface group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-xl group-[.toaster]:rounded-2xl group-[.toaster]:font-sans',
              description: 'group-[.toast]:text-text-secondary',
              actionButton: 'group-[.toast]:bg-accent group-[.toast]:text-text-inverse',
              cancelButton:
                'group-[.toast]:bg-surface-secondary group-[.toast]:text-text-secondary',
              error: 'group-[.toaster]:text-error',
              success: 'group-[.toaster]:text-success',
              warning: 'group-[.toaster]:text-warning',
              info: 'group-[.toaster]:text-info',
            },
            style: {
              background: 'var(--surface)',
              color: 'var(--foreground)',
              border: '1px solid var(--border)',
            },
          }}
        />
      </body>
    </html>
  );
}
