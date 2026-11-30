'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Building2, CircleCheck, CircleX, Globe, Search, ShieldCheck, User } from 'lucide-react';
import { AuditActorScope, AuditLogDto, UserRole } from '@tesseract/types';
import { LogoLoader } from '@/components/ui/logo-loader';
import { InfiniteSelect } from '@/components/ui/infinite-select';
import { PagePager } from '@/components/ui/page-pager';
import { usePageSize } from '@/hooks/shared/use-page-size';
import { useDebounce } from '@/hooks/use-debounce';
import { useInfiniteAdminOrganizations } from '@/hooks/automation/use-admin-workflows';
import { useAdminAuditLogs } from '@/hooks/platform/use-admin-audit-logs';
import {
  emptyClass,
  filterSelectClass,
  pageSubtitleClass,
  pageTitleClass,
  rowClass,
  searchClass,
  searchIconClass,
  segmentedItemClass,
  segmentedTrackClass,
} from '../_styles';

type ScopeFilter = AuditActorScope | '';
type ResultFilter = 'success' | 'failure' | '';

/** Acciones con nombre traducido; las demás (derivadas de rutas de admin) se muestran tal cual. */
const KNOWN_ACTIONS = new Set([
  'list',
  'view',
  'create',
  'update',
  'delete',
  'login',
  'login-google',
  'verify-2fa',
  'setup-2fa',
  'enable-2fa',
  'disable-2fa',
  'regenerate-backup-codes',
  'change-password',
  'reset-password-request',
  'reset-password',
  'logout-all',
  'block',
  'unblock',
  'invite-user',
  'cancel-invitation',
  'update-status-or-role',
  'transfer-ownership',
  'leave-organization',
  'link',
  'unlink',
  'request-connection',
  'bulk-delete',
  'clear',
  'import',
  'disconnect',
  'link-whatsapp-outbound',
  'accept-invitation',
  'deactivate',
  'reactivate',
  'activate',
  'approve',
  'send',
  'cancel',
  'update-credentials',
  'register-webhook',
  'unregister-webhook',
]);

/**
 * Bitácora de auditoría: quién vio o cambió qué, cuándo y desde dónde. Solo super admin.
 *
 * Nunca muestra contenido porque la bitácora no lo guarda: de un cambio solo los nombres de los
 * campos, y la ruta como plantilla.
 */
export default function AdminAuditLogPage() {
  const t = useTranslations('Admin.AuditLog');
  const locale = useLocale();

  const [organizationId, setOrganizationId] = useState('');
  const [orgSearchInput, setOrgSearchInput] = useState('');
  const [scope, setScope] = useState<ScopeFilter>('');
  const [result, setResult] = useState<ResultFilter>('');
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounce(searchInput.trim(), 300);
  const { pageSize, setPageSize } = usePageSize('admin-audit-logs');
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [organizationId, scope, result, search]);

  const {
    data: orgPages,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading: orgsLoading,
  } = useInfiniteAdminOrganizations({ search: orgSearchInput || undefined });

  const organizations = useMemo(() => orgPages?.pages.flatMap((p) => p.data) ?? [], [orgPages]);
  const orgOptions = useMemo(
    () => [
      { label: t('allOrganizations'), value: '' },
      ...organizations.map((o) => ({ label: o.name, value: o.id })),
    ],
    [organizations, t],
  );

  const { data, isLoading, error } = useAdminAuditLogs({
    organizationId: organizationId || undefined,
    scope: scope || undefined,
    result: result || undefined,
    search: search || undefined,
    page,
    limit: pageSize,
  });

  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }),
    [locale],
  );

  const actionLabel = (action: string) =>
    KNOWN_ACTIONS.has(action) ? t(`actions.${action}`) : action;

  return (
    <div className="w-full space-y-6">
      <div>
        <h1 className={pageTitleClass}>{t('title')}</h1>
        <p className={pageSubtitleClass}>{t('subtitle')}</p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[240px] flex-1">
          <Search size={16} className={searchIconClass} />
          <input
            className={searchClass}
            placeholder={t('searchPlaceholder')}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>
        <div className="min-w-[220px] flex-1 sm:max-w-[280px]">
          <InfiniteSelect
            triggerClassName={filterSelectClass}
            value={organizationId}
            onChange={setOrganizationId}
            options={orgOptions}
            placeholder={t('allOrganizations')}
            isLoading={orgsLoading}
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            fetchNextPage={fetchNextPage}
            searchValue={orgSearchInput}
            onSearchChange={setOrgSearchInput}
            searchPlaceholder={t('orgSearchPlaceholder')}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className={segmentedTrackClass}>
          {(
            [
              { value: '', label: t('scopeAll') },
              { value: AuditActorScope.SUPER_ADMIN, label: t('scopeSuperAdmin') },
              { value: AuditActorScope.ORGANIZATION, label: t('scopeOrganization') },
            ] as const
          ).map((option) => (
            <button
              key={option.value || 'all'}
              type="button"
              className={segmentedItemClass(scope === option.value)}
              onClick={() => setScope(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className={segmentedTrackClass}>
          {(
            [
              { value: '', label: t('resultAll') },
              { value: 'success', label: t('resultSuccess') },
              { value: 'failure', label: t('resultFailure') },
            ] as const
          ).map((option) => (
            <button
              key={option.value || 'all'}
              type="button"
              className={segmentedItemClass(result === option.value)}
              onClick={() => setResult(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <section>
        {isLoading ? (
          <div className="flex justify-center py-16">
            <LogoLoader text={t('loading')} />
          </div>
        ) : error ? (
          <p className={`${emptyClass} text-danger`}>{t('loadError')}</p>
        ) : !data?.data.length ? (
          <p className={emptyClass}>{t('empty')}</p>
        ) : (
          <ul className="space-y-1">
            {data.data.map((entry) => (
              <AuditRow
                key={entry.id}
                entry={entry}
                when={dateFormatter.format(new Date(entry.timestamp))}
                actionLabel={actionLabel(entry.action)}
              />
            ))}
          </ul>
        )}
      </section>

      {data && data.meta.total > 0 && (
        <PagePager
          page={data.meta.page}
          totalPages={data.meta.totalPages}
          onPageChange={setPage}
          pageSize={pageSize}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPage(1);
          }}
          summary={t('pagerSummary', {
            page: data.meta.page,
            totalPages: data.meta.totalPages,
            total: data.meta.total,
          })}
        />
      )}
    </div>
  );
}

function AuditRow({
  entry,
  when,
  actionLabel,
}: {
  entry: AuditLogDto;
  when: string;
  actionLabel: string;
}) {
  const t = useTranslations('Admin.AuditLog');
  const isSuperAdmin = entry.actorRole === UserRole.SUPER_ADMIN;
  const StatusIcon = entry.success ? CircleCheck : CircleX;

  return (
    <li className={`${rowClass} px-4 py-3`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <StatusIcon
            size={14}
            className={`shrink-0 ${entry.success ? 'text-success' : 'text-danger'}`}
            aria-label={entry.success ? t('resultSuccess') : t('resultFailure')}
          />
          <span className="font-semibold text-text-primary">{actionLabel}</span>
          <span className="text-sm text-text-secondary">{entry.resource}</span>
          {entry.resourceId && (
            <span className="max-w-[220px] truncate font-mono text-xs text-text-tertiary">
              {entry.resourceId}
            </span>
          )}
        </div>
        <span className="shrink-0 text-xs text-text-tertiary">{when}</span>
      </div>

      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
        <span className="inline-flex min-w-0 items-center gap-1">
          {isSuperAdmin ? (
            <ShieldCheck size={12} className="shrink-0 text-warning-600" />
          ) : (
            <User size={12} className="shrink-0" />
          )}
          <span className="truncate">
            {entry.userName
              ? `${entry.userName} · ${entry.userEmail}`
              : entry.userEmail || t('unknownActor')}
          </span>
          {isSuperAdmin && <span className="text-warning-600">{t('superAdminLabel')}</span>}
        </span>
        {entry.organizationName && (
          <span className="inline-flex items-center gap-1">
            <Building2 size={12} />
            {entry.organizationName}
          </span>
        )}
        {entry.ipAddress && (
          <span className="inline-flex items-center gap-1">
            <Globe size={12} />
            {entry.ipAddress}
          </span>
        )}
      </p>

      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-tertiary">
        <span className="font-mono">
          {entry.method} {entry.endpoint}
        </span>
        <span className={entry.success ? '' : 'text-danger'}>{entry.statusCode}</span>
        {entry.duration !== null && <span>{t('duration', { ms: entry.duration })}</span>}
        {entry.changedFields.length > 0 && (
          <span>{t('changedFields', { fields: entry.changedFields.join(', ') })}</span>
        )}
        {entry.errorMessage && <span className="text-danger">{entry.errorMessage}</span>}
      </p>
    </li>
  );
}
