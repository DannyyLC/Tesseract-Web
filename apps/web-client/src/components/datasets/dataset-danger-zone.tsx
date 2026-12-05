'use client';

import { useTranslations } from 'next-intl';
import { Eraser, Trash2 } from 'lucide-react';

interface DatasetDangerZoneProps {
  onClear: () => void;
  /** Sin él no se ofrece eliminar el catálogo (hoy solo super admin puede). */
  onDelete?: () => void;
}

const dangerButton =
  'flex w-full items-center justify-center gap-2 rounded-xl border border-danger-500 bg-transparent px-4 py-2.5 text-sm font-medium text-danger-500 transition-all hover:bg-danger-500 hover:text-brand-white active:scale-95 lg:w-auto';

/**
 * Las acciones irreversibles de un catálogo, al final de la página como en el resto de la
 * plataforma: lejos de importar y exportar, para que no queden a un clic accidental.
 */
export function DatasetDangerZone({ onClear, onDelete }: DatasetDangerZoneProps) {
  const t = useTranslations('Datasets');

  return (
    <div className="bg-danger-500/5 space-y-4 rounded-2xl border border-danger-500 p-4">
      <h3 className="text-sm font-semibold text-danger-500">{t('dangerZone')}</h3>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <p className="text-danger-500/80 text-sm">{t('clearDataDesc')}</p>
        <button onClick={onClear} className={dangerButton}>
          <Eraser size={16} />
          {t('clearData')}
        </button>
      </div>

      {onDelete && (
        <div className="flex flex-col gap-3 border-t border-danger-500/30 pt-4 lg:flex-row lg:items-center lg:justify-between">
          <p className="text-danger-500/80 text-sm">{t('deleteDatasetDesc')}</p>
          <button onClick={onDelete} className={dangerButton}>
            <Trash2 size={16} />
            {t('deleteDatasetTitle')}
          </button>
        </div>
      )}
    </div>
  );
}
