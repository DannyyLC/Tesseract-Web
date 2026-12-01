"""
Pruebas de contrato de los modelos contra los proveedores reales.

Corre conversaciones completas por el MISMO camino que el motor (`registry.build_runnable`:
el LLM con sus tools y sus fallbacks) y mide lo que se rompió con LiteLLM o puede romperse
al cambiar de cliente (docs/plans/router-proveedores-llm.md, Fase 3):

- duplicado: el texto visible repite la respuesta (dos líneas con similitud > 0.8, o la
  primera mitad repetida en la segunda). Así se midió el 11/20 de gpt-6-luna con el prompt
  de Autos.
- tool perdida: el modelo debía llamar la tool y no lo hizo.
- vacía: el turno terminó sin texto visible.
- sin uso: alguna llamada no trajo tokens (el costo saldría en 0).
- modelo: el nombre reportado no es el configurado (la llave de costo no existiría en el
  catálogo).
- error: la llamada lanzó.

Cada corrida es una conversación de dos turnos con el loop de tools: el segundo turno lleva
el historial del primero (con tool calls y resultados) para probar el round-trip.

Cuesta dinero (poco): córrelo a propósito, nunca en CI. Necesita OPENAI_API_KEY /
ANTHROPIC_API_KEY en el .env de la raíz.

Uso (desde apps/agents):
    .venv/bin/python scripts/contract_models.py                      # matriz por defecto
    .venv/bin/python scripts/contract_models.py --model gpt-6-luna   # solo ese modelo
    .venv/bin/python scripts/contract_models.py --config autos.json --runs 20 --out base.json

`--config` es el `config` de un workflow (JSON con `agents`), exportado del panel o de la
base: cada agente se prueba con su modelo, sus parámetros y su system prompt real. Las
tools se simulan. El duplicado solo apareció con el prompt real, así que la línea base debe
correrse así.
"""

import argparse
import asyncio
import difflib
import json
import sys
import time
from collections import Counter
from dataclasses import asdict, dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT.parent.parent / ".env")

from langchain_core.messages import (  # noqa: E402
    AIMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_core.tools import tool  # noqa: E402

from core.context import TenantContext  # noqa: E402
from tools import registry  # noqa: E402

MAX_TOOL_ITERATIONS = 4

DEFAULT_PROMPT = (
    "Eres el asistente de ventas de una agencia de autos. Responde en español, breve y "
    "amable. Antes de confirmar disponibilidad o precio de un vehículo, consulta el "
    "inventario con la herramienta `consultar_inventario`."
)

# Lo que corre hoy en producción (ver docs/plans/router-proveedores-llm.md) más las
# combinaciones de cada familia. `expect_error`: el proveedor debe rechazarlo.
DEFAULT_CASES = [
    {"label": "Autos / RGM (haiku)", "agent": {"model": "claude-haiku-5-5"}},
    {"label": "plantillas", "agent": {"model": "gpt-6-luna", "temperature": 1}},
    {
        "label": "luna6 none",
        "agent": {"model": "gpt-6-luna", "model_params": {"reasoning_effort": "none"}},
    },
    {
        # gpt-6.1-sol no acepta "none" (catálogo: low, medium, high, xhigh).
        "label": "sol6.1 low",
        "agent": {"model": "gpt-6.1-sol", "model_params": {"reasoning_effort": "low"}},
    },
    {
        "label": "luna5.6 none temp 1",
        "agent": {
            "model": "gpt-5.6-luna",
            "temperature": 1,
            "model_params": {"reasoning_effort": "none"},
        },
    },
    {"label": "sonnet 5.5", "agent": {"model": "claude-sonnet-5-5"}},
    {
        "label": "haiku temp 0.3 (debe fallar)",
        "agent": {"model": "claude-haiku-5-5", "temperature": 0.3},
        "expect_error": True,
        "runs": 1,
    },
]

# (primer turno, segundo turno). El primero pide consultar el inventario.
DEFAULT_TURNS = [
    ("Hola, buenas tardes", "¿Qué horario tienen?"),
    ("¿Sigue disponible el Versa 2024?", "¿Y en qué colores lo tienen?"),
]
TOOL_EXPECTED = {"¿Sigue disponible el Versa 2024?"}


@tool
def consultar_inventario(vehiculo: str) -> str:
    """Consulta disponibilidad, precio y colores de un vehículo en el inventario."""
    return f"{vehiculo}: disponible. Precio $389,900. Colores: blanco, gris, rojo."


TOOLS = [consultar_inventario]


# ── Medición ──────────────────────────────────────────────────────────────────


def visible_text(message: BaseMessage) -> str:
    """Texto que vería el cliente.

    `content` puede ser str (LiteLLM) o lista de bloques (clientes nativos). Se excluyen el
    preámbulo (`phase: commentary`), el razonamiento y lo que no sea texto. En la Fase 4 esto
    se reemplaza por `core.llm.visible_text`, la regla del motor.
    """
    content = message.content
    if isinstance(content, str):
        return content.strip()
    parts = []
    for block in content or []:
        if isinstance(block, str):
            parts.append(block)
        elif (
            isinstance(block, dict)
            and block.get("type") == "text"
            and block.get("phase") != "commentary"
        ):
            parts.append(block.get("text", ""))
    return "".join(parts).strip()


def is_duplicated(text: str) -> bool:
    lines = [line.strip() for line in text.splitlines() if len(line.strip()) >= 20]
    for i, a in enumerate(lines):
        for b in lines[i + 1 :]:
            if difflib.SequenceMatcher(None, a, b).ratio() > 0.8:
                return True
    compact = " ".join(text.split())
    if len(compact) >= 40:
        half = len(compact) // 2
        first, second = compact[:half].strip(), compact[half:].strip()
        if difflib.SequenceMatcher(None, first, second).ratio() > 0.8:
            return True
    return False


@dataclass
class TurnResult:
    text: str = ""
    tool_called: bool = False
    calls: int = 0
    calls_without_usage: int = 0
    reported_models: list[str] = field(default_factory=list)


@dataclass
class RunResult:
    error: str | None = None
    turns: list[TurnResult] = field(default_factory=list)
    seconds: float = 0.0


async def run_turn(runnable, messages: list[BaseMessage]) -> TurnResult:
    """Un turno con el loop de tools. Agrega a `messages` lo que el motor guardaría."""
    result = TurnResult()
    for _ in range(MAX_TOOL_ITERATIONS):
        reply: AIMessage = await runnable.ainvoke(messages)
        result.calls += 1
        if not getattr(reply, "usage_metadata", None):
            result.calls_without_usage += 1
        result.reported_models.append((reply.response_metadata or {}).get("model_name", "?"))
        messages.append(reply)

        if not reply.tool_calls:
            result.text = visible_text(reply)
            return result

        result.tool_called = True
        for call in reply.tool_calls:
            output = consultar_inventario.invoke(call["args"])
            messages.append(ToolMessage(content=output, tool_call_id=call["id"]))
    return result


async def run_conversation(agent: dict, system_prompt: str, turns: tuple[str, str]) -> RunResult:
    ctx = TenantContext(
        tenant_id="contract",
        workflow_id="contract",
        conversation_id="contract",
        user_type="internal",
        user_id="contract",
        channel="dashboard",
        timezone="America/Mexico_City",
        agents_config={"default": agent},
    )
    runnable = registry.build_runnable(ctx, "default", TOOLS)
    messages: list[BaseMessage] = [SystemMessage(content=system_prompt)]

    run = RunResult()
    started = time.time()
    try:
        for user_message in turns:
            messages.append(HumanMessage(content=user_message))
            run.turns.append(await run_turn(runnable, messages))
    except Exception as e:  # noqa: BLE001 — el error es justo lo que se mide
        run.error = f"{type(e).__name__}: {str(e)[:200]}"
    run.seconds = time.time() - started
    return run


# ── Reporte ───────────────────────────────────────────────────────────────────


def summarize(case: dict, turns: list[tuple[str, str]], runs: list[RunResult]) -> dict:
    configured = {case["agent"]["model"], *(case["agent"].get("fallbacks") or [])}
    counts = Counter()
    models = Counter()
    for (first, _), run in zip(turns * len(runs), runs):
        counts["runs"] += 1
        if run.error:
            counts["error"] += 1
            continue
        for index, turn in enumerate(run.turns):
            counts["turns"] += 1
            counts["duplicated"] += is_duplicated(turn.text)
            counts["empty"] += not turn.text
            counts["calls"] += turn.calls
            counts["without_usage"] += turn.calls_without_usage
            models.update(turn.reported_models)
            if index == 0 and first in TOOL_EXPECTED:
                counts["tool_expected"] += 1
                counts["tool_lost"] += not turn.tool_called
    counts["wrong_model"] = sum(n for name, n in models.items() if name not in configured)
    return {"counts": dict(counts), "reported_models": dict(models)}


def print_row(label: str, agent: dict, summary: dict, expect_error: bool) -> bool:
    c = summary["counts"]
    params = {k: v for k, v in agent.items() if k in ("temperature", "model_params")}
    if expect_error:
        ok = c.get("error", 0) == c.get("runs", 0)
        detail = f"errores {c.get('error', 0)}/{c.get('runs', 0)} (esperados)"
    else:
        problems = sum(
            c.get(k, 0)
            for k in ("error", "duplicated", "empty", "tool_lost", "without_usage", "wrong_model")
        )
        ok = problems == 0
        detail = (
            f"dup {c.get('duplicated', 0)}/{c.get('turns', 0)}  "
            f"tool perdida {c.get('tool_lost', 0)}/{c.get('tool_expected', 0)}  "
            f"vacías {c.get('empty', 0)}  sin uso {c.get('without_usage', 0)}/{c.get('calls', 0)}  "
            f"modelo {c.get('wrong_model', 0)}  errores {c.get('error', 0)}/{c.get('runs', 0)}"
        )
    status = "OK  " if ok else "WARN"
    print(f"{status} {label:<30} {agent['model']:<18} {json.dumps(params, ensure_ascii=False):<52} {detail}")
    if not ok and summary["reported_models"]:
        print(f"     modelos reportados: {summary['reported_models']}")
    return ok


def load_cases(args) -> list[dict]:
    if not args.config:
        cases = DEFAULT_CASES
    else:
        config = json.loads(Path(args.config).read_text())
        agents = config.get("agents") or {}
        cases = []
        for name, agent in agents.items():
            if not isinstance(agent, dict) or not agent.get("model"):
                continue
            agent = {k: v for k, v in agent.items() if k != "tools"}
            cases.append(
                {"label": name, "agent": agent, "system_prompt": agent.pop("system_prompt", "")}
            )
    if args.model:
        cases = [c for c in cases if c["agent"]["model"] == args.model]
    return cases


async def main_async(args) -> int:
    cases = load_cases(args)
    semaphore = asyncio.Semaphore(args.concurrency)
    report = []
    failures = 0

    async def one(case, turns):
        async with semaphore:
            return await run_conversation(
                case["agent"], case.get("system_prompt") or DEFAULT_PROMPT, turns
            )

    for case in cases:
        runs_per_turnset = case.get("runs", args.runs)
        turn_sets = DEFAULT_TURNS * runs_per_turnset
        runs = await asyncio.gather(*(one(case, turns) for turns in turn_sets))
        summary = summarize(case, DEFAULT_TURNS, runs)
        if not print_row(case["label"], case["agent"], summary, case.get("expect_error", False)):
            failures += 1
        report.append(
            {
                "label": case["label"],
                "agent": {k: v for k, v in case["agent"].items()},
                "summary": summary,
                # Solo texto generado por el modelo para los turnos de prueba; el system
                # prompt (que puede ser de un cliente) no se guarda.
                "runs": [
                    {**asdict(run), "turns": [asdict(t) for t in run.turns]} for run in runs
                ],
            }
        )

    print(f"\n{len(cases) - failures}/{len(cases)} sin observaciones")
    if args.out:
        Path(args.out).write_text(json.dumps(report, ensure_ascii=False, indent=2))
        print(f"Detalle en {args.out}")
    return 0 if failures == 0 else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--config", help="config de un workflow (JSON con `agents`)")
    parser.add_argument("--model", help="solo los casos de este modelo")
    parser.add_argument(
        "--runs", type=int, default=5, help="conversaciones por par de turnos (default 5)"
    )
    parser.add_argument("--concurrency", type=int, default=4)
    parser.add_argument("--out", help="guardar el detalle en JSON")
    return asyncio.run(main_async(parser.parse_args()))


if __name__ == "__main__":
    sys.exit(main())
