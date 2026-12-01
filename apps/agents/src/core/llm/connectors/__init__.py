"""
Un conector por proveedor: `build(spec: ModelSpec) -> BaseChatModel`.

Contrato que cumple cada conector propio (fases 5 a 7 de docs/plans/router-proveedores-llm.md)
y que el resto del motor da por hecho:

Entrada
- Acepta cualquier mensaje de LangChain. De un `AIMessage` que no produjo él (otro proveedor,
  un fallback que cruzó, historial de la base) usa solo `visible_text` y `tool_calls`; ignora
  bloques propios de otro proveedor. Así un fallback entre proveedores no recibe formatos que
  no entiende.
- El historial de la base llega como texto plano: el conector lo marca como respuesta final si
  su API lo distingue (OpenAI: `phase: "final_answer"`).
- Dentro del loop de tools conserva lo que su API exige reenviar (OpenAI: `phase`, items de
  razonamiento; Gemini: thought signatures).

Salida
- `AIMessage` con `content` como `str` o lista de bloques; el texto lleva `phase` cuando el
  proveedor lo da. Quien lo lee usa `visible_text`, nunca `content` directo.
- `usage_metadata` con la convención de LangChain: `input_tokens` es la entrada TOTAL y
  `input_token_details` trae `cache_read` y `cache_creation`.
- `response_metadata["model_name"]` = `spec.model` (el nombre del catálogo), no el snapshot que
  devuelva el proveedor: es la llave del costo.

Parámetros
- `spec.params` trae los del contrato de su proveedor. Uno que no conoce se ignora con un
  WARNING que nombra el parámetro, nunca su valor.
- `temperature` solo si viene. Tope de salida: `spec.max_tokens` o, si el proveedor exige uno,
  `spec.max_output_tokens`.
- Reintentos (`spec.max_retries`) y timeout (`spec.timeout`) en un solo lugar: no se suman los
  del SDK a los propios.

Errores
- Las excepciones suben tal cual; el nodo las convierte en `LLMCallError` y `with_fallbacks`
  prueba el siguiente modelo.
"""
