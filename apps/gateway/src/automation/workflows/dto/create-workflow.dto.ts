import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsObject,
  IsBoolean,
  IsInt,
  Min,
  Max,
  MaxLength,
  MinLength,
  IsIn,
  IsArray,
  IsUUID,
} from 'class-validator';
import { IsTimezone } from '../../../platform/common/utils/resolve-timezone';

/**
 * DTO para crear un nuevo workflow
 * Valida todos los campos que vienen en el body de la petición
 */
export class CreateWorkflowDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(3, { message: 'El nombre debe tener al menos 3 caracteres' })
  @MaxLength(100, { message: 'El nombre no puede tener más de 100 caracteres' })
  name!: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsString()
  @IsIn(['LIGHT', 'STANDARD', 'ADVANCED'])
  @IsNotEmpty({ message: 'La categoría es requerida' })
  category!: 'LIGHT' | 'STANDARD' | 'ADVANCED';

  // 350000 = techo de ADVANCED en WORKFLOW_CATEGORIES (packages/types), la categoría con más
  // margen. El chequeo fino por categoría lo hace assertMaxTokensWithinCategory; este @Max
  // es solo la cota superior absoluta para que class-validator rechace valores absurdos.
  @IsInt()
  @Min(1000)
  @Max(350000)
  @IsNotEmpty({ message: 'maxHistoryTokens es requerido' })
  maxHistoryTokens!: number;

  @IsObject()
  @IsNotEmpty({ message: 'El config es requerido' })
  config!: WorkflowConfig;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @IsBoolean()
  @IsOptional()
  isPaused?: boolean;

  // Cron expression para ejecución programada
  @IsString()
  @IsOptional()
  schedule?: string;

  // Zona horaria IANA. Omitirla —o mandar null— hereda la de la organización.
  @IsTimezone()
  @IsOptional()
  timezone?: string | null;

  // Timeout en segundos (opcional, 30-3600)
  @IsInt()
  @IsOptional()
  @Min(30)
  @Max(3600)
  timeout?: number;

  // Número máximo de reintentos (opcional, 0-10)
  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(10)
  maxRetries?: number;

  // Tipo de trigger (opcional)
  @IsString()
  @IsOptional()
  @IsIn(['API', 'SCHEDULE', 'WEBHOOK', 'WHATSAPP', 'MANUAL'])
  triggerType?: string;

  // IDs de tags a asociar (opcional)
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  tagIds?: string[];
}

/**
 * Configuración de un workflow. Todo workflow es un pipeline: `graph` lleva sus nodos y
 * aristas (contrato en docs/reference/pipeline-graph-schema.md). Los configs anteriores
 * traen `type: 'agent'` y `graph.type: 'pipeline'`; se aceptan, pero nadie los lee.
 */
export interface WorkflowConfig {
  graph: {
    nodes?: Record<string, unknown>[];
    edges?: Record<string, unknown>[];
    [key: string]: unknown;
  };
  agents: Record<
    string,
    {
      model: string;
      temperature?: number;
      system_prompt?: string;
      tools?: (string | { id: string; functions?: string[] })[];
    }
  >;
  /**
   * Qué tipos de media procesa este workflow y con qué límites. Todo apagado por
   * defecto: transcribir cuesta dinero y debe ser opt-in explícito. Los defaults y la
   * resolución viven en `@/automation/media-processing/media-policy`.
   */
  mediaProcessing?: {
    audio?: { enabled?: boolean; maxSeconds?: number };
    image?: { enabled?: boolean; maxBytes?: number };
    video?: { enabled?: boolean };
    /** Respuestas al usuario, personalizables por cliente. */
    messages?: {
      audioDisabled?: string;
      audioTooLong?: string;
      audioFailed?: string;
      imageDisabled?: string;
      imageTooLarge?: string;
      videoDisabled?: string;
      /** Stickers, documentos, ubicaciones, contactos y cualquier tipo nuevo. */
      unsupportedFormat?: string;
    };
    ocrPrompt?: string;
  };
  /**
   * Si el canal muestra "visto" y "escribiendo" al recibir un mensaje. Ausente = `true`.
   * Resolución en `../presence-indicators`.
   */
  presenceIndicators?: boolean;
  /**
   * Si las opciones `[[opciones: …]]` del agente salen como botones/lista de WhatsApp.
   * Ausente = `false`. Resolución en `../whatsapp-buttons`.
   */
  whatsappButtons?: boolean;
}
