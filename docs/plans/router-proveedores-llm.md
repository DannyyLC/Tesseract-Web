---
title: 'Plan — Router propio de proveedores LLM (salir de LiteLLM)'
description: 'Migración del motor de agentes de LiteLLM a clientes nativos por proveedor (OpenAI vía Responses API, Anthropic, Gemini) detrás de un router propio, sin romper los workflows en producción.'
---

Rama: `feat/router-proveedores-llm` (sale de `develop`). Abierto el 2026-10-26.

Este documento es la fuente de verdad del trabajo. Si se retoma en otra sesión, empezar por
**Estado** y **Decisiones abiertas**.

## Estado

- [x] Diagnóstico del duplicado en WhatsApp (ver **Antecedentes**).
- [x] Investigación de clientes (LiteLLM vs LangChain vs SDK propio). Decisión: router propio +
      paquetes oficiales de LangChain por proveedor.
- [x] Rama creada.
- [ ] Fase 0 en adelante: nada implementado todavía.

Mitigación vigente en producción: el workflow de **Autos** (agente `general`) se pasó a
`claude-haiku-5-5` el 2026-10-26 desde el panel de super admin (sin `temperature` y sin
`model_params`). `handoff_summarizer` sigue en `gpt-6-luna`.

## Antecedentes

### El síntoma

Clientes de WhatsApp recibían la misma respuesta dos veces en un solo mensaje, separadas por
`\n`. A veces era una copia exacta y otras variaba en unas palabras ("le ayudo" / "te ayudo").

### La causa (verificada con llamadas reales, prompt de Autos)

- `gpt-6-luna` escribe un **preámbulo** (`phase: "commentary"`) antes de actuar y luego la
  respuesta (`phase: "final_answer"`).
- Por **Chat Completions**, que es lo que usamos vía LiteLLM, a veces llegan **pegados en un
  solo `content`**: una sola choice y `finish_reason=stop`, sin tools. No hay campo que los separe.
  OpenAI directo, sin pasar por Tesseract: 3/12. Con el loop de tools del motor: 11/20 en el
  saludo y 9/20 en "¿Sigue disponible el Versa 2024?".
- Por **Responses API** el preámbulo llega como item aparte con `phase: "commentary"`: 0/30 pegados.
- `claude-haiku-5-5` con el mismo prompt y el mismo loop: 0/40 duplicados.
- No es razonamiento: el agente corría con `reasoning_effort: "none"`.
- No es nuestro motor: `Execute` solo devuelve el último mensaje y los workers de
  WhatsApp/Messenger solo envían ese.

### Por qué no basta con "cambiar el endpoint" en LiteLLM (1.105.1)

- El bridge Chat→Responses de LiteLLM **pierde `phase`** en ambas direcciones
  ([#46483](https://github.com/BerriAI/litellm/issues/46483), abierto). El fix
  ([PR #46895](https://github.com/BerriAI/litellm/pull/46895)) sigue abierto y sin revisión.
- **Sin streaming**, el bridge devuelve una choice por cada mensaje y deja las tool calls en la
  última. `ChatLiteLLM.invoke` toma `choices[0]`, así que si hay preámbulo **se pierde la tool
  call** (`completion_extras/litellm_responses_transformation/transformation.py`,
  `_convert_response_output_to_choices`).
- **Con streaming**, junta los deltas de texto de todos los items en un solo `content`, sin
  distinguir `phase` (se reproduce el duplicado). El fix
  ([PR #41196](https://github.com/BerriAI/litellm/pull/41196)) también sigue abierto.
- De fondo: LiteLLM normaliza todo al formato de Chat Completions, así que cualquier capacidad
  de un proveedor que no quepa ahí (`phase`, bloques de razonamiento, caché de Anthropic,
  thought signatures de Gemini) se pierde o llega tarde. Además decide en silencio el endpoint
  según el nombre del modelo y los parámetros (`main.py`, `chat_rejects_function_tools`).
  Y en octubre se publicó una versión con malware (1.107.0).

### Por qué LangChain por proveedor

- `langchain-openai` 1.7.2 (14-oct-2026) ya maneja `phase`. A la salida, cada bloque de texto
  trae su `phase`. Al reenviar el historial, la vuelve a poner en el item de input
  (`chat_models/base.py`, `_construct_lc_result_from_responses_api` y
  `_construct_responses_api_input`). Es lo que pide la
  [guía de OpenAI](https://developers.openai.com/api/docs/guides/reasoning): si se pierde
  `phase`, el modelo puede tomar el preámbulo como respuesta final.
- Es compatible con lo que ya tenemos fijado: pide `langchain-core>=1.6.10` (tenemos 1.6.12) y
  `openai>=2.45` (tenemos 2.54). `tiktoken` ya está instalado.
- El motor ya depende de LangChain (`AIMessage`, `ToolMessage`, `bind_tools`, `with_fallbacks`,
  `astream_events`), así que hacerlo "a pie" obligaría a reescribir eso. Si un paquete se queda
  atrás, se reemplaza **solo ese adaptador** por el SDK oficial.

## Principios (qué no se puede romper)

1. **Los workflows en producción no cambian.** La superficie de config sigue igual: `model`,
   `temperature`, `max_tokens`, `fallbacks`, `max_retries`, `timeout`, `api_base` y
   `model_params`. El catálogo `llm_models` (`supportsTemperature`, `allowedParams`) y el
   validador del gateway siguen siendo la única barrera de parámetros.
2. **El gateway y el motor se despliegan por separado.** Todo cambio de contrato (proto) debe ser
   retrocompatible en ambos sentidos: motor nuevo con gateway viejo y viceversa.
3. **Rollback sin rebuild.** Un switch por proveedor (variable de entorno del servicio de agentes,
   p. ej. `LLM_CLIENT_OPENAI=native|litellm`) para volver a LiteLLM con solo una revisión nueva
   de Cloud Run. LiteLLM se queda como respaldo hasta la fase final.
4. **El costo no cambia de forma silenciosa.** Las llaves de `usage_by_model` deben seguir
   coincidiendo con `llm_models.modelName`, que es como el gateway busca precios (lote en
   `workflows.service.ts`, `usage_by_model`).
5. **Las fallas siguen igual.** Una falla del modelo (con reintentos y fallbacks agotados) sigue
   saliendo como `LLMCallError` → `LLM_CALL_FAILED` → ejecución FAILED.
6. **El motor nunca lee el formato de un proveedor directamente.** Todo pasa por la capa nueva
   (`content` como lista de bloques, `usage`, nombres de modelo).
7. **Seguridad igual o mejor:** las llaves solo desde Secret Manager; nada del contenido del
   cliente en logs a nivel INFO (se conserva el patrón de `redaction.py`), y las versiones se
   fijan con el periodo de espera habitual.

## Fase 0 — Preparación

- [ ] Elegir versiones de `langchain-anthropic` y `langchain-google-genai` que sean compatibles
      con `langchain-core` 1.6.12 (fijado `<1.6.13` en `pyproject.toml`) y tengan al menos
      3 días publicadas. Revisar el `requires_dist` en PyPI antes de agregarlas, como se hizo
      con `langchain-openai`.
- [ ] Agregar `langchain-openai==1.7.2` (o la que corresponda en ese momento) y las dos
      anteriores con tope en `pyproject.toml`; `poetry lock`; reconstruir la imagen.
- [ ] Gemini: crear el secreto (`GOOGLE_API_KEY` o `GEMINI_API_KEY`, según lo que lea el
      paquete) en Secret Manager y agregarlo a `--set-secrets` del servicio de agentes en
      `infrastructure/gcp/cloudbuild.yaml` (hoy solo pasa `ANTHROPIC_API_KEY` y `OPENAI_API_KEY`).
      Agregarlo también a `core/env_validation.py` y a `.env` local.
- [ ] Gemini no existe en el catálogo `llm_models`: hoy solo hay `gpt-6-luna`, `gpt-6.1-sol`,
      `gpt-5.4-mini`, `gpt-5.6-luna`, `claude-haiku-5-5`, `claude-sonnet-5-5` y
      `claude-opus-5-5` (los `provider: 'google'` del seed son **tools**). Definir modelos,
      precios, `contextWindow`, `supportsTemperature` y `allowedParams`, en el seed y en la
      base de producción (migración o alta por panel).

## Fase 1 — Pruebas de contrato (antes de tocar el motor)

Lo primero es una línea base medida con LiteLLM, para compararla contra lo nuevo.

- [ ] `apps/agents/scripts/contract_models.py`: reemplaza/extiende `scripts/smoke_models.py`.
      Llama a los proveedores reales por el **mismo camino que el motor** (`registry`) y cuesta
      centavos, así que no corre en CI. Por cada combinación de modelo y parámetros mide:
  - **Duplicado** en el texto visible: dos líneas con similitud mayor a 0.8 (`difflib`), o la
    primera mitad repetida en la segunda. Así se midió el 11/20 de arriba.
  - **Tool calling** en el loop completo: pide la tool, recibe el resultado y responde texto.
  - **Respuesta vacía**: la tool call no puede perderse ni el texto quedar en blanco.
  - **Uso de tokens** presente y **`model_name` que coincida con el catálogo**.
  - **Round-trip**: un segundo turno con historial que incluya preámbulos y tool calls.
- [ ] Casos mínimos, que son las configuraciones vivas hoy (de `smoke_models.py`): RGM
      especialistas (`gpt-5.6-luna`, `reasoning_effort: none`, temp 1), RGM router
      (`gpt-5.4-mini`, temp 0), plantillas (`gpt-6-luna`, temp 1, **sin** `reasoning_effort`),
      Autos (`claude-haiku-5-5` sin temp), y los mismos con tools.
- [ ] Prompts reales: usar los system prompts de los workflows en producción (como `autos.json`)
      con tools simuladas, no prompts de juguete. El duplicado solo apareció con el prompt real.
- [ ] Correr la línea base con LiteLLM y guardar los números en este documento.

## Fase 2 — Capa de proveedores (`apps/agents/src/core/llm/`)

- [ ] **Resolución de proveedor.** Recomendado: que el gateway mande el `provider` del catálogo
      (ver **Decisiones abiertas**). Mientras tanto, o si el campo viene vacío, inferirlo por el
      prefijo del nombre (`gpt-`/`o` → openai, `claude-` → anthropic, `gemini-` → google), con
      error explícito si no se reconoce, nunca un default silencioso.
- [ ] **Constructor por proveedor**, detrás del switch `LLM_CLIENT_<PROVEEDOR>`:
  - openai → `ChatOpenAI(use_responses_api=True, ...)`.
  - anthropic → `ChatAnthropic(...)`.
  - google → `ChatGoogleGenerativeAI(...)`.
  - `litellm` → el `_build_chat_model` actual, sin cambios, como respaldo.
- [ ] **Mapeo de parámetros** por proveedor, con pruebas unitarias para cada uno:
  - `temperature`: solo si viene; el validador ya bloquea los modelos que no la aceptan.
  - `max_tokens`: Responses usa `max_output_tokens` (ChatOpenAI lo traduce; verificarlo).
    Anthropic **exige** `max_tokens`: definir el default (¿`recommendedMaxTokens` del catálogo?).
  - `timeout` / `request_timeout`, `max_retries`, `api_base` → `base_url`.
  - `model_params` (hoy `reasoning_effort`): ChatOpenAI lo convierte a
    `reasoning: {effort}` para Responses (`base.py`, payload `reasoning_effort` → `reasoning`).
    Ya no hace falta `allowed_openai_params`, que era específico de LiteLLM.
  - Hoy cualquier llave de `model_params` pasa tal cual (`model_kwargs`). Decidir si cada
    adaptador la sigue pasando así o solo las que conoce; el validador ya filtra por
    `allowedParams`.
- [ ] **`visible_text(msg) -> str`**: el único lugar que decide qué texto ve el cliente.
      Acepta `content` como `str` o como lista de bloques; concatena solo los bloques `text` y
      excluye `phase == "commentary"`, `thinking`/`reasoning` y cualquier bloque que no sea texto.
- [ ] **Normalización de uso**: `UsageAccumulator` (`core/usage.py`) toma el modelo de
      `response_metadata["model_name"]`. OpenAI puede devolver un snapshot fechado
      (p. ej. `gpt-6-luna-2026-…`), que no existe en el catálogo y el costo saldría en 0.
      La llave debe ser **el nombre configurado del modelo que respondió**, también cuando
      respondió un fallback.
- [ ] Anotar en `usage` los tokens cacheados (`input_token_details.cache_read`). El límite
      conocido de `usage.py` (el caching no está modelado) se puede atender después, pero los
      adaptadores ya deben conservar el dato.

## Fase 3 — Adaptar el motor a `content` como lista de bloques

Con clientes nativos, `AIMessage.content` deja de ser siempre `str`. Puntos que hoy asumen
string:

- [ ] `graphs/pipeline/nodes/agent.py`: líneas ~215, ~289, ~308 y ~384 (`content =
      response.content`, `content == final_response.content`). El texto visible, el
      `classification_pattern` y el `output_variable` deben salir de `visible_text()`.
      El `AIMessage` original, con sus bloques y su `phase`, se conserva **dentro del loop**
      para que el round-trip de `phase` funcione. Hacia el historial y la salida solo va el texto.
- [ ] `core/message_utils.py`, `convert_langchain_messages_to_dict`: hoy hace `content.strip()`.
      Usar `visible_text()`. Un `AIMessage` con tool calls y solo preámbulo **no** debe salir como
      mensaje del asistente.
- [ ] `graphs/sequential_agent.py:151,158`, `graphs/router_agent.py:130`,
      `graphs/supervisor_agent.py:230`, `graphs/pipeline/nodes/synthesizer.py` (revisar) y los
      `specialist_outputs` de las ramas paralelas.
- [ ] **Historial entre turnos.** De la base vuelve texto plano (`convert_message_history_to_langchain`).
      Para OpenAI, marcar esas respuestas pasadas como `final_answer` al armar el input. Para eso
      hay que construir el `AIMessage` con un bloque de texto que lleve `phase`; verificar cómo
      lo serializa `_construct_responses_api_input` cuando el mensaje no trae `id`.
- [ ] **Fallbacks entre proveedores** (`registry.chain_fallbacks` → `with_fallbacks`): si el
      principal es OpenAI y el fallback es Claude, el fallback recibe bloques con formato de
      OpenAI (los `function_call` del loop y `phase`). Normalizar el historial al formato estándar
      de `langchain-core` (`content_blocks`) o a texto + tool calls antes de cruzar de proveedor.
      Probar con un fallback forzado (el principal con una llave inválida).

## Fase 4 — OpenAI por Responses API

- [ ] `store`: decidir si se manda `store=False`. Política de datos: con `store=False` no se
      puede usar `previous_response_id` y, si `reasoning_effort` no es `none`, hay que pedir
      `include=["reasoning.encrypted_content"]` y reenviar esos items.
- [ ] Verificar en vivo, con el prompt de Autos y `gpt-6-luna`, que el texto visible no duplique
      y que la tool call no se pierda. El script de prueba ya estaba escrito, pero el sistema
      de permisos lo bloqueó por correr un paquete descargado sin instalar; correrlo una vez
      instalado en la rama.
- [ ] Probar `gpt-5.4-mini` (RGM router, temp 0, sin tools), `gpt-5.6-luna` y `gpt-6.1-sol`.
- [ ] Revisar que `classification_pattern` (router del RGM) siga extrayendo los intents. Debe
      correr sobre el texto visible, no sobre el preámbulo.

## Fase 5 — Anthropic nativo

- [ ] `ChatAnthropic`: `content` en bloques (`text`, `tool_use` y, si se activa,
      `thinking`). El texto antes de un `tool_use` es equivalente a un preámbulo: no debe llegar
      al cliente si la iteración terminó en tool call. Ya pasa hoy, porque solo se envía el último
      mensaje, pero hay que cubrirlo con una prueba.
- [ ] Respetar `supportsTemperature: false` de Haiku/Sonnet/Opus 5.5 (lo valida el gateway; el
      adaptador no debe inyectar un default).
- [ ] Oportunidad: prompt caching (`cache_control`) para system prompts largos, como los 40 mil
      caracteres de Autos. Es aparte de esta migración; anotarlo, no mezclarlo.
- [ ] Repetir la prueba de Autos con Haiku por el adaptador nativo y comparar contra el 0/40 de
      LiteLLM.

## Fase 6 — Gemini

- [ ] Alta en el catálogo (Fase 0) y `ChatGoogleGenerativeAI`.
- [ ] Verificar el round-trip de las **thought signatures** en function calling multi-turno
      (Gemini las exige en el historial). Comprobar que el paquete las conserva dentro del loop.
- [ ] Bloqueos por safety settings → respuesta vacía. Definir si eso es `LLMCallError` o un
      mensaje vacío, porque hoy un turno vacío no manda nada al cliente.
- [ ] Mapeo de `max_tokens` → `max_output_tokens` y de `reasoning_effort` → thinking budget o
      level, si se expone en `allowedParams`.

## Fase 7 — Streaming (prioridad baja, solo el panel interno)

Ningún cliente usa streaming; solo el panel de super admin (`testExecuteStream`). Lo mínimo es
que **no se rompa**:

- [ ] `grpc_servicer.py` `ExecuteStream`: `chunk.content` puede llegar como lista de bloques.
      Hay que extraer el texto y saltar los bloques `commentary`, o el proto revienta al mandar
      una lista en `content`.
- [ ] Bug conocido, independiente del proveedor: se transmiten los tokens de **todas** las
      llamadas al LLM, incluido el texto de una iteración que terminó en tool call, y el gateway
      los concatena (`assistantMessageBuilder` en `workflows.service.ts`). Por eso el panel
      muestra duplicados que WhatsApp no. Arreglo propuesto: retener los tokens por `run_id` y
      emitirlos en `on_chat_model_end` solo si no hubo tool calls. Opcional.

## Fase 8 — Rollout

- [ ] Suite del motor con pytest desde `apps/agents` (`.venv/bin/python -m pytest`; hoy 385 tests). Ajustar `tests/test_registry.py` y
      `tests/test_llm_failures.py`, que parchean `ChatLiteLLM`.
- [ ] Pruebas de contrato (Fase 1) en verde para todas las configuraciones vivas, comparadas
      contra la línea base.
- [ ] Escenarios en el panel con cada workflow de cliente (Autos, RGM y plantillas): asesor,
      cliente fuera de Aguascalientes, citas y que no diga "tienda" (ver las reglas de RGM).
- [ ] Desplegar primero con todos los switches en `litellm` (sin cambio de comportamiento),
      luego `LLM_CLIENT_OPENAI=native`. Vigilar: ejecuciones FAILED/`LLM_CALL_FAILED`, costo por
      ejecución (que no salga en 0), duplicados y respuestas vacías. Después Anthropic y luego
      Gemini.
- [ ] Decidir si Autos vuelve a `gpt-6-luna` o se queda en Haiku.

## Fase 9 — Limpieza

- [ ] Quitar LiteLLM de `pyproject.toml`, el camino `litellm` del router y los switches.
- [ ] Actualizar `scripts/smoke_models.py` (o retirarlo a favor de `contract_models.py`), los
      comentarios de `registry.py` que mencionan LiteLLM, `docs/architecture/agents-design.md`
      y el CLAUDE.md si cambia el flujo para agregar modelos.
- [ ] Mover a `docs/todo.md` lo que quede pendiente y archivar este plan.

## Decisiones abiertas

1. **¿De dónde sale el proveedor?** Recomendado: agregar `string provider = 11;` a
   `AgentConfig` en `packages/contracts/proto/agents/v1/agents.proto`, más un mapa
   modelo → proveedor para los `fallbacks` (que hoy son `repeated string`), poblado por el
   gateway desde `llm_models.provider`. Alternativa: inferirlo en el motor por prefijo, como
   LiteLLM. Con el campo explícito, el catálogo es la única fuente de verdad; la inferencia
   queda solo como compatibilidad mientras el gateway viejo convive con el motor nuevo.
2. **`store=False` en OpenAI** (política de retención de datos de clientes).
3. **Modelos de Gemini** que entran al catálogo, con sus precios.
4. **Default de `max_tokens`** para Anthropic cuando el agente no lo define.
5. **Qué pasa con `model_params` desconocidos** en cada adaptador: pasarlos tal cual o rechazarlos.

## Pendientes relacionados (fuera del alcance, no olvidar)

- **Otros clientes en `gpt-6-luna` probablemente reciben duplicados hoy.** Con el prompt de Autos
  pasó en ~50% de los turnos. Mitigación inmediata, cliente por cliente: pasarlo a Haiku después
  de probar sus escenarios. El arreglo de fondo es esta migración.
- **Posible pérdida de tool calls (sin verificar en vivo; por decisión, no se toca por ahora).**
  Un agente en `gpt-5.4+` con tools y **sin** `reasoning_effort: "none"` cae en el bridge de
  LiteLLM. Sin streaming, `ChatLiteLLM` tomaría el preámbulo como respuesta final y no ejecutaría
  la tool (ver **Antecedentes**). El caso "plantillas" (`gpt-6-luna` sin `reasoning_effort`) es
  candidato. La migración lo elimina; antes de eso conviene revisar qué workflows tienen esa
  combinación.
- `handoff_summarizer` de Autos sigue en `gpt-6-luna`: su texto va al aviso al equipo, no al
  cliente, pero también puede salir duplicado.

## Referencias

- OpenAI, phase y preámbulos: [Reasoning models](https://developers.openai.com/api/docs/guides/reasoning)
- LiteLLM: [#46483](https://github.com/BerriAI/litellm/issues/46483),
  [PR #46895](https://github.com/BerriAI/litellm/pull/46895),
  [PR #41196](https://github.com/BerriAI/litellm/pull/41196),
  [#41109](https://github.com/BerriAI/litellm/issues/41109),
  [PR #45660](https://github.com/BerriAI/litellm/pull/45660) (cerrado sin merge)
- El mismo problema en otros clientes: [agno #10612](https://github.com/agno-agi/agno/issues/10612),
  [symfony/ai #1979](https://github.com/symfony/ai/issues/1979),
  [camunda #9346](https://github.com/camunda/connectors/issues/9346)
- [`langchain-openai` `use_responses_api`](https://reference.langchain.com/python/langchain-openai/chat_models/base/BaseChatOpenAI/use_responses_api)
