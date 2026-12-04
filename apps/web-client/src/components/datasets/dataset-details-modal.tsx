'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Modal } from '@/components/ui/modal';

// Los mismos topes que valida el gateway (`UpdateDatasetDto`).
const NAME_MAX = 80;
const DESCRIPTION_MAX = 500;

interface DatasetDetailsModalProps {
  isOpen: boolean;
  onClose: () => void;
  name: string;
  description: string | null;
  isSaving: boolean;
  /** Lanza si falla; el modal muestra el mensaje y se queda abierto. */
  onSave: (data: { name: string; description: string | null }) => Promise<void>;
  /** Convierte el error del API en texto; por defecto, el genérico de "no se pudo guardar". */
  getErrorMessage?: (error: unknown) => string;
}

/**
 * Edita el nombre y la descripción de un catálogo. Lo usan el panel del cliente y el de super
 * admin. La descripción es lo que el agente lee para decidir cuándo consultar el catálogo, así
 * que se muestra el mismo recordatorio que al crearlo.
 */
export function DatasetDetailsModal({
  isOpen,
  onClose,
  name,
  description,
  isSaving,
  onSave,
  getErrorMessage,
}: DatasetDetailsModalProps) {
  const t = useTranslations('Datasets');
  const [draftName, setDraftName] = useState(name);
  const [draftDescription, setDraftDescription] = useState(description ?? '');
  const [error, setError] = useState<string | null>(null);

  // Cada vez que se abre arranca de lo guardado, no de lo que quedó a medias la vez anterior.
  useEffect(() => {
    if (isOpen) {
      setDraftName(name);
      setDraftDescription(description ?? '');
      setError(null);
    }
  }, [isOpen, name, description]);

  const trimmedName = draftName.trim();
  const trimmedDescription = draftDescription.trim();
  const unchanged = trimmedName === name.trim() && trimmedDescription === (description ?? '').trim();

  const handleSave = async () => {
    if (!trimmedName || unchanged) return;
    setError(null);
    try {
      await onSave({ name: trimmedName, description: trimmedDescription || null });
      onClose();
    } catch (caught) {
      setError(getErrorMessage ? getErrorMessage(caught) : t('saveError'));
    }
  };

  const inputClass =
    'w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text-primary outline-none transition-colors focus:bg-surface-secondary';

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('editDetailsTitle')}>
      <div className="space-y-4">
        <div>
          <label className="mb-1 block text-sm font-medium text-text-secondary">
            {t('nameLabel')}
          </label>
          <input
            value={draftName}
            onChange={(event) => setDraftName(event.target.value)}
            maxLength={NAME_MAX}
            autoComplete="off"
            className={inputClass}
          />
        </div>

        <div>
          <label className="mb-1 block text-sm font-medium text-text-secondary">
            {t('descriptionLabel')}
          </label>
          <textarea
            value={draftDescription}
            onChange={(event) => setDraftDescription(event.target.value)}
            maxLength={DESCRIPTION_MAX}
            rows={4}
            className={`${inputClass} resize-none`}
          />
          <p className="mt-1 text-xs text-text-tertiary">{t('descriptionHint')}</p>
        </div>

        {error && (
          <div className="rounded-xl border border-[var(--danger-banner-border)] bg-[var(--danger-banner-bg)] px-4 py-3 text-sm text-[var(--danger-text-adaptive)]">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-sm font-medium text-text-secondary hover:bg-[var(--surface-tint)]"
          >
            {t('cancel')}
          </button>
          <button
            onClick={handleSave}
            disabled={!trimmedName || unchanged || isSaving}
            className="flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-text-inverse disabled:opacity-50"
          >
            {isSaving && <Loader2 size={16} className="animate-spin" />}
            {t('save')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
