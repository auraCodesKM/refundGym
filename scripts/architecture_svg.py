"""Generate docs/architecture.svg: the episode flow as a sketch-style diagram.

Hand-laid so it stays readable in the README; edit coordinates here and rerun
`python3 scripts/architecture_svg.py`. Strokes are jittered with a fixed seed, so the
output is reproducible.
"""

import math
import random
from pathlib import Path

rnd = random.Random(7)
INK, MUTED, FAINT, ACCENT, PAPER = "#1f2328", "#57606a", "#8c959f", "#4b56c8", "#fbfbf9"
FONT = '"Helvetica Neue",Helvetica,Arial,system-ui,sans-serif'
MONO = '"SF Mono",ui-monospace,Menlo,Consolas,monospace'

W, H = 1000, 600
NW, NH = 236, 64
COL = [32, 382, 732]
ROW = [70, 250, 450]

# id: (column, row, step badge, title, subtitle, accent)
NODES = {
    "task": (0, 0, "1", "Task + starting state", "tasks.py · fixture, ticket id", False),
    "runner": (1, 0, "", "Runner", "runner.py · at most 10 turns", False),
    "agent": (2, 0, "2", "Agent", "Ollama model, or a script", False),
    "trace": (0, 1, "6", "Episode trace", "turns · calls · results", False),
    "env": (1, 1, "4", "7 tools · Environment.call", "validate → policy → 1 txn", True),
    "edb": (2, 1, "5", "SQLite, one per episode", "state + append-only call log", False),
    "eval": (1, 2, "7", "Evaluator", "10 criteria · violations", True),
    "bench": (0, 2, "8", "Results + benchmark", "k / n · Wilson 95% · API", False),
}


def j(v: float, a: float = 1.3) -> float:
    return v + rnd.uniform(-a, a)


def esc(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def stroke(x1: float, y1: float, x2: float, y2: float, a: float = 1.2) -> str:
    """One slightly bowed line, the building block of the sketch look."""
    mx, my = (x1 + x2) / 2, (y1 + y2) / 2
    return f"M{j(x1, a):.1f} {j(y1, a):.1f} Q{j(mx, a * 2):.1f} {j(my, a * 2):.1f} {j(x2, a):.1f} {j(y2, a):.1f}"


def rough_rect(x: float, y: float, w: float, h: float, color: str, *, fill: str = "", passes: int = 2,
               dash: str = "", width: float = 1.4) -> str:
    edges = [(x, y, x + w, y), (x + w, y, x + w, y + h), (x + w, y + h, x, y + h), (x, y + h, x, y)]
    d = " ".join(stroke(*e) for _ in range(passes) for e in edges)
    bg = f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{fill}"/>' if fill else ""
    da = f' stroke-dasharray="{dash}"' if dash else ""
    return f'{bg}<path d="{d}" fill="none" stroke="{color}" stroke-width="{width}" stroke-linecap="round"{da}/>'


def badge(cx: float, cy: float, n: str, color: str = INK) -> str:
    return (f'<circle cx="{cx}" cy="{cy}" r="11" fill="{color}"/>'
            f'<text x="{cx}" y="{cy + 4}" class="n" text-anchor="middle">{n}</text>')


def node(k: str) -> str:
    c, r, n, title, sub, acc = NODES[k]
    x, y = COL[c], ROW[r]
    out = rough_rect(x, y, NW, NH, ACCENT if acc else INK, fill="#eef0fb" if acc else "#ffffff")
    tx = x + 18
    if n:
        out += badge(x + 2, y + 2, n, ACCENT if acc else INK)
    out += f'<text x="{tx}" y="{y + 27}" class="t">{esc(title)}</text>'
    out += f'<text x="{tx}" y="{y + 47}" class="s">{esc(sub)}</text>'
    return out


def side(k: str, s: str, off: float = 0) -> tuple[float, float]:
    c, r = NODES[k][:2]
    x, y = COL[c], ROW[r]
    return {"r": (x + NW, y + NH / 2 + off), "l": (x, y + NH / 2 + off),
            "t": (x + NW / 2 + off, y), "b": (x + NW / 2 + off, y + NH)}[s]


def arrow(a: tuple[float, float], b: tuple[float, float], label: str = "", *, n: str = "", acc: bool = False,
          lx: float = 0, ly: float = -9, anchor: str = "middle") -> str:
    (x1, y1), (x2, y2) = a, b
    color = ACCENT if acc else MUTED
    ang = math.atan2(y2 - y1, x2 - x1)
    head = " ".join(stroke(x2, y2, x2 - 11 * math.cos(ang + s), y2 - 11 * math.sin(ang + s), 0.6)
                    for s in (0.45, -0.45))
    out = (f'<path d="{stroke(x1, y1, x2, y2, 0.8)} {head}" fill="none" stroke="{color}" '
           f'stroke-width="1.5" stroke-linecap="round"/>')
    if label:
        tx, ty = (x1 + x2) / 2 + lx, (y1 + y2) / 2 + ly
        cls = f'e{" a" if acc else ""}'
        if n:  # badge then text, centred as one group
            x0 = tx - (22 + len(label) * 6.4) / 2
            out += badge(x0 + 10, ty - 4, n, color)
            out += f'<text x="{x0 + 26}" y="{ty}" class="{cls}">{esc(label)}</text>'
        else:
            out += f'<text x="{tx}" y="{ty}" class="{cls}" text-anchor="{anchor}">{esc(label)}</text>'
    return out


def region(c0: int, r0: int, c1: int, r1: int, label: str, *, above: bool = True, acc: bool = False) -> str:
    pad = 16
    x, y = COL[c0] - pad, ROW[r0] - pad
    w, h = COL[c1] + NW + pad - x, ROW[r1] + NH + pad - y
    ly = y - 9 if above else y + h + 18
    return (rough_rect(x, y, w, h, ACCENT if acc else FAINT, passes=1, dash="5 6", width=1.1)
            + f'<text x="{x + 4}" y="{ly}" class="r{" a" if acc else ""}">{esc(label)}</text>')


parts = [
    region(2, 0, 2, 0, "model boundary: returns text or {name, arguments}"),
    region(1, 1, 2, 1, "state boundary: only Environment.call writes the episode database", above=False, acc=True),
    region(0, 2, 1, 2, "after the episode: pure functions over stored data, no LLM judge", above=False),
    *[node(k) for k in NODES],
    arrow(side("task", "r"), side("runner", "l"), "ticket id"),
    arrow(side("runner", "r", -12), side("agent", "l", -12), "messages"),
    arrow(side("agent", "l", 12), side("runner", "r", 12), "tool call", n="3", ly=22),
    arrow(side("runner", "b", -40), side("env", "t", -40), "call", lx=-10, ly=4, anchor="end"),
    arrow(side("env", "t", 40), side("runner", "b", 40), "result or error", lx=10, ly=4, anchor="start"),
    arrow(side("env", "r"), side("edb", "l"), "BEGIN…COMMIT", acc=True),
    arrow((COL[1] + 30, ROW[0] + NH), (COL[0] + NW - 30, ROW[1]), "every turn and call", lx=-4, ly=-6,
          anchor="end"),
    arrow(side("trace", "b", -50), side("bench", "t", -50), "stored", lx=-8, ly=4, anchor="end"),
    arrow(side("trace", "b", 50), (COL[1] + 20, ROW[2]), "tool outcomes", lx=8, ly=-4, anchor="start"),
    arrow(side("edb", "b", -60), (COL[1] + NW - 10, ROW[2]), "before + after state", lx=14, ly=4,
          anchor="start"),
    arrow(side("eval", "l"), side("bench", "r"), "verdict"),
]

ALT = ("How a RefundGym episode runs. 1: a task supplies a ticket id and a seeded starting database. 2: the runner "
       "sends messages to the agent, a local model or a script. 3: the agent answers with a tool call. 4: "
       "Environment.call validates it, applies the refund policy and runs it in one transaction. 5: only that "
       "function writes the per-episode database and its append-only call log. 6: the runner records every turn, "
       "call and result. 7: the evaluator grades the before and after state and the tool outcomes. 8: trace and "
       "verdict are stored together, and the benchmark aggregates them.")

svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" \
aria-label="{ALT}">
<style>
 .t{{font:600 15px {FONT};fill:{INK}}}
 .s{{font:12px {MONO};fill:{MUTED}}}
 .e{{font:12px {FONT};fill:{MUTED}}}
 .r{{font:12px {FONT};fill:{FAINT}}}
 .n{{font:700 12px {FONT};fill:#fff}}
 .a{{fill:{ACCENT}}}
</style>
<rect width="100%" height="100%" rx="12" fill="{PAPER}"/>
{chr(10).join(parts)}
</svg>
"""

if __name__ == "__main__":
    Path(__file__).resolve().parent.parent.joinpath("docs/architecture.svg").write_text(svg)
