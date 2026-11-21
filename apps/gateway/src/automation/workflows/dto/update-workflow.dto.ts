import { PartialType, PickType } from '@nestjs/mapped-types';
import { CreateWorkflowDto } from './create-workflow.dto';

/**
 * Lo que un cliente (OWNER/ADMIN) puede cambiar de su propio workflow: solo lo que edita
 * el modal del panel.
 *
 * Antes era `PartialType(CreateWorkflowDto)` entero, y por API un cliente podía reescribir
 * el `config` (prompts, tools, modelos y las banderas que solo pone el super admin, como
 * los botones de WhatsApp), la categoría y el tope de historial —que definen lo que se le
 * cobra—, timeouts, reintentos, triggers y tags por id sin validar su organización. Todo
 * eso se configura desde el panel de super admin (`workflows.admin.controller.ts`).
 *
 * Con el `ValidationPipe` global en `forbidNonWhitelisted`, mandar cualquier otro campo
 * responde 400 en vez de ignorarse en silencio.
 */
/**
 * Ojo con los tres estados de `timezone`, que son lo que hace funcionar la herencia:
 *
 * - `undefined` → Prisma no toca la columna, así que editar solo el nombre no borra
 *   la zona configurada.
 * - `null` → limpia el override y el workflow vuelve a heredar la de la organización.
 * - string → override explícito.
 *
 * `@IsOptional()` salta la validación con `null` y `undefined`, de modo que el `null`
 * pasa limpio. Una cadena vacía **no**: llegaría a `@IsTimezone()` y daría un 400. Por
 * eso el selector del front manda `null` y nunca `''`.
 */
export class UpdateWorkflowDto extends PartialType(
  PickType(CreateWorkflowDto, ['name', 'description', 'isActive', 'timezone'] as const),
) {}
