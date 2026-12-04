import { Prisma } from '@tesseract/database';
import type { MessageImage } from '@tesseract/types';
import { InteractiveMessage } from '@/messaging/interactive-options/interactive-options';

/**
 * Forma de `Execution.result`: la respuesta del agente tal como se guardó (JSON en la base).
 * Solo se declaran los campos que se leen; el resto viaja sin tocar.
 */
export interface StoredExecutionResult {
  conversationId?: string;
  messages?: { role?: string; content?: string | null }[];
  metadata?: { execution_time_ms?: number; [key: string]: unknown };
  /** Botones/lista a enviar en lugar del texto. Solo WhatsApp con la bandera del workflow. */
  interactive?: InteractiveMessage;
  /** Imágenes de catálogo ya validadas, para enviar después del texto en cualquier canal. */
  images?: MessageImage[];
  [key: string]: unknown;
}

export function readExecutionResult(result: Prisma.JsonValue | null): StoredExecutionResult {
  return (result ?? {}) as StoredExecutionResult;
}
