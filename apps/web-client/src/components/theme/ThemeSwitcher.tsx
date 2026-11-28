'use client';

import { useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { Monitor, Moon, Sun, type LucideIcon } from 'lucide-react';
import {
  THEME_CHANGE_EVENT,
  THEME_PREFERENCES,
  readThemePreference,
  setThemePreference,
  type ThemePreference,
} from '@/lib/theme';
import { SegmentedControl } from '@/components/ui/segmented-control';

const ICONS: Record<ThemePreference, LucideIcon> = { light: Sun, dark: Moon, system: Monitor };

function subscribe(onChange: () => void) {
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** En el servidor no se conoce la preferencia (vive en el navegador): se pinta un placeholder. */
const getServerSnapshot = () => null;

export function ThemeSwitcher() {
  const t = useTranslations('ThemeSwitcher');
  const preference = useSyncExternalStore(subscribe, readThemePreference, getServerSnapshot);

  if (preference === null) {
    return (
      <div className="h-[2.125rem] w-[7.5rem] animate-pulse rounded-full border border-border sm:w-[15rem]" />
    );
  }

  return (
    <SegmentedControl
      options={THEME_PREFERENCES.map((option) => ({
        value: option,
        label: t(option),
        icon: ICONS[option],
      }))}
      value={preference}
      onChange={setThemePreference}
      compactOnMobile
    />
  );
}
