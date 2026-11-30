'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { motion, AnimatePresence } from 'framer-motion';
import { Plus, Zap, ChevronDown, ChevronUp, AlertCircle } from 'lucide-react';
import { GetToolsDto, userSelectableFunctions } from '@tesseract/types';
import { DynamicIcon } from '@/components/ui/dynamic-icon';
import { toolCategoryLabel } from '@/lib/tool-category';
import PermissionGuard from '@/components/auth/permission-guard';

interface CatalogIntegrationCardProps {
  tool: GetToolsDto;
  index: number;
  /**
   * How many instances of this tool the tenant already has connected.
   * 0 = not connected at all.
   * >0 = already has N connections — but the user CAN always connect more.
   */
  connectedCount?: number;
  onConnect?: (tool: GetToolsDto) => void;
  /**
   * Extra gray-out condition on top of `tool.isActive`, driven by org-specific state the
   * catalog itself can't know about (e.g. WhatsApp Outbound with no WhatsAppConfig yet).
   */
  forceDisabled?: boolean;
  /** Badge text shown instead of "Coming soon" when `forceDisabled` is true but the catalog entry itself is active. */
  disabledBadgeText?: string;
  /** When > 0, shows a CTA to resolve N pending setup items (e.g. workflows waiting to be linked). */
  pendingSetupCount?: number;
  onPendingSetupClick?: () => void;
}

const CATEGORY_STYLE = 'bg-[var(--surface-tint)] text-text-tertiary';

export function CatalogIntegrationCard({
  tool,
  index,
  connectedCount = 0,
  onConnect,
  forceDisabled = false,
  disabledBadgeText,
  pendingSetupCount = 0,
  onPendingSetupClick,
}: CatalogIntegrationCardProps) {
  const t = useTranslations('Integrations');
  // Las funciones obligatorias (`isRequired`, p. ej. `responder_evento`) no se listan.
  const functions = userSelectableFunctions(tool.functions);
  const [isExpanded, setIsExpanded] = useState(false);
  const isDisabled = !tool.isActive || forceDisabled;

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      // El escalonado se limita: pasado el noveno el retardo deja de crecer. Sin el tope, una
      // columna larga acababa haciendo esperar segundos a sus últimas cartas.
      transition={{ delay: Math.min(index, 8) * 0.05 }}
      layout
      onClick={() => setIsExpanded(!isExpanded)}
      // El `mb-4` hace de separación vertical dentro de la columna.
      // Transparente y enmarcada al pasar el mouse, como las filas de Contactos. Expandida se
      // queda enmarcada: el detalle abierto necesita un contenedor que lo agrupe.
      className={`group mb-4 flex w-full cursor-pointer flex-col rounded-xl border p-5 transition-all duration-200 ${
        isExpanded
          ? 'border-border bg-surface-panel shadow-md'
          : 'border-transparent hover:border-border hover:bg-surface-panel hover:shadow-sm'
      } ${isDisabled ? 'opacity-50' : ''}`}
    >
      {/* Header */}
      <div className="mb-4 flex items-start justify-between">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--surface-tint)] text-text-primary">
          <DynamicIcon name={tool.icon} size={24} />
        </div>
        <div className="flex gap-1.5">
          {/* "N connected" badge */}
          {connectedCount > 0 && (
            <span className="flex items-center gap-1 rounded-full bg-[var(--badge-success-bg-solid)] px-2 py-0.5 text-[10px] font-semibold text-[var(--badge-success-text-solid)]">
              <span className="h-1.5 w-1.5 rounded-full bg-success-500" />
              {t('connectedCount', { count: connectedCount })}
            </span>
          )}
          {tool.isInBeta && (
            <span className="flex items-center gap-1 rounded-full bg-[var(--badge-warning-bg-solid)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--warning-text-adaptive)]">
              <Zap size={9} />
              Beta
            </span>
          )}
          {!tool.isActive && (
            <span className="rounded-full bg-[var(--surface-tint)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-text-tertiary">
              {t('comingSoon')}
            </span>
          )}
          {tool.isActive && forceDisabled && disabledBadgeText && (
            <span className="rounded-full bg-[var(--surface-tint)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-text-tertiary">
              {disabledBadgeText}
            </span>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1">
        <h3 className="font-semibold text-text-primary">{tool.displayName}</h3>
        <p className="mt-1 text-xs leading-relaxed text-text-secondary">{tool.description}</p>

        <div className="mt-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${CATEGORY_STYLE}`}>
              {toolCategoryLabel(tool.category, t)}
            </span>
            {functions.length > 0 && (
              <span className="flex items-center gap-1 text-[10px] font-medium text-text-tertiary">
                {t('functionCount', { count: functions.length })}
                {isExpanded ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Expanded functions list */}
      <AnimatePresence>
        {isExpanded && functions.length > 0 && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease: 'easeInOut' }}
            className="overflow-hidden"
          >
            <div className="mt-4 space-y-3 border-t border-[var(--border-subtle)] pt-4">
              <p className="text-[10px] font-bold uppercase tracking-wider text-text-tertiary">
                {t('featuresAvailable')}
              </p>
              <div className="space-y-2">
                {functions.map((fn) => (
                  <div
                    key={fn.id}
                    className="group/fn rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2"
                  >
                    <div className="flex items-center gap-2">
                      <div className="flex h-5 w-5 items-center justify-center rounded bg-[var(--surface-tint)] text-text-tertiary">
                        <DynamicIcon name={fn.icon} size={12} />
                      </div>
                      <p className="text-xs font-semibold text-text-primary">{fn.displayName}</p>
                    </div>
                    <p className="mt-1 text-[10px] leading-relaxed text-text-secondary">
                      {fn.description}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Footer */}
      <div className="mt-4 border-t border-[var(--border-subtle)] pt-4">
        {pendingSetupCount > 0 && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onPendingSetupClick?.();
            }}
            className="mb-2 flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--badge-warning-bg-solid)] bg-[var(--badge-warning-bg-solid)] py-2 text-xs font-medium text-[var(--warning-text-adaptive)] transition-opacity hover:opacity-80"
          >
            <AlertCircle size={12} />
            {t('pendingWorkflowSetup', { count: pendingSetupCount })}
          </button>
        )}
        <PermissionGuard permissions="tenant_tools:create">
          <button
            onClick={(e) => {
              e.stopPropagation();
              if (!isDisabled) onConnect?.(tool);
            }}
            disabled={isDisabled}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent py-2 text-sm font-medium text-text-inverse transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-30"
          >
            <Plus size={14} />
            {connectedCount > 0 ? t('connectAnother') : t('connectButton')}
          </button>
        </PermissionGuard>
      </div>
    </motion.div>
  );
}
