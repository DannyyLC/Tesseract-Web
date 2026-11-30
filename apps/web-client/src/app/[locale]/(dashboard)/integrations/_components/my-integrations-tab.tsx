'use client';

import { useRef, useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { motion } from 'framer-motion';
import { Blocks, Plus, Loader2 } from 'lucide-react';
import {
  useInfiniteTenantToolsDashboard,
  flattenTenantTools,
  useTenantToolMutations,
} from '@/hooks/automation/use-tenant-tools';
import { DashboardTenantToolDto } from '@tesseract/types';
import { toast } from 'sonner';
import { ConnectedIntegrationCard } from './connected-integration-card';
import { RenameIntegrationModal } from './rename-integration-modal';
import { DisconnectIntegrationModal } from './disconnect-integration-modal';
import { DeleteIntegrationModal } from './delete-integration-modal';
import { ConnectIntegrationModal } from './connect-integration-modal';
import { CalendarIntegrationModal } from './calendar-integration-modal';
import PermissionGuard from '@/components/auth/permission-guard';
import { BrokenIntegrationsBanner } from '@/components/integrations/broken-integrations-banner';

interface MyIntegrationsTabProps {
  onAddTool?: () => void;
  /** Called whenever the total count of connected tools changes — used by the parent for the badge. */
  onCountChange?: (count: number) => void;
}

export function MyIntegrationsTab({ onAddTool, onCountChange }: MyIntegrationsTabProps) {
  const t = useTranslations('Integrations');
  // 12 y no el tamaño estándar: es el lote que llena la cuadrícula de 3 columnas × 4 filas antes
  // de pedir el siguiente. Sale del layout, así que no usa la constante compartida.
  const { data, isLoading, isFetchingNextPage, hasNextPage, fetchNextPage } =
    useInfiniteTenantToolsDashboard({ pageSize: 12 });

  const tools: DashboardTenantToolDto[] = flattenTenantTools(data);
  const { disconnectTool, deleteTool } = useTenantToolMutations();

  // Rename modal state
  const [renameTarget, setRenameTarget] = useState<{ id: string; displayName: string } | null>(
    null,
  );
  // Disconnect modal state
  const [disconnectTarget, setDisconnectTarget] = useState<{
    id: string;
    displayName: string;
  } | null>(null);
  // Delete modal state
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; displayName: string } | null>(
    null,
  );
  // Calendar modal state
  const [calendarTarget, setCalendarTarget] = useState<{
    id: string;
    calendarId: string | null;
    connectedAccount: string | null;
  } | null>(null);
  // Connect/Config modal state
  const [configTarget, setConfigTarget] = useState<{
    id: string;
    displayName: string;
    provider: string | null;
  } | null>(null);

  // Notify parent of count changes so it can update the tab badge
  // without firing a separate API call
  useEffect(() => {
    onCountChange?.(tools.length);
  }, [tools.length, onCountChange]);

  // ─── Intersection Observer for infinite scroll ────────────────────────
  const observerRef = useRef<IntersectionObserver | null>(null);
  const sentinelRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (observerRef.current) observerRef.current.disconnect();
      if (!node) return;
      observerRef.current = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && hasNextPage && !isFetchingNextPage) {
          fetchNextPage();
        }
      });
      observerRef.current.observe(node);
    },
    [hasNextPage, isFetchingNextPage, fetchNextPage],
  );

  // ─── Handlers ────────────────────────────────────────────────────────
  const handleRename = (id: string) => {
    const tool = tools.find((t) => t.id === id);
    if (tool) setRenameTarget({ id, displayName: tool.displayName });
  };

  const handleDisconnect = (id: string) => {
    const tool = tools.find((t) => t.id === id);
    if (tool) setDisconnectTarget({ id, displayName: tool.displayName });
  };

  const handleDelete = (id: string) => {
    const tool = tools.find((t) => t.id === id);
    if (tool) setDeleteTarget({ id, displayName: tool.displayName });
  };

  const handleConfigCredentials = (id: string) => {
    const tool = tools.find((t) => t.id === id);
    if (tool) {
      setConfigTarget({
        id,
        displayName: tool.displayName,
        provider: tool.toolCatalog.provider,
      });
    }
  };

  const handleChooseCalendar = (id: string) => {
    const tool = tools.find((t) => t.id === id);
    if (tool) {
      setCalendarTarget({
        id,
        calendarId: tool.calendarId ?? null,
        connectedAccount: tool.connectedAccount ?? null,
      });
    }
  };

  const confirmDisconnect = async () => {
    if (!disconnectTarget) return;
    try {
      await disconnectTool.mutateAsync(disconnectTarget.id);
      toast.success(t('disconnectedSuccess'));
    } catch {
      toast.error(t('disconnectedError'));
      throw new Error(); // keep modal open on error
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteTool.mutateAsync(deleteTarget.id);
      toast.success(t('deletedSuccess'));
    } catch {
      toast.error(t('deletedError'));
      throw new Error(); // keep modal open on error
    }
  };

  // ─── Loading skeleton ─────────────────────────────────────────────────
  if (isLoading) {
    return (
      <div className="space-y-3">
        {[...Array(4)].map((_, i) => (
          <div key={i} className="h-20 animate-pulse rounded-2xl bg-surface-secondary" />
        ))}
      </div>
    );
  }

  // ─── Empty state ──────────────────────────────────────────────────────
  if (tools.length === 0) {
    return (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        className="flex flex-col items-center justify-center py-24 text-center"
      >
        <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-surface-secondary">
          <Blocks size={28} className="text-text-tertiary" />
        </div>
        <h3 className="mb-1 text-lg font-semibold text-text-primary">{t('noIntegrations')}</h3>
        <p className="mb-6 text-sm text-text-secondary">{t('noIntegrationsDesc')}</p>
        <PermissionGuard permissions="tenant_tools:create">
          <button
            onClick={onAddTool}
            className="flex items-center gap-2 rounded-full bg-accent px-6 py-2.5 text-sm font-medium text-text-inverse transition-opacity hover:opacity-80"
          >
            <Plus size={15} />
            {t('exploreCatalog')}
          </button>
        </PermissionGuard>
      </motion.div>
    );
  }

  // ─── List ─────────────────────────────────────────────────────────────
  return (
    <>
      <div className="space-y-3">
        <BrokenIntegrationsBanner showLink={false} />

        {tools.map((tool, i) => (
          <ConnectedIntegrationCard
            key={tool.id}
            tool={tool}
            index={i}
            onRename={handleRename}
            onDisconnectCredentials={(id) => handleDisconnect(id)}
            onConfigCredentials={handleConfigCredentials}
            onChooseCalendar={handleChooseCalendar}
            onDelete={handleDelete}
          />
        ))}

        {/* Infinite scroll sentinel */}
        <div ref={sentinelRef} />

        {isFetchingNextPage && (
          <div className="flex justify-center py-4">
            <Loader2 size={20} className="animate-spin text-text-tertiary" />
          </div>
        )}
      </div>

      {/* Rename modal */}
      {renameTarget && (
        <RenameIntegrationModal
          isOpen={!!renameTarget}
          onClose={() => setRenameTarget(null)}
          toolId={renameTarget.id}
          currentName={renameTarget.displayName}
        />
      )}

      {/* Disconnect confirmation modal */}
      {disconnectTarget && (
        <DisconnectIntegrationModal
          isOpen={!!disconnectTarget}
          onClose={() => setDisconnectTarget(null)}
          toolDisplayName={disconnectTarget.displayName}
          onConfirm={confirmDisconnect}
        />
      )}

      {/* Delete confirmation modal */}
      {deleteTarget && (
        <DeleteIntegrationModal
          isOpen={!!deleteTarget}
          onClose={() => setDeleteTarget(null)}
          toolDisplayName={deleteTarget.displayName}
          onConfirm={confirmDelete}
        />
      )}

      {/* Calendar modal */}
      {calendarTarget && (
        <CalendarIntegrationModal
          isOpen={!!calendarTarget}
          onClose={() => setCalendarTarget(null)}
          toolId={calendarTarget.id}
          currentCalendarId={calendarTarget.calendarId}
          connectedAccount={calendarTarget.connectedAccount}
        />
      )}

      {/* Config/Reconnect modal */}
      {configTarget && (
        <ConnectIntegrationModal
          isOpen={!!configTarget}
          onClose={() => setConfigTarget(null)}
          existingToolId={configTarget.id}
          existingToolDisplayName={configTarget.displayName}
          existingToolProvider={configTarget.provider}
        />
      )}
    </>
  );
}
