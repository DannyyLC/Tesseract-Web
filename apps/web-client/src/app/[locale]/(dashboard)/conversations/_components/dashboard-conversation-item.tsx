'use client';

import { motion } from 'framer-motion';
import {
  MessageSquare,
  User,
  Archive,
  Loader2,
  BellRing,
  ShieldBan,
  Pencil,
  Hand,
  CircleCheck,
  Circle,
  type LucideIcon,
} from 'lucide-react';
import { Link, useRouter } from '@/i18n/routing';
import { useState } from 'react';
import { DashboardConversationDto } from '@tesseract/types';
import { useConversationMutations } from '@/hooks/messaging/use-conversations';
import { Modal } from '@/components/ui/modal';
import PermissionGuard from '@/components/auth/permission-guard';
import { useAuth } from '@/hooks/identity/use-auth';
import { ROLE_PERMISSIONS } from '@tesseract/types';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { toApiError } from '@/lib/api/api-error';
import ConversationChannelMeta from './conversation-channel-meta';

interface DashboardConversationItemProps {
  conversation: DashboardConversationDto;
}

export default function DashboardConversationItem({
  conversation,
}: DashboardConversationItemProps) {
  const t = useTranslations('Conversations');

  const formatTimeAgo = (date: Date | string | null): string => {
    if (!date) return t('timeUnknown');
    try {
      const d = new Date(date);
      const now = new Date();
      const diffMs = now.getTime() - d.getTime();
      const diffMins = Math.floor(diffMs / 60000);
      const diffHours = Math.floor(diffMs / 3600000);
      const diffDays = Math.floor(diffMs / 86400000);

      if (diffMins < 1) return t('timeJustNow');
      if (diffMins < 60) return t('timeMinutes', { mins: diffMins });
      if (diffHours < 24) return t('timeHours', { hours: diffHours });
      return t('timeDays', { days: diffDays });
    } catch {
      return t('invalidDate');
    }
  };

  // Texto con color e ícono, sin píldora de fondo: en el listado las píldoras competían con
  // el título y se leían como botones.
  //
  // El estado (Activo/Cerrado) se muestra siempre; "Intervenido" va aparte, como
  // "Seguimiento", en vez de reemplazarlo. Lo único que cambia con la intervención es el
  // tooltip de Activo: con alguien del equipo al mando, la IA no está atendiendo.
  const getStatusConfig = (
    status: string,
    isHITL: boolean,
  ): {
    label: string;
    tooltip?: string;
    textColor: string;
    icon: LucideIcon;
    /** Rellena el ícono con el color del texto (Activo: círculo verde lleno). */
    filled?: boolean;
  } => {
    switch (status.toUpperCase()) {
      case 'CLOSED':
        return {
          label: t('statusClosedLabel'),
          tooltip: t('statusClosedTitle'),
          textColor: 'text-neutral-400',
          icon: CircleCheck,
        };
      case 'ACTIVE':
      case 'OPEN':
        return {
          label: t('statusActiveLabel'),
          tooltip: isHITL ? t('statusActiveIntervenedTitle') : t('statusActiveTitle'),
          textColor: 'text-success-500',
          icon: Circle,
          filled: true,
        };
      default:
        return {
          label: status,
          textColor: 'text-info',
          icon: Circle,
        };
    }
  };

  const { data: user } = useAuth();
  const userPermissions = user ? ROLE_PERMISSIONS[user.role] || [] : [];
  const canUpdate = userPermissions.includes('conversations:update');

  const router = useRouter();
  const tEvents = useTranslations('ScheduledEvents');
  const { updateConversation } = useConversationMutations();
  const statusConfig = getStatusConfig(conversation.status, conversation.isHumanInTheLoop);
  // Con dos o más indicadores además del estado (intervenido, seguimiento, bloqueado) el
  // renglón se satura: el estado queda solo como ícono y su nombre pasa al tooltip.
  const extraIndicators = [
    conversation.isHumanInTheLoop,
    conversation.needsFollowUp,
    Boolean(conversation.endUserBlockedAt),
  ].filter(Boolean).length;
  const compactStatus = extraIndicators >= 2;
  const statusTooltip = compactStatus
    ? [statusConfig.label, statusConfig.tooltip].filter(Boolean).join(' — ')
    : statusConfig.tooltip;

  const [isEditing, setIsEditing] = useState(false);
  const [renameValue, setRenameValue] = useState(conversation.title || '');
  const [isCloseOpen, setIsCloseOpen] = useState(false);

  const handleRename = () => {
    if (renameValue.trim() && renameValue.trim() !== conversation.title) {
      updateConversation.mutate(
        { id: conversation.id, data: { title: renameValue } },
        {
          onSuccess: () => setIsEditing(false),
        },
      );
    } else {
      setRenameValue(conversation.title || '');
      setIsEditing(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleRename();
    } else if (e.key === 'Escape') {
      setRenameValue(conversation.title || '');
      setIsEditing(false);
    }
  };

  return (
    <>
      <Link href={`/conversations/${conversation.id}`} className="group block px-2">
        <motion.div
          layout
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2 }}
          className="rounded-xl border border-transparent bg-transparent transition-all duration-200 hover:border-border hover:bg-surface-panel hover:shadow-sm"
        >
          <div className="p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                {/* Header: User/Title + Date */}
                <div className="mb-1 flex items-center gap-3">
                  <div className="rounded-full bg-surface-secondary p-1.5 text-text-tertiary">
                    <User size={14} />
                  </div>

                  {/* El título es el asunto de la conversación y se puede renombrar: la
                      etiqueta lo nombra y el hueco con sombra interior lo hace parecer
                      lo que es —un campo— sin pintar una caja permanente que compita
                      con el resto de la tarjeta. El padding va con `-mx-2` para que el
                      texto en reposo siga alineado con la fila de metadatos de abajo y
                      el relieve crezca hacia fuera al pasar por encima. */}
                  <div className="mr-4 min-w-0 flex-1">
                    <span className="block text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
                      {t('topicLabel')}
                    </span>

                    {isEditing ? (
                      <div onClick={(e) => e.preventDefault()}>
                        <input
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={handleKeyDown}
                          onBlur={handleRename}
                          autoFocus
                          onClick={(e) => e.stopPropagation()}
                          className="-mx-2 w-[calc(100%+1rem)] rounded-lg border border-border-hover bg-surface-secondary px-2 py-1 text-base font-semibold text-text-primary shadow-[inset_0_1px_3px_var(--shadow-sm)] outline-none transition-colors focus:bg-surface-elevated"
                        />
                      </div>
                    ) : (
                      <h3
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (canUpdate) {
                            setRenameValue(conversation.title || '');
                            setIsEditing(true);
                          }
                        }}
                        className={`group/topic -mx-2 flex items-center gap-2 rounded-lg border border-transparent px-2 py-1 text-base font-semibold text-text-primary ${
                          canUpdate
                            ? 'cursor-text transition-all duration-200 hover:border-border hover:bg-surface-secondary hover:shadow-[inset_0_1px_3px_var(--shadow-sm)]'
                            : ''
                        }`}
                        data-tooltip={canUpdate ? t('clickToEditName') : undefined}
                      >
                        <span className="truncate">
                          {conversation.title || t('untitledConversation')}
                        </span>
                        {canUpdate && (
                          <Pencil
                            size={12}
                            className="shrink-0 text-text-tertiary opacity-0 transition-opacity group-hover/topic:opacity-100"
                          />
                        )}
                      </h3>
                    )}
                  </div>

                  <div
                    className={`flex shrink-0 items-center gap-1 ${statusConfig.textColor}`}
                    data-tooltip={statusTooltip}
                    aria-label={compactStatus ? statusConfig.label : undefined}
                  >
                    <statusConfig.icon
                      size={12}
                      fill={statusConfig.filled ? 'currentColor' : 'none'}
                    />
                    {!compactStatus && (
                      <span className="text-[10px] font-medium uppercase tracking-wide">
                        {statusConfig.label}
                      </span>
                    )}
                  </div>

                  {conversation.isHumanInTheLoop && (
                    <div
                      className="flex shrink-0 items-center gap-1 text-warning-500"
                      data-tooltip={t('statusIntervenedTitle')}
                    >
                      <Hand size={12} />
                      <span className="text-[10px] font-medium uppercase tracking-wide">
                        {t('statusIntervened')}
                      </span>
                    </div>
                  )}

                  {conversation.needsFollowUp && (
                    <div
                      className="flex shrink-0 items-center gap-1 text-info-600"
                      data-tooltip={conversation.followUpReason || t('followUpBadgeTitle')}
                    >
                      <BellRing size={12} />
                      <span className="text-[10px] font-medium uppercase tracking-wide">
                        {t('statusNeedsFollowUp')}
                      </span>
                    </div>
                  )}

                  {/* Contacto en la lista negra: se ve aquí para no tener que abrir la
                      conversación —o irse a Contactos— para entender por qué está muerta. */}
                  {conversation.endUserBlockedAt && (
                    <div
                      className="flex shrink-0 items-center gap-1"
                      style={{ color: 'var(--badge-danger-text)' }}
                      data-tooltip={t('blockedStatusTitle')}
                    >
                      <ShieldBan size={12} />
                      <span className="text-[10px] font-medium uppercase tracking-wide">
                        {t('blockedBadge')}
                      </span>
                    </div>
                  )}
                </div>

                {/* Metadata Row */}
                <div className="mb-3 flex flex-wrap items-center gap-3 pl-8 text-sm text-text-secondary">
                  <ConversationChannelMeta
                    channel={conversation.channel}
                    endUserPhoneNumber={conversation.endUserPhoneNumber}
                    whatsappBusinessPhoneNumber={conversation.whatsappBusinessPhoneNumber}
                    endUserName={conversation.endUserName}
                    messengerPageName={conversation.messengerPageName}
                    messengerSenderId={conversation.messengerSenderId}
                    lastMessagePreview={conversation.lastMessagePreview}
                    lastMessageAuthor={conversation.lastMessageAuthor}
                    lastMessageAtLabel={formatTimeAgo(conversation.lastMessageAt)}
                  />
                </div>
              </div>

              {/* Cerrar desde el listado: el atajo para que el siguiente mensaje del contacto
                  abra una conversación nueva. Eliminar queda solo en el detalle. */}
              <div className="flex items-center gap-1">
                {conversation.status !== 'CLOSED' && (
                  <PermissionGuard permissions="conversations:update">
                    <button
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setIsCloseOpen(true);
                      }}
                      className="rounded-full p-2 text-text-tertiary opacity-0 transition-colors hover:bg-surface-secondary hover:text-success-600 group-hover:opacity-100"
                      data-tooltip={t('closeTitle')}
                      aria-label={t('closeTitle')}
                    >
                      <Archive size={16} />
                    </button>
                  </PermissionGuard>
                )}
              </div>
            </div>

            {/* Footer Info */}
            <div className="mt-4 flex items-center justify-between border-t border-border pt-4">
              <div className="flex items-center gap-1 text-xs text-text-tertiary">
                <MessageSquare size={12} />
                <span>{t('messagesCount', { count: conversation.messageCount })}</span>
              </div>
            </div>
          </div>
        </motion.div>
      </Link>

      <Modal isOpen={isCloseOpen} onClose={() => setIsCloseOpen(false)} title={t('closeTitle')}>
        <div className="space-y-4">
          <p className="text-text-secondary">{t('closeConfirmDesc')}</p>
          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={() => setIsCloseOpen(false)}
              className="rounded-xl px-4 py-2 text-sm font-medium text-text-secondary transition-colors hover:bg-surface-secondary"
            >
              {t('cancelButton')}
            </button>
            <button
              onClick={() => {
                updateConversation.mutate(
                  { id: conversation.id, data: { status: 'CLOSED' } },
                  {
                    onSuccess: () => setIsCloseOpen(false),
                    // Con eventos programados vivos el gateway rechaza el cierre (409): se
                    // explica y se lleva al detalle con los eventos abiertos para eliminarlos.
                    onError: (error: unknown) => {
                      if (toApiError(error).response?.status === 409) {
                        toast.error(tEvents('closeBlocked'));
                        setIsCloseOpen(false);
                        router.push(`/conversations/${conversation.id}?events=open`);
                      }
                    },
                  },
                );
              }}
              disabled={updateConversation.isPending}
              className="flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {updateConversation.isPending && <Loader2 size={14} className="animate-spin" />}
              {t('close')}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
