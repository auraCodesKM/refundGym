"""Generate docs/architecture.svg. Hand-laid so the README diagram stays readable; edit coordinates here."""

from pathlib import Path

NW, NH = 188, 58
X = [30, 336, 642, 948]  # column x positions; 118 px gaps hold the edge labels
Y = {"model": 52, "run": 186, "grade": 330, "view": 446}
W, H = X[3] + NW + 30, 540

nodes = {  # id: (x, y, title, subtitle, style)
    "agents": (X[1], Y["model"], "agents.py", "Ollama agent · baselines", ""),
    "ollama": (X[2], Y["model"], "Ollama", "local /api/chat + tools", "ext"),
    "start": (X[0], Y["run"], "Start an episode", "CLI run · bench · Arena", "edge"),
    "runner": (X[1], Y["run"], "runner.py", "bounded loop · trace", ""),
    "env": (X[2], Y["run"], "env.py", "7 tools · policy · txn", "key"),
    "edb": (X[3], Y["run"], "envs/<id>.sqlite", "per-episode database", "db"),
    "eval": (X[1], Y["grade"], "evaluator.py", "deterministic, on state", "key"),
    "store": (X[2], Y["grade"], "refundgym.sqlite", "episodes · runs · items", "db"),
    "met": (X[3], Y["grade"], "metrics.py", "k/n · Wilson 95% CI", ""),
    "view": (X[3], Y["view"], "api.py → Web UI", "report · drill-down", "edge"),
}


def esc(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def box(k: str) -> str:
    x, y, t, s, st = nodes[k]
    stroke = {"key": "#5e6ad2", "ext": "#62666d", "edge": "#62666d"}.get(st, "#34343a")
    dash = ' stroke-dasharray="4 3"' if st in ("ext", "edge") else ""
    fill = "#0f1011" if st in ("ext", "edge") else "#18191a"
    rx = 14 if st == "db" else 8
    return (f'<rect x="{x}" y="{y}" width="{NW}" height="{NH}" rx="{rx}" fill="{fill}" stroke="{stroke}" '
            f'stroke-width="1.25"{dash}/>\n<text x="{x + 14}" y="{y + 24}" class="t">{esc(t)}</text>\n'
            f'<text x="{x + 14}" y="{y + 43}" class="s">{esc(s)}</text>')


def pt(k: str, side: str) -> tuple[float, float]:
    x, y = nodes[k][:2]
    return {"r": (x + NW, y + NH / 2), "l": (x, y + NH / 2), "t": (x + NW / 2, y), "b": (x + NW / 2, y + NH)}[side]


def arrow(a: tuple[float, float], b: tuple[float, float], label: str = "", *, dx: float = 0,
          accent: bool = False, side: str = "") -> str:
    (x1, y1), (x2, y2) = a, b
    x1, x2 = x1 + dx, x2 + dx
    col, m = ("#828fff", "acc") if accent else ("#8a8f98", "arr")
    out = f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{col}" stroke-width="1.4" marker-end="url(#{m})"/>'
    if label:
        cls = "e a" if accent else "e"
        if side:  # vertical arrow: label beside it
            tx, anchor = (x1 + 8, "start") if side == "right" else (x1 - 8, "end")
            out += f'\n<text x="{tx}" y="{(y1 + y2) / 2 + 4}" class="{cls}" text-anchor="{anchor}">{esc(label)}</text>'
        else:
            out += f'\n<text x="{(x1 + x2) / 2}" y="{y1 - 8}" class="{cls}" text-anchor="middle">{esc(label)}</text>'
    return out


def region(x: float, y: float, w: float, h: float, label: str, label_y: float, accent: bool = False,
           label_x: float | None = None) -> str:
    stroke = "#2f3470" if accent else "#23252a"
    cls = "r a" if accent else "r"
    lx = x + 12 if label_x is None else label_x
    return (f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" fill="none" stroke="{stroke}" '
            f'stroke-dasharray="2 4"/>\n<text x="{lx}" y="{label_y}" class="{cls}">{esc(label)}</text>')


parts = [
    region(X[1] - 16, Y["model"] - 16, X[2] + NW - X[1] + 32, NH + 32,
           "model boundary: the agent returns only text and {name, arguments}", Y["model"] - 22),
    region(X[2] - 16, Y["run"] - 16, X[3] + NW - X[2] + 32, NH + 32,
           "state boundary: only Environment.call writes the episode database", Y["run"] + NH + 36, accent=True),
    region(X[1] - 16, Y["grade"] - 16, X[3] + NW - X[1] + 32, Y["view"] + NH - Y["grade"] + 32,
           "grading and reporting: pure functions over stored data, no LLM judge", Y["grade"] - 22,
           label_x=X[2] - 4),
    *[box(k) for k in nodes],
    arrow(pt("start", "r"), pt("runner", "l"), "task, agent"),
    arrow(pt("runner", "t"), pt("agents", "b"), "messages", dx=-40, side="left"),
    arrow(pt("agents", "b"), pt("runner", "t"), "tool calls", dx=40, side="right"),
    arrow(pt("agents", "r"), pt("ollama", "l"), "HTTP"),
    arrow(pt("runner", "r"), pt("env", "l"), "Environment.call", accent=True),
    arrow(pt("env", "r"), pt("edb", "l"), "BEGIN…COMMIT"),
    arrow(pt("runner", "b"), pt("eval", "t"), "snapshots + call log", side="right"),
    arrow(pt("eval", "r"), pt("store", "l"), "store.save"),
    arrow(pt("store", "r"), pt("met", "l"), "read"),
    arrow(pt("met", "b"), pt("view", "t"), "JSON", side="right"),
]

FONT = 'Inter,-apple-system,"Segoe UI",system-ui,sans-serif'
MONO = '"SF Mono",ui-monospace,Menlo,Consolas,monospace'
ALT = ("RefundGym architecture. The runner sends messages to the agent and receives tool calls. It passes each call "
       "to Environment.call, the only writer of the per-episode database. The evaluator grades the before and after "
       "snapshots and the call log. Episodes are stored, aggregated by metrics.py and served to the web UI.")
MARKER = ('<marker id="{id}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">'
          '<path d="M0 0L8 4L0 8z" fill="{fill}"/></marker>')
svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" \
aria-label="{ALT}">
<style>
 .t{{font:600 14px {FONT};fill:#f7f8f8}}
 .s,.e{{font:11.5px {MONO};fill:#8a8f98}}
 .r{{font:11.5px {FONT};fill:#62666d}}
 .a{{fill:#828fff}}
</style>
<defs>
 {MARKER.format(id="arr", fill="#8a8f98")}
 {MARKER.format(id="acc", fill="#828fff")}
</defs>
<rect width="100%" height="100%" rx="14" fill="#08090a"/>
<g transform="translate(0,14)">
{chr(10).join(parts)}
</g>
</svg>
"""

if __name__ == "__main__":
    Path(__file__).resolve().parent.parent.joinpath("docs/architecture.svg").write_text(svg)
