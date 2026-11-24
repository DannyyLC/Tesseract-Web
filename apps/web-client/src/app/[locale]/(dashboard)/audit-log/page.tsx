'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { motion } from 'framer-motion';
import {
  Ban,
  CircleX,
  Eye,
  Globe,
  KeyRound,
  LifeBuoy,
  LogIn,
  Pencil,
  Plus,
  ScrollText,
  Search,
  Trash2,
  User,
  type LucideIcon,
} from 'lucide-react';
import {
  AuditActorScope,
  OrganizationAuditActorKind,
  OrganizationAuditLogDto,
} from '@tesseract/types';
import { useAuditLogs } from '@/hooks/platform/use-audit-logs';
import { useDebounce } from '@/hooks/use-debounce';
import { usePageSize } from '@/hooks/shared/use-page-size';
import { LogoLoader } from '@/components/ui/logo-loader';
import { PagePager } from '@/components/ui/page-pager';
import PermissionGuard from '@/components/auth/permission-guard';

type ScopeFilter = AuditActorScope | '';
type ResultFilter = 'success' | 'failure' | '';

/** Acciones con texto propio; las que no estén aquí se muestran como "Realizó una acción". */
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
  'deactivate',
  'reactivate',
  'test-execute',
  'test-execute-stream',
  'test-execute-async',
  'clone',
  'restore',
  'import',
  'records-bulk-delete',
  'config-validate',
  'link',
  'unlink',
  'request-connection',
  'bulk-delete',
  'clear',
  'disconnect',
  'link-whatsapp-outbound',
]);

/** Recursos con nombre propio; el resto cae en "Otro recurso". */
const KNOWN_RESOURCES = new Set([
  'auth',
  'users',
  'organizations',
  'end-users',
  'conversations',
  'api-keys',
  'workflows',
  'audit-logs',
  'workflows/test-executions',
  'workflows/versions',
  'workflows/integrations',
  'workflows/config',
  'organizations/datasets',
  'organizations/datasets/records',
  'organizations/datasets/fields',
  'organizations/datasets/workflows',
  'organizations/credits',
  'organizations/subscription',
  'organizations/whatsapp',
  'organizations/custom-limits',
  'organizations/overage',
  'tenant-tools',
  'datasets',
  'datasets/fields',
  'datasets/records',
  'datasets/workflows',
  'tenant-tools/workflows',
]);

const AUTH_ACTIONS = new Set([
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
]);

/** Un ícono por familia de acción: deja leer la lista de un vistazo sin depender del texto. */
function actionIcon(action: string): LucideIcon {
  if (action === 'login' || action === 'login-google' || action === 'verify-2fa') return LogIn;
  if (AUTH_ACTIONS.has(action)) return KeyRound;
  if (action === 'delete' || action.endsWith('delete')) return Trash2;
  if (action === 'block') return Ban;
  if (action === 'view' || action === 'list') return Eye;
  if (action === 'create' || action === 'invite-user' || action === 'clone') return Plus;
  return Pencil;
}

/** Clave del día local, para agrupar por el día del navegador y no por el de UTC. */
function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/**
 * Bitácora de la organización: quién de su equipo (o de soporte de Tesseract) hizo qué y cuándo.
 * Solo OWNER y ADMIN. La organización la pone el servidor desde la sesión.
 */
export default function AuditLogPage() {
  const t = useTranslations('AuditLog');
  const locale = useLocale();

  const [scope, setScope] = useState<ScopeFilter>('');
  const [result, setResult] = useState<ResultFilter>('');
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounce(searchInput.trim(), 300);
  const { pageSize, setPageSize } = usePageSize('audit-log');
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [scope, result, search]);

  const { data, isLoading, error } = useAuditLogs({
    scope: scope || undefined,
    result: result || undefined,
    search: search || undefined,
    page,
    limit: pageSize,
  });

  const timeFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { timeStyle: 'short' }),
    [locale],
  );
  const dayFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }),
    [locale],
  );

  /** Los eventos de la página agrupados por día, en el orden en que llegan (más recientes primero). */
  const groups = useMemo(() => {
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);

    const byDay = new Map<string, { label: string; entries: OrganizationAuditLogDto[] }>();
    for (const entry of data?.data ?? []) {
      const date = new Date(entry.timestamp);
      const key = localDayKey(date);
      let group = byDay.get(key);
      if (!group) {
        const label =
          key === localDayKey(today)
            ? t('today')
            : key === localDayKey(yesterday)
              ? t('yesterday')
              : dayFormatter.format(date);
        group = { label, entries: [] };
        byDay.set(key, group);
      }
      group.entries.push(entry);
    }
    return [...byDay.values()];
  }, [data, dayFormatter, t]);

  const hasFilters = Boolean(scope || result || search);

  return (
    <PermissionGuard permissions="audit_logs:read" redirect={true} fallbackRoute="/dashboard">
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-text-primary">{t('heading')}</h1>
          <p className="mt-1 text-text-secondary">{t('description')}</p>
        </div>

        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search
              size={16}
              className="absolute left-4 top-1/2 -translate-y-1/2 text-text-tertiary"
            />
            <input
              type="text"
              placeholder={t('searchPlaceholder')}
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              className="focus:ring-border-focus/10 w-full rounded-full border-none bg-surface-secondary py-2 pl-10 pr-4 text-sm text-text-primary transition-all placeholder:text-input-placeholder focus:outline-none focus:ring-2"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              value={scope}
              onChange={setScope}
              options={[
                { value: '', label: t('scopeAll') },
                { value: AuditActorScope.ORGANIZATION, label: t('scopeTeam') },
                { value: AuditActorScope.SUPER_ADMIN, label: t('scopeSupport') },
              ]}
            />
            <Segmented
              value={result}
              onChange={setResult}
              options={[
                { value: '', label: t('resultAll') },
                { value: 'success', label: t('resultSuccess') },
                { value: 'failure', label: t('resultFailure') },
              ]}
            />
          </div>
        </div>

        {isLoading ? (
          <div className="flex justify-center py-16">
            <LogoLoader text={t('loading')} />
          </div>
        ) : error ? (
          <p className="py-16 text-center text-sm text-danger">{t('loadError')}</p>
        ) : groups.length === 0 ? (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="py-16 text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-surface-secondary">
              <ScrollText size={24} className="text-text-tertiary" />
            </div>
            <h3 className="mb-2 text-lg font-semibold text-text-primary">
              {hasFilters ? t('noMatches') : t('empty')}
            </h3>
            <p className="text-text-secondary">
              {hasFilters ? t('noMatchesDesc') : t('emptyDesc')}
            </p>
          </motion.div>
        ) : (
          <div className="space-y-6">
            {groups.map((group) => (
              <section key={group.label}>
                <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-tertiary">
                  {group.label}
                </h2>
                <ul className="space-y-2">
                  {group.entries.map((entry) => (
                    <AuditEntry
                      key={entry.id}
                      entry={entry}
                      time={timeFormatter.format(new Date(entry.timestamp))}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}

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
    </PermissionGuard>
  );
}

function Segmented<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <div className="flex shrink-0 items-center gap-1 rounded-full bg-surface-secondary p-1">
      {options.map((option) => (
        <button
          key={option.value || 'all'}
          type="button"
          onClick={() => onChange(option.value)}
          className={`rounded-full px-4 py-1.5 text-xs font-medium transition-colors ${
            value === option.value
              ? 'bg-surface-elevated text-text-primary'
              : 'text-text-tertiary hover:text-text-secondary'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function AuditEntry({ entry, time }: { entry: OrganizationAuditLogDto; time: string }) {
  const t = useTranslations('AuditLog');
  const isSupport = entry.actorKind === OrganizationAuditActorKind.SUPPORT;
  const Icon = actionIcon(entry.action);

  const actionLabel = KNOWN_ACTIONS.has(entry.action)
    ? t(`actions.${entry.action}`)
    : t('otherAction');
  const resourceLabel = KNOWN_RESOURCES.has(entry.resource)
    ? t(`resources.${entry.resource.replace(/\//g, '_')}`)
    : t('otherResource');

  const actorLabel = isSupport
    ? t('supportActor')
    : entry.userName || entry.userEmail || t('unknownActor');

  return (
    <li className="flex items-start gap-3 rounded-xl border border-border bg-surface px-4 py-3 transition-colors hover:bg-surface-panel">
      <div
        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
          entry.success ? 'bg-surface-secondary text-text-secondary' : 'bg-surface-secondary text-danger'
        }`}
      >
        {entry.success ? <Icon size={16} /> : <CircleX size={16} />}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <p className="text-sm text-text-primary">
            <span className="font-semibold">{actionLabel}</span>
            <span className="text-text-secondary"> · {resourceLabel}</span>
            {!entry.success && (
              <span className="ml-2 text-xs font-medium text-danger">{t('failed')}</span>
            )}
          </p>
          <span className="shrink-0 text-xs text-text-tertiary">{time}</span>
        </div>

        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
          <span className="inline-flex min-w-0 items-center gap-1">
            {isSupport ? (
              <LifeBuoy size={12} className="shrink-0 text-warning-600" />
            ) : (
              <User size={12} className="shrink-0" />
            )}
            <span className={`truncate ${isSupport ? 'text-warning-600' : ''}`}>{actorLabel}</span>
            {!isSupport && entry.userName && entry.userEmail && (
              <span className="truncate text-text-tertiary">{entry.userEmail}</span>
            )}
          </span>
          {entry.ipAddress && (
            <span className="inline-flex items-center gap-1 text-text-tertiary">
              <Globe size={12} />
              {entry.ipAddress}
            </span>
          )}
          {entry.changedFields.length > 0 && (
            <span className="text-text-tertiary">
              {t('changedFields', { fields: entry.changedFields.join(', ') })}
            </span>
          )}
        </p>
      </div>
    </li>
  );
}
