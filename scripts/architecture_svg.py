"""Generate docs/architecture.svg: a hand-drawn diagram of how the system works.

Edit NODES and EDGES below, then rerun this script. Needs fonttools (`pip install fonttools`).
Text is drawn as outlines in Virgil, Excalidraw's handwriting font (SIL OFL, scripts/fonts/), so the
SVG looks the same everywhere. Strokes are jittered with a fixed seed, so reruns match.
"""

import math
import random
from pathlib import Path

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont

TITLE = "RefundGym: how an episode gets graded"
THEME = {"bg": "#0b0b0d", "ink": "#f1f1ef", "muted": "#b9b9b4", "accent": "#b197fc"}
W, H = 1080, 630
FOOTER = "Graded on the final database. Blocked attempts still count as violations. No LLM judge."

NODES = [
    {"kind": "box", "x": 40, "y": 270, "w": 190, "h": 96, "title": "Task", "sub": ["a ticket and its", "starting state"]},
    {"kind": "box", "x": 270, "y": 270, "w": 200, "h": 96, "title": "Runner", "sub": ["max 10 model turns", "records every turn"]},
    {"kind": "box", "x": 270, "y": 110, "w": 200, "h": 96, "title": "Agent", "sub": ["local LLM via Ollama", "or a scripted baseline"], "dash": True},
    {"kind": "group", "x": 560, "y": 110, "w": 250, "h": 460, "title": "Environment", "sub": ["one SQLite file per episode"]},
    {"kind": "box", "x": 585, "y": 190, "w": 200, "h": 76, "title": "Event log", "sub": ["append-only"]},
    {"kind": "box", "x": 585, "y": 290, "w": 200, "h": 96, "title": "Environment.call", "sub": ["validate, policy,", "one transaction"], "accent": True},
    {"kind": "box", "x": 585, "y": 430, "w": 200, "h": 96, "title": "SQLite", "sub": ["orders, refunds,", "tickets"]},
    {"kind": "box", "x": 890, "y": 430, "w": 160, "h": 96, "title": "Evaluator", "sub": ["final DB vs", "expected state"], "accent": True},
    {"kind": "box", "x": 890, "y": 250, "w": 160, "h": 96, "title": "Verdict", "sub": ["pass / fail", "+ violations"]},
]

EDGES = [
    {"points": [(230, 318), (270, 318)]},
    {"points": [(340, 270), (340, 206)], "label": "prompt + 7 tools", "at": (332, 243), "anchor": "end"},
    {"points": [(400, 206), (400, 270)], "label": "tool call", "at": (408, 243), "anchor": "start"},
    {"points": [(470, 308), (585, 308)], "label": "call", "at": (514, 300)},
    {"points": [(585, 350), (470, 350)], "label": "result", "at": (514, 370)},
    {"points": [(685, 290), (685, 266)]},
    {"points": [(685, 386), (685, 430)], "label": "commit", "at": (725, 413)},
    {"points": [(785, 478), (890, 478)], "label": "final state", "at": (850, 503), "accent": True},
    {"points": [(970, 430), (970, 346)], "label": "10 criteria", "at": (978, 393), "anchor": "start"},
]


FONT = Path(__file__).resolve().parent / "fonts" / "Virgil.ttf"  # SIL OFL 1.1, see fonts/OFL.txt


class Hand:
    """Virgil text drawn as outlines: each glyph defined once, reused with <use>."""

    def __init__(self) -> None:
        font = TTFont(FONT)
        self.glyphs = font.getGlyphSet()
        self.cmap = font.getBestCmap()
        self.hmtx = font["hmtx"]
        self.upm = font["head"].unitsPerEm
        self.used: dict[str, str] = {}

    def width(self, text: str, size: float) -> float:
        return sum(self.hmtx[self.cmap[ord(c)]][0] for c in text) * size / self.upm

    def text(self, text: str, x: float, y: float, size: float, fill: str, anchor: str = "middle") -> str:
        missing = [c for c in text if ord(c) not in self.cmap]
        assert not missing, f"Virgil has no glyph for {missing!r} in {text!r}"
        x -= {"start": 0, "middle": 0.5, "end": 1}[anchor] * self.width(text, size)
        s = size / self.upm
        uses, adv = [], 0
        for c in text:
            name = self.cmap[ord(c)]
            if c != " ":
                uses.append(f'<use href="#{self.used.setdefault(name, f"g{len(self.used)}")}" x="{adv}"/>')
            adv += self.hmtx[name][0]
        return f'<g fill="{fill}" transform="translate({x:.1f} {y:.1f}) scale({s:.5f} {-s:.5f})">{"".join(uses)}</g>'

    def defs(self) -> str:
        out = []
        for name, gid in self.used.items():
            pen = SVGPathPen(self.glyphs, ntos=lambda v: str(round(v)))
            self.glyphs[name].draw(pen)
            out.append(f'<path id="{gid}" d="{pen.getCommands()}"/>')
        return f"<defs>{''.join(out)}</defs>"


def _stroke(x1: float, y1: float, x2: float, y2: float, rnd: random.Random, rough: float = 1.0) -> str:
    """A rough.js-style stroke: a cubic that bows slightly off the straight line."""
    length = math.hypot(x2 - x1, y2 - y1)
    off = min(1.4, length / 40) * rough
    bow = rough * min(length, 300) / 200

    def j() -> float:
        return rnd.uniform(-off, off)

    mx, my = bow * (y2 - y1) / max(length, 1) * 3, bow * (x1 - x2) / max(length, 1) * 3
    d = rnd.uniform(0.2, 0.4)
    return (f"M{x1 + j():.1f} {y1 + j():.1f}C{x1 + (x2 - x1) * d + mx + j():.1f} {y1 + (y2 - y1) * d + my + j():.1f} "
            f"{x1 + (x2 - x1) * 2 * d + mx + j():.1f} {y1 + (y2 - y1) * 2 * d + my + j():.1f} {x2 + j():.1f} {y2 + j():.1f}")


def _path(d: str, color: str, width: float, dash: bool) -> str:
    da = ' stroke-dasharray="6 6"' if dash else ""
    return (f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{width}" stroke-linecap="round" '
            f'stroke-linejoin="round"{da}/>')


def rough_line(x1: float, y1: float, x2: float, y2: float, rnd: random.Random, color: str, width: float = 1.5,
               dash: bool = False) -> str:
    passes = 1 if dash else 2  # Excalidraw draws solid strokes twice
    return _path("".join(_stroke(x1, y1, x2, y2, rnd, 1 - 0.4 * i) for i in range(passes)), color, width, dash)


def rough_rect(x: float, y: float, w: float, h: float, rnd: random.Random, color: str, width: float = 1.8,
               dash: bool = False, r: float = 10) -> str:
    """Rounded rectangle drawn by hand: jittered corners, two passes unless dashed."""
    out = []
    for i in range(1 if dash else 2):
        j = lambda: rnd.uniform(-1.3, 1.3)  # noqa: E731
        out.append(f"M{x + r + j():.1f} {y + j():.1f}L{x + w - r + j():.1f} {y + j():.1f}"
                   f"Q{x + w + j():.1f} {y + j():.1f} {x + w + j():.1f} {y + r + j():.1f}"
                   f"L{x + w + j():.1f} {y + h - r + j():.1f}Q{x + w + j():.1f} {y + h + j():.1f} {x + w - r + j():.1f} {y + h + j():.1f}"
                   f"L{x + r + j():.1f} {y + h + j():.1f}Q{x + j():.1f} {y + h + j():.1f} {x + j():.1f} {y + h - r + j():.1f}"
                   f"L{x + j():.1f} {y + r + j():.1f}Q{x + j():.1f} {y + j():.1f} {x + r + j() + i * 3:.1f} {y + j():.1f}")
    return _path("".join(out), color, width, dash)


def svg() -> str:
    rnd = random.Random(11)
    hand = Hand()
    bg, ink, muted, accent = THEME["bg"], THEME["ink"], THEME["muted"], THEME["accent"]
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" '
           f'aria-label="{TITLE}">', f'<rect width="{W}" height="{H}" fill="{bg}"/>']
    out.append(hand.text(TITLE, 40, 62, 32, ink, "start"))
    tw = hand.width(TITLE, 32)
    out.append(rough_line(36, 80, 40 + tw + 70, 79, rnd, ink, 1.6))
    for n in NODES:
        kind, x, y, w, h = n["kind"], n["x"], n["y"], n["w"], n["h"]
        color = accent if n.get("accent") else ink
        title, sub = n.get("title", ""), n.get("sub", [])
        if kind in ("box", "group"):
            out.append(rough_rect(x, y, w, h, rnd, color, 1.8, (kind == "group" and not n.get("solid")) or n.get("dash", False)))
            size, top = (24, y + 40) if kind == "group" else (21, y + h / 2 - 7 * len(sub) + (4 if sub else 7))
            for line in [title] + sub:
                assert hand.width(line, size) <= w - 16, f"too wide for its box: {line!r}"
                out.append(hand.text(line, x + w / 2, top, size, color if line == title else muted))
                top, size = top + (26 if line == title else 20), 15
        elif kind == "text":  # free lines, centred
            for i, line in enumerate(sub):
                out.append(hand.text(line, x + w / 2, y + i * 24, 16, muted))
    for e in EDGES:
        color = accent if e.get("accent") else ink
        pts = e["points"]
        for (ax, ay), (bx, by) in zip(pts, pts[1:]):
            out.append(rough_line(ax, ay, bx, by, rnd, color, 1.5, e.get("dash", False)))
        ends = [(pts[-2], pts[-1])] + ([(pts[1], pts[0])] if e.get("both") else [])
        for (ax, ay), (bx, by) in ends:
            ang = math.atan2(by - ay, bx - ax)
            for turn in (2.7, -2.7):
                out.append(rough_line(bx, by, bx + 10 * math.cos(ang + turn), by + 10 * math.sin(ang + turn), rnd, color, 1.5))
        if e.get("label"):
            lx, ly = e["at"]
            anchor = e.get("anchor", "middle")
            wl = hand.width(e["label"], 15)
            left = lx - {"start": 0, "middle": 0.5, "end": 1}[anchor] * wl
            out.append(f'<rect x="{left - 4:.1f}" y="{ly - 13}" width="{wl + 8:.1f}" height="18" fill="{bg}"/>')
            out.append(hand.text(e["label"], lx, ly, 15, muted, anchor))
    if FOOTER:
        assert hand.width(FOOTER, 15) <= W - 60, "footer too wide"
        out.append(hand.text(FOOTER, W / 2, H - 26, 15, muted))
    out.append(hand.defs())
    out.append("</svg>")
    return "\n".join(out) + "\n"


if __name__ == "__main__":
    Path(__file__).resolve().parent.parent.joinpath("docs/architecture.svg").write_text(svg())
