import {
  WhatsAppTemplateImportSummary,
  WhatsAppTemplateParameterFormat,
  WhatsAppTemplateUnsupportedReason,
} from '@tesseract/types';
import { RawTemplateComponent, RemoteTemplate } from './remote-template';

/** Lo que la importación necesita de una plantilla ya guardada. */
export interface LocalTemplate {
  id: string;
  name: string;
  language: string;
  variables: unknown;
  isActive: boolean;
  parameterFormat: string | null;
  status: string | null;
  submittedAt: Date | null;
}

/** Columnas que la importación escribe. */
export interface ImportedTemplateFields {
  externalId: string | null;
  status: string;
  category: string | null;
  parameterFormat: WhatsAppTemplateParameterFormat;
  body: string | null;
  variables: { body: string[] };
  unsupportedReason: WhatsAppTemplateUnsupportedReason | null;
  headerFormat: string | null;
  syncedAt: Date;
  components: RawTemplateComponent[];
  rejectionReason: string | null;
  /** Ausente = no se toca (ya tenía fecha, o la WABA no la da). */
  submittedAt?: Date;
  /** Ausente = el estado no cambió. */
  statusUpdatedAt?: Date;
}

export interface TemplateImportPlan {
  creates: (ImportedTemplateFields & { name: string; language: string; isActive: boolean })[];
  updates: { id: string; data: ImportedTemplateFields }[];
  /** Ids a desactivar: ya no existen en la WABA. Nunca se borran. */
  deactivations: string[];
  summary: WhatsAppTemplateImportSummary;
}

const keyOf = (template: { name: string; language: string }) =>
  `${template.name}\u0000${template.language}`;

const refOf = ({ name, language }: { name: string; language: string }) => ({ name, language });

function bodyVariablesOf(variables: unknown): string[] {
  const body = (variables as { body?: unknown } | null)?.body;
  return Array.isArray(body) ? body.map(String) : [];
}

/**
 * Los nombres de variables que se guardan al importar sobre una plantilla que ya existía.
 *
 * - `NAMED`: siempre los de Meta. El envío los manda como `parameter_name`, así que otro nombre
 *   haría que Meta rechace el mensaje.
 * - `POSITIONAL`: se respetan los que puso el equipo (le dicen al agente qué llena cada `{{n}}`)
 *   mientras sigan siendo posicionales y sean los mismos en número. Si no, se reemplazan.
 */
function variablesForUpdate(
  local: LocalTemplate,
  remote: RemoteTemplate,
): { names: string[]; reset: boolean } {
  const current = bodyVariablesOf(local.variables);

  if (remote.parameterFormat === 'NAMED') {
    const same =
      current.length === remote.bodyVariables.length &&
      current.every((name, index) => name === remote.bodyVariables[index]);
    return { names: remote.bodyVariables, reset: current.length > 0 && !same };
  }

  const keep =
    local.parameterFormat !== 'NAMED' && current.length === remote.bodyVariables.length;
  if (keep) return { names: current, reset: false };
  return { names: remote.bodyVariables, reset: current.length > 0 };
}

/**
 * Decide qué hacer con cada plantilla. Pura: no lee ni escribe la base, para poder probar las
 * reglas solas. La llave es nombre + idioma, igual que en Meta.
 *
 * - Nueva: se crea. Activa solo si está aprobada y el envío sabe armarla.
 * - Existente: se actualiza lo que viene de Meta. `isActive` y `displayName` son del equipo y no
 *   se tocan: el envío ya rechaza una plantilla no aprobada o no soportada.
 * - Guardada aquí pero ausente en la WABA: se desactiva si estaba activa. Nunca se borra.
 */
export function planTemplateImport(
  locals: LocalTemplate[],
  remotes: RemoteTemplate[],
  now: Date,
): TemplateImportPlan {
  const plan: TemplateImportPlan = {
    creates: [],
    updates: [],
    deactivations: [],
    summary: {
      total: remotes.length,
      created: [],
      updated: [],
      deactivated: [],
      variablesReset: [],
      unsupported: [],
    },
  };

  const localsByKey = new Map(locals.map((local) => [keyOf(local), local]));
  const remoteKeys = new Set<string>();

  for (const remote of remotes) {
    const key = keyOf(remote);
    // La WABA no repite nombre + idioma; si la respuesta lo hiciera, gana la primera.
    if (remoteKeys.has(key)) continue;
    remoteKeys.add(key);

    if (remote.unsupportedReason) {
      plan.summary.unsupported.push({ ...refOf(remote), reason: remote.unsupportedReason });
    }

    const local = localsByKey.get(key);
    const fields = (names: string[]): ImportedTemplateFields => ({
      externalId: remote.externalId,
      status: remote.status,
      category: remote.category,
      parameterFormat: remote.parameterFormat,
      body: remote.body,
      variables: { body: names },
      unsupportedReason: remote.unsupportedReason,
      headerFormat: remote.headerFormat,
      syncedAt: now,
      components: remote.components,
      rejectionReason: remote.rejectionReason,
      ...(!local?.submittedAt && remote.submittedAt && { submittedAt: remote.submittedAt }),
      ...(local?.status !== remote.status && { statusUpdatedAt: now }),
    });

    if (!local) {
      plan.creates.push({
        ...fields(remote.bodyVariables),
        name: remote.name,
        language: remote.language,
        isActive: remote.status === 'APPROVED' && !remote.unsupportedReason,
      });
      plan.summary.created.push(refOf(remote));
      continue;
    }

    const { names, reset } = variablesForUpdate(local, remote);
    plan.updates.push({ id: local.id, data: fields(names) });
    plan.summary.updated.push(refOf(remote));
    if (reset) plan.summary.variablesReset.push(refOf(remote));
  }

  for (const local of locals) {
    if (remoteKeys.has(keyOf(local)) || !local.isActive) continue;
    plan.deactivations.push(local.id);
    plan.summary.deactivated.push(refOf(local));
  }

  return plan;
}
