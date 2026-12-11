'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Info } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { deleteAtPath, setAtPath, type WorkflowConfig } from '@/lib/workflow-config/config-edit';
import { inputClass, labelClass } from '@/app/[locale]/admin/_styles';

interface Props {
  config: WorkflowConfig;
  onChange: (next: WorkflowConfig) => void;
}

const BYTES_PER_MB = 1024 * 1024;

/**
 * Medios y comportamiento del canal, agrupados en tarjetas.
 *
 * Cada mensaje al usuario vive junto al medio que lo dispara y solo se muestra en el estado
 * en que aplica: con el audio apagado se ve el de "audio no habilitado"; encendido, los de
 * duración y transcripción fallida. Lo largo de cada opción va en el tooltip del ícono, no
 * debajo del switch.
 *
 * `mediaProcessing` viene apagado por defecto: transcribir cuesta dinero y debe ser opt-in
 * explícito por cliente.
 */
export function MediaTab({ config, onChange }: Props) {
  const t = useTranslations('Admin.MediaTab');
  const media = config.mediaProcessing ?? {};

  const set = (path: (string | number)[], value: unknown) =>
    onChange(setAtPath(config, ['mediaProcessing', ...path], value));

  /** Campo numérico u opcional de `mediaProcessing`: vacío borra la llave. */
  const setOptional = (path: string[], value: unknown) =>
    value === undefined
      ? onChange(deleteAtPath(config, ['mediaProcessing', ...path]))
      : set(path, value);

  const messageField = (key: string, labelKey: string) => (
    <MessageField
      key={key}
      label={t(labelKey)}
      value={media.messages?.[key] ?? ''}
      placeholder={t('defaultMessagePlaceholder')}
      onChange={(v) => setOptional(['messages', key], v || undefined)}
    />
  );

  const maxBytes = media.image?.maxBytes;

  return (
    <div className="space-y-5">
      <p className="text-xs text-text-secondary">{t('intro')}</p>

      <Card title={t('sectionIncoming')}>
        <Row
          label={t('audioLabel')}
          hint={t('audioHint')}
          checked={!!media.audio?.enabled}
          onToggle={(v) => set(['audio', 'enabled'], v)}
        >
          {media.audio?.enabled ? (
            <>
              <div className="max-w-[200px]">
                <label className={labelClass}>{t('maxDurationLabel')}</label>
                <input
                  type="number"
                  min={1}
                  className={inputClass}
                  value={media.audio?.maxSeconds ?? ''}
                  onChange={(e) =>
                    setOptional(
                      ['audio', 'maxSeconds'],
                      e.target.value === '' ? undefined : Number(e.target.value),
                    )
                  }
                />
              </div>
              {messageField('audioTooLong', 'messageAudioTooLong')}
              {messageField('audioFailed', 'messageAudioFailed')}
            </>
          ) : (
            messageField('audioDisabled', 'messageAudioDisabled')
          )}
        </Row>

        <Row
          label={t('imageLabel')}
          hint={t('imageHint')}
          checked={!!media.image?.enabled}
          onToggle={(v) => set(['image', 'enabled'], v)}
        >
          {media.image?.enabled ? (
            <>
              <div className="max-w-[200px]">
                <label className={labelClass}>{t('maxSizeLabel')}</label>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  className={inputClass}
                  value={maxBytes == null ? '' : Math.round((maxBytes / BYTES_PER_MB) * 10) / 10}
                  onChange={(e) =>
                    setOptional(
                      ['image', 'maxBytes'],
                      e.target.value === ''
                        ? undefined
                        : Math.round(Number(e.target.value) * BYTES_PER_MB),
                    )
                  }
                />
              </div>
              <div>
                <label className={labelClass}>{t('ocrPromptLabel')}</label>
                <textarea
                  rows={3}
                  className={inputClass}
                  value={media.ocrPrompt ?? ''}
                  onChange={(e) => setOptional(['ocrPrompt'], e.target.value || undefined)}
                />
              </div>
              {messageField('imageTooLarge', 'messageImageTooLarge')}
            </>
          ) : (
            messageField('imageDisabled', 'messageImageDisabled')
          )}
        </Row>

        {/* Sin switch: ningún canal procesa video todavía (siempre responde `videoDisabled`),
            así que `video.enabled` no cambiaba nada. */}
        <Row label={t('videoLabel')} hint={t('videoHint')}>
          {messageField('videoDisabled', 'messageVideoDisabled')}
        </Row>

        <div className="px-4 py-3">{messageField('unsupportedFormat', 'messageUnsupportedFormat')}</div>
      </Card>

      <Card title={t('sectionWhatsapp')}>
        {/* Encendido por defecto: solo se guarda la excepción (`false`), así la config de los
            workflows que no la usan no cambia. */}
        <Row
          label={t('presenceLabel')}
          hint={t('presenceHint')}
          tooltip={t('presenceTooltip')}
          checked={config.presenceIndicators !== false}
          onToggle={(v) =>
            onChange(
              v
                ? deleteAtPath(config, ['presenceIndicators'])
                : setAtPath(config, ['presenceIndicators'], false),
            )
          }
        />

        {/* Apagado por defecto y solo se guarda el `true`: es una capacidad que se habilita por
            workflow. El cliente no puede tocarla (su PUT ya no acepta `config`). */}
        <Row
          label={t('whatsappButtonsLabel')}
          hint={t('whatsappButtonsHint')}
          tooltip={t('whatsappButtonsTooltip')}
          checked={config.whatsappButtons === true}
          onToggle={(v) =>
            onChange(
              v
                ? setAtPath(config, ['whatsappButtons'], true)
                : deleteAtPath(config, ['whatsappButtons']),
            )
          }
        >
          <details className="group text-xs text-text-secondary">
            <summary className="cursor-pointer select-none text-text-primary">
              {t('whatsappButtonsFormatSummary')}
            </summary>
            <div className="mt-2 space-y-2">
              <pre className="whitespace-pre-wrap rounded-lg bg-surface-secondary p-3 font-mono text-[11px] text-text-primary">
                {
                  '[[opciones: Agendar cita || Ver precios || Hablar con asesor]]\n[[opciones: Mantenimiento 20,000 km :: Incluye frenos || Afinación]]'
                }
              </pre>
              <p>{t('whatsappButtonsFormatRules')}</p>
            </div>
          </details>
        </Row>
      </Card>

      <Card title={t('sectionOther')}>
        <div className="px-4 py-3">
          <MessageField
            label={t('messageContentBlocked')}
            tooltip={t('messageContentBlockedHint')}
            value={config.contentPolicy?.blockedMessage ?? ''}
            placeholder={t('defaultMessagePlaceholder')}
            onChange={(v) =>
              onChange(
                v === ''
                  ? deleteAtPath(config, ['contentPolicy', 'blockedMessage'])
                  : setAtPath(config, ['contentPolicy', 'blockedMessage'], v),
              )
            }
          />
        </div>
      </Card>
    </div>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-2xl border border-border">
      <h3 className="border-b border-border px-4 py-2.5 text-xs font-medium uppercase tracking-wide text-text-secondary">
        {title}
      </h3>
      <div className="divide-y divide-border">{children}</div>
    </section>
  );
}

function InfoTip({ text }: { text: string }) {
  return (
    <span
      tabIndex={0}
      data-tooltip={text}
      aria-label={text}
      className="inline-flex cursor-help text-text-tertiary hover:text-text-secondary"
    >
      <Info size={13} />
    </span>
  );
}

/**
 * Una opción: nombre y una línea de descripción a la izquierda, switch a la derecha. Lo que
 * dependa de ella (campos, mensajes) va debajo, sangrado.
 */
function Row({
  label,
  hint,
  tooltip,
  checked,
  onToggle,
  children,
}: {
  label: string;
  hint: string;
  tooltip?: string;
  /** Sin `checked` la fila es informativa: no lleva switch. */
  checked?: boolean;
  onToggle?: (value: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <div className="px-4 py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-sm text-text-primary">
            {label}
            {tooltip && <InfoTip text={tooltip} />}
          </div>
          <p className="truncate text-xs text-text-secondary">{hint}</p>
        </div>
        {checked !== undefined && onToggle && (
          <Switch checked={checked} onChange={onToggle} ariaLabel={label} />
        )}
      </div>
      {children && <div className="mt-3 space-y-3 border-l border-border pl-4">{children}</div>}
    </div>
  );
}

function MessageField({
  label,
  tooltip,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  tooltip?: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label className={`${labelClass} flex items-center gap-1.5`}>
        {label}
        {tooltip && <InfoTip text={tooltip} />}
      </label>
      <input
        className={inputClass}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
