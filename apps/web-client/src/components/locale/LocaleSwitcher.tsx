'use client';

import * as React from 'react';
import { useTransition } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter, usePathname } from '@/i18n/routing';
import { useParams } from 'next/navigation';
import { SegmentedControl } from '@/components/ui/segmented-control';

type Locale = 'es' | 'en';

export function LocaleSwitcher() {
  const locale = useLocale() as Locale;
  const router = useRouter();
  const pathname = usePathname();
  const params = useParams();
  const t = useTranslations('LocaleSwitcher');
  const [mounted, setMounted] = React.useState(false);
  const [isPending, startTransition] = useTransition();
  // Cambiar de idioma navega: la píldora se mueve al instante en vez de esperar la nueva ruta.
  const [requested, setRequested] = React.useState<Locale | null>(null);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) {
    return (
      <div className="h-[2.125rem] w-[9.5rem] animate-pulse rounded-full border border-border" />
    );
  }

  function switchLocale(next: Locale) {
    if (next === locale) return;
    setRequested(next);
    localStorage.setItem('NEXT_LOCALE', next);
    startTransition(() => {
      router.replace(
        // @ts-expect-error — pathname + params son válidos en runtime
        { pathname, params },
        { locale: next },
      );
    });
  }

  return (
    <SegmentedControl
      options={[
        { value: 'es', label: t('es') },
        { value: 'en', label: t('en') },
      ]}
      value={isPending && requested ? requested : locale}
      onChange={switchLocale}
    />
  );
}
