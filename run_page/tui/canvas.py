"""A cell-based drawing surface and the widget base class that displays it."""

from __future__ import annotations

from collections.abc import Callable
from functools import lru_cache

from rich.cells import cell_len
from rich.segment import Segment
from rich.style import Style
from textual import events
from textual.strip import Strip
from textual.widget import Widget

from . import theme as T

_VBLOCKS = " ▁▂▃▄▅▆▇█"

# 3x5 pixel glyphs, drawn two pixels per cell with half blocks.
_FONT = {
    "0": "###/#.#/#.#/#.#/###",
    "1": ".#./##./.#./.#./###",
    "2": "###/..#/###/#../###",
    "3": "###/..#/.##/..#/###",
    "4": "#.#/#.#/###/..#/..#",
    "5": "###/#../###/..#/###",
    "6": "###/#../###/#.#/###",
    "7": "###/..#/..#/.#./.#.",
    "8": "###/#.#/###/#.#/###",
    "9": "###/#.#/###/..#/###",
    ".": "././././#",
    ",": "./././#/#",
    ":": "./#/./#/.",
    " ": "././././.",
    "-": ".../.../###/.../...",
    "–": ".../.../###/.../...",
    "k": "#../#.#/##./#.#/#.#",
    "h": "#../#../###/#.#/#.#",
    "m": "...../...../#####/#.#.#/#.#.#",
}
_GLYPHS = {k: v.split("/") for k, v in _FONT.items()}


@lru_cache(maxsize=16384)
def _style(fg: str, bg: str, bold: bool) -> Style:
    return Style(color=fg, bgcolor=bg, bold=bold)


@lru_cache(maxsize=4096)
def _cw(ch: str) -> int:
    return 1 if " " <= ch < "\x7f" or "▀" <= ch <= "⣿" else cell_len(ch)


def clean(text: str | None) -> str:
    """Drop control characters so user data cannot break the layout."""
    if not text:
        return ""
    if text.isprintable():
        return text
    return "".join(c if c.isprintable() else " " for c in text)


def width_of(text: str) -> int:
    return len(text) if text.isascii() else cell_len(text)


def truncate(text: str, width: int) -> str:
    if width <= 0:
        return ""
    if width_of(text) <= width:
        return text
    out, used = [], 0
    for ch in text:
        w = _cw(ch)
        if used + w > width - 1:
            break
        out.append(ch)
        used += w
    return "".join(out).rstrip() + "…"


def big_width(text: str) -> int:
    return max(0, sum(len(_GLYPHS.get(c, _GLYPHS[" "])[0]) + 1 for c in text) - 1)


class Canvas:
    """Mutable grid of styled terminal cells with clickable regions."""

    def __init__(self, width: int, height: int, bg: str = T.BG) -> None:
        self.w = max(0, width)
        self.h = max(0, height)
        self.bg = bg
        self.ch = [[" "] * self.w for _ in range(self.h)]
        self.fg = [[T.TEXT] * self.w for _ in range(self.h)]
        self.bgs = [[bg] * self.w for _ in range(self.h)]
        self.bold = [[False] * self.w for _ in range(self.h)]
        self.hits: list[tuple[int, int, int, int, Callable[[], None]]] = []

    # ── primitives ─────────────────────────────────────────

    def _clear_wide(self, x: int, y: int) -> None:
        row = self.ch[y]
        if row[x] == "":
            row[x - 1] = " "
        elif x + 1 < self.w and row[x + 1] == "":
            row[x + 1] = " "

    def put(
        self,
        x: int,
        y: int,
        ch: str,
        fg: str = T.TEXT,
        bg: str | None = None,
        bold: bool = False,
    ) -> None:
        if 0 <= x < self.w and 0 <= y < self.h:
            self._clear_wide(x, y)
            self.ch[y][x] = ch
            self.fg[y][x] = fg
            self.bold[y][x] = bold
            if bg is not None:
                self.bgs[y][x] = bg

    def fill(self, x: int, y: int, w: int, h: int, bg: str) -> None:
        x0, x1 = max(0, x), min(self.w, x + w)
        if x1 <= x0:
            return
        n = x1 - x0
        for row in range(max(0, y), min(self.h, y + h)):
            self._clear_wide(x0, row)
            self._clear_wide(x1 - 1, row)
            self.ch[row][x0:x1] = [" "] * n
            self.bgs[row][x0:x1] = [bg] * n
            self.bold[row][x0:x1] = [False] * n

    def text(
        self,
        x: int,
        y: int,
        text: str,
        fg: str = T.TEXT,
        bg: str | None = None,
        bold: bool = False,
        width: int | None = None,
    ) -> int:
        """Write text and return the column after the last cell."""
        if width is not None:
            text = truncate(text, width)
        if not 0 <= y < self.h:
            return x + width_of(text)
        for ch in text:
            w = _cw(ch)
            if w == 0:
                continue
            if x >= self.w:
                break
            if x >= 0 and x + w <= self.w:
                self.put(x, y, ch, fg, bg, bold)
                if w == 2:
                    self.put(x + 1, y, "", fg, bg, bold)
            x += w
        return x

    def rtext(self, right: int, y: int, text: str, fg: str = T.TEXT, **kw) -> int:
        """Write text ending just before column `right`; return its start."""
        x = right - width_of(text)
        self.text(x, y, text, fg, **kw)
        return x

    def ctext(self, x: int, y: int, w: int, text: str, fg: str = T.TEXT, **kw) -> None:
        text = truncate(text, w)
        self.text(x + (w - width_of(text)) // 2, y, text, fg, **kw)

    def spans(self, x: int, y: int, *parts: tuple, limit: int | None = None) -> int:
        """Write consecutive (text, fg[, bold]) parts."""
        end = self.w if limit is None else min(self.w, limit)
        for part in parts:
            if x >= end:
                break
            text, fg = part[0], part[1]
            bold = part[2] if len(part) > 2 else False
            x = self.text(x, y, text, fg, bold=bold, width=end - x)
        return x

    def hit(self, x: int, y: int, w: int, h: int, action: Callable[[], None]) -> None:
        self.hits.append((x, y, w, h, action))

    def action_at(self, x: int, y: int) -> Callable[[], None] | None:
        for hx, hy, w, h, action in reversed(self.hits):
            if hx <= x < hx + w and hy <= y < hy + h:
                return action
        return None

    def blit(self, other: Canvas, x: int, y: int, top: int = 0, rows: int = -1):
        rows = other.h - top if rows < 0 else rows
        n = max(0, min(other.w, self.w - x))
        for i in range(rows):
            sy, dy = top + i, y + i
            if not (0 <= sy < other.h and 0 <= dy < self.h):
                continue
            self.ch[dy][x : x + n] = other.ch[sy][:n]
            self.fg[dy][x : x + n] = other.fg[sy][:n]
            self.bgs[dy][x : x + n] = other.bgs[sy][:n]
            self.bold[dy][x : x + n] = other.bold[sy][:n]
        for hx, hy, w, h, action in other.hits:
            y0, y1 = max(hy, top), min(hy + h, top + rows)
            if y1 > y0:
                self.hits.append((hx + x, y0 - top + y, w, y1 - y0, action))

    # ── components ─────────────────────────────────────────

    def card(self, x: int, y: int, w: int, h: int, bg: str = T.CARD) -> None:
        """Filled panel whose first and last rows are half-height edges."""
        if w <= 0 or h <= 0:
            return
        if h < 3:
            self.fill(x, y, w, h, bg)
            return
        for cx in range(x, x + w):
            self.put(cx, y, "▄", bg)
            self.put(cx, y + h - 1, "▀", bg)
        self.fill(x, y + 1, w, h - 2, bg)

    def heading(
        self, x: int, y: int, w: int, title: str, note: str = "", color: str = T.ACCENT
    ) -> None:
        self.put(x, y, "▍", color)
        end = self.text(x + 2, y, title, T.BRIGHT, bold=True, width=w - 2)
        if note and end + width_of(note) + 2 <= x + w:
            self.rtext(x + w, y, note, T.MUTED)

    def badge(self, x: int, y: int, text: str, color: str, solid: bool = False) -> int:
        bg = color if solid else T.mix(T.CARD, color, 0.2)
        fg = T.ON_ACCENT if solid else color
        return self.text(x, y, f" {text} ", fg, bg, bold=True)

    def hline(self, x: int, y: int, w: int, fg: str = T.LINE, ch: str = "─") -> None:
        for cx in range(x, x + w):
            self.put(cx, y, ch, fg)

    def meter(
        self,
        x: int,
        y: int,
        w: int,
        frac: float,
        color: str,
        track: str | None = T.LINE,
        start: str | None = None,
    ) -> None:
        """Slim horizontal meter with half-cell precision."""
        if w <= 0:
            return
        halves = round(max(0.0, min(1.0, frac)) * w * 2)
        if frac > 0:
            halves = max(halves, 1)
        for i in range(w):
            part = halves - i * 2
            c = T.mix(start, color, i / max(1, w - 1)) if start else color
            if part >= 2:
                self.put(x + i, y, "━", c)
            elif part == 1:
                self.put(x + i, y, "╸", c)
            elif track:
                self.put(x + i, y, "─", track)

    def vbar(
        self,
        x: int,
        bottom: int,
        w: int,
        h: int,
        frac: float,
        color: str,
        start: str | None = None,
    ) -> None:
        """Vertical bar growing up from row `bottom`."""
        eighths = round(max(0.0, min(1.0, frac)) * h * 8)
        if frac > 0:
            eighths = max(eighths, 1)
        for i in range(h):
            part = max(0, min(8, eighths - i * 8))
            if not part:
                break
            c = T.mix(start, color, (i + 0.5) / max(1, h)) if start else color
            for cx in range(x, x + w):
                self.put(cx, bottom - i, _VBLOCKS[part], c)

    def sparkline(
        self, x: int, y: int, w: int, h: int, values: list[float], color: str
    ) -> None:
        if not values or w <= 0:
            return
        n = len(values)
        cols = min(w, n)
        sampled = []
        for i in range(cols):
            chunk = values[i * n // cols : max(i * n // cols + 1, (i + 1) * n // cols)]
            sampled.append(sum(chunk))
        peak = max(sampled) or 1
        for i, v in enumerate(sampled):
            if v > 0:
                self.vbar(
                    x + i,
                    y + h - 1,
                    1,
                    h,
                    v / peak,
                    color,
                    T.mix(T.CARD, color, 0.35),
                )
            else:
                self.put(x + i, y + h - 1, "▁", T.LINE)

    def big(
        self,
        x: int,
        y: int,
        text: str,
        color: str,
        end: str | None = None,
    ) -> int:
        """Draw text in a 3-row pixel font; return the column after it."""
        total = max(1, big_width(text) - 1)
        x0 = x
        for ch in text:
            glyph = _GLYPHS.get(ch, _GLYPHS[" "]) + ["." * 5]
            for i in range(len(glyph[0])):
                c = T.mix(color, end, (x + i - x0) / total) if end else color
                for row in range(3):
                    top = glyph[row * 2][i] == "#"
                    low = glyph[row * 2 + 1][i] == "#"
                    if top or low:
                        g = "█" if top and low else ("▀" if top else "▄")
                        self.put(x + i, y + row, g, c)
            x += len(glyph[0]) + 1
        return x - 1

    def scrollbar(self, x: int, y: int, h: int, offset: int, total: int) -> None:
        if total <= h or h <= 0:
            return
        size = max(1, round(h * h / total))
        pos = round((h - size) * offset / max(1, total - h))
        for i in range(h):
            on = pos <= i < pos + size
            self.put(x, y + i, "┃" if on else "│", T.MUTED if on else T.LINE)

    # ── output ─────────────────────────────────────────────

    def strip(self, y: int) -> Strip:
        segs: list[Segment] = []
        ch, fg, bg, bold = self.ch[y], self.fg[y], self.bgs[y], self.bold[y]
        x = 0
        while x < self.w:
            key = (fg[x] if ch[x] != " " else None, bg[x], bold[x])
            start = x
            x += 1
            while x < self.w and bg[x] == key[1]:
                if ch[x] != " ":
                    if key[0] is None:
                        key = (fg[x], key[1], bold[x])
                    elif fg[x] != key[0] or bold[x] != key[2]:
                        break
                x += 1
            segs.append(
                Segment("".join(ch[start:x]), _style(key[0] or T.TEXT, key[1], key[2]))
            )
        return Strip(segs, self.w)


class Surface(Widget):
    """Widget that paints itself onto a Canvas and dispatches clicks."""

    ALLOW_SELECT = False
    DEFAULT_CSS = f"Surface {{ background: {T.BG}; width: 1fr; height: 1fr; }}"

    def __init__(self, **kwargs) -> None:
        super().__init__(**kwargs)
        self._canvas: Canvas | None = None
        self._strips: dict[int, Strip] = {}

    def paint(self, c: Canvas) -> None:
        raise NotImplementedError

    def repaint(self) -> None:
        self._canvas = None
        self._strips = {}
        self.refresh()

    def _get_canvas(self) -> Canvas:
        w, h = self.size
        if self._canvas is None or (self._canvas.w, self._canvas.h) != (w, h):
            self._canvas = Canvas(w, h)
            self._strips = {}
            if w > 0 and h > 0:
                self.paint(self._canvas)
        return self._canvas

    def render_line(self, y: int) -> Strip:
        c = self._get_canvas()
        if y >= c.h:
            return Strip.blank(c.w, _style(T.TEXT, T.BG, False))
        if y not in self._strips:
            self._strips[y] = c.strip(y)
        return self._strips[y]

    def on_click(self, event: events.Click) -> None:
        offset = event.get_content_offset(self)
        if offset is None:
            return
        action = self._get_canvas().action_at(offset.x, offset.y)
        if action:
            event.stop()
            action()


class ScrollSurface(Surface):
    """Surface with a simple vertical scroll offset."""

    def __init__(self, **kwargs) -> None:
        super().__init__(**kwargs)
        self.scroll_top = 0
        self.total = 0
        self.page = 1

    def scroll_by(self, delta: int) -> None:
        new = max(0, min(self.scroll_top + delta, self.total - self.page))
        if new != self.scroll_top:
            self.scroll_top = new
            self.repaint()

    def clamp(self, total: int, page: int) -> None:
        self.total, self.page = total, max(1, page)
        self.scroll_top = max(0, min(self.scroll_top, total - self.page))

    def on_mouse_scroll_down(self, event: events.MouseScrollDown) -> None:
        event.stop()
        self.scroll_by(3)

    def on_mouse_scroll_up(self, event: events.MouseScrollUp) -> None:
        event.stop()
        self.scroll_by(-3)
