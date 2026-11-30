'use client';

import { motion } from 'framer-motion';
import {
  MoreVertical,
  Unplug,
  Pencil,
  KeyRound,
  Trash2,
  AlertTriangle,
  RotateCw,
  CalendarDays,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { toolCategoryLabel } from '@/lib/tool-category';
import { DashboardTenantToolDto, toolRequiresCredentials } from '@tesseract/types';
import { DynamicIcon } from '@/components/ui/dynamic-icon';
import PermissionGuard from '@/components/auth/permission-guard';
import { useAuth } from '@/hooks/identity/use-auth';

interface ConnectedIntegrationCardProps {
  tool: DashboardTenantToolDto;
  index: number;
  onRename?: (id: string) => void;
  onDisconnectCredentials?: (id: string) => void;
  onConfigCredentials?: (id: string) => void;
  onChooseCalendar?: (id: string) => void;
  onDelete?: (id: string) => void;
}

export function ConnectedIntegrationCard({
  tool,
  index,
  onRename,
  onDisconnectCredentials,
  onConfigCredentials,
  onChooseCalendar,
  onDelete,
}: ConnectedIntegrationCardProps) {
  const t = useTranslations('Integrations');
  const [menuOpen, setMenuOpen] = useState(false);
  const { data: currentUser } = useAuth();

  const STATUS_STYLES: Record<string, { dot: string; label: string; text: string }> = {
    CONNECTED: {
      dot: 'bg-success-500',
      label: 'bg-[var(--badge-success-bg-solid)] text-[var(--badge-success-text-solid)]',
      text: t('connectedStatus'),
    },
    ERROR: {
      dot: 'bg-danger',
      label: 'bg-[var(--badge-danger-bg-solid)] text-[var(--badge-danger-text-solid)]',
      text: t('errorStatus'),
    },
    DISCONNECTED: {
      dot: 'bg-warning-500',
      label: 'bg-[var(--badge-warning-bg-solid)] text-[var(--badge-warning-text-solid)]',
      text: t('disconnectedStatus'),
    },
    EXPIRED_AUTH: {
      dot: 'bg-[var(--chart-timeout)]',
      label: 'bg-[var(--badge-orange-bg-solid)] text-[var(--badge-orange-text-solid)]',
      text: t('expiredAuth'),
    },
  };
  const isOwnerRole = currentUser?.role === 'owner';
  const isToolOwner = !!currentUser && tool.createdByUserId === currentUser.sub;
  const canManageTool = isOwnerRole || isToolOwner;
  // Reconectar es volver a dar acceso con UNA cuenta de Google: la de quien la conectó. El
  // servidor solo acepta a esa persona; sin creador registrado, el primero que la conecte la toma.
  const canReconnect = tool.createdByUserId ? isToolOwner : canManageTool;
  const status = STATUS_STYLES[tool.status] ?? STATUS_STYLES.DISCONNECTED;
  const connectedDate = new Date(tool.createdAt).toLocaleDateString('es-MX', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  // Reconectar y las acciones de credenciales solo aplican a herramientas con cuenta del
  // cliente; una de plataforma no tiene nada que reconectar.
  const hasCredentials = toolRequiresCredentials(tool.toolCatalog.provider);
  // Elegir calendario solo aplica a Google Calendar ya conectado: sin credencial no hay con qué
  // comprobar que la cuenta tiene acceso al calendario.
  const canChooseCalendar =
    tool.toolCatalog.toolName === 'google_calendar' && tool.isConnected && canManageTool;

  // Una credencial rota es el estado más urgente del sistema: el agente ya está
  // fallando frente a un cliente. Por eso se anuncia en la card y la reconexión
  // sale del menú de tres puntos, en vez de esconderse a cuatro clics.
  const isBroken = tool.status === 'EXPIRED_AUTH' || tool.status === 'ERROR';
  const blockedFunctions = tool.blockedFunctions ?? [];
  // Quien no puede reconectarla necesita saber a quién pedírselo, no que "la reconecte".
  const reconnectHint =
    hasCredentials && !canReconnect
      ? tool.createdByName
        ? t('reconnectOnlyCreator', { name: tool.createdByName })
        : t('reconnectOnlyCreatorUnknown')
      : null;
  const consequence =
    tool.status === 'EXPIRED_AUTH'
      ? reconnectHint
        ? tool.createdByName
          ? t('noAccessByCreator', { name: tool.createdByName })
          : t('noAccessByCreatorUnknown')
        : t('noAccessConsequence')
      : tool.status === 'ERROR' && blockedFunctions.length > 0
        ? [t('missingScopesConsequence', { functions: blockedFunctions.join(', ') }), reconnectHint]
            .filter(Boolean)
            .join(' ')
        : null;

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.06 }}
      // Fila transparente que se enmarca al pasar el mouse, como en Contactos, Usuarios y
      // Workflows. Una credencial rota se enmarca en danger: en reposo ya la señalan el
      // aviso y la insignia de estado.
      className={`group relative flex items-center gap-4 rounded-xl border border-transparent px-4 py-3.5 transition-all duration-200 hover:bg-surface-panel hover:shadow-sm ${
        isBroken ? 'hover:border-danger-600' : 'hover:border-border'
      }`}
    >
      {/* Icon */}
      <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl bg-[var(--surface-tint)] text-text-primary">
        <DynamicIcon name={tool.toolCatalog.icon} size={24} />
      </div>

      {/* Info */}
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold text-text-primary">{tool.displayName}</p>
        <p className="text-xs text-text-tertiary">
          {tool.toolCatalog.displayName} · {toolCategoryLabel(tool.toolCatalog.category ?? '', t)}
        </p>
        {consequence ? (
          // Sustituye la fecha de conexión: cuando algo está roto, "conectado el
          // 12 de julio" no le sirve a nadie. Habla de lo que dejó de funcionar,
          // no del protocolo que falló.
          <p className="mt-0.5 flex items-start gap-1.5 text-xs text-[var(--danger-text-adaptive)]">
            <AlertTriangle size={13} className="mt-px flex-shrink-0" />
            <span>{consequence}</span>
          </p>
        ) : (
          <p className="mt-0.5 text-xs text-text-tertiary">
            {t('connectedOn', { date: connectedDate })}
          </p>
        )}
      </div>

      {/* Status badge */}
      <span
        className={`hidden items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium sm:flex ${status.label}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
        {status.text}
      </span>

      {/* Reconexión en un clic: solo aparece cuando hay algo que arreglar */}
      {isBroken && hasCredentials && canReconnect && (
        <PermissionGuard permissions="tenant_tools:update">
          <button
            onClick={() => onConfigCredentials?.(tool.id)}
            className="flex flex-shrink-0 items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-xs font-medium text-text-inverse transition-opacity hover:opacity-80"
          >
            <RotateCw size={13} />
            {t('reconnect')}
          </button>
        </PermissionGuard>
      )}

      {/* Actions menu */}
      {canManageTool && (
        <div className="relative">
          <button
            onClick={() => setMenuOpen((v) => !v)}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-text-tertiary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary"
          >
            <MoreVertical size={16} />
          </button>

          {menuOpen && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
              <div className="absolute right-0 top-full z-20 mt-1 w-60 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-surface-popover shadow-xl">
                {(tool.status === 'DISCONNECTED' ||
                  tool.status === 'ERROR' ||
                  tool.status === 'EXPIRED_AUTH') &&
                  hasCredentials &&
                  canReconnect && (
                    <PermissionGuard permissions="tenant_tools:update">
                      <button
                        onClick={() => {
                          setMenuOpen(false);
                          onConfigCredentials?.(tool.id);
                        }}
                        className="flex w-full items-center gap-3 whitespace-nowrap px-4 py-2.5 text-sm text-text-secondary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary"
                      >
                        <KeyRound size={14} />
                        {t('configureCredentials')}
                      </button>
                    </PermissionGuard>
                  )}
                {canChooseCalendar && (
                  <PermissionGuard permissions="tenant_tools:update">
                    <button
                      onClick={() => {
                        setMenuOpen(false);
                        onChooseCalendar?.(tool.id);
                      }}
                      className="flex w-full items-center gap-3 whitespace-nowrap px-4 py-2.5 text-sm text-text-secondary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary"
                    >
                      <CalendarDays size={14} />
                      {t('chooseCalendar')}
                    </button>
                  </PermissionGuard>
                )}
                <PermissionGuard permissions="tenant_tools:update">
                  <button
                    onClick={() => {
                      setMenuOpen(false);
                      onRename?.(tool.id);
                    }}
                    className="flex w-full items-center gap-3 whitespace-nowrap px-4 py-2.5 text-sm text-text-secondary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary"
                  >
                    <Pencil size={14} />
                    {t('rename')}
                  </button>
                </PermissionGuard>
                <div className="mx-3 my-1 h-px bg-surface-secondary" />
                {/* Perder el acceso NO borra los tokens de la bóveda: si aquí se
                    exigiera `isConnected`, una credencial caída dejaría al usuario
                    sin forma de purgar su PII salvo eliminando la integración
                    entera (y con ella los workflows que la usan). */}
                {(tool.isConnected || isBroken) && hasCredentials && (
                  <PermissionGuard permissions="tenant_tools:disconnect">
                    <button
                      onClick={() => {
                        setMenuOpen(false);
                        onDisconnectCredentials?.(tool.id);
                      }}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-[var(--danger-text-adaptive)] transition-colors hover:bg-[var(--danger-tint-hover)]"
                    >
                      <Unplug size={14} />
                      {t('disconnectCredentials')}
                    </button>
                  </PermissionGuard>
                )}
                <PermissionGuard permissions="tenant_tools:delete">
                  <button
                    onClick={() => {
                      setMenuOpen(false);
                      onDelete?.(tool.id);
                    }}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-[var(--danger-text-adaptive)] transition-colors hover:bg-[var(--danger-tint-hover)]"
                  >
                    <Trash2 size={14} />
                    {t('deleteMenuItem')}
                  </button>
                </PermissionGuard>
              </div>
            </>
          )}
        </div>
      )}
    </motion.div>
  );
}
