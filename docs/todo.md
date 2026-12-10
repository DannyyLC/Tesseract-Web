---
title: 'TODO — Deuda técnica detectada'
description: 'Hallazgos pendientes de corregir: los tiers de modelo declarados y nunca aplicados, riesgos de despliegue, campos inertes en la config de WhatsApp, la imposibilidad deliberada de cambiar el país de facturación de una organización, el trato que debe recibir un downgrade de plan cuando lo que sobra son datos del cliente y la fricción al subir imágenes a un catálogo.'
---

## 8. Pipeline de WhatsApp — deuda menor

Levantado al migrar a Cloud Tasks. Nada urgente.

**Severidad: baja.**

- **El bitrate asumido para el límite de audio es una estimación.** El webhook no trae la
  duración, solo el link, así que `maxSeconds` se aplica convirtiéndolo a bytes con un bitrate
  supuesto de 32 kbps (`WHATSAPP_ASSUMED_AUDIO_BITRATE_KBPS`). Se eligió el extremo alto del
  rango de Opus a propósito, para errar del lado permisivo. Ahora que `sizeBytes` sí se puebla
  en `message_attachments`, en unas semanas se puede calcular el bitrate real de los audios que
  llegan y reemplazar la suposición por un número medido.

- **`image.maxBytes` y `messages.imageTooLarge` están inertes.** Existen en la política de
  media pero no se usan, porque con las imágenes apagadas nunca se descargan. Decidir si se
  quedan documentados para cuando se active el OCR o se quitan hasta entonces.

- **La compactación no se dispara nunca con la configuración actual.** El umbral es 80% de
  `maxHistoryTokens`, que en un workflow típico son ~80 000 tokens (~320 000 caracteres
  de historial). Sus cuatro defectos ya están corregidos, pero conviene revisar el umbral
  cuando haya conversaciones reales que medir. Relacionado con el punto 4. Ojo con un efecto de
  la guarda de ventana de contexto: el umbral cuelga del límite **efectivo**, no del configurado,
  así que un workflow puede empezar a compactar antes que ayer sin que nadie haya tocado su
  configuración.

## 9. Editor de workflows y capacidades de los modelos

- **Guardar un config que el validador rechaza no muestra el motivo.** Reportado el 2026-10-18
  en producción, tras el release de capacidades por modelo: el editor de super admin no deja
  guardar el cambio, pero tampoco dice por qué. El gateway sí responde con el mensaje
  (`Invalid workflow configuration: Agent "…": <modelo> does not accept …`, HTTP 400), así que
  lo que falta es mostrarlo en el editor (toast o el mismo panel de errores que usa "Validar").
  Causa: `WorkflowsAdminService.updateConfig` lanza `InvalidWorkflowConfigException` con los
  errores dentro de `metadata.config.errors`, pero el `GlobalExceptionFilter` solo reenvía
  `metadata.errors`; el front recibe solo `WORKFLOW_2003` y `useApiErrorMessage` lo traduce al
  genérico "La configuración del workflow no es válida". Arreglo simple: en el `onError` del
  guardado (`app/[locale]/admin/workflows/[id]/page.tsx`), ante `WORKFLOW_2003`, correr la
  validación y mostrar sus errores en el panel que ya usa "Validar".

- **Una lista vacía en `allowedParams` acepta cualquier valor, también los inventados.**
  `gpt-6-luna` tiene `{"reasoning_effort": []}`, así que "Validar" da por bueno
  `reasoning_effort: "turbo"` y el error aparece hasta ejecutar (ahora visible: FAILED +
  `LLM_CALL_FAILED`). Es el comportamiento diseñado, no un bug: para que el editor lo rechace,
  cada modelo debe declarar su lista explícita desde el panel de modelos (p.ej. `gpt-6-luna`:
  `reasoning_effort: none, low, medium, high`). Pendiente decidir las listas de
  `gpt-5.4-mini`, `gpt-5.6-luna` y `gpt-6-luna` contra la documentación de OpenAI.

## 10. Bitácora de auditoría — plazo de retención sin decidir

**Severidad: media** (cumplimiento, no funcionalidad).

`AuditService.purgeExpired()` corre cada día a las 03:30 pero **no borra nada** mientras
`AUDIT_LOG_RETENTION_DAYS` no esté definida. Es a propósito: borrar evidencia con un plazo mal
elegido no tiene vuelta atrás, y el plazo tiene que salir de un fundamento legal, no de un número
redondo.

Lo investigado hasta ahora (2026-11-20), pendiente de validar con un abogado:

- La LFPDPPP (nueva ley, DOF 20-03-2025, última reforma DOF 14-11-2025) no fija un plazo para
  bitácoras. El art. 18 exige medidas de seguridad administrativas, técnicas y físicas, y el
  art. 10 que lo que ya no se necesite se suprima "previo bloqueo" al concluir su plazo de
  conservación.
- El art. 2, fr. III define el bloqueo como conservar los datos "con el único propósito de
  determinar posibles responsabilidades … hasta el plazo de prescripción legal o contractual de
  éstas". Ese es justamente el propósito de la bitácora.
- La LFPDPPP no tiene artículo propio de prescripción de sanciones; el art. 4 remite
  supletoriamente a la Ley Federal de Procedimiento Administrativo, cuyo art. 79 dice que la
  facultad de la autoridad para imponer sanciones administrativas prescribe en **cinco años**.
- Propuesta: 5 años (`AUDIT_LOG_RETENTION_DAYS=1826`), que cubre todo el periodo en que la
  autoridad podría pedir explicar un acceso.

Pendiente además: **documentarlo** en el aviso de privacidad / la política de conservación (la
bitácora guarda correo, nombre e IP de quien actúa) y en el contrato de encargado con cada cliente.

## 11. Imágenes de catálogo — fricción al subir

**Severidad: baja** (funciona; es experiencia de uso). Visto en la prueba de producción del
2026-12-04.

- **No se puede poner la foto al crear la fila.** La imagen cuelga de una fila que ya existe, así
  que al crear aparece «Guarda la fila para agregarle una imagen» y hay que volver a abrirla.
  Arreglo: dejar elegir el archivo en el formulario de alta, guardarlo en memoria y subirlo justo
  después de que `onCreate` devuelva la fila (con su id). Si la subida falla, la fila ya quedó
  creada: decirlo y dejar el botón de reintentar en el panel.
- **Parece que hay que darle «Guardar» después de subir, y no.** `ImageField` guarda en el momento
  (no forma parte del borrador), pero en modo edición aparece junto a los campos del borrador y
  el usuario termina guardando de más. Además no hace falta entrar a «Editar»: basta expandir la
  fila. Aclararlo en la UI (texto bajo el botón o separar la imagen del formulario).
- **La subida casi no se nota.** Solo cambia el ícono del botón a un spinner; con fotos ligeras
  dura menos de un segundo. Falta un estado «Subiendo…» visible y un aviso de «Imagen guardada»
  al terminar (y otro al quitarla).
- **El chat de prueba del editor de workflows no muestra la foto.** `test-tab.tsx` solo pinta
  texto; la imagen que envía el agente se guarda en el mensaje y se ve en el detalle de la
  conversación, no en la burbuja del chat de prueba.
- **En el chat del panel de usuario la foto aparece hasta recargar.** Visto en producción el
  2026-12-07. Causa: el stream solo trae texto, y cuando termina bien `useExecuteStream`
  (`hooks/automation/use-workflows.ts`) **no** vuelve a pedir la conversación a propósito: hacerlo
  cambia los ids temporales de los mensajes por los reales y framer-motion los vuelve a animar.
  Las imágenes viven solo en `metadata.images` del mensaje guardado, así que aparecen hasta que la
  página se monta de nuevo. Arreglo: que el gateway mande un evento SSE al final con el id real
  del mensaje y sus imágenes (los `caption`), y que la página los pegue al último mensaje local;
  el visor necesita el id real porque la URL es `/conversations/:id/messages/:msgId/images/:i`.
  Alternativa más corta: refrescar el detalle solo cuando ese evento diga que hubo imágenes.
- **Ver en grande y descargar una imagen.** Pedido el 2026-12-07, para después de validar el envío
  por WhatsApp. Un solo componente de visor: clic en la miniatura abre la imagen en grande (cierra
  con X, clic afuera o Esc) con botón «Descargar». Va en el detalle de la conversación (fotos que
  mandó el agente) y en el panel de la fila del catálogo: hoy la única forma de sacar una foto es
  exportar el ZIP completo. La descarga la resuelve el gateway con un parámetro (p.ej.
  `?download=1`) que cambia `Content-Disposition` a `attachment` con un nombre legible
  (`imagenes-test2.jpg`; siempre JPEG por la recodificación); el atributo `download` de `<a>` no
  sirve porque panel y API son orígenes distintos. Mismos permisos que ver la imagen. Si después se
  aceptan archivos, reutilizan el botón de descarga sin visor.

## 12. Editor de prompts del superadmin — la vista salta con cada tecla

Reportado el 2026-12-09 editando un prompt largo (pestaña Agents del editor de workflows, ~34 mil
caracteres y 369 líneas): con cada tecla, y también al hacer clic, la vista se mueve y se pierde el
punto donde se escribe. Prioridad alta: hoy editar un prompt largo ahí es casi imposible.

- **Causa probable (la del teclazo):** la autoexpansión de `PromptEditor`
  (`components/admin/workflows/prompt-editor.tsx`) hace `el.style.height = 'auto'` y luego le pone
  `scrollHeight` en cada cambio de `value`. Por un instante el textarea mide ~2 renglones, la
  página se encoge, el navegador recorta el scroll del contenedor y, al volver a crecer, no regresa
  a donde estaba.
- **Arreglo:** no colapsar la altura en cada tecla. Opciones: CSS `field-sizing: content` (sin JS;
  revisar soporte de navegadores), guardar y restaurar el `scrollTop` del contenedor que hace
  scroll alrededor del cambio de altura, o medir con un clon oculto y solo cambiar la altura cuando
  de verdad cambie.
- **El salto al hacer clic** no tiene causa confirmada: reproducirlo después de quitar el colapso
  (puede ser el mismo efecto o un `scrollIntoView`/foco en `agents-tab.tsx`).
- Criterio de cierre: en un prompt de 300+ líneas, escribir y hacer clic en medio del texto no
  mueve la vista.
