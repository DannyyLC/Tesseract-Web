'use client';

import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowDown, ArrowUp, ChevronDown, Loader2, Plus, Sigma } from 'lucide-react';
import { toast } from 'sonner';
import {
  DatasetField,
  DatasetRecordDto,
  datasetImageDescriptionKey,
  datasetImageDescriptionOf,
} from '@tesseract/types';
import { Checkbox } from '@/components/ui/checkbox';
import { InfiniteSelect } from '@/components/ui/infinite-select';
import type { DatasetMediaApi } from '@/lib/api/endpoints/automation/datasets/dataset-media-api';
import {
  ImageThumb,
  SavedImage,
  StagedImageField,
  imageIdOf,
  type ImageChange,
} from './dataset-image-cell';
import { ColumnFilter } from './column-filter';
import { RecordsSelection } from './use-record-selection';
import { isFilterable, RecordFiltersState } from './use-record-filters';

/**
 * Rejilla de captura generada desde el schema.
 *
 * El editor de cada celda sale del tipo de la columna: un `select` es un desplegable con las
 * opciones declaradas, un `number` es un campo numérico, una `date` es un date picker sin hora.
 * Es la misma regla que rige toda la funcionalidad — el tipo decide lo que se puede hacer con la
 * columna, aquí en la UI y allá en la firma de la tool.
 *
 * Una columna con fórmula no se captura: se muestra su valor y ya. El cálculo ocurre en el Gateway
 * al guardar la fila, así que el valor nuevo aparece cuando la fila vuelve del servidor.
 *
 * Las celdas recortan el texto largo. Para leerlo completo, la flecha del final abre un panel
 * debajo de la fila con cada columna en su propio renglón; solo una fila a la vez, como la vista
 * de resultados de BigQuery. Editar una fila abre ese mismo panel y los editores viven ahí, con
 * un `textarea` que crece para las columnas de texto: en un `input` de una línea había que
 * recorrer el valor con el cursor para ver lo que se estaba escribiendo.
 *
 * Con `filterState`, cada encabezado ordena al hacer clic (ascendente, descendente, sin orden) y
 * las columnas que no son de texto llevan un embudo con su filtro. El texto ya lo cubre la
 * búsqueda libre de la barra.
 *
 * Una columna de imagen tampoco entra al borrador, porque un archivo no viaja en el JSON de la fila:
 * se elige en el mismo formulario, con su descripción obligatoria, y se sube al guardar.
 *
 * El borrado no vive aquí. Se marcan filas con la casilla de la izquierda y se borran desde la
 * barra de la página, con confirmación: un botón de papelera por fila borraba al primer clic, sin
 * red, y obligaba a repetirlo una vez por fila.
 */

interface RecordsGridProps {
  fields: DatasetField[];
  records: DatasetRecordDto[];
  readOnly?: boolean;
  /**
   * Cuando viene con texto, deshabilita SOLO el botón de agregar fila (no editar) y lo usa como
   * tooltip. Es el límite de filas del plan: las filas que ya existen se siguen pudiendo editar y
   * borrar libremente, lo único que se bloquea es crecer más.
   */
  createDisabledReason?: string;
  /** Si viene y no es `readOnly`, la rejilla pinta la columna de casillas. */
  selection?: RecordsSelection;
  /** Si viene, los encabezados ordenan y filtran. */
  filterState?: RecordFiltersState;
  /** Hay búsqueda o filtros activos: cambia el mensaje de tabla vacía. */
  filtered?: boolean;
  /** Devuelve la fila creada: con su id se suben las imágenes elegidas en el formulario. */
  onCreate: (data: Record<string, unknown>) => Promise<DatasetRecordDto | null | void>;
  onUpdate: (recordId: string, data: Record<string, unknown>) => Promise<void>;
  /** Para mostrar y cambiar las imágenes. Sin él, las columnas de imagen se ven vacías. */
  media?: DatasetMediaApi;
  /** Tras subir o quitar una imagen, para volver a pedir las filas. */
  onImagesChanged?: () => void;
}

type RowDraft = Record<string, string>;

/**
 * Ancho máximo de una celda de datos. Un valor largo se recorta con puntos suspensivos en vez de
 * estirar la columna: es lo que evita que la tabla se haga más ancha que su recuadro y aparezca
 * el scroll horizontal. El valor completo se lee en el panel que abre la flecha de la fila.
 */
const CELL_MAX_WIDTH = 'max-w-[12rem]';

/** Ni las calculadas ni las de imagen se capturan en el formulario de la fila. */
const isTyped = (field: DatasetField) => !field.formula && field.type !== 'image';

/**
 * Las columnas calculadas se quedan fuera del borrador: su valor lo pone la fórmula al guardar.
 * Las de imagen, también: se suben aparte. El servidor ignora las dos de todos modos, pero
 * mandarlas sería decir que se pueden capturar.
 */
const toDraft = (fields: DatasetField[], record?: DatasetRecordDto): RowDraft =>
  Object.fromEntries(
    fields
      .filter(isTyped)
      .map((field) => [
        field.key,
        record?.data?.[field.key] != null ? String(record.data[field.key]) : '',
      ]),
  );

/** Las descripciones guardadas de las imágenes de una fila, por columna. */
const toDescriptions = (fields: DatasetField[], record?: DatasetRecordDto): RowDraft =>
  Object.fromEntries(
    fields
      .filter((field) => field.type === 'image')
      .map((field) => [field.key, datasetImageDescriptionOf(record?.data, field.key) ?? '']),
  );

const displayValue = (value: unknown): string =>
  value != null && value !== '' ? String(value) : '—';

/** `textarea` que crece con su contenido, para no tener que desplazarse dentro de él. */
function AutoGrowTextarea({
  value,
  onChange,
  className,
  ariaLabel,
}: {
  value: string;
  onChange: (next: string) => void;
  className: string;
  ariaLabel: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [value]);

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      aria-label={ariaLabel}
      className={`${className} resize-none overflow-hidden`}
    />
  );
}

export function RecordsGrid({
  fields,
  records,
  readOnly,
  createDisabledReason,
  selection,
  filterState,
  filtered,
  onCreate,
  onUpdate,
  media,
  onImagesChanged,
}: RecordsGridProps) {
  const t = useTranslations('Datasets');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RowDraft>({});
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState<'row' | 'images' | null>(null);
  /** Imágenes elegidas o quitadas en el formulario; se aplican al guardar. */
  const [imageChanges, setImageChanges] = useState<Record<string, ImageChange>>({});
  const [descriptions, setDescriptions] = useState<RowDraft>({});
  /** Columnas de imagen a las que les falta la descripción; se marcan al intentar guardar. */
  const [undescribed, setUndescribed] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const selectable = !!selection && !readOnly;
  const columnCount = fields.length + (selectable ? 1 : 0) + (readOnly ? 0 : 1) + 1;

  const startEdit = (record: DatasetRecordDto) => {
    setCreating(false);
    setEditingId(record.id);
    setExpandedId(record.id);
    setDraft(toDraft(fields, record));
    setDescriptions(toDescriptions(fields, record));
    setUndescribed([]);
    setImageChanges({});
    setError(null);
  };

  const startCreate = () => {
    setEditingId(null);
    setExpandedId(null);
    setCreating(true);
    setDraft(toDraft(fields));
    setDescriptions(toDescriptions(fields));
    setUndescribed([]);
    setImageChanges({});
    setError(null);
  };

  const cancel = () => {
    setEditingId(null);
    setCreating(false);
    setImageChanges({});
    setError(null);
  };

  const save = async () => {
    setError(null);

    const saved = records.find((record) => record.id === editingId);
    const savedDescriptions = toDescriptions(fields, saved);
    const descriptionOf = (field: DatasetField) => (descriptions[field.key] ?? '').trim();
    const imageFields = media ? fields.filter((field) => field.type === 'image') : [];

    // Toda imagen nueva necesita su descripción, y la que ya la tenía no la puede perder. Una imagen
    // vieja que nunca la tuvo solo se avisa: no impide corregir el resto de la fila.
    const missing = imageFields.filter((field) => {
      if (descriptionOf(field)) return false;
      const change = imageChanges[field.key];
      return change ? true : change === undefined && !!savedDescriptions[field.key];
    });
    setUndescribed(missing.map((field) => field.key));
    if (missing.length > 0) return;

    // Corregir solo el texto de una imagen que ya estaba viaja con los datos de la fila.
    const correctedDescriptions = Object.fromEntries(
      imageFields
        .filter(
          (field) =>
            imageChanges[field.key] === undefined &&
            descriptionOf(field) !== savedDescriptions[field.key],
        )
        .map((field) => [datasetImageDescriptionKey(field.key), descriptionOf(field)]),
    );

    setSaving('row');

    let recordId: string | null = editingId;
    try {
      if (creating) {
        const created = await onCreate(draft);
        recordId = created?.id ?? null;
      } else if (editingId) {
        await onUpdate(editingId, { ...draft, ...correctedDescriptions });
      }
    } catch (caught) {
      // El backend valida contra el schema (un número mal escrito, una opción que no existe) y
      // ese mensaje es más útil que uno genérico: dice exactamente qué celda está mal.
      setError(caught instanceof Error ? caught.message : t('saveError'));
      setSaving(null);
      return;
    }

    // La fila ya quedó guardada. Las imágenes van después porque necesitan su id; si alguna
    // falla, se dice así y se deja la fila abierta para volver a intentarlo con «Editar».
    const changes = Object.entries(imageChanges);
    if (changes.length > 0 && media) {
      setSaving('images');
      let failed = !recordId;
      if (recordId) {
        for (const [fieldKey, change] of changes) {
          try {
            if (change) {
              await media.setImage(recordId, fieldKey, change, (descriptions[fieldKey] ?? '').trim());
            } else await media.removeImage(recordId, fieldKey);
          } catch {
            failed = true;
          }
        }
      }
      onImagesChanged?.();
      setSaving(null);
      cancel();
      if (failed) {
        if (recordId) setExpandedId(recordId);
        setError(t('imageFailedAfterSave'));
        return;
      }
      toast.success(t(changes.some(([, change]) => change) ? 'imageSaved' : 'imageRemoved'));
      return;
    }

    setSaving(null);
    cancel();
  };

  const renderEditor = (field: DatasetField, record?: DatasetRecordDto) => {
    const value = draft[field.key] ?? '';
    const onChange = (next: string) => setDraft((current) => ({ ...current, [field.key]: next }));
    const className =
      'w-full rounded-lg border border-border bg-surface focus:bg-surface-secondary px-2 py-1 text-sm text-text-primary outline-none transition-colors';

    // Una columna calculada no se edita: se muestra lo que hay y el valor nuevo aparece al guardar.
    if (field.formula) {
      const saved = record?.data?.[field.key];

      return (
        <span
          className="block px-2 py-1 text-sm text-text-tertiary"
          data-tooltip={t('formulaReadonlyHint', { formula: field.formula })}
        >
          {saved != null ? String(saved) : '—'}
        </span>
      );
    }

    // Dentro del formulario la imagen espera a «Guardar», como los demás campos.
    if (field.type === 'image') {
      if (!media) return <span className="block px-2 py-1 text-text-tertiary">—</span>;
      const imageId = record ? imageIdOf(record, field) : null;
      return (
        <StagedImageField
          field={field}
          currentSrc={record && imageId ? media.imageUrl(record.id, field.key, imageId) : null}
          change={imageChanges[field.key]}
          onChange={(next) => {
            setImageChanges((current) => {
              const copy = { ...current };
              if (next === undefined) delete copy[field.key];
              else copy[field.key] = next;
              return copy;
            });
            // Otra foto no hereda la descripción de la anterior; deshacer recupera la guardada.
            setDescriptions((current) => ({
              ...current,
              [field.key]: next === undefined ? toDescriptions(fields, record)[field.key] : '',
            }));
            setUndescribed((current) => current.filter((key) => key !== field.key));
          }}
          description={descriptions[field.key] ?? ''}
          onDescriptionChange={(next) => {
            setDescriptions((current) => ({ ...current, [field.key]: next }));
            setUndescribed((current) => current.filter((key) => key !== field.key));
          }}
          descriptionError={undescribed.includes(field.key)}
        />
      );
    }

    if (field.type === 'select') {
      return (
        <InfiniteSelect
          value={value}
          onChange={onChange}
          ariaLabel={field.label}
          placeholder="—"
          options={[
            { value: '', label: '—' },
            ...(field.options ?? []).map((option) => ({ value: option, label: option })),
          ]}
          triggerClassName="flex w-full items-center justify-between rounded-lg border border-border bg-surface px-2 py-1 text-sm text-text-primary outline-none transition-colors focus:bg-surface-secondary"
        />
      );
    }

    if (field.type === 'text') {
      return (
        <AutoGrowTextarea
          value={value}
          onChange={onChange}
          ariaLabel={field.label}
          className={className}
        />
      );
    }

    return (
      <input
        type={field.type === 'number' ? 'number' : 'date'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={field.label}
        className={className}
      />
    );
  };

  const isEditingRow = (id: string) => editingId === id;

  // Guardar y cancelar viven solo al pie del panel: repetirlos en la fila daba dos formas de
  // hacer lo mismo.
  const saveCancelButtons = (
    <div className="flex justify-end gap-2">
      <button
        onClick={cancel}
        disabled={saving !== null}
        className="rounded-xl border border-border px-4 py-2 text-sm font-medium text-text-secondary transition-colors hover:bg-[var(--surface-tint)] disabled:opacity-50"
      >
        {t('cancel')}
      </button>
      <button
        onClick={save}
        disabled={saving !== null}
        className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-sm font-medium text-text-inverse disabled:opacity-50"
      >
        {saving && <Loader2 size={14} className="animate-spin" />}
        {saving === 'images' ? t('imageUploading') : t('save')}
      </button>
    </div>
  );

  /**
   * Panel a todo lo ancho bajo la fila: una columna por renglón, con el valor completo. Al
   * editar, cada renglón lleva su editor en lugar del valor.
   */
  const renderPanel = (editing: boolean, record?: DatasetRecordDto) => (
    <td colSpan={columnCount} className="px-4 pb-4 pt-1">
      <dl className="grid gap-x-6 gap-y-3 rounded-xl border border-border bg-surface p-4 sm:grid-cols-[minmax(8rem,14rem)_1fr]">
        {fields.map((field) => (
          <div key={field.key} className="contents">
            <dt className="flex items-center gap-1 pt-1 text-xs font-medium text-text-secondary">
              {field.label}
              {field.formula && (
                <Sigma
                  size={12}
                  className="text-text-tertiary"
                  aria-label={t('formulaCalculated')}
                />
              )}
            </dt>
            <dd className="min-w-0 text-sm text-text-primary">
              {editing ? (
                renderEditor(field, record)
              ) : field.type === 'image' && record && media ? (
                <SavedImage record={record} field={field} media={media} />
              ) : (
                <span className="block whitespace-pre-wrap break-words pt-1">
                  {displayValue(record?.data?.[field.key])}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {editing && <div className="mt-3">{saveCancelButtons}</div>}
    </td>
  );

  return (
    <div className="space-y-3">
      {error && (
        <div className="rounded-xl border border-[var(--danger-banner-border)] bg-[var(--danger-banner-bg)] px-4 py-3 text-sm text-[var(--danger-text-adaptive)]">
          {error}
        </div>
      )}

      {/* `overflow-x-auto` queda solo como red de seguridad para schemas con muchísimas columnas.
          En el caso normal la tabla cabe, porque las celdas recortan en vez de estirarse. */}
      <div className="overflow-x-auto rounded-2xl border border-border">
        <table className="w-full text-left text-sm">
          <thead className="bg-[var(--surface-tint)]">
            <tr>
              {selectable && (
                <th className="w-px px-4 py-3">
                  <Checkbox
                    checked={selection.allVisibleSelected}
                    indeterminate={selection.someVisibleSelected && !selection.allVisibleSelected}
                    onChange={selection.toggleAllVisible}
                    disabled={records.length === 0}
                    aria-label={t('selectAllRows')}
                    title={t('selectionPageOnlyHint')}
                  />
                </th>
              )}

              {fields.map((field) => (
                <th
                  key={field.key}
                  className="whitespace-nowrap px-4 py-3 font-medium text-text-secondary"
                >
                  <span className="inline-flex items-center gap-1">
                    {filterState && field.type !== 'image' ? (
                      <button
                        type="button"
                        onClick={() => filterState.toggleSort(field.key)}
                        data-tooltip={t('sortBy', { column: field.label })}
                        className="inline-flex items-center gap-1 rounded-md hover:text-text-primary"
                      >
                        {field.label}
                        {filterState.sortBy === field.key && <ArrowUp size={12} />}
                        {filterState.sortBy === `-${field.key}` && <ArrowDown size={12} />}
                      </button>
                    ) : (
                      field.label
                    )}
                    {field.formula && (
                      <Sigma
                        size={12}
                        className="text-text-tertiary"
                        aria-label={t('formulaCalculated')}
                      />
                    )}
                    {filterState && isFilterable(field) && (
                      <ColumnFilter field={field} state={filterState} />
                    )}
                  </span>
                </th>
              ))}
              {!readOnly && <th className="w-px whitespace-nowrap px-4 py-3" />}
              <th className="w-px px-2 py-3" />
            </tr>
          </thead>

          <tbody>
            {records.map((record) => {
              const editing = isEditingRow(record.id);
              const expanded = expandedId === record.id;

              return (
                <Fragment key={record.id}>
                  <tr
                    className={`border-t border-border ${expanded ? 'bg-[var(--surface-tint)]' : ''}`}
                  >
                    {selectable && (
                      <td className="w-px px-4 py-2 align-middle">
                        <Checkbox
                          checked={selection.selectedIds.has(record.id)}
                          onChange={() => selection.toggle(record.id)}
                          // La fila abierta en el editor tiene cambios sin guardar: marcarla para
                          // borrarla en lote es pedir dos cosas contradictorias a la vez.
                          disabled={isEditingRow(record.id)}
                          aria-label={t('selectRow')}
                        />
                      </td>
                    )}

                    {fields.map((field) => {
                      // Mientras se edita, la fila refleja el borrador y los editores están en el
                      // panel de abajo. Las calculadas no están en el borrador: se queda lo guardado.
                      if (field.type === 'image') {
                        return (
                          <td key={field.key} className="px-4 py-1.5 align-middle">
                            {media ? (
                              <ImageThumb record={record} field={field} media={media} />
                            ) : (
                              <span className="text-text-tertiary">—</span>
                            )}
                          </td>
                        );
                      }

                      const value = displayValue(
                        editing && !field.formula ? draft[field.key] : record.data?.[field.key],
                      );

                      return (
                        <td key={field.key} className="px-4 py-2 align-middle text-text-primary">
                          <span className={`block truncate ${CELL_MAX_WIDTH}`} data-tooltip={value}>
                            {value}
                          </span>
                        </td>
                      );
                    })}

                    {!readOnly && (
                      <td className="w-px whitespace-nowrap px-4 py-2 align-middle">
                        {!editing && (
                          <button
                            onClick={() => startEdit(record)}
                            className="rounded-lg px-2 py-1 text-xs font-medium text-text-secondary hover:bg-[var(--surface-tint)]"
                          >
                            {t('edit')}
                          </button>
                        )}
                      </td>
                    )}

                    <td className="w-px px-2 py-2 align-middle">
                      <button
                        onClick={() => setExpandedId(expanded ? null : record.id)}
                        // Mientras hay una fila en edición su panel se queda abierto: cerrarlo o abrir
                        // otro escondería los editores con cambios sin guardar.
                        disabled={editingId !== null}
                        aria-expanded={expanded}
                        aria-label={expanded ? t('collapseRow') : t('expandRow')}
                        className="rounded-lg p-1.5 text-text-tertiary hover:bg-[var(--surface-tint)] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <ChevronDown
                          size={16}
                          className={`transition-transform ${expanded ? 'rotate-180' : ''}`}
                        />
                      </button>
                    </td>
                  </tr>

                  {expanded && (
                    <tr className="bg-[var(--surface-tint)]">{renderPanel(editing, record)}</tr>
                  )}
                </Fragment>
              );
            })}

            {creating && (
              <tr className="border-t border-border bg-[var(--surface-tint)]">
                {renderPanel(true)}
              </tr>
            )}

            {records.length === 0 && !creating && (
              <tr>
                <td
                  colSpan={columnCount}
                  className="px-4 py-10 text-center text-sm text-text-tertiary"
                >
                  {filtered ? t('noRecordsFiltered') : t('noRecords')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {!readOnly && !creating && (
        <button
          onClick={startCreate}
          disabled={!!createDisabledReason}
          data-tooltip={createDisabledReason}
          className="flex items-center gap-2 rounded-xl border border-dashed border-border px-4 py-2 text-sm font-medium text-text-secondary transition-colors hover:border-accent hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-border disabled:hover:text-text-secondary"
        >
          <Plus size={16} />
          {t('addRow')}
        </button>
      )}
    </div>
  );
}
