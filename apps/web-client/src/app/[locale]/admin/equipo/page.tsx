'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  CircleCheck,
  CircleDot,
  Clock,
  Mail,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
  UserX,
  UserCheck,
} from 'lucide-react';
import { LogoLoader } from '@/components/ui/logo-loader';
import { Modal } from '@/components/ui/modal';
import { ConfirmModal } from '@/components/ui/confirm-modal';
import { useApiErrorMessage } from '@/hooks/shared/use-api-error-message';
import { useSupportTeam, useSupportTeamMutations } from '@/hooks/platform/use-support-team';
import { isToastHandled, toApiError } from '@/lib/api/api-error';
import type {
  SupportTeamInvitation,
  SupportTeamMember,
} from '@/lib/api/endpoints/platform/support-team/support-team-api';
import {
  btnGhost,
  btnPrimary,
  emptyClass,
  inputClass,
  labelClass,
  pageSubtitleClass,
  pageTitleClass,
  rowActionClass,
  sectionClass,
  sectionTitleClass,
} from '../_styles';

type PendingAction =
  | { kind: 'deactivate' | 'reactivate' | 'remove'; member: SupportTeamMember }
  | { kind: 'cancel'; invitation: SupportTeamInvitation };

/**
 * Equipo de soporte: las cuentas de super admin. Invitar, desactivar, reactivar y quitar piden el
 * código del segundo factor (lo pide el modal global del panel, no esta pantalla).
 */
export default function SupportTeamPage() {
  const t = useTranslations('Admin.SupportTeam');
  const locale = useLocale();
  const getApiErrorMessage = useApiErrorMessage();
  const { data, isLoading, error } = useSupportTeam();
  const mutations = useSupportTeamMutations();

  const [isInviteOpen, setIsInviteOpen] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [pending, setPending] = useState<PendingAction | null>(null);

  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }),
    [locale],
  );

  const showError = (caught: unknown) => {
    if (isToastHandled(caught)) return;
    const status = toApiError(caught).response?.status;
    toast.error(status === 409 ? t('inviteConflict') : getApiErrorMessage(caught));
  };

  const submitInvite = async () => {
    try {
      await mutations.invite.mutateAsync({ email: inviteEmail.trim(), name: inviteName.trim() });
      toast.success(t('inviteSent', { email: inviteEmail.trim() }));
      setIsInviteOpen(false);
      setInviteName('');
      setInviteEmail('');
    } catch (caught) {
      showError(caught);
    }
  };

  const confirmPending = async () => {
    if (!pending) return;
    try {
      if (pending.kind === 'cancel') {
        await mutations.cancelInvitation.mutateAsync(pending.invitation.id);
      } else {
        await mutations[pending.kind].mutateAsync(pending.member.id);
      }
      setPending(null);
    } catch (caught) {
      showError(caught);
    }
  };

  const canInvite = inviteName.trim().length >= 2 && /\S+@\S+\.\S+/.test(inviteEmail.trim());

  return (
    <div className="w-full space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className={pageTitleClass}>{t('title')}</h1>
          <p className={pageSubtitleClass}>{t('subtitle')}</p>
        </div>
        <button className={btnPrimary} onClick={() => setIsInviteOpen(true)}>
          <UserPlus size={16} />
          {t('invite')}
        </button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <LogoLoader text={t('loading')} />
        </div>
      ) : error || !data ? (
        <p className={`${emptyClass} text-danger`}>{t('loadError')}</p>
      ) : (
        <>
          <section className={`${sectionClass} p-4`}>
            <h2 className={`${sectionTitleClass} mb-3`}>{t('membersTitle')}</h2>
            <ul className="space-y-2">
              {data.members.map((member) => (
                <MemberRow
                  key={member.id}
                  member={member}
                  lastLogin={member.lastLoginAt ? dateFormatter.format(new Date(member.lastLoginAt)) : null}
                  onAction={(kind) => setPending({ kind, member })}
                />
              ))}
            </ul>
          </section>

          <section className={`${sectionClass} p-4`}>
            <h2 className={`${sectionTitleClass} mb-3`}>{t('invitationsTitle')}</h2>
            {data.invitations.length === 0 ? (
              <p className="py-6 text-center text-sm text-text-tertiary">{t('noInvitations')}</p>
            ) : (
              <ul className="space-y-2">
                {data.invitations.map((invitation) => (
                  <li
                    key={invitation.id}
                    className="flex flex-wrap items-center gap-3 rounded-xl border border-border px-4 py-3"
                  >
                    <Mail size={16} className="shrink-0 text-text-tertiary" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-text-primary">
                        {invitation.name}
                        <span className="ml-2 font-normal text-text-secondary">{invitation.email}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-text-tertiary">
                        {invitation.isExpired ? (
                          <span className="text-danger">{t('invitationExpired')}</span>
                        ) : (
                          t('invitationExpires', {
                            date: dateFormatter.format(new Date(invitation.expiresAt)),
                          })
                        )}
                        {invitation.invitedByName &&
                          ` · ${t('invitedBy', { name: invitation.invitedByName })}`}
                      </p>
                    </div>
                    <button
                      className={rowActionClass}
                      onClick={() => setPending({ kind: 'cancel', invitation })}
                    >
                      {t('cancelInvitation')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <p className="text-xs text-text-tertiary">{t('securityNote')}</p>
        </>
      )}

      <Modal isOpen={isInviteOpen} onClose={() => setIsInviteOpen(false)} title={t('inviteTitle')}>
        <div className="space-y-4">
          <p className="text-sm text-text-secondary">{t('inviteDescription')}</p>
          <div>
            <label className={labelClass} htmlFor="invite-name">
              {t('nameLabel')}
            </label>
            <input
              id="invite-name"
              className={inputClass}
              value={inviteName}
              onChange={(e) => setInviteName(e.target.value)}
              autoFocus
            />
          </div>
          <div>
            <label className={labelClass} htmlFor="invite-email">
              {t('emailLabel')}
            </label>
            <input
              id="invite-email"
              type="email"
              className={inputClass}
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && canInvite && void submitInvite()}
            />
          </div>
          <div className="flex justify-end gap-3 pt-1">
            <button className={btnGhost} onClick={() => setIsInviteOpen(false)}>
              {t('cancel')}
            </button>
            <button
              className={btnPrimary}
              disabled={!canInvite || mutations.invite.isPending}
              onClick={() => void submitInvite()}
            >
              {t('sendInvite')}
            </button>
          </div>
        </div>
      </Modal>

      <ConfirmModal
        isOpen={pending !== null}
        onClose={() => setPending(null)}
        variant={pending?.kind === 'reactivate' || pending?.kind === 'cancel' ? 'warning' : 'danger'}
        title={pending ? t(`confirm.${pending.kind}.title`) : ''}
        message={
          pending
            ? t(`confirm.${pending.kind}.message`, {
                name: pending.kind === 'cancel' ? pending.invitation.name : pending.member.name,
              })
            : ''
        }
        confirmLabel={pending ? t(`confirm.${pending.kind}.action`) : ''}
        onConfirm={confirmPending}
      />
    </div>
  );
}

function MemberRow({
  member,
  lastLogin,
  onAction,
}: {
  member: SupportTeamMember;
  lastLogin: string | null;
  onAction: (kind: 'deactivate' | 'reactivate' | 'remove') => void;
}) {
  const t = useTranslations('Admin.SupportTeam');
  const locked = member.isSelf || member.isEmergencyAccount;

  return (
    <li className="flex flex-wrap items-center gap-3 rounded-xl border border-border px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          <span className="font-semibold text-text-primary">{member.name}</span>
          <span className="text-text-secondary">{member.email}</span>
          {member.isSelf && <span className="text-xs text-text-tertiary">{t('you')}</span>}
          {member.isEmergencyAccount && (
            <span className="text-xs font-medium text-warning-600">{t('emergencyAccount')}</span>
          )}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {member.isActive ? (
            <span className="inline-flex items-center gap-1 text-success">
              <CircleDot size={12} />
              {t('active')}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-text-tertiary">
              <CircleCheck size={12} />
              {t('inactive')}
            </span>
          )}
          {member.twoFactorEnabled ? (
            <span className="inline-flex items-center gap-1 text-text-secondary">
              <ShieldCheck size={12} />
              {t('twoFactorOn')}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-warning-600">
              <ShieldAlert size={12} />
              {t('twoFactorOff')}
            </span>
          )}
          <span className="inline-flex items-center gap-1 text-text-tertiary">
            <Clock size={12} />
            {lastLogin ? t('lastLogin', { date: lastLogin }) : t('neverLoggedIn')}
          </span>
        </p>
      </div>

      {!locked && (
        <div className="flex shrink-0 items-center gap-2">
          {member.isActive ? (
            <button className={rowActionClass} onClick={() => onAction('deactivate')}>
              <UserX size={14} />
              {t('deactivate')}
            </button>
          ) : (
            <button className={rowActionClass} onClick={() => onAction('reactivate')}>
              <UserCheck size={14} />
              {t('reactivate')}
            </button>
          )}
          <button className={rowActionClass} onClick={() => onAction('remove')}>
            <Trash2 size={14} />
            {t('remove')}
          </button>
        </div>
      )}
    </li>
  );
}
