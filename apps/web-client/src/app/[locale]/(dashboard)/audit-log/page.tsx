'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { motion } from 'framer-motion';
import {
  Ban,
  CircleAlert,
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
  X,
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
  'activate',
  'approve',
  'send',
  'cancel',
  'update-credentials',
  'register-webhook',
  'unregister-webhook',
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
  'whatsapp-config',
  'whatsapp-config/templates',
  'whatsapp-config/embedded-signup',
  'organizations/whatsapp/templates',
  'messenger',
  'telegram-config',
  'organizations/telegram',
  'cron-triggers',
  'executions',
  'billing/subscription',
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

/** IPs de la propia máquina: en local se leen mejor como "este equipo" que como `::1`. */
const LOOPBACK_IPS = new Set(['::1', '127.0.0.1', '::ffff:127.0.0.1']);

/**
 * `AAAA-MM-DD` del `<input type="date">` → instante del inicio (o fin) de ese día en la zona del
 * navegador. El filtro es por días a propósito: la lista ya va ordenada por hora dentro de cada
 * día, y un rango por horas complicaría el filtro sin ayudar a responder "qué pasó tal día".
 */
function dayBoundary(value: string, end: boolean): string | undefined {
  if (!value) return undefined;
  const [year, month, day] = value.split('-').map(Number);
  const date = end
    ? new Date(year, month - 1, day, 23, 59, 59, 999)
    : new Date(year, month - 1, day, 0, 0, 0, 0);
  return date.toISOString();
}

const pillClass =
  'rounded-full border-none bg-surface-secondary px-4 py-2 text-sm text-text-primary outline-none transition-all hover:bg-[var(--surface-tint-md)] focus:ring-2 focus:ring-[var(--border-subtle)]';

/**
 * Bitácora de la organización: un resumen de quién de su equipo (o de soporte de Tesseract) hizo
 * qué y cuándo. Solo OWNER y ADMIN; la organización la pone el servidor desde la sesión.
 *
 * Muestra lo fundamental —acción, sobre qué, quién, cuándo y desde dónde— y nada de lo interno
 * (rutas, campos mandados), que el servidor ni siquiera le envía.
 */
export default function AuditLogPage() {
  const t = useTranslations('AuditLog');
  const locale = useLocale();

  const [scope, setScope] = useState<ScopeFilter>('');
  const [onlyFailures, setOnlyFailures] = useState(false);
  const [fromDay, setFromDay] = useState('');
  const [toDay, setToDay] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounce(searchInput.trim(), 300);
  const { pageSize, setPageSize } = usePageSize('audit-log');
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [scope, onlyFailures, fromDay, toDay, search]);

  const { data, isLoading, error } = useAuditLogs({
    scope: scope || undefined,
    result: onlyFailures ? 'failure' : undefined,
    from: dayBoundary(fromDay, false),
    to: dayBoundary(toDay, true),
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

  const hasDateFilter = Boolean(fromDay || toDay);
  const hasFilters = Boolean(scope || onlyFailures || hasDateFilter || search);

  return (
    <PermissionGuard permissions="audit_logs:read" redirect={true} fallbackRoute="/dashboard">
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-text-primary">{t('heading')}</h1>
          <p className="mt-1 text-text-secondary">{t('description')}</p>
        </div>

        {/* Buscador en su propia fila y todos los filtros juntos en la siguiente. Antes el
            selector compartía fila con el buscador y, al pasar a columna en pantallas medianas,
            su contenedor se estiraba a todo el ancho con los botones amontonados a la izquierda.
            Las fechas van al final y agrupadas: si no caben, bajan juntas y la primera línea
            queda completa con el selector y "Intentos fallidos". */}
        <div className="space-y-3">
          <div className="relative">
            <Search
              size={16}
              className="absolute left-4 top-1/2 -translate-y-1/2 text-text-tertiary"
            />
            <input
              type="text"
              placeholder={t('searchPlaceholder')}
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              className="w-full rounded-full bg-surface-secondary py-2 pl-10 pr-4 text-sm text-text-primary outline-none transition-colors duration-200 placeholder:text-text-tertiary hover:bg-surface-elevated focus:bg-surface-elevated"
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
            <button
              type="button"
              onClick={() => setOnlyFailures((value) => !value)}
              aria-pressed={onlyFailures}
              data-tooltip={t('onlyFailuresHint')}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium transition-colors ${
                onlyFailures
                  ? 'bg-surface-elevated text-danger shadow-sm'
                  : 'bg-surface-secondary text-text-tertiary hover:text-text-secondary'
              }`}
            >
              <CircleAlert size={14} />
              {t('onlyFailures')}
            </button>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-xs text-text-tertiary">
                {t('fromLabel')}
                <input
                  type="date"
                  value={fromDay}
                  max={toDay || undefined}
                  onChange={(event) => setFromDay(event.target.value)}
                  className={pillClass}
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-text-tertiary">
                {t('toLabel')}
                <input
                  type="date"
                  value={toDay}
                  min={fromDay || undefined}
                  onChange={(event) => setToDay(event.target.value)}
                  className={pillClass}
                />
              </label>
              {hasDateFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setFromDay('');
                    setToDay('');
                  }}
                  className="inline-flex items-center gap-1 rounded-full px-3 py-2 text-xs text-text-tertiary transition-colors hover:text-text-primary"
                >
                  <X size={12} />
                  {t('clearDates')}
                </button>
              )}
            </div>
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
                <h2 className="mb-1 px-2 text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
                  {group.label}
                </h2>
                <ul>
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

/**
 * Un evento, con la misma forma que una tarjeta de Conversaciones: transparente en reposo y
 * enmarcada al pasar el mouse, ícono en burbuja, la acción como título y debajo quién y desde dónde.
 */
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

  const ipLabel = entry.ipAddress
    ? LOOPBACK_IPS.has(entry.ipAddress)
      ? t('thisDevice')
      : t('ipAddress', { ip: entry.ipAddress })
    : null;

  return (
    <li className="px-2">
      <div className="rounded-xl border border-transparent bg-transparent p-4 transition-all duration-200 hover:border-border hover:bg-surface-panel hover:shadow-sm">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <div
              className={`shrink-0 rounded-full bg-surface-secondary p-1.5 ${
                entry.success ? 'text-text-tertiary' : 'text-danger'
              }`}
            >
              <Icon size={14} />
            </div>
            <p className="min-w-0 truncate text-base text-text-primary">
              <span className="font-semibold">{actionLabel}</span>
              <span className="text-text-secondary"> · {resourceLabel}</span>
            </p>
            {!entry.success && (
              <span className="flex shrink-0 items-center gap-1 text-danger">
                <CircleAlert size={12} />
                <span className="text-[10px] font-medium uppercase tracking-wide">{t('failed')}</span>
              </span>
            )}
          </div>
          <span className="shrink-0 text-xs text-text-tertiary">{time}</span>
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 pl-9 text-sm text-text-secondary">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {isSupport ? (
              <LifeBuoy size={14} className="shrink-0 text-warning-600" />
            ) : (
              <User size={14} className="shrink-0 text-text-tertiary" />
            )}
            <span className={`truncate ${isSupport ? 'text-warning-600' : ''}`}>{actorLabel}</span>
            {!isSupport && entry.userName && entry.userEmail && (
              <span className="truncate text-text-tertiary">{entry.userEmail}</span>
            )}
          </span>
          {ipLabel && (
            <span className="inline-flex items-center gap-1.5 text-text-tertiary">
              <Globe size={14} />
              {ipLabel}
            </span>
          )}
        </div>
      </div>
    </li>
  );
}
