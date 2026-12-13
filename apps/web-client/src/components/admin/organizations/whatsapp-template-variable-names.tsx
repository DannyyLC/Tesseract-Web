'use client';

import { useTranslations } from 'next-intl';
import { Plus, X } from 'lucide-react';
import {
  templateBodySlots,
  templateBodyWithNames,
  validateTemplateVariableNames,
} from '@tesseract/types';
import { inputClass, labelClass } from '@/app/[locale]/admin/_styles';
import { toSnakeCase } from './whatsapp-template-create-form';

interface Props {
  /** Texto de la plantilla. Vacío en una capturada a mano que nunca lo tuvo. */
  body: string;
  names: string[];
  onChange: (names: string[]) => void;
  /** `NAMED`: los nombres son los de Meta y viajan en el envío, así que no se cambian. */
  named: boolean;
  /** Cuántos nombres tenía guardados: si no cuadran con el texto, se avisa para revisarlos. */
  savedCount: number | null;
  showErrors: boolean;
}

/** Un nombre por hueco. Lo que sobra respecto al texto no se guarda; lo que falta queda vacío. */
export function templateVariableNamesFor(body: string, names: string[]): string[] {
  if (!body.trim()) return names;
  return templateBodySlots(body).map((_, index) => names[index] ?? '');
}

/**
 * Los nombres de las variables, cada uno junto al hueco que llena. Antes eran una lista separada por
 * comas, donde invertir dos nombres no se notaba hasta que el mensaje salía mal.
 */
export function WhatsappTemplateVariableNames({
  body,
  names,
  onChange,
  named,
  savedCount,
  showErrors,
}: Props) {
  const t = useTranslations('Admin.WhatsappTemplatesModal');
  const hasBody = body.trim().length > 0;
  const slots = templateBodySlots(body);
  const rows = templateVariableNamesFor(body, names);

  const errors = new Map(
    validateTemplateVariableNames({ body, names: rows, parameterFormat: named ? 'NAMED' : null })
      .filter(({ index }) => index !== null)
      .map(({ index, code }) => [index, code]),
  );

  const setName = (index: number, value: string) =>
    onChange(rows.map((name, i) => (i === index ? toSnakeCase(value) : name)));

  return (
    <div className="space-y-2 rounded-xl border border-border p-3">
      <p className={`${labelClass} mb-0`}>{t('bodyVariablesLabel')}</p>

      {hasBody && savedCount !== null && savedCount !== slots.length && (
        <p className="text-[11px] text-[var(--warning-text-adaptive)]">
          {t('variableCountChanged', { saved: savedCount, slots: slots.length })}
        </p>
      )}

      {rows.length === 0 && (
        <p className="text-[11px] text-text-tertiary">
          {hasBody ? t('bodyWithoutVariables') : t('variablesNeedBody')}
        </p>
      )}

      {rows.map((name, index) => {
        const error = showErrors ? errors.get(index) : undefined;
        return (
          <div
            key={index}
            className="grid grid-cols-[minmax(3rem,max-content)_minmax(0,1fr)] items-start gap-2"
          >
            <span className="pt-2 font-mono text-xs text-text-tertiary">
              {`{{${slots[index] ?? index + 1}}}`}
            </span>
            <div>
              <input
                className={inputClass}
                value={name}
                onChange={(e) => setName(index, e.target.value)}
                placeholder={t('variableNamePlaceholder')}
                aria-label={t('variableNameLabel', { slot: slots[index] ?? index + 1 })}
                aria-invalid={!!error}
                disabled={named}
              />
              {error && (
                <p className="mt-1 text-[11px] text-[var(--danger-text-adaptive)]">
                  {t(`variableErrors.${error}`)}
                </p>
              )}
            </div>
          </div>
        );
      })}

      {/* Sin el texto no se sabe cuántos huecos hay: los cuenta la persona. */}
      {!hasBody && (
        <div className="flex gap-4 text-xs font-medium text-text-secondary">
          <button
            type="button"
            className="inline-flex items-center gap-1 hover:text-text-primary"
            onClick={() => onChange([...rows, ''])}
          >
            <Plus size={13} />
            {t('addVariable')}
          </button>
          {rows.length > 0 && (
            <button
              type="button"
              className="inline-flex items-center gap-1 hover:text-text-primary"
              onClick={() => onChange(rows.slice(0, -1))}
            >
              <X size={13} />
              {t('removeLastVariable')}
            </button>
          )}
        </div>
      )}

      {rows.length > 0 && (
        <p className="text-[11px] text-text-tertiary">
          {named ? t('namedVariablesHint') : t('bodyVariablesHint')}
        </p>
      )}

      {hasBody && rows.length > 0 && (
        <div className="border-t border-border pt-2">
          <p className="text-[11px] text-text-tertiary">{t('agentReads')}</p>
          <p className="mt-1 whitespace-pre-wrap break-words text-xs text-text-secondary">
            {templateBodyWithNames(body, rows)}
          </p>
        </div>
      )}
    </div>
  );
}
