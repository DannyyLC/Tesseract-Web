import { unwrapData } from '@/lib/api/unwrap-data';
import ApiRequestManager from '../../../api-request-manager';
import { ApiResponse, type LlmProvider } from '@tesseract/types';

export type ModelTier = 'BASIC' | 'STANDARD' | 'PREMIUM';

/** Categoría de modelo LLM (relación incluida en las lecturas de modelo). */
export interface LlmCategoryRef {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
}

/**
 * Modelo LLM tal como lo devuelve el gateway. Los precios son Decimal en
 * Prisma y se serializan como string en JSON.
 */
export interface LlmModel {
  id: string;
  provider: string;
  modelName: string;
  tier: ModelTier;
  llmCategoryId: string | null;
  llmCategory: LlmCategoryRef | null;
  inputPricePer1m: string;
  outputPricePer1m: string;
  /** Con false, los dos precios de caché vienen en null. */
  supportsPromptCache: boolean;
  cacheReadPricePer1m: string | null;
  cacheWritePricePer1m: string | null;
  contextWindow: number;
  recommendedMaxTokens: number;
  /** Tope de salida por llamada; default cuando el agente no define `max_tokens`. */
  maxOutputTokens: number;
  /** Si acepta `temperature` (los modelos de razonamiento rechazan valores ≠ default). */
  supportsTemperature: boolean;
  /** `model_params` aceptados: `{ param: [valores] }`, lista vacía = cualquier valor. */
  allowedParams: Record<string, string[]>;
  effectiveFrom: string;
  effectiveTo: string | null;
  isActive: boolean;
  currency: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LlmModelsListResult {
  data: LlmModel[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}

export interface LlmModelsQuery {
  search?: string;
  tier?: ModelTier;
  isActive?: boolean;
  llmCategoryId?: string;
  page?: number;
  limit?: number;
}

export interface CreateLlmModelInput {
  provider: LlmProvider;
  modelName: string;
  tier: ModelTier;
  llmCategoryId?: string;
  inputPricePer1m: number;
  outputPricePer1m: number;
  supportsPromptCache?: boolean;
  cacheReadPricePer1m?: number | null;
  cacheWritePricePer1m?: number | null;
  contextWindow: number;
  recommendedMaxTokens: number;
  maxOutputTokens: number;
  supportsTemperature?: boolean;
  allowedParams?: Record<string, string[]>;
  currency?: string;
  notes?: string;
}

// Actualización de metadatos (no versiona el precio). La caché es parte del precio: va
// por `supersedePricing`.
export type UpdateLlmModelInput = Partial<
  Omit<
    CreateLlmModelInput,
    | 'inputPricePer1m'
    | 'outputPricePer1m'
    | 'supportsPromptCache'
    | 'cacheReadPricePer1m'
    | 'cacheWritePricePer1m'
  >
> & {
  isActive?: boolean;
};

export interface SupersedePricingInput {
  inputPricePer1m: number;
  outputPricePer1m: number;
  /** Se manda completa en cada cambio de precio: no se hereda de la versión anterior. */
  supportsPromptCache: boolean;
  cacheReadPricePer1m: number | null;
  cacheWritePricePer1m: number | null;
  notes?: string;
}

class LlmModelsApi {
  public apiRequestManager: ApiRequestManager;
  private static BASE_URL = '/admin/llm-models';

  constructor() {
    this.apiRequestManager = ApiRequestManager.getInstance();
  }

  public async findAll(query: LlmModelsQuery = {}): Promise<LlmModelsListResult> {
    const params = new URLSearchParams();
    if (query.search) params.append('search', query.search);
    if (query.tier) params.append('tier', query.tier);
    if (query.isActive !== undefined) params.append('isActive', String(query.isActive));
    if (query.llmCategoryId) params.append('llmCategoryId', query.llmCategoryId);
    if (query.page) params.append('page', String(query.page));
    if (query.limit) params.append('limit', String(query.limit));

    const qs = params.toString();
    const url = `${LlmModelsApi.BASE_URL}${qs ? `?${qs}` : ''}`;
    const result = await this.apiRequestManager.get<ApiResponse<LlmModelsListResult>>(url);
    return unwrapData(result);
  }

  public async findOne(id: string): Promise<LlmModel> {
    const result = await this.apiRequestManager.get<ApiResponse<LlmModel>>(
      `${LlmModelsApi.BASE_URL}/${id}`,
    );
    return unwrapData(result);
  }

  public async create(data: CreateLlmModelInput): Promise<LlmModel> {
    const result = await this.apiRequestManager.post<ApiResponse<LlmModel>>(
      LlmModelsApi.BASE_URL,
      data,
    );
    return unwrapData(result);
  }

  public async update(id: string, data: UpdateLlmModelInput): Promise<LlmModel> {
    const result = await this.apiRequestManager.patch<ApiResponse<LlmModel>>(
      `${LlmModelsApi.BASE_URL}/${id}`,
      data,
    );
    return unwrapData(result);
  }

  public async supersedePricing(id: string, data: SupersedePricingInput): Promise<LlmModel> {
    const result = await this.apiRequestManager.patch<ApiResponse<LlmModel>>(
      `${LlmModelsApi.BASE_URL}/${id}/pricing`,
      data,
    );
    return unwrapData(result);
  }

  public async remove(id: string): Promise<LlmModel> {
    const result = await this.apiRequestManager.delete<ApiResponse<LlmModel>>(
      `${LlmModelsApi.BASE_URL}/${id}`,
    );
    return unwrapData(result);
  }
}

export default LlmModelsApi;
