'use client';

import { useTranslations } from 'next-intl';
import { Switch } from '@/components/ui/switch';
import { deleteAtPath, setAtPath, type WorkflowConfig } from '@/lib/workflow-config/config-edit';
import { inputClass, labelClass } from '@/app/[locale]/admin/_styles';

interface Props {
  config: WorkflowConfig;
  onChange: (next: WorkflowConfig) => void;
}

const MESSAGE_FIELDS: [string, string][] = [
  ['audioDisabled', 'messageAudioDisabled'],
  ['audioTooLong', 'messageAudioTooLong'],
  ['audioFailed', 'messageAudioFailed'],
  ['imageDisabled', 'messageImageDisabled'],
  ['imageTooLarge', 'messageImageTooLarge'],
  ['videoDisabled', 'messageVideoDisabled'],
  ['unsupportedFormat', 'messageUnsupportedFormat'],
];

/**
 * `mediaProcessing` viene apagado por defecto: transcribir cuesta dinero y debe ser
 * opt-in explícito por cliente.
 */
export function MediaTab({ config, onChange }: Props) {
  const t = useTranslations('Admin.MediaTab');
  const media = config.mediaProcessing ?? {};

  const set = (path: (string | number)[], value: unknown) =>
    onChange(setAtPath(config, ['mediaProcessing', ...path], value));

  return (
    <div className="space-y-5">
      <p className="text-xs text-text-secondary">{t('intro')}</p>

      <div className="space-y-4 rounded-xl border border-transparent p-4 transition-all duration-200 hover:border-border hover:shadow-sm">
        <Switch
          checked={!!media.audio?.enabled}
          onChange={(v) => set(['audio', 'enabled'], v)}
          label={t('audioLabel')}
          hint={t('audioHint')}
        />
        {media.audio?.enabled && (
          <div className="pl-11">
            <label className={labelClass}>{t('maxDurationLabel')}</label>
            <input
              type="number"
              className={`${inputClass} max-w-[200px]`}
              value={media.audio?.maxSeconds ?? ''}
              onChange={(e) =>
                e.target.value === ''
                  ? onChange(deleteAtPath(config, ['mediaProcessing', 'audio', 'maxSeconds']))
                  : set(['audio', 'maxSeconds'], Number(e.target.value))
              }
            />
          </div>
        )}
      </div>

      <div className="space-y-4 rounded-xl border border-transparent p-4 transition-all duration-200 hover:border-border hover:shadow-sm">
        <Switch
          checked={!!media.image?.enabled}
          onChange={(v) => set(['image', 'enabled'], v)}
          label={t('imageLabel')}
          hint={t('imageHint')}
        />
        {media.image?.enabled && (
          <div className="space-y-3 pl-11">
            <div>
              <label className={labelClass}>{t('maxSizeLabel')}</label>
              <input
                type="number"
                className={`${inputClass} max-w-[240px]`}
                value={media.image?.maxBytes ?? ''}
                onChange={(e) =>
                  e.target.value === ''
                    ? onChange(deleteAtPath(config, ['mediaProcessing', 'image', 'maxBytes']))
                    : set(['image', 'maxBytes'], Number(e.target.value))
                }
              />
            </div>
            <div>
              <label className={labelClass}>ocrPrompt</label>
              <textarea
                rows={3}
                className={inputClass}
                value={media.ocrPrompt ?? ''}
                onChange={(e) => set(['ocrPrompt'], e.target.value)}
              />
            </div>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-transparent p-4 transition-all duration-200 hover:border-border hover:shadow-sm">
        <Switch
          checked={!!media.video?.enabled}
          onChange={(v) => set(['video', 'enabled'], v)}
          label={t('videoLabel')}
        />
      </div>

      {/* Encendido por defecto: solo se guarda la excepción (`false`), así la config de los
          workflows que no la usan no cambia. */}
      <div className="rounded-xl border border-transparent p-4 transition-all duration-200 hover:border-border hover:shadow-sm">
        <Switch
          checked={config.presenceIndicators !== false}
          onChange={(v) =>
            onChange(
              v
                ? deleteAtPath(config, ['presenceIndicators'])
                : setAtPath(config, ['presenceIndicators'], false),
            )
          }
          label={t('presenceLabel')}
          hint={t('presenceHint')}
        />
      </div>

      {/* Apagado por defecto y solo se guarda el `true`: es una capacidad que se habilita por
          workflow. El cliente no puede tocarla (su PUT ya no acepta `config`). */}
      <div className="space-y-3 rounded-xl border border-transparent p-4 transition-all duration-200 hover:border-border hover:shadow-sm">
        <Switch
          checked={config.whatsappButtons === true}
          onChange={(v) =>
            onChange(
              v
                ? setAtPath(config, ['whatsappButtons'], true)
                : deleteAtPath(config, ['whatsappButtons']),
            )
          }
          label={t('whatsappButtonsLabel')}
          hint={t('whatsappButtonsHint')}
        />
        <div className="space-y-2 pl-11 text-xs text-text-secondary">
          <p>{t('whatsappButtonsFormatIntro')}</p>
          <pre className="whitespace-pre-wrap rounded-lg bg-surface-secondary p-3 font-mono text-[11px] text-text-primary">
            {
              '[[opciones: Agendar cita || Ver precios || Hablar con asesor]]\n[[opciones: Mantenimiento 20,000 km :: Incluye frenos || Afinación]]'
            }
          </pre>
          <p>{t('whatsappButtonsFormatRules')}</p>
        </div>
      </div>

      <details className="rounded-xl border border-border p-4">
        <summary className="cursor-pointer text-sm font-medium text-text-primary">
          {t('userMessagesSummary')}
        </summary>
        <div className="mt-3 space-y-3">
          {MESSAGE_FIELDS.map(([key, labelKey]) => (
            <div key={key}>
              <label className={labelClass}>
                {t(labelKey)} <span className="font-mono font-normal">({key})</span>
              </label>
              <input
                className={inputClass}
                value={media.messages?.[key] ?? ''}
                placeholder={t('defaultMessagePlaceholder')}
                onChange={(e) =>
                  e.target.value === ''
                    ? onChange(deleteAtPath(config, ['mediaProcessing', 'messages', key]))
                    : set(['messages', key], e.target.value)
                }
              />
            </div>
          ))}
          <div>
            <label className={labelClass}>
              {t('messageContentBlocked')}{' '}
              <span className="font-mono font-normal">(contentPolicy.blockedMessage)</span>
            </label>
            <input
              className={inputClass}
              value={config.contentPolicy?.blockedMessage ?? ''}
              placeholder={t('defaultMessagePlaceholder')}
              onChange={(e) =>
                onChange(
                  e.target.value === ''
                    ? deleteAtPath(config, ['contentPolicy', 'blockedMessage'])
                    : setAtPath(config, ['contentPolicy', 'blockedMessage'], e.target.value),
                )
              }
            />
            <p className="mt-1 text-xs text-text-secondary">{t('messageContentBlockedHint')}</p>
          </div>
        </div>
      </details>
    </div>
  );
}
