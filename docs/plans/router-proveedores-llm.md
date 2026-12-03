---
title: 'Plan — Conectores propios por proveedor LLM (eliminar LiteLLM)'
description: 'Eliminar LiteLLM al 100% y reemplazarlo por un conector propio por proveedor (OpenAI, Anthropic, Google) sobre su SDK oficial, detrás de un router, con contrato de parámetros tipado, caché y costo exacto, sin romper los workflows en producción.'
---

Rama: `feat/router-proveedores-llm` (sale de `develop`, local). Abierto el 2026-10-26; reescrito el
2026-11-27 con la visión definitiva.

Este documento es la fuente de verdad del trabajo. Si se retoma en otra sesión, empezar por
**Estado** y **Decisiones abiertas**.

## Objetivo

No depender de un tercero para hablar con los proveedores. Cada proveedor trabaja distinto, así que
cada uno tiene **su propio conector**, escrito por nosotros sobre el SDK oficial, para sacarle el
máximo provecho: caché, `phase`, razonamiento, y lo que traigan los modelos nuevos. Cuando un modelo
agregue una capacidad, se amplía el contrato de su proveedor con un campo opcional; nada de lo
anterior se rompe y no hay que esperar a que una librería lo implemente.

- **LiteLLM sale al 100%**: dependencia, código y comentarios. Sin camino de respaldo ni switches.
- **Router**: resuelve modelo → proveedor → conector.
- **Conector por proveedor**: arma la petición, maneja la caché, devuelve mensajes en el formato
  interno del motor y el desglose exacto de tokens.
- **Contrato tipado por proveedor**: qué parámetros acepta cada proveedor, validados al guardar el
  workflow y consultables desde el panel.
- **Costo exacto por ejecución**, incluyendo caché.
- **Catálogo abierto**: cualquier modelo nuevo (ej. Gemini 4, Claude 5/5.5, GPT-6) se da de alta con
  sus precios y capacidades, sin tocar código. Solo una capacidad nueva requiere código, y únicamente
  en el conector de su proveedor. Dar de alta modelos concretos queda fuera de este trabajo.

## Estado

- [x] Diagnóstico del duplicado en WhatsApp (ver **Antecedentes**).
- [x] Rama creada y al día con `develop` (rebase del 2026-11-27).
- [x] Visión definida: conectores propios sobre SDK oficiales, sin LiteLLM ni switches.
- [x] Fase 0 (catálogo) implementada en la rama; migración aplicada en local, **pendiente en producción**.
- [x] Fase 1 (contrato gRPC) implementada en la rama.
- [x] Fase 2 (validación y descubrimiento) implementada en la rama.
- [ ] Fase 3: script listo; falta la línea base (ver Fase 3).
- [x] Fase 4 (núcleo del motor) implementada en la rama.
- [x] Fase 5 (conector OpenAI) implementada en la rama.
- [x] Fase 6 (conector Anthropic) implementada en la rama; falta probarla en vivo.
- [x] Fase 7 (conector Gemini) implementada en la rama; sin modelos en el catálogo para probarla en vivo.
- [x] Fase 8 (costo con caché en el gateway) implementada en la rama.
- [x] Fase 9 (bloqueos de contenido) implementada en la rama.
- [x] Fase 10 (streaming del panel) implementada en la rama.
- [ ] Fase 11: LiteLLM ya está fuera; falta verificación en vivo, lint y despliegue (ver Fase 11).

Mitigación vigente en producción: el workflow de **Autos** (agente `general`) está en
`claude-haiku-5-5` desde el 2026-10-26.

## Antecedentes

Clientes de WhatsApp recibían la misma respuesta dos veces en un solo mensaje. `gpt-6-luna` escribe
un preámbulo (`phase: "commentary"`) antes de la respuesta (`phase: "final_answer"`). Por **Chat
Completions**, que es el camino de LiteLLM, a veces llegan pegados en un solo `content`: 11/20 con el
prompt real de Autos y el loop de tools. Por la **Responses API** llegan separados (0/30).
`claude-haiku-5-5` con el mismo prompt: 0/40.

LiteLLM normaliza todo al formato de Chat Completions. Su bridge hacia Responses pierde `phase`
([#46483](https://github.com/BerriAI/litellm/issues/46483); fixes
[PR #46895](https://github.com/BerriAI/litellm/pull/46895) y
[PR #41196](https://github.com/BerriAI/litellm/pull/41196) abiertos sin revisión), sin streaming puede
perder la tool call, y lo que no cabe en Chat Completions (caché de Anthropic, bloques de
razonamiento, thought signatures de Gemini) se pierde o llega tarde. En octubre además se publicó una
versión con malware (1.107.0). Es la razón de fondo para tener conectores propios.

## Principios (qué no se puede romper)

1. **Los workflows en producción siguen funcionando** con su config actual. Lo nuevo entra como
   campos opcionales; lo que hoy no se manda sigue sin mandarse.
2. **Gateway y motor se despliegan por separado.** Todo cambio al proto es retrocompatible en ambos
   sentidos. Orden de despliegue: base → motor → gateway (el de `cloudbuild.yaml`).
3. **Sin switches.** Lo nuevo reemplaza a LiteLLM de verdad. El rollback es la revisión anterior de
   Cloud Run del servicio de agentes.
4. **El costo nunca sale en 0 en silencio.** Las llaves de `usage_by_model` son el nombre del modelo
   **configurado** que respondió (también si respondió un fallback), nunca el snapshot fechado que
   devuelva el proveedor.
5. **Las fallas siguen igual**: reintentos y fallbacks agotados → `LLMCallError` → `LLM_CALL_FAILED`
   → ejecución FAILED. Cada conector traduce sus propias excepciones a `LLMCallError`.
6. **El motor nunca lee el formato de un proveedor.** Todo pasa por el router y el formato interno.
7. **Seguridad igual o mejor**: llaves solo desde Secret Manager; nada del contenido del cliente en
   logs a nivel INFO (patrón de `redaction.py`); versiones fijadas con el periodo de espera habitual.

## Arquitectura

```
gateway ──AgentConfig(provider, model, params tipados)──▶ motor
                                                          │
                                                   core/llm/router.py
                                          ┌───────────────┼───────────────┐
                                   openai/connector  anthropic/connector  google/connector
                                   (SDK openai,      (SDK anthropic)      (SDK google-genai)
                                    Responses API)
```

- **Formato interno**: el motor sigue usando los mensajes de `langchain-core` (`AIMessage`,
  `ToolMessage`, `content` como lista de bloques). LangChain queda solo como formato y como base de
  LangGraph; **no** se usan `langchain-openai`, `langchain-anthropic` ni `langchain-google-genai`.
  Cada conector implementa `BaseChatModel` (`_agenerate`, `_astream`, `bind_tools`) sobre el SDK
  oficial, para que los grafos, `with_fallbacks` y `astream_events` no cambien.
- **Router** (`core/llm/router.py`): recibe el `provider` del catálogo y devuelve el conector. Error
  explícito si el proveedor no existe; nunca adivina por el nombre del modelo salvo en la
  compatibilidad con un gateway viejo (ver Fase 1).
- **Conector**: tres responsabilidades y ninguna más:
  1. Traducir `AgentConfig` + parámetros tipados a la petición nativa.
  2. Traducir la respuesta nativa al formato interno, conservando lo que el round-trip necesita
     (`phase`, bloques de razonamiento, thought signatures) dentro del loop.
  3. Normalizar el uso a un desglose común (abajo).
- **`visible_text(msg)`**: el único lugar que decide qué texto ve el cliente. Concatena solo bloques
  de texto final y excluye `commentary`, razonamiento y bloques que no sean texto.

### Desglose de uso y costo

Cada proveedor cuenta distinto, y ese conocimiento vive en el conector:

| | Entrada | Caché leída | Caché escrita | Salida |
|---|---|---|---|---|
| OpenAI | `input_tokens` **incluye** la caché | `cached_tokens` | `cache_write_tokens` (gpt-5.6+; antes 0) | `output_tokens` (incluye razonamiento) |
| Anthropic | `input_tokens` **excluye** la caché | `cache_read_input_tokens` | `cache_creation_input_tokens` | `output_tokens` (incluye thinking) |
| Gemini | `prompt_token_count` **incluye** `cached_content_token_count` | `cached_content_token_count` | (caché explícita; fuera de alcance) | `candidates_token_count` + `thoughts_token_count` |

El conector devuelve siempre cuatro números disjuntos: `input_tokens` (sin caché),
`cache_read_tokens`, `cache_write_tokens` y `output_tokens`. Los verificamos contra la
documentación vigente de cada proveedor al implementar cada conector.

**Dónde se calcula el costo:** el gateway multiplica, como hoy (`LlmModelsService.calculateCost`),
porque ahí viven los precios versionados (`effectiveFrom`/`effectiveTo`). La parte específica del
proveedor (qué es cada token) ya quedó resuelta en el conector, así que la fórmula del gateway es la
misma para todos:

```
input × inputPrice + cacheRead × cacheReadPrice + cacheWrite × cacheWritePrice + output × outputPrice
```

## Fase 0 — Catálogo de modelos (base de datos)

Hoy `llm_models` tiene `inputPricePer1m`, `outputPricePer1m`, `contextWindow`,
`recommendedMaxTokens`, `supportsTemperature` y `allowedParams`. Faltan:

- [x] `supportsPromptCache Boolean @default(false)`: el modelo tiene precio de caché.
- [x] `cacheReadPricePer1m Decimal? @db.Decimal(19, 6)`.
- [x] `cacheWritePricePer1m Decimal? @db.Decimal(19, 6)`: TTL de 5 minutos en Anthropic. NULL = el
      modelo no la cobra. Si algún día se usa el TTL de 1 hora, se agrega su precio aparte.
      **Corrección (Fase 5, 2026-12-01):** OpenAI sí cobra la escritura desde gpt-5.6 (1.25× la
      entrada, reportada en `cache_write_tokens`); antes la regla la rechazaba para OpenAI. Ahora
      es obligatoria en Anthropic y opcional en OpenAI y Google (`PROVIDER_CACHE_WRITE_PRICE`).
- [x] `maxOutputTokens Int` (obligatorio): tope de salida del modelo (ver **Tokens**). Todos los
      modelos lo tienen; si en algún caso no se conoce, se usa `contextWindow`. Siempre está en el
      catálogo y el conector decide si lo usa. La migración rellena los modelos existentes con su
      valor real (o `contextWindow` como último recurso) antes de volver la columna `NOT NULL`.
- [x] Validación del DTO de alta y de `supersede-pricing`: si `supportsPromptCache` es true, exigir
      `cacheReadPricePer1m` (y `cacheWritePricePer1m` donde el proveedor siempre la cobra); si es
      false, rechazar esos precios.
- [x] `provider` validado contra los proveedores con conector (`openai`, `anthropic`, `google`).
- [x] Panel de super admin: los campos nuevos en el alta y la edición de modelos.
- [x] Migración `20261130215637_llm_models_prompt_cache_and_max_output` (local). En producción:
      aplicarla y registrarla según CLAUDE.md, y desplegar el gateway justo después (el anterior no
      manda `maxOutputTokens` y ya no podría crear modelos ni versionar precios).

Notas de la implementación:
- Reglas en `llmModelCatalogProblems` (`packages/types`), compartidas por gateway y panel; el
  gateway las evalúa sobre la fila ya combinada en alta, edición y cambio de precio.
- La caché es parte del precio: se edita en el alta y en "Cambiar precio" (versiona) y se manda
  completa en cada cambio, no se hereda. El tope de salida se edita en el alta y en la edición.
- En la base, dos CHECK: `llm_models_prompt_cache_prices` y `llm_models_max_output_tokens`. La
  regla de la escritura según el proveedor solo la valida el gateway.
- Backfill: los siete modelos vigentes con 128 000 (documentación de OpenAI y Anthropic,
  2026-11-27); el resto con `contextWindow`. Ningún modelo queda con caché: se activa por panel
  con sus precios.

## Fase 1 — Contrato (proto)

- [x] `AgentConfig.provider = 11`, poblado por el gateway desde el catálogo
      (`LlmModelsService.getProviders` + `withProviders` en `workflows/agent-providers.ts`).
      Un modelo fuera del catálogo viaja con proveedor vacío y un WARNING; si falla la consulta,
      la ejecución sigue (mismo criterio que `resolveEffectiveMaxTokens`).
- [x] `repeated FallbackModel fallback_models = 12` (`model`, `provider`), en el mismo orden que
      `fallbacks`, que sigue viajando para el motor viejo.
- [x] `oneof provider_params { OpenAIParams openai = 13; AnthropicParams anthropic = 14; GoogleParams google = 15; }`.
      Campos `optional` y valores string (los valores válidos los decide `allowedParams`).
      Primer contenido: `OpenAIParams.reasoning_effort` y `verbosity`,
      `AnthropicParams.prompt_cache`, `GoogleParams.thinking_level`. El motor copia solo los
      campos presentes y descarta con WARNING (sin valores) los de un proveedor distinto al
      del modelo. **El gateway todavía no los llena**: traducir `model_params` a estos campos
      va con su validación, en la Fase 2.
- [x] `ModelUsage.cache_read_tokens = 4` y `cache_write_tokens = 5`. Contadores disjuntos:
      `input_tokens` es la entrada sin caché. Hoy el motor no los llena (salen en 0) hasta los
      conectores; el gateway los recibe pero no los usa hasta la Fase 8.
- [x] `model_params_json` sigue viajando; se retira en la Fase 11.
- [x] Prueba cruzada: request serializado con el `proto-loader` del gateway y leído por el motor,
      y respuesta del motor leída por el gateway (`tests/test_grpc_contract.py` cubre el lado
      del motor, incluido el gateway viejo sin campos nuevos).

Cambios respecto a lo planeado:
- `prompt_cache_key` de OpenAI no entra al contrato: el conector lo deriva (por workflow y
  agente); no es algo que una persona deba configurar.
- La inferencia del proveedor por prefijo (gateway viejo, proveedor vacío) se mueve a la Fase 4:
  vive en el router, que es quien la usa. Hoy LiteLLM no lee `provider`.
- Los fallbacks usan los parámetros por defecto de su proveedor; si hace falta configurarlos, se
  agregan a `FallbackModel`.

## Fase 2 — Validación y descubrimiento en el gateway

- [x] Contrato de parámetros por proveedor como fuente única: `PROVIDER_PARAMS`
      (`packages/types/src/automation/llm-models/provider-params.ts`), espejo de los mensajes del
      proto. `provider-contract.spec.ts` (gateway) falla si contrato y proto se desalinean.
- [x] Qué acepta cada modelo = contrato de su proveedor ∩ catálogo (`acceptedModelParams`):
      los `string` los habilita `allowedParams` (con su lista de valores) y `prompt_cache` lo
      habilita `supportsPromptCache`.
- [x] Al guardar un workflow, `workflow-config.validator.ts` rechaza un parámetro que el modelo no
      acepta, de otro tipo o con un valor fuera de su lista (`modelParamProblems`). Se sigue
      validando cada fallback con los mismos parámetros, porque LiteLLM se los manda; se relaja en
      la Fase 11, cuando los fallbacks usen los defaults de su proveedor.
- [x] Al guardar un modelo, su `allowedParams` solo puede nombrar parámetros `string` del contrato
      de su proveedor (`llmModelCatalogProblems`): una capacidad nueva se agrega primero en código.
- [x] Descubrimiento: el contexto del editor (`getEditorContext`) devuelve por modelo `params`
      (nombre, tipo, valores) y `supportsPromptCache`; no hizo falta un endpoint aparte. El editor
      de agentes los usa: selector o texto para `string`, casilla para `boolean`.
- [x] `agents.service.ts`: `model_params` viaja además tipado en el oneof, bajo el proveedor del
      modelo (`toProviderParams`), solo con lo que el contrato declara. `model_params_json` sigue.
- [x] Sin migración de datos: el config del workflow sigue usando `model_params` y el gateway lo
      traduce al mandar. Falta confirmar en producción que nada guardado quede fuera del contrato
      (consulta abajo); lo que quede fuera se rechaza la próxima vez que se guarde ese workflow.
- [ ] (Fase 4) El conector ignora con WARNING un parámetro que no conoce si aun así le llega.

Consulta para producción (Cloud SQL Studio), qué `model_params` y `allowedParams` existen:

```sql
SELECT 'workflow' AS origen, w.name, a.key AS agente, a.value->>'model' AS modelo,
       a.value->'model_params' AS params
FROM workflows w
CROSS JOIN LATERAL jsonb_each(w.config->'agents') a
WHERE w."deletedAt" IS NULL AND jsonb_typeof(w.config->'agents') = 'object'
  AND a.value ? 'model_params'
UNION ALL
SELECT 'catalogo', provider, NULL, "modelName", "allowedParams"
FROM llm_models
WHERE "isActive" AND "allowedParams" <> '{}'::jsonb;
```

## Fase 3 — Pruebas de contrato y línea base

- [x] `apps/agents/scripts/contract_models.py` (reemplazó a `scripts/smoke_models.py`, borrado).
      Conversaciones de dos turnos con el loop de tools por `registry.build_runnable`, el mismo
      camino del motor: cuando la Fase 4 cambie lo que hay detrás, el script mide los conectores
      sin tocarlo. Mide duplicado, tool perdida, respuesta vacía, llamadas sin uso, modelo
      reportado distinto al configurado y errores. Cuesta centavos; no corre en CI.
- [x] `--config <json>` toma los agentes de un workflow real (modelo, parámetros y system prompt);
      las tools se simulan. Sin `--config`, una matriz con un prompt corto.
- [x] Prueba con la matriz corta (2026-12-01): OpenAI sin observaciones. Con prompt corto no hay
      duplicados; aparecían solo con el prompt real.
- [ ] Línea base con LiteLLM y prompts reales. Falta:
  - una `ANTHROPIC_API_KEY` válida en el `.env` local (la actual da `invalid x-api-key`);
  - el `config` de los workflows vivos (Autos, RGM, plantillas) exportado a JSON.
- [ ] Guardar aquí los números de la línea base.

Notas:
- `gpt-6.1-sol` no acepta `reasoning_effort: none` (el catálogo ya lo refleja); la matriz usa `low`.
- El caso "haiku con temperatura 0.3" hoy lo rechaza LiteLLM antes de llamar a Anthropic; con
  los conectores lo rechazará el proveedor.

## Fase 4 — Núcleo del motor (`apps/agents/src/core/llm/`)

- [x] `providers.py` — `resolve_provider`: el `provider` del gateway; si viene vacío (gateway
      viejo), se deduce por prefijo (`gpt-`/`chatgpt-`/`o\d` → openai, `claude-` → anthropic,
      `gemini-` → google). Error explícito si no se reconoce o si el proveedor no tiene conector.
- [x] `spec.py` — `ModelSpec` y `specs_for_agent`: modelo principal y fallbacks ya resueltos.
      Parámetros: `provider_params` o, con gateway viejo, `model_params`. Un fallback del mismo
      proveedor hereda los parámetros; uno de otro proveedor usa los defaults del suyo.
- [x] `router.py` — `build_chat_model(spec)` elige el conector. **Por ahora los tres proveedores
      van al conector provisional `connectors/litellm.py`**, que es el `_build_chat_model` de
      antes sin cambios. Cada fase 5 a 7 reemplaza una entrada; la Fase 11 lo borra.
- [x] `tools/registry.py` (`get_llm`, `get_fallback_llms`) usa el router.
- [x] `text.py` — `visible_text`: único lugar que decide qué texto ve el cliente (excluye
      `phase: commentary`, razonamiento y bloques que no son texto). Lo usan el nodo agente
      (respuesta, `classification_pattern`, `output_variable`, specialist outputs), los grafos
      legacy (sequential, router, supervisor), `message_utils` y `contract_models.py`.
- [x] `message_utils.convert_langchain_messages_to_dict`: un `AIMessage` con tool calls ya no
      sale como mensaje al cliente. Los canales siempre enviaron solo el **último** mensaje del
      asistente, así que el único efecto posible era un turno donde el modelo escribe su cierre
      junto a la tool call y después no agrega nada: antes salía ese texto. El nodo agente lo
      conserva como respaldo (`preamble_text`): respuesta final vacía, sin bloqueo y sin ser nodo
      interno. El streaming del panel no lleva este respaldo.
- [x] `UsageAccumulator`: cuatro contadores disjuntos (entrada sin caché, caché leída, caché
      escrita, salida) a partir de `input_token_details`. Con LiteLLM la caché queda en 0.
- [x] Tope de salida del catálogo al motor: `AgentConfig.max_output_tokens = 16` y
      `FallbackModel.max_output_tokens = 3`; el gateway los llena (`getConnectorInfo` +
      `withModelCatalog`). El conector provisional no lo usa (no cambia producción).
- [x] Contrato de los conectores documentado en `core/llm/connectors/__init__.py`: entrada de
      mensajes ajenos (solo texto visible + tool calls, así un fallback entre proveedores no recibe
      formatos que no entiende), salida, uso, `model_name` = nombre del catálogo, parámetros,
      reintentos y errores.
- [x] Pruebas: `tests/test_llm_core.py` (incluye el nodo agente con respuesta en bloques).
      Corrida real con `contract_models.py` por el router: OpenAI sin observaciones.

Pasan a las fases de cada conector (5 a 7), porque dependen del formato de cada API: marcar el
historial como `final_answer`, conservar los bloques propios dentro del loop, el mapeo de los
parámetros comunes con sus pruebas y la prueba de un fallback entre proveedores forzado.

## Fase 5 — Conector OpenAI (Responses API)

- [x] `core/llm/connectors/openai_responses.py`: `ChatOpenAIResponses` (modelo de LangChain) sobre
      el SDK oficial `openai` 2.54, `client.responses.create`. El router ya manda ahí a OpenAI.
- [x] `store=False` + `include=["reasoning.encrypted_content"]`: OpenAI no guarda la conversación;
      el razonamiento cifrado se reenvía dentro del loop de tools.
- [x] `phase`: cada bloque de texto lo trae y vuelve en el input. La respuesta guarda en
      `additional_kwargs["openai_replay"]` sus items listos para reenviarse. Lo ajeno (historial
      de la base, otro proveedor, mensaje limpiado por el nodo) va como texto `final_answer`, o
      `commentary` si iba con tool calls.
- [x] Caché automática: `prompt_cache_key` derivado del workflow y el agente (hash corto). Uso con
      `cache_read` y `cache_creation` (gpt-5.6+ cobra la escritura).
- [x] Parámetros: `reasoning_effort` → `reasoning.effort`, `verbosity` → `text.verbosity`;
      desconocidos con WARNING (solo nombre). `temperature` y `max_output_tokens` solo si el
      agente los define (OpenAI no exige tope). Reintentos y timeout: los del SDK, configurados
      con los del agente; nadie reintenta encima. Un cliente por configuración (reusa conexiones).
- [x] `model_name` = nombre del catálogo; el snapshot real queda en `provider_model`.
- [x] Rechazo (`refusal`): bloque que no es texto visible; su tratamiento es la Fase 9.
- [x] Streaming mínimo para el panel (`_stream`/`_astream`): la misma llamada, un solo fragmento con
      la respuesta final; vacío si terminó en tool calls, así el panel ya no muestra el preámbulo
      de OpenAI. Token por token sigue siendo la Fase 10.
- [x] Pruebas sin red: `tests/test_openai_connector.py` (tipos reales del SDK).
- [x] En vivo (`contract_models.py`, prompt corto, 3 corridas × 2 conversaciones de dos turnos):
      `gpt-6-luna` (temp 1 y `reasoning_effort: none`), `gpt-6.1-sol` (`low`) y `gpt-5.6-luna`, sin
      duplicados, sin tool calls perdidas, con uso y modelo correctos. Una llamada de prueba
      confirmó el preámbulo como `commentary` (junto a la tool call) y la respuesta como
      `final_answer`.
- [ ] Verificar con el prompt real de Autos: falta el `config` exportado (ver Fase 3).
- [ ] Probar un fallback forzado de OpenAI a Anthropic cuando exista el conector de la Fase 6.

## Fase 6 — Conector Anthropic

- [x] Dependencias directas en `apps/agents/pyproject.toml`: `anthropic (>=2.14.0,<2.15.0)`
      (la 2.15 salió el 30-nov), `opentelemetry-api (<1.45.3)` (la 1.45.3 salió el 1-dic) y
      `openai (>=2.54,<3)`, que antes solo llegaba por litellm y habría desaparecido en la Fase 11.
- [x] `core/llm/connectors/anthropic_messages.py`: `ChatAnthropicMessages` sobre el SDK oficial,
      `messages.create`. El router ya manda ahí a Anthropic.
- [x] Caché solo con `prompt_cache: true` (apagada por defecto): breakpoint al final del system
      prompt (reusable por todas las conversaciones del agente) + `cache_control` de nivel de
      petición para la cola de la conversación.
- [x] `max_tokens` obligatorio: el del agente o el tope del catálogo (`max_output_tokens`). El
      timeout explícito evita la guarda del SDK que exige streaming con topes altos.
- [x] Sin `temperature`: el SDK de Claude 5.5 no la expone; si un config viejo la trae, WARNING.
- [x] Bloques propios (incluido `thinking` con firma) se reenvían tal cual en el loop; lo ajeno va
      como texto visible + `tool_use`. Turnos consecutivos del mismo rol se agrupan (los
      `tool_result` de una vuelta van juntos).
- [x] Uso: Anthropic reporta la entrada SIN caché; se convierte a la convención de LangChain.
      `stop_reason` en la metadata (`refusal` es la Fase 9).
- [x] Streaming mínimo para el panel, compartido con OpenAI (`connectors/common.py`).
- [x] Pruebas sin red: `tests/test_anthropic_connector.py` y el fallback forzado OpenAI → Anthropic
      a mitad del loop (`test_llm_core.py`): Anthropic recibe solo lo portable (sin razonamiento,
      preámbulo ni parámetros de OpenAI) y su propio tope de salida.
- [ ] En vivo con `contract_models.py` (Haiku y Sonnet, con y sin caché) y comparar contra el 0/40
      de LiteLLM: **bloqueado**, la `ANTHROPIC_API_KEY` local es inválida.
- [ ] Medir el ahorro de caché con el prompt real de Autos (~40 mil caracteres).

## Fase 7 — Conector Gemini

- [x] SDK oficial `google-genai (>=3.6.1,<3.7.0)`. Pide `google-auth>=2.56`: el tope `<2.42.0`
      venía del primer commit sin razón escrita y se subió a `>=2.56,<2.64` (2.63.1, del 21-nov;
      también subió `google-auth-oauthlib` a 1.5.0). Suite completa en verde, incluidas las 34
      pruebas de Google Calendar e imports de Calendar y Sheets. Todas las versiones nuevas
      tienen más de 3 días.
- [x] `core/llm/connectors/google_genai.py`: `ChatGemini` sobre `generate_content`. El router ya
      manda Google ahí.
- [x] Thought signatures: las partes de la respuesta (con su firma) se reenvían tal cual. Una
      function call ajena (fallback desde otro proveedor) lleva la firma comodín documentada por
      Google (`skip_thought_signature_validator`).
- [x] Bloqueo de seguridad (prompt bloqueado o `finish_reason` de seguridad): respuesta sin texto
      visible y `blocked`/`block_reason` en la metadata. No es error; su tratamiento es la Fase 9.
- [x] `thinking_level` → `thinking_config.thinking_level`. Tope de salida solo si el agente lo
      define (Gemini no lo exige). Ejecución automática de funciones del SDK desactivada.
- [x] Uso: el pensamiento (`thoughts_token_count`) se suma a la salida; la caché implícita es
      lectura (`cached_content_token_count`); la explícita (`cachedContents`) no se usa.
- [x] Llave `GEMINI_API_KEY` (`.env.example`; `GOOGLE_API_KEY` no lo usaba nadie). El cliente se
      crea al llamar: un fallback de Gemini sin llave no impide armar la cadena.
- [x] Con los tres conectores propios, el conector provisional de LiteLLM quedó sin uso y se
      borró. La dependencia sale en la Fase 11.
- [x] Pruebas sin red: `tests/test_gemini_connector.py` (tipos reales del SDK).
- [ ] Al dar de alta el primer modelo de Gemini: crear el secreto `GEMINI_API_KEY` en Secret
      Manager, agregarlo a `--set-secrets` del servicio de agentes en
      `infrastructure/gcp/cloudbuild.yaml` (no antes: un secreto inexistente tumba el deploy),
      y correr `contract_models.py` con ese modelo.

## Fase 8 — Costo en el gateway

- [x] `calculateCost` / `calculateCostBatch` con cuatro términos (entrada, caché leída, caché
      escrita, salida), cada uno a su precio. Un modelo sin precio de caché cobra esos tokens a
      precio de entrada: el costo nunca baja en silencio por un precio que falta (es el techo de
      antes). Sin precio de escritura, la escritura va a precio de entrada (sin sobreprecio).
- [x] `toTokenUsageByModel` (dto/types.ts) convierte el `usage_by_model` del motor en un solo lugar;
      antes `execute` y `executeStream` lo duplicaban.
- [x] Desglose guardado: `cost_breakdown` de la transacción de créditos lleva por modelo
      `cost` (lo leen las analíticas) más `input_cost`, `cache_read_cost`, `cache_write_cost` y
      `output_cost`. Los tokens por contador ya viajan en `usage_by_model`, que se guarda tal cual.
- [x] Totales de la ejecución: el motor vuelve a reportar `input_tokens` como entrada TOTAL (con
      caché) para que `tokensUsed` y las analíticas no se queden cortos (`execution_totals` en
      `core/usage.py`). Por modelo los contadores siguen separados.
- [x] Analíticas por modelo: la entrada suma la caché de `usage_by_model`.
- [x] Error previo corregido: `calculateCostBatch` armaba el mapa con la última fila (la más vieja)
      y, tras un cambio de precio, cobraba con el precio anterior mientras siguiera en rango.
      Ahora gana la vigente, como en `calculateCost`.
- [ ] Nada que migrar: los costos anteriores se calcularon sin caché (techo) y así se quedan.

## Fase 9 — Bloqueos de contenido

Un bloqueo de seguridad del proveedor (alguien pregunta por temas que cruzan un guardrail) **no es
un error**: no sale como `LLMCallError` ni deja la ejecución en FAILED.

- [x] Los tres conectores lo normalizan igual: `response_metadata.blocked` + `block_reason`, sin
      texto visible. OpenAI: contenido `refusal`. Anthropic: `stop_reason: "refusal"` (se descarta
      lo que alcanzó a escribir). Gemini: prompt bloqueado o `finish_reason` de seguridad.
      `core.llm.block_reason(message)` es la lectura única.
- [x] Nodo agente: registra `content_blocked` en el estado (reducer de lista) y manda el uso de esa
      llamada a `internal_usage`. De paso, una respuesta final vacía ya no pierde su uso (antes no
      viajaba en `messages` ni en ningún otro lado).
- [x] Contrato: `ExecutionMetadata.content_blocked = 10` (`ContentBlocked`: blocked, reason, agent);
      en streaming va en el JSON de metadata. Ausente = no hubo bloqueo.
- [x] Gateway: si hubo bloqueo y no quedó respuesta del asistente, responde con
      `config.contentPolicy.blockedMessage` o el default (`content-policy.ts`). El mensaje sigue el
      camino normal: se guarda en el historial, lo envían los canales y la ejecución se cobra.
      Si otro agente sí respondió (p. ej. un sintetizador), se conserva esa respuesta.
- [x] Streaming del panel: el mensaje sale como la respuesta en cuanto llega la metadata.
- [x] Ejecución marcada: columnas `executions.contentBlocked` y `contentBlockReason` (migración
      `20261201234952_execution_content_blocked`, escrita a mano con la base local apagada y
      verificada contra `prisma migrate diff`). La ejecución queda COMPLETED.
- [x] Panel: el mensaje se edita en el editor del workflow (pestaña de medios, sección de mensajes
      al usuario); las métricas del workflow muestran cuántas ejecuciones se bloquearon.
- [ ] Pendiente de decidir: mostrar la marca en el dashboard del cliente (lista de ejecuciones).
- [ ] Grafos legacy (react, sequential, router, supervisor) no registran el bloqueo: su respuesta
      queda vacía. Todos los workflows en producción usan pipeline.

## Fase 10 — Streaming (solo el panel interno, prioridad baja)

- [x] `grpc_servicer.py` `ExecuteStream`: emite solo texto visible (`visible_text` del fragmento);
      nunca una lista en `content`.
- [x] Duplicados del panel: resueltos por los conectores. Cada llamada llega en un solo fragmento
      (`connectors/common.py`, `as_single_chunk`), vacío si terminó en tool calls, así que el
      panel ya no recibe el texto de una iteración intermedia ni el preámbulo. No hizo falta
      retener tokens por `run_id`.
- [x] Pruebas: `tests/test_execute_stream.py` (servicer con grafo simulado y el fragmento único
      por el mecanismo real de `astream_events`).
- [ ] Opcional, sin plan: streaming token por token con la API de streaming de cada proveedor.
      Hoy el panel muestra la respuesta completa al final de cada llamada. Ningún cliente usa
      streaming (todos están en WhatsApp).

## Fase 11 — Rollout y eliminación de LiteLLM

- [x] Suite del motor reescrita sin `ChatLiteLLM` (las pruebas de parámetros y fallbacks usan el
      conector de OpenAI).
- [x] LiteLLM fuera (2026-12-01): sin `litellm` ni `langchain-community` en `pyproject.toml` y
      `poetry sync` (se fueron ~50 paquetes que arrastraba: boto3, huggingface, numpy, aiohttp…).
      Antes se declararon directas dos dependencias que solo llegaban por él: **`httpx`**, que
      usan cinco tools en producción y solo estaba en el grupo `dev` (la imagen instala
      `--only main`), y `pydantic`. Suite completa, imports del servidor y de todas las tools, y
      prueba en vivo de OpenAI en verde. El lock solo perdió paquetes.
- [x] Docs: `docs/reference/agent-types.md` describe los conectores en lugar de LiteLLM.
- [ ] Línea base de LiteLLM (Fase 3): ya no se puede medir en esta rama. Para medirla, un worktree
      en `52505325` (Fase 4, último commit con LiteLLM atendiendo a todos) con su propio
      `poetry install`, y `contract_models.py --config` con los mismos configs.
- [x] Claude en vivo (2026-12-01, `contract_models.py`, 6 conversaciones de dos turnos por caso):
      Haiku, Haiku con caché y Sonnet sin observaciones. Caché verificada con un system prompt de
      ~15k tokens: la primera llamada escribió 14 831 tokens y la segunda leyó 14 826 de caché.
      Fallback forzado OpenAI (llave inválida) → Claude Haiku en un loop con tool: respondió Haiku,
      llamó la tool y contestó con el resultado.
- [x] Corrección: `api_base` solo aplica al principal y a los fallbacks de su mismo proveedor (es la
      URL de un endpoint de ese proveedor); antes viajaba también a un fallback de otro proveedor.
- [ ] Pruebas de contrato en vivo con los configs reales (Autos, RGM, plantillas).
- [ ] Escenarios en el panel con cada workflow de cliente (Autos, RGM, plantillas).
- [x] Lint en cero (2026-12-01): gateway (ESLint, 80 → 0), motor (ruff, 46 → 0; stubs de gRPC
      excluidos en `[tool.ruff]`) y panel (ya estaba limpio). Errores reales corregidos de paso:
      `supervisor_agent.py` usaba `time_context` sin definir (NameError en cada turno; prueba en
      `tests/test_supervisor_agent.py`), `secret-fields-cipher` y el worker de WhatsApp tenían
      `!` sin garantía, y el webhook de WhatsApp recibía el body como `any`.
- [x] Jest del panel: `next-intl` 4 y sus dependencias son ESM y no se transformaban; las 3 suites
      que lo importan ni cargaban. Ahora cargan (`transformIgnorePatterns`) y `jest.setup.js` da
      textos reales en español y navegación localizada sobre `next/navigation`.
- [ ] Esas 3 suites (dashboard del cliente, item de workflow y login) corren pero 76 de sus 108
      pruebas fallan por estar desactualizadas respecto al código (p. ej. el dashboard usa
      `useHourlyDistribution` y `useResponseTime`, que su mock no tiene). Pendiente de decidir si
      se actualizan.
- [ ] Antes del deploy: consulta de producción de la Fase 2; aplicar y registrar las migraciones
      `20261130215637_llm_models_prompt_cache_and_max_output` y
      `20261201234952_execution_content_blocked`; revisar Google Calendar por la subida de
      `google-auth`.
- [ ] Desplegar en la próxima versión mayor, con los pasos de
      [proximo-despliegue.md](./proximo-despliegue.md): migraciones y luego el pipeline, que sube
      primero el motor y después el gateway. Vigilar FAILED/`LLM_CALL_FAILED`, costo por
      ejecución (que no salga en 0), duplicados, respuestas vacías y bloqueos.
- [ ] Ya con ambos desplegados: borrar la inferencia del proveedor por prefijo, `fallbacks` y
      `model_params_json` (proto y código), y dejar de validar los fallbacks con los parámetros
      del agente.
- [ ] Decidir si Autos vuelve a `gpt-6-luna` o se queda en Haiku. Archivar este plan.

## Tokens

- **Límite de negocio** (`Workflow.maxHistoryTokens`): cuánto de la conversación se puede mandar al
  llamar al modelo. Lo fija la categoría (`LIGHT` 50k / `STANDARD` 200k / `ADVANCED` 350k) como
  techo; cada workflow puede tener un valor menor (`category-token-ceiling.ts`). Al pasar del 80%
  se compacta (`compactionThresholdRatio`) y la ejecución sigue. También manda la ventana del modelo
  si es menor (`context-window-budget.ts`). Ya existe y vive en el gateway; esta migración no lo
  cambia, solo debe seguir funcionando igual.
- **Salida por llamada** (`AgentConfig.max_tokens`): ya existe en el agente. Anthropic lo exige en
  cada llamada; si el agente no lo define, se usa `llm_models.maxOutputTokens` del modelo, que
  siempre existe.

## Decisiones tomadas

- Conectores propios sobre los SDK oficiales; ni LiteLLM ni los paquetes de LangChain por proveedor.
- Sin switches ni respaldo; rollback por revisión de Cloud Run.
- El proveedor sale del catálogo y viaja en el proto.
- Parámetros desconocidos: se rechazan al guardar y se ignoran en runtime con WARNING.
- El costo lo multiplica el gateway; el conector entrega el desglose exacto.
- OpenAI con `store=False`.
- Caché: precios en el modelo (`supportsPromptCache` + precios); el interruptor va en cada agente
  del workflow, en el contrato de los proveedores que permiten encenderla o apagarla (hoy Anthropic).
  En Anthropic, apagada si no se indica.
- El límite de tokens es el de la categoría del workflow (`maxHistoryTokens` + compactación al 80%);
  no se agrega otro presupuesto.
- Un bloqueo de seguridad no es un error: el cliente recibe un mensaje configurable, la ejecución
  se cobra y se guarda en el historial (Fase 9).
- `maxOutputTokens` obligatorio en el catálogo; el conector decide si lo usa.

## Decisiones abiertas

Ninguna por ahora.

## Pendientes relacionados (fuera del alcance)

- Otros clientes en `gpt-6-luna` probablemente reciben duplicados hoy; mitigación cliente por
  cliente pasándolos a Haiku tras probar sus escenarios.
- Agentes en `gpt-5.4+` con tools y sin `reasoning_effort: "none"` pueden perder la tool call por el
  bridge de LiteLLM. Lo elimina esta migración.
- `handoff_summarizer` de Autos sigue en `gpt-6-luna`: su texto va al aviso al equipo y también puede
  salir duplicado.
- Tramos de precio por longitud de contexto (algunos modelos encarecen prompts largos): modelarlos
  cuando un modelo del catálogo los tenga.

## Referencias

- OpenAI, phase y preámbulos: [Reasoning models](https://developers.openai.com/api/docs/guides/reasoning)
- LiteLLM: [#46483](https://github.com/BerriAI/litellm/issues/46483),
  [PR #46895](https://github.com/BerriAI/litellm/pull/46895),
  [PR #41196](https://github.com/BerriAI/litellm/pull/41196),
  [#41109](https://github.com/BerriAI/litellm/issues/41109)
- El mismo problema en otros clientes: [agno #10612](https://github.com/agno-agi/agno/issues/10612),
  [symfony/ai #1979](https://github.com/symfony/ai/issues/1979),
  [camunda #9346](https://github.com/camunda/connectors/issues/9346)
