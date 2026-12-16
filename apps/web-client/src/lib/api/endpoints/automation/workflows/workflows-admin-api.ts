import { unwrapData } from '@/lib/api/unwrap-data';
import ApiRequestManager from '@/lib/api/api-request-manager';
import { DEFAULT_PAGE_SIZE } from '@tesseract/types';
import type { AcceptedModelParam, ApiResponse } from '@tesseract/types';

import type { WorkflowConfig } from '@/lib/workflow-config/config-edit';

/** El config es un documento abierto a propósito: el editor lo preserva completo. */
export type { WorkflowConfig };

/** JSON Schema del `config` de un tipo de nodo, tal como lo publica el motor. */
export interface NodeConfigSchema {
  properties?: Record<string, { type?: string; enum?: unknown[]; description?: string }>;
  required?: string[];
  [key: string]: unknown;
}

export interface AdminWorkflowListItem {
  id: string;
  name: string;
  description: string | null;
  category: 'LIGHT' | 'STANDARD' | 'ADVANCED';
  isActive: boolean;
  isPaused: boolean;
  /** Oculto para el cliente, sin costo ni efecto en su organización; solo lo ejecuta super admin. */
  isInternal: boolean;
  version: number;
  totalExecutions: number;
  lastExecutedAt: string | null;
  updatedAt: string;
  deletedAt: string | null;
  organizationId: string;
  organization: { id: string; name: string; slug: string };
  _count: { configVersions: number };
}

export interface AdminTenantTool {
  id: string;
  displayName: string;
  isConnected: boolean;
  status: string;
  allowedFunctions: unknown;
  toolCatalog: {
    id: string;
    toolName: string;
    displayName: string;
    icon: string | null;
    functions: { functionName: string; displayName: string }[];
  };
}

export interface AdminWorkflowDetail extends Omit<AdminWorkflowListItem, '_count'> {
  config: WorkflowConfig;
  /** sha256 del config tal como estaba al cargarlo. Se devuelve al guardar. */
  configHash: string;
  maxHistoryTokens: number;
  timeout: number;
  maxRetries: number;
  /** Horas sin mensajes para el cierre obligatorio. `null` = valor de la organización o plataforma. */
  inactivityHours: number | null;
  tags: { id: string; name: string }[];
  tenantTools: AdminTenantTool[];
  _count: { configVersions: number; executions: number };
}

export interface EditorContext {
  nodeCatalog: {
    schema_version: number;
    node_types: Record<
      string,
      {
        type: string;
        label: string;
        description: string;
        ports: { inputs: string[]; outputs: string[] | string };
        config_schema: NodeConfigSchema;
      }
    >;
    templates?: Record<string, unknown>;
    graph_config_keys?: Record<string, string>;
  } | null;
  models: {
    id: string;
    modelName: string;
    provider: string;
    tier: string;
    /** Si acepta `temperature` (los modelos de razonamiento rechazan valores ≠ default). */
    supportsTemperature: boolean;
    /** Si el modelo tiene caché de prompts en el catálogo (habilita `prompt_cache`). */
    supportsPromptCache: boolean;
    /** `model_params` aceptados: `{ param: [valores] }`, lista vacía = cualquier valor. */
    allowedParams: Record<string, string[]>;
    /**
     * Lo que el editor ofrece: el contrato del proveedor filtrado por el catálogo
     * (`acceptedModelParams`). Es lo mismo que exige el validador del gateway al guardar.
     */
    params: AcceptedModelParam[];
  }[];
}

export interface WorkflowVersion {
  id: string;
  version: number;
  configHash: string;
  sizeBytes: number;
  isBaseline: boolean;
  note: string | null;
  source: 'BASELINE' | 'ADMIN_UI' | 'RESTORE' | 'CLONE';
  createdById: string | null;
  createdByEmail: string | null;
  createdAt: string;
}

export interface ConfigDiffEntry {
  path: string;
  op: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
  truncated?: boolean;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export interface Paginated<T> {
  data: T[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}

/** Segmentos de las tarjetas del listado (ver `resolveWorkflowSegment()` del gateway). */
export type AdminWorkflowSegment = 'failing' | 'negativeMargin' | 'idle';

export interface AdminWorkflowsQuery {
  organizationId?: string;
  segment?: AdminWorkflowSegment;
  search?: string;
  includeDeleted?: boolean;
  page?: number;
  limit?: number;
}

export type WorkflowIntegrationFilter = 'all' | 'linked' | 'unlinked';

/**
 * Sin `organizationId` a propósito: el servidor lo toma del workflow y rechaza (400) el
 * campo si llega. Así esta pestaña no puede listar integraciones de otro cliente.
 */
export interface WorkflowIntegrationsQuery {
  search?: string;
  filter?: WorkflowIntegrationFilter;
  page?: number;
  limit?: number;
}

export interface AdminWorkflowIntegration {
  id: string;
  displayName: string;
  status: string;
  isConnected: boolean;
  connectionError: string | null;
  toolCatalog: {
    toolName: string;
    displayName: string;
    provider: string | null;
    icon: string | null;
  };
  /** Vinculada a ESTE workflow. */
  linked: boolean;
  /** Workflows vivos de la organización que la usan. */
  workflowCount: number;
}

export interface WorkflowIntegrationsPage {
  organization: { id: string; name: string };
  data: AdminWorkflowIntegration[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}

export type AdminChannelConnectionStatus = 'CONNECTED' | 'DISCONNECTED' | 'ERROR';

export interface AdminWorkflowMessengerPage {
  id: string;
  pageId: string;
  pageName: string | null;
  isActive: boolean;
  connectionStatus: AdminChannelConnectionStatus;
  connectionError: string | null;
  lastConnectedAt: string | null;
}

export interface AdminWorkflowTelegramBot {
  id: string;
  botUsername: string | null;
  displayName: string | null;
  isActive: boolean;
  /** Null = el cliente lo dio de alta y falta que el super admin lo apruebe. */
  approvedAt: string | null;
  connectionStatus: AdminChannelConnectionStatus;
  connectionError: string | null;
  lastConnectedAt: string | null;
}

export interface AdminWorkflowApiKey {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

/** Solo lectura: el servidor nunca manda tokens, secretos ni el hash de la key. */
export interface AdminWorkflowChannels {
  messengerPages: AdminWorkflowMessengerPage[];
  telegramBots: AdminWorkflowTelegramBot[];
  apiKeys: AdminWorkflowApiKey[];
  /** Cuántos hay de verdad: cada lista trae como mucho 50. */
  totals: { messengerPages: number; telegramBots: number; apiKeys: number };
}

export interface UnlinkIntegrationResult {
  workflowId: string;
  toolId: string;
  linked: false;
  /** Rutas del config que siguen nombrando la integración ya desvinculada. */
  stillReferencedIn: string[];
}

export interface SaveConfigInput {
  config: WorkflowConfig;
  expectedVersion: number;
  /** Detecta cambios hechos por fuera del editor (SQL directo), que no mueven `version`. */
  expectedHash?: string;
  note?: string;
}

export interface SaveConfigResult {
  workflow: { id: string; name: string; version: number; updatedAt: string } | null;
  changed: boolean;
  version: WorkflowVersion | null;
}

export interface CreateWorkflowAdminInput {
  organizationId: string;
  name: string;
  description?: string;
  category: 'LIGHT' | 'STANDARD' | 'ADVANCED';
  maxHistoryTokens: number;
  config: WorkflowConfig;
  note?: string;
  /** Oculto para el cliente, sin costo ni efecto en su organización; solo lo ejecuta super admin. */
  isInternal?: boolean;
}

export interface CloneWorkflowInput {
  targetOrganizationId: string;
  name: string;
  description?: string;
}

export interface CloneWorkflowResult {
  workflow: AdminWorkflowListItem;
  /** UUIDs de tool instances de la org origen: no son válidos en la destino. */
  toolReferences: { id: string; location: string }[];
}

/**
 * Lo que necesita el panel de "Probar" para mostrar el resultado de una ejecución
 * de prueba sin ir a buscarlo a Cloud Logging. Es un subconjunto de lo que devuelve
 * `GET /admin/workflows/test-executions/:id` (el `Execution` completo) — solo se
 * tipan los campos que la UI realmente usa.
 */
export interface AdminTestExecutionDetail {
  id: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'TIMEOUT';
  startedAt: string;
  finishedAt: string | null;
  /** Segundos. */
  duration: number | null;
  error: string | null;
  errorStack: string | null;
  /** Prisma Decimal serializado — puede llegar como string o number según el caso. */
  cost: string | number;
  tokensUsed: number | null;
}

class WorkflowsAdminApi {
  public apiRequestManager: ApiRequestManager;
  private static BASE_URL = '/admin/workflows';

  constructor() {
    this.apiRequestManager = ApiRequestManager.getInstance();
  }

  public async getEditorContext(): Promise<EditorContext> {
    const result = await this.apiRequestManager.get<ApiResponse<EditorContext>>(
      `${WorkflowsAdminApi.BASE_URL}/editor-context`,
    );
    return unwrapData(result);
  }

  public async findAll(query: AdminWorkflowsQuery = {}): Promise<Paginated<AdminWorkflowListItem>> {
    const params = new URLSearchParams();
    if (query.organizationId) params.append('organizationId', query.organizationId);
    if (query.search) params.append('search', query.search);
    if (query.segment) params.append('segment', query.segment);
    if (query.includeDeleted !== undefined)
      params.append('includeDeleted', String(query.includeDeleted));
    if (query.page) params.append('page', String(query.page));
    if (query.limit) params.append('limit', String(query.limit));

    const qs = params.toString();
    const result = await this.apiRequestManager.get<ApiResponse<Paginated<AdminWorkflowListItem>>>(
      `${WorkflowsAdminApi.BASE_URL}${qs ? `?${qs}` : ''}`,
    );
    return unwrapData(result);
  }

  public async findOne(id: string): Promise<AdminWorkflowDetail> {
    const result = await this.apiRequestManager.get<ApiResponse<AdminWorkflowDetail>>(
      `${WorkflowsAdminApi.BASE_URL}/${id}`,
    );
    return unwrapData(result);
  }

  public async validateConfig(id: string, config: WorkflowConfig): Promise<ValidationResult> {
    const result = await this.apiRequestManager.post<ApiResponse<ValidationResult>>(
      `${WorkflowsAdminApi.BASE_URL}/${id}/config/validate`,
      { config },
    );
    return unwrapData(result);
  }

  public async saveConfig(id: string, input: SaveConfigInput): Promise<SaveConfigResult> {
    const result = await this.apiRequestManager.put<ApiResponse<SaveConfigResult>>(
      `${WorkflowsAdminApi.BASE_URL}/${id}/config`,
      input,
    );
    return unwrapData(result);
  }

  public async updateMeta(id: string, data: Record<string, unknown>): Promise<AdminWorkflowDetail> {
    const result = await this.apiRequestManager.patch<ApiResponse<AdminWorkflowDetail>>(
      `${WorkflowsAdminApi.BASE_URL}/${id}`,
      data,
    );
    return unwrapData(result);
  }

  public async listVersions(
    id: string,
    page = 1,
    limit = DEFAULT_PAGE_SIZE,
  ): Promise<Paginated<WorkflowVersion>> {
    const result = await this.apiRequestManager.get<ApiResponse<Paginated<WorkflowVersion>>>(
      `${WorkflowsAdminApi.BASE_URL}/${id}/versions?page=${page}&limit=${limit}`,
    );
    return unwrapData(result);
  }

  public async getVersion(
    id: string,
    versionId: string,
  ): Promise<WorkflowVersion & { config: WorkflowConfig }> {
    const result = await this.apiRequestManager.get<
      ApiResponse<WorkflowVersion & { config: WorkflowConfig }>
    >(`${WorkflowsAdminApi.BASE_URL}/${id}/versions/${versionId}`);
    return unwrapData(result);
  }

  public async diffVersion(
    id: string,
    versionId: string,
  ): Promise<{ fromVersion: number; toVersion: number; entries: ConfigDiffEntry[] }> {
    const result = await this.apiRequestManager.get<
      ApiResponse<{ fromVersion: number; toVersion: number; entries: ConfigDiffEntry[] }>
    >(`${WorkflowsAdminApi.BASE_URL}/${id}/versions/${versionId}/diff`);
    return unwrapData(result);
  }

  public async restoreVersion(
    id: string,
    versionId: string,
    expectedVersion: number,
    note?: string,
  ): Promise<SaveConfigResult> {
    const result = await this.apiRequestManager.post<ApiResponse<SaveConfigResult>>(
      `${WorkflowsAdminApi.BASE_URL}/${id}/versions/${versionId}/restore`,
      { expectedVersion, note },
    );
    return unwrapData(result);
  }

  public async create(data: CreateWorkflowAdminInput): Promise<AdminWorkflowListItem> {
    const result = await this.apiRequestManager.post<ApiResponse<AdminWorkflowListItem>>(
      WorkflowsAdminApi.BASE_URL,
      data,
    );
    return unwrapData(result);
  }

  public async clone(id: string, data: CloneWorkflowInput): Promise<CloneWorkflowResult> {
    const result = await this.apiRequestManager.post<ApiResponse<CloneWorkflowResult>>(
      `${WorkflowsAdminApi.BASE_URL}/${id}/clone`,
      data,
    );
    return unwrapData(result);
  }

  // Devuelven el `Workflow` base (sin organization/_count/tenantTools/config, a
  // diferencia de findOne()): quien llama solo necesita disparar el refetch, no
  // leer estos campos.
  public async remove(id: string): Promise<{ id: string; deletedAt: string | null }> {
    const result = await this.apiRequestManager.delete<
      ApiResponse<{ id: string; deletedAt: string | null }>
    >(`${WorkflowsAdminApi.BASE_URL}/${id}`);
    return unwrapData(result);
  }

  public async restore(id: string): Promise<{ id: string; deletedAt: string | null }> {
    const result = await this.apiRequestManager.post<
      ApiResponse<{ id: string; deletedAt: string | null }>
    >(`${WorkflowsAdminApi.BASE_URL}/${id}/restore`, {});
    return unwrapData(result);
  }

  public async listIntegrations(
    id: string,
    query: WorkflowIntegrationsQuery = {},
  ): Promise<WorkflowIntegrationsPage> {
    const params = new URLSearchParams();
    if (query.search) params.set('search', query.search);
    if (query.filter && query.filter !== 'all') params.set('filter', query.filter);
    params.set('page', String(query.page ?? 1));
    params.set('limit', String(query.limit ?? DEFAULT_PAGE_SIZE));
    const result = await this.apiRequestManager.get<ApiResponse<WorkflowIntegrationsPage>>(
      `${WorkflowsAdminApi.BASE_URL}/${id}/integrations?${params.toString()}`,
    );
    return unwrapData(result);
  }

  public async listChannels(id: string): Promise<AdminWorkflowChannels> {
    const result = await this.apiRequestManager.get<ApiResponse<AdminWorkflowChannels>>(
      `${WorkflowsAdminApi.BASE_URL}/${id}/channels`,
    );
    return unwrapData(result);
  }

  public async linkIntegration(id: string, toolId: string): Promise<void> {
    await this.apiRequestManager.post<ApiResponse<unknown>>(
      `${WorkflowsAdminApi.BASE_URL}/${id}/integrations/${toolId}`,
      {},
    );
  }

  public async unlinkIntegration(id: string, toolId: string): Promise<UnlinkIntegrationResult> {
    const result = await this.apiRequestManager.delete<ApiResponse<UnlinkIntegrationResult>>(
      `${WorkflowsAdminApi.BASE_URL}/${id}/integrations/${toolId}`,
    );
    return unwrapData(result);
  }

  /** Detalle de una ejecución de prueba — para el panel de la pestaña "Probar". */
  public async getTestExecution(
    executionId: string,
    organizationId: string,
  ): Promise<AdminTestExecutionDetail> {
    const result = await this.apiRequestManager.get<ApiResponse<AdminTestExecutionDetail>>(
      `${WorkflowsAdminApi.BASE_URL}/test-executions/${executionId}?organizationId=${organizationId}`,
    );
    return unwrapData(result);
  }
}

export default WorkflowsAdminApi;
