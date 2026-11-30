'use client';

import { useId } from 'react';
import { motion } from 'framer-motion';
import type { LucideIcon } from 'lucide-react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
}

interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** En pantallas chicas muestra solo los íconos (requiere `icon` en cada opción). */
  compactOnMobile?: boolean;
}

/**
 * Selector de opciones excluyentes con una píldora que se desliza hasta la elegida. La píldora
 * usa `accent` (negra en claro, blanca en oscuro) y su texto `text-inverse`, así que contrasta
 * con el tema sin colores propios.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  compactOnMobile = false,
}: SegmentedControlProps<T>) {
  // Cada instancia necesita su propio layoutId, o la píldora saltaría entre selectores.
  const pillId = useId();

  return (
    <div className="flex items-center gap-0.5 rounded-full border border-border p-0.5">
      {options.map((option) => {
        const selected = option.value === value;
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => onChange(option.value)}
            aria-pressed={selected}
            aria-label={option.label}
            className={`relative flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold tracking-wide transition-colors duration-200 ${
              selected ? 'text-text-inverse' : 'text-text-secondary hover:text-text-primary'
            }`}
          >
            {selected && (
              <motion.span
                layoutId={pillId}
                className="absolute inset-0 rounded-full bg-accent"
                transition={{ type: 'spring', stiffness: 500, damping: 38 }}
              />
            )}
            {Icon && <Icon size={14} className="relative" />}
            <span className={`relative ${compactOnMobile && Icon ? 'hidden sm:inline' : ''}`}>
              {option.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
