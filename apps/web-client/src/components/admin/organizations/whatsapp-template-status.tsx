'use client';

import { useFormatter, useTranslations } from 'next-intl';
import {
  TEMPLATE_REVIEW_EXPECTED_MS,
  type WhatsAppTemplate,
  type WhatsAppTemplateStatusCounts,
  type WhatsAppTemplateStatusGroup,
  templateStatusGroup,
} from '@tesseract/types';

/** Color del estado: texto plano con color, sin píldoras. */
export const STATUS_GROUP_CLASS: Record<WhatsAppTemplateStatusGroup, string> = {
  approved: 'text-[var(--success-text-adaptive)]',
  pending: 'text-[var(--warning-text-adaptive)]',
  rejected: 'text-[var(--danger-text-adaptive)]',
  paused: 'text-[var(--danger-text-adaptive)]',
  unknown: 'text-text-tertiary',
};

/** Borde de la tarjeta del resumen cuando ese grupo es el filtro activo. */
const SELECTED_BORDER: Record<WhatsAppTemplateStatusGroup, string> = {
  approved: 'border-[var(--success-text-adaptive)]',
  pending: 'border-[var(--warning-text-adaptive)]',
  rejected: 'border-[var(--danger-text-adaptive)]',
  paused: 'border-[var(--danger-text-adaptive)]',
  unknown: 'border-text-tertiary',
};

const GROUP_ORDER: WhatsAppTemplateStatusGroup[] = ['approved', 'pending', 'rejected', 'paused', 'unknown'];

/** Motivos de rechazo que Meta documenta; para estos hay una recomendación. */
const KNOWN_REJECTION_REASONS = new Set([
  'ABUSIVE_CONTENT',
  'CATEGORY_NOT_AVAILABLE',
  'INCORRECT_CATEGORY',
  'INVALID_FORMAT',
  'PROMOTIONAL',
  'SCAM',
  'TAG_CONTENT_MISMATCH',
]);

/** En revisión desde hace más de lo que Meta promete. */
export function isReviewOverdue(template: WhatsAppTemplate, now: number): boolean {
  if (templateStatusGroup(template.status) !== 'pending') return false;
  const since = template.statusUpdatedAt ?? template.submittedAt;
  return Boolean(since) && now - new Date(since as Date).getTime() > TEMPLATE_REVIEW_EXPECTED_MS;
}

/**
 * Una tarjeta con borde por estado; cada una filtra la lista y un segundo clic quita el filtro.
 * Los grupos vacíos no se muestran, salvo aprobadas y en revisión, que siempre interesan.
 */
export function TemplateStatusSummary({
  counts,
  selected,
  onSelect,
}: {
  counts: WhatsAppTemplateStatusCounts;
  selected: WhatsAppTemplateStatusGroup | null;
  onSelect: (group: WhatsAppTemplateStatusGroup | null) => void;
}) {
  const t = useTranslations('Admin.WhatsappTemplatesModal.Status');
  const groups = GROUP_ORDER.filter(
    (group) => counts[group] > 0 || group === 'approved' || group === 'pending',
  );

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {groups.map((group) => {
        const isSelected = selected === group;
        return (
          <button
            key={group}
            type="button"
            onClick={() => onSelect(isSelected ? null : group)}
            aria-pressed={isSelected}
            className={`rounded-xl border px-3 py-2 text-left transition-colors hover:bg-[var(--surface-tint)] ${
              isSelected ? SELECTED_BORDER[group] : 'border-border'
            }`}
          >
            <p className={`text-lg font-semibold tabular-nums ${STATUS_GROUP_CLASS[group]}`}>
              {counts[group]}
            </p>
            <p className="text-[11px] text-text-secondary">{t(`groups.${group}`)}</p>
          </button>
        );
      })}
    </div>
  );
}

/** Enviada, último cambio y, si fue rechazada, el motivo con su recomendación. */
export function TemplateReviewDetails({ template, now }: { template: WhatsAppTemplate; now: number }) {
  const t = useTranslations('Admin.WhatsappTemplatesModal.Status');
  const format = useFormatter();
  const group = templateStatusGroup(template.status);
  const overdue = isReviewOverdue(template, now);

  const when = (value: Date | string) => {
    const date = new Date(value);
    return `${format.dateTime(date, { dateStyle: 'medium', timeStyle: 'short' })} (${format.relativeTime(date, now)})`;
  };

  const reason = template.rejectionReason;
  const showReason = reason && (group === 'rejected' || group === 'paused');

  return (
    <div className="space-y-0.5 text-[11px] text-text-tertiary">
      {template.submittedAt && <p>{t('submittedAt', { date: when(template.submittedAt) })}</p>}
      {template.statusUpdatedAt && (
        <p className={overdue ? 'text-[var(--warning-text-adaptive)]' : undefined}>
          {t('statusUpdatedAt', { date: when(template.statusUpdatedAt) })}
        </p>
      )}
      {overdue && <p className="text-[var(--warning-text-adaptive)]">{t('overdue')}</p>}
      {showReason && (
        <p className="text-[var(--danger-text-adaptive)]">
          {t('rejectionReason', { reason })}
          {KNOWN_REJECTION_REASONS.has(reason) && ` ${t(`rejectionHints.${reason}`)}`}
        </p>
      )}
    </div>
  );
}
