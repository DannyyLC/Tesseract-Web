'use client';

import { useInfiniteDashboardWorkflows } from '@/hooks/automation/use-workflows';
import { DEFAULT_PAGE_SIZE } from '@tesseract/types';
import { Check, Loader2, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

/** Pausa al teclear antes de consultar. Una petición por pausa, no una por tecla. */
const SEARCH_DEBOUNCE_MS = 400;

/**
 * Elige a qué workflow pertenece el número. Lista con buscador siempre a la vista (mismo patrón
 * que el selector de workflows de los catálogos): un desplegable se recortaría contra la tarjeta.
 *
 * El servidor devuelve los más recientes que contienen el texto, con scroll infinito.
 */
export function WorkflowSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (workflowId: string) => void;
}) {
  const t = useTranslations('WhatsappChannelEdit');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = setTimeout(() => setDebouncedQuery(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(handler);
  }, [query]);

  const { data, isLoading, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useInfiniteDashboardWorkflows(DEFAULT_PAGE_SIZE, debouncedQuery || undefined);
  const workflows = data?.pages.flatMap((page) => page.items) ?? [];

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasNextPage || isFetchingNextPage) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) fetchNextPage();
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, workflows.length]);

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search
          size={16}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary"
        />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('workflowSearchPlaceholder')}
          aria-label={t('workflowSearchPlaceholder')}
          className="w-full rounded-lg border border-border bg-surface py-2 pl-9 pr-3 text-sm text-text-primary outline-none transition-colors focus:bg-surface-secondary"
        />
      </div>

      <div
        role="radiogroup"
        aria-label={t('workflowLabel')}
        className="max-h-56 overflow-y-auto rounded-xl border border-border"
      >
        {isLoading ? (
          <div className="flex h-20 items-center justify-center">
            <Loader2 size={18} className="animate-spin text-text-secondary" />
          </div>
        ) : workflows.length === 0 && !hasNextPage ? (
          <p className="px-3 py-6 text-center text-sm text-text-secondary">
            {t('workflowSearchEmpty', { query: debouncedQuery })}
          </p>
        ) : (
          workflows.map((workflow) => {
            const selected = workflow.id === value;
            return (
              <button
                key={workflow.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onChange(workflow.id)}
                className={`flex w-full items-center gap-3 border-b border-border px-3 py-2 text-left transition-colors last:border-b-0 ${
                  selected ? 'bg-[var(--surface-tint)]' : 'hover:bg-surface-secondary'
                }`}
              >
                <span
                  className={`flex size-4 shrink-0 items-center justify-center rounded-full border ${
                    selected ? 'border-accent bg-accent' : 'border-border'
                  }`}
                >
                  {selected && <Check size={11} className="text-text-inverse" />}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-text-primary">
                  {workflow.name}
                </span>
              </button>
            );
          })
        )}

        {hasNextPage && (
          <div ref={sentinelRef} className="flex justify-center py-2">
            {isFetchingNextPage && <Loader2 size={14} className="animate-spin text-text-tertiary" />}
          </div>
        )}
      </div>
    </div>
  );
}
