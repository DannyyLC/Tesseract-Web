import {
  WhatsAppTemplateStatusCounts,
  emptyTemplateStatusCounts,
  templateStatusGroup,
} from '@tesseract/types';

/**
 * Agrupa el resultado de un `groupBy` por número y estado. Todo número pedido sale en el mapa,
 * aunque no tenga plantillas.
 */
export function countTemplateStatuses(
  configIds: string[],
  rows: { whatsAppConfigId: string; status: string | null; _count: { _all: number } }[],
): Map<string, WhatsAppTemplateStatusCounts> {
  const counts = new Map(configIds.map((id) => [id, emptyTemplateStatusCounts()]));
  for (const row of rows) {
    const entry = counts.get(row.whatsAppConfigId);
    if (entry) entry[templateStatusGroup(row.status)] += row._count._all;
  }
  return counts;
}
