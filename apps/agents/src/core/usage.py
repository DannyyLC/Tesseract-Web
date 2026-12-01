"""
Accounting de tokens por modelo — compartido por los RPCs Execute y ExecuteStream.

Semántica: input y output se SUMAN sobre todas las llamadas, agrupados por modelo.
Es lo que factura el proveedor — cada llamada a la API se cobra con su payload
completo, sin importar cuánto se parezca al de la llamada anterior. Aplica igual a
las iteraciones de un loop agéntico, a las ramas de un fan-out paralelo y a los
nodos silent.

Hubo una versión que tomaba el MÁXIMO del input por modelo, con el razonamiento de
que un ReAct reenvía el mismo historial y sumarlo lo contaría N veces. Medía
"contexto único", que no es lo que nadie paga: subestimaba el costo por un factor
cercano al número de llamadas (≈3× en el fan-out del RGM, otro tanto por el loop
agéntico de sus verticales).

Caché: cada contador se reporta aparte porque cada uno tiene su precio en el catálogo.
`usage_metadata` sigue la convención de LangChain: `input_tokens` es la entrada TOTAL e
`input_token_details` desglosa `cache_read` (leída de caché) y `cache_creation` (escrita).
Aquí se separan en cuatro contadores disjuntos:

    input_tokens       = entrada sin caché (total - leída - escrita)
    cache_read_tokens  = leída de caché
    cache_write_tokens = escrita en caché
    output_tokens      = salida (incluye razonamiento)

Si el cliente no reporta el desglose, la caché queda en 0 y la entrada
completa va a precio normal, como antes.

La llave es `response_metadata["model_name"]`. Los conectores propios ponen ahí el nombre del
modelo CONFIGURADO (el del catálogo), no el snapshot fechado que devuelva el proveedor: si no,
el gateway no encuentra el precio y el costo sale en 0.
"""


class UsageAccumulator:
    """Acumula usage_metadata de llamadas LLM agrupado por modelo."""

    def __init__(self, default_model: str = "unknown"):
        self._default_model = default_model
        self._usage: dict[str, dict] = {}

    def add(self, usage: dict | None, response_metadata: dict | None) -> None:
        if not usage:
            return
        details = usage.get("input_token_details") or {}
        cache_read = details.get("cache_read") or 0
        cache_write = details.get("cache_creation") or 0
        input_tokens = max((usage.get("input_tokens") or 0) - cache_read - cache_write, 0)
        output_tokens = usage.get("output_tokens") or 0

        model_name = "unknown"
        if response_metadata:
            model_name = (
                response_metadata.get("model_name")
                or response_metadata.get("model", "unknown")
            )
        if model_name == "unknown":
            model_name = self._default_model

        totals = self._usage.setdefault(
            model_name,
            {
                "input_tokens": 0,
                "output_tokens": 0,
                "total_tokens": 0,
                "cache_read_tokens": 0,
                "cache_write_tokens": 0,
            },
        )
        totals["input_tokens"] += input_tokens
        totals["output_tokens"] += output_tokens
        totals["cache_read_tokens"] += cache_read
        totals["cache_write_tokens"] += cache_write

    def totals(self) -> dict[str, dict]:
        """Cierra el cálculo. Por asignación, no acumulando: llamarlo dos veces da lo mismo."""
        for data in self._usage.values():
            data["total_tokens"] = (
                data["input_tokens"]
                + data["cache_read_tokens"]
                + data["cache_write_tokens"]
                + data["output_tokens"]
            )
        return self._usage


def execution_totals(usage_by_model: dict[str, dict]) -> tuple[int, int]:
    """(entrada, salida) de toda la ejecución para `ExecutionMetadata`.

    La entrada es la TOTAL (incluye la caché leída y la escrita): es lo que siempre significó
    `input_tokens` de la ejecución y lo que miden `tokensUsed` y las analíticas. El desglose
    por precio vive en `usage_by_model`.
    """
    total_input = sum(
        v["input_tokens"] + v.get("cache_read_tokens", 0) + v.get("cache_write_tokens", 0)
        for v in usage_by_model.values()
    )
    total_output = sum(v["output_tokens"] for v in usage_by_model.values())
    return total_input, total_output
