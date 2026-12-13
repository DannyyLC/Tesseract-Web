---
title: 'Patrones de agente'
description: 'Cómo armar en un pipeline un agente con tools, una cadena, un clasificador con enrutamiento o un coordinador.'
---

El motor tiene un solo tipo de grafo: **pipeline**. Cualquier flujo se arma con sus nodos (`agent`,
`tool`, `condition`, `set_variables`, `synthesizer`) y sus aristas. El contrato completo está en
[Schema del grafo Pipeline](/reference/pipeline-graph-schema); esta página muestra cómo armar los
patrones de siempre.

Antes existían cuatro tipos más (`react`, `sequential`, `router` y `supervisor`), elegidos con
`config.graph.type`. Se quitaron porque el pipeline los cubre. Los configs que todavía traen
`"type": "agent"` o `graph.type` siguen funcionando: esas llaves ya no se leen.

| Patrón                        | Antes        | En pipeline                                                     |
| ----------------------------- | ------------ | --------------------------------------------------------------- |
| Agente con tools              | `react`      | Un nodo `agent` con `max_iterations > 0`                        |
| Cadena de pasos               | `sequential` | Nodos `agent` en fila; los pasos internos con `silent`          |
| Clasificar y enrutar          | `router`     | Agente clasificador + nodo `condition`                          |
| Coordinador con especialistas | `supervisor` | Agente coordinador + `condition` + aristas de regreso           |

En todos, los agentes se definen en `config.agents` y las aristas usan `START` y `END`. Lo que el
cliente recibe es la **última** respuesta visible del turno.

---

## Agente con tools

Un solo nodo agéntico: el modelo llama tools en loop hasta responder texto o agotar
`max_iterations`. Es el punto de partida de casi todos los workflows.

```json
{
  "graph": {
    "schema_version": 1,
    "nodes": [{ "id": "agente", "type": "agent", "agent": "principal", "max_iterations": 8 }],
    "edges": [
      { "from": "START", "to": "agente" },
      { "from": "agente", "to": "END" }
    ]
  },
  "agents": {
    "principal": {
      "model": "gpt-6-luna",
      "system_prompt": "Eres el asistente de la empresa...",
      "tools": ["uuid-de-la-tool"]
    }
  }
}
```

A diferencia del antiguo `react`, aquí se puede crecer sin cambiar de tipo: forzar una tool antes de
responder (un nodo `tool` previo), apagar tools según el estado (`disable_tools_if`) o fijar
variables cuando el modelo llama una tool (`set_variables_on_tool_call`).

---

## Cadena de pasos

Varios agentes en orden fijo. Los pasos internos van con `silent: true`: su respuesta solo queda en
`output_variable` y no llega al cliente. El paso final la lee con un template.

```json
{
  "graph": {
    "nodes": [
      {
        "id": "extraer",
        "type": "agent",
        "agent": "extractor",
        "silent": true,
        "output_variable": "datos"
      },
      {
        "id": "responder",
        "type": "agent",
        "agent": "principal",
        "system_prompt_extra": "Datos extraídos del mensaje: {{variables.datos}}"
      }
    ],
    "edges": [
      { "from": "START", "to": "extraer" },
      { "from": "extraer", "to": "responder" },
      { "from": "responder", "to": "END" }
    ]
  }
}
```

Sin `silent`, cada paso escribe al historial y los siguientes lo leen como mensaje del asistente;
el cliente recibe igual solo el último.

---

## Clasificar y enrutar

Un agente interno clasifica y un nodo `condition` en modo `switch` elige el especialista. El valor
se compara tal cual (sin mayúsculas ni espacios de más), así que el prompt del clasificador debe
pedir **solo** la etiqueta.

```json
{
  "graph": {
    "nodes": [
      {
        "id": "clasificar",
        "type": "agent",
        "agent": "clasificador",
        "silent": true,
        "output_variable": "intencion"
      },
      {
        "id": "elegir",
        "type": "condition",
        "config": {
          "mode": "switch",
          "source": "variables.intencion",
          "branches": { "ventas": "ventas", "soporte": "soporte", "default": "general" }
        }
      },
      { "id": "ventas", "type": "agent", "agent": "ventas", "max_iterations": 5 },
      { "id": "soporte", "type": "agent", "agent": "soporte", "max_iterations": 5 },
      { "id": "general", "type": "agent", "agent": "general" }
    ],
    "edges": [
      { "from": "START", "to": "clasificar" },
      { "from": "clasificar", "to": "elegir" },
      { "from": "ventas", "to": "END" },
      { "from": "soporte", "to": "END" },
      { "from": "general", "to": "END" }
    ]
  }
}
```

Para conversaciones donde el cliente cambia de tema o pide dos cosas a la vez está el modo `router`
del nodo `condition`: intención persistida entre turnos, re-clasificación con tope, varias
intenciones en paralelo y un `synthesizer` que junta las respuestas. Se combina con
`classification_pattern` en el agente, que extrae etiquetas como `[ROUTE:ventas]` y las quita del
texto visible. Detalle en el [schema](/reference/pipeline-graph-schema).

---

## Coordinador con especialistas

Un agente coordinador decide quién actúa; cada especialista regresa al coordinador, que vuelve a
decidir hasta contestar `FIN`.

```json
{
  "graph": {
    "nodes": [
      {
        "id": "coordinar",
        "type": "agent",
        "agent": "coordinador",
        "silent": true,
        "output_variable": "siguiente"
      },
      {
        "id": "decidir",
        "type": "condition",
        "config": {
          "mode": "switch",
          "source": "variables.siguiente",
          "branches": { "investigar": "investigar", "redactar": "redactar", "default": "END" }
        }
      },
      { "id": "investigar", "type": "agent", "agent": "investigador", "max_iterations": 5 },
      { "id": "redactar", "type": "agent", "agent": "redactor" }
    ],
    "edges": [
      { "from": "START", "to": "coordinar" },
      { "from": "coordinar", "to": "decidir" },
      { "from": "investigar", "to": "coordinar" },
      { "from": "redactar", "to": "coordinar" }
    ]
  }
}
```

El prompt del coordinador debe responder solo `investigar`, `redactar` o `FIN`; cualquier otro
valor cae en `default` y termina el turno. Cuidados:

- **No hay tope propio de vueltas.** Un coordinador que nunca termina corta la ejecución con error
  al llegar al límite de pasos de LangGraph. Úsalo con prompts que cierren pronto.
- Este patrón no se ha probado con un cliente real.

---

## Pausa para una persona

El antiguo `react` aceptaba `interrupts: ["before_tools"]`, pero el motor no guardaba el estado
para reanudar, así que nunca se usó. Para pasar la conversación a una persona, el agente llama la
tool `request_human_handoff`: la conversación queda marcada para que el equipo la atienda.

---

## Configuración avanzada del LLM

Todos los agentes construyen su modelo con el conector propio de su proveedor (OpenAI, Anthropic o Google, sobre el SDK oficial de cada uno; ver `apps/agents/src/core/llm/` y `docs/plans/router-proveedores-llm.md`). El proveedor sale del catálogo (`llm_models.provider`), no del nombre del modelo. Además de `model` y `temperature`, se pueden configurar parámetros avanzados por agente:

```json
{
  "agents": {
    "default": {
      "model": "gpt-6-luna",
      "temperature": 1,
      "model_params": { "reasoning_effort": "none" },
      "system_prompt": "...",

      "max_tokens": 2000,
      "fallbacks": ["gpt-5.6-luna"],
      "max_retries": 2,
      "timeout": 60,
      "api_base": "https://mi-proxy.com/v1"
    }
  }
}
```

| Campo           | Tipo     | Default | Descripción                                                                                                                                        |
| --------------- | -------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`         | string   | —       | Modelo a usar; debe estar activo en el catálogo (`llm_models`), que dice su proveedor y con él su conector |
| `temperature`   | float    | null    | Vacío = no se envía (default del proveedor). Solo si el modelo la acepta (`supportsTemperature` en el catálogo); los Claude 5.5 la rechazan y los de razonamiento solo aceptan 1 sin `reasoning_effort: none` |
| `model_params`  | object   | null    | Parámetros del proveedor, según su contrato (`PROVIDER_PARAMS` en `packages/types`): OpenAI `reasoning_effort` y `verbosity`; Anthropic `prompt_cache` (booleano, apagado si falta); Google `thinking_level`. Cada uno debe estar habilitado para el modelo en el catálogo (`allowedParams`, o `supportsPromptCache` para la caché) |
| `system_prompt` | string   | —       | Instrucciones base del agente                                                                                                                      |
| `tools`         | string[] | []      | UUIDs de TenantTools habilitadas para este agente                                                                                                  |
| `max_tokens`    | int      | null    | Límite de tokens en la respuesta. Si falta, Anthropic (que exige uno) usa el tope del catálogo (`maxOutputTokens`)                                |
| `fallbacks`     | string[] | []      | Lista de modelos alternativos si el principal falla o está caído. Se prueban en orden                                                              |
| `max_retries`   | int      | 2       | Reintentos con exponential backoff ante errores transitorios (rate limits, timeouts); los hace el SDK del proveedor                                |
| `timeout`       | int      | 60      | Timeout en segundos por request al LLM                                                                                                             |
| `api_base`      | string   | null    | URL base personalizada. Útil para proxies o endpoints compatibles con OpenAI                                                                       |

**Sobre `fallbacks`:** el motor encadena los fallbacks con LangChain (`with_fallbacks`): si el modelo principal falla después de sus reintentos, se intenta el siguiente de la lista con los mismos mensajes. Cada fallback usa su propio conector, aunque sea de otro proveedor: recibe la `temperature` del agente y, si es del mismo proveedor, sus `model_params`; si es de otro, los defaults del suyo. El validador sigue revisando que cada fallback acepte los parámetros del agente. Si todos fallan, la ejecución queda FAILED (`LLM_CALL_FAILED`) y la conversación se marca para seguimiento; el cliente no recibe el error.

```json
"fallbacks": ["gpt-5.6-luna"]
```

**Sobre `api_base`:** URL base del SDK del proveedor. Útil para un proxy o un endpoint privado compatible con la API de ese proveedor (ej. Azure OpenAI):

```json
"model": "gpt-6-luna",
"api_base": "https://mi-azure-endpoint.openai.azure.com/"
```
