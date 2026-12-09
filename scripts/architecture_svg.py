"""Generate docs/architecture.svg: how one episode flows, in three lanes.

Coordinates are laid out by hand so the diagram stays readable at README width. Edit them
here and rerun `python3 scripts/architecture_svg.py`. Colours follow the reader's light or
dark theme through a media query inside the SVG.
"""

from pathlib import Path
from xml.sax.saxutils import escape

W, H = 860, 436
BW, BH = 196, 58

STYLE = """
.box{fill:#ffffff;stroke:#d0d7de}.acc{stroke:#4b56c8;stroke-width:1.5}.dash{stroke-dasharray:4 3}
.t{fill:#1f2328;font:600 13px -apple-system,"Segoe UI",Helvetica,Arial,sans-serif}
.s{fill:#59636e;font:11px ui-monospace,"SF Mono",Menlo,Consolas,monospace}
.l{fill:#59636e;font:11.5px -apple-system,"Segoe UI",Helvetica,Arial,sans-serif}
.lane{fill:#8c959f;font:600 10.5px -apple-system,"Segoe UI",Helvetica,Arial,sans-serif;letter-spacing:.06em}
.lane,.l{paint-order:stroke;stroke:#ffffff;stroke-width:5px;stroke-linejoin:round}.rule{stroke:#e5e7eb}.w{fill:none;stroke:#8c959f;stroke-width:1.25}.ah{fill:#8c959f}
.wa{stroke:#4b56c8}.aha{fill:#4b56c8}
@media (prefers-color-scheme:dark){.box{fill:#161b22;stroke:#3d444d}.acc{stroke:#8b91f9}
.t{fill:#e6edf3}.s,.l{fill:#9198a1}.lane{fill:#6e7681}.lane,.l{stroke:#0d1117}.rule{stroke:#262c36}.w{stroke:#6e7681}
.ah{fill:#6e7681}.wa{stroke:#8b91f9}.aha{fill:#8b91f9}}
"""

LANES = [  # (label, y of the rule above the lane)
    ("EPISODE LOOP · DASHED = MODEL", 0),
    ("EXECUTION · ONE WRITER", 150),
    ("AFTER THE EPISODE · NO LLM JUDGE", 300),
]

# id: (x, y, title, subtitle, style)
BOXES = {
    "task": (40, 52, "Task fixture", "seed · expected state", ""),
    "runner": (310, 52, "Runner", "≤ 10 model turns", ""),
    "agent": (624, 52, "Agent", "Ollama model or script", "dash"),
    "trace": (40, 202, "Episode trace", "turns · calls · results", ""),
    "env": (310, 202, "Environment.call · 7 tools", "validate → policy → 1 txn", "acc"),
    "db": (624, 202, "Episode SQLite", "state + append-only log", ""),
    "eval": (310, 352, "Evaluator", "10 criteria · violations", "acc"),
    "report": (624, 352, "Run report", "k / n · Wilson 95%", ""),
}

# (points, label, label x, label y, anchor, accent)
WIRES = [
    ([(236, 81), (310, 81)], "ticket id", 273, 74, "middle", False),
    ([(506, 70), (624, 70)], "prompt + tools", 565, 63, "middle", False),
    ([(624, 94), (506, 94)], "tool call / reply", 565, 108, "middle", False),
    ([(390, 110), (390, 202)], "call", 383, 160, "end", False),
    ([(426, 202), (426, 110)], "ok · rejected · invalid", 433, 160, "start", False),
    ([(506, 231), (624, 231)], "commit / rollback", 565, 224, "middle", True),
    ([(330, 110), (330, 128), (138, 128), (138, 202)], "every turn", 234, 121, "middle", False),
    ([(138, 260), (138, 381), (310, 381)], "tool outcomes", 224, 374, "middle", False),
    ([(722, 260), (722, 324), (470, 324), (470, 352)], "before + after state", 596, 317, "middle", False),
    ([(506, 381), (624, 381)], "verdict", 565, 374, "middle", False),
]


def svg() -> str:
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" '
           'role="img" aria-label="RefundGym architecture">',
           f"<style>{STYLE}</style>",
           '<defs><marker id="a" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" '
           'orient="auto"><path class="ah" d="M0 0L8 4L0 8z"/></marker>'
           '<marker id="aa" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" '
           'orient="auto"><path class="aha" d="M0 0L8 4L0 8z"/></marker></defs>']
    for _, y in LANES:
        if y:
            out.append(f'<line class="rule" x1="24" y1="{y}" x2="{W - 24}" y2="{y}"/>')
    for pts, label, lx, ly, anchor, acc in WIRES:
        d = " ".join(f"{x},{y}" for x, y in pts)
        out.append(f'<polyline class="w{" wa" if acc else ""}" points="{d}" '
                   f'marker-end="url(#{"aa" if acc else "a"})"/>')
        out.append(f'<text class="l" x="{lx}" y="{ly}" text-anchor="{anchor}">{escape(label)}</text>')
    for label, y in LANES:  # after the wires, so the label halo masks any wire crossing it
        out.append(f'<text class="lane" x="40" y="{y + 30}">{escape(label)}</text>')
    for x, y, title, sub, style in BOXES.values():
        assert len(title) <= 26 and len(sub) <= 26, (title, sub)  # fits a 196 px box
        out.append(f'<rect class="box {style}" x="{x}" y="{y}" width="{BW}" height="{BH}" rx="6"/>')
        out.append(f'<text class="t" x="{x + 14}" y="{y + 24}">{escape(title)}</text>')
        out.append(f'<text class="s" x="{x + 14}" y="{y + 43}">{escape(sub)}</text>')
    out.append("</svg>")
    return "\n".join(out) + "\n"


if __name__ == "__main__":
    Path(__file__).resolve().parent.parent.joinpath("docs/architecture.svg").write_text(svg())
