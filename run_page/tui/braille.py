"""Braille canvas and route rendering for the TUI maps."""

from __future__ import annotations

import math
from collections import defaultdict
from functools import lru_cache
from itertools import pairwise

import polyline

from . import theme as T
from .canvas import Canvas, width_of

# Braille dot bit patterns — (col, row) in a 2x4 grid
_DOT_BITS = {
    (0, 0): 0x01,
    (0, 1): 0x02,
    (0, 2): 0x04,
    (0, 3): 0x40,
    (1, 0): 0x08,
    (1, 1): 0x10,
    (1, 2): 0x20,
    (1, 3): 0x80,
}
_BITS = [[_DOT_BITS[(dx, dy)] for dy in range(4)] for dx in (0, 1)]

BRAILLE_BASE = 0x2800
_M_PER_DEG = 111_320.0


class BrailleCanvas:
    """A 2-dot × 4-dot-per-character canvas that keeps a value per cell."""

    def __init__(self, width_chars: int, height_chars: int):
        self.cw = max(0, width_chars)
        self.chh = max(0, height_chars)
        self.w = self.cw * 2
        self.h = self.chh * 4
        self.cells: dict[int, int] = {}
        self.value: dict[int, float] = {}

    def _set(self, x: int, y: int, v: float = 0.0) -> None:
        if 0 <= x < self.w and 0 <= y < self.h:
            i = (y >> 2) * self.cw + (x >> 1)
            self.cells[i] = self.cells.get(i, 0) | _BITS[x & 1][y & 3]
            self.value[i] = v

    def draw_line(
        self, x0: int, y0: int, x1: int, y1: int, v: float = 0.0, thick: bool = False
    ) -> None:
        if (
            max(x0, x1) < 0
            or min(x0, x1) >= self.w
            or max(y0, y1) < 0
            or min(y0, y1) >= self.h
        ):
            return
        dx = abs(x1 - x0)
        sx = 1 if x0 < x1 else -1
        dy = -abs(y1 - y0)
        sy = 1 if y0 < y1 else -1
        err = dx + dy
        while True:
            self._set(x0, y0, v)
            if thick:
                if dx >= -dy:
                    self._set(x0, y0 + 1, v)
                else:
                    self._set(x0 + 1, y0, v)
            if x0 == x1 and y0 == y1:
                break
            e2 = 2 * err
            if e2 >= dy:
                err += dy
                x0 += sx
            if e2 <= dx:
                err += dx
                y0 += sy


class Route:
    """Decoded polyline with its bounding box."""

    __slots__ = ("coords", "east", "north", "south", "west")

    def __init__(self, coords: list[tuple[float, float]]):
        self.coords = coords
        lats = [c[0] for c in coords]
        lngs = [c[1] for c in coords]
        self.south, self.north = min(lats), max(lats)
        self.west, self.east = min(lngs), max(lngs)

    @property
    def center(self) -> tuple[float, float]:
        return (self.south + self.north) / 2, (self.west + self.east) / 2


@lru_cache(maxsize=8192)
def decode_route(encoded: str | None) -> Route | None:
    if not encoded:
        return None
    try:
        coords = [
            (lat, lng)
            for lat, lng in polyline.decode(encoded)
            if -90 <= lat <= 90 and -180 <= lng <= 180 and (lat or lng)
        ]
    except Exception:  # noqa: BLE001 - malformed polylines are simply skipped
        return None
    if len(coords) < 2:
        return None
    route = Route(coords)
    if route.north - route.south < 1e-5 and route.east - route.west < 1e-5:
        return None
    return route


class Projection:
    """Fit a route into a dot grid while preserving its aspect ratio."""

    def __init__(self, route: Route, w: int, h: int, pad: float = 0.0):
        self.lat0, self.lng0 = route.center
        self.kx = max(0.05, math.cos(math.radians(self.lat0)))
        span_x = max((route.east - route.west) * self.kx, 1e-6)
        span_y = max(route.north - route.south, 1e-6)
        avail_w, avail_h = max(1.0, w - 1 - 2 * pad), max(1.0, h - 1 - 2 * pad)
        self.scale = min(avail_w / span_x, avail_h / span_y)
        self.cx, self.cy = (w - 1) / 2, (h - 1) / 2

    def __call__(self, lat: float, lng: float) -> tuple[int, int]:
        return (
            round(self.cx + (lng - self.lng0) * self.kx * self.scale),
            round(self.cy - (lat - self.lat0) * self.scale),
        )

    @property
    def metres_per_dot(self) -> float:
        return _M_PER_DEG / self.scale

    def bounds(self, w: int, h: int) -> tuple[float, float, float, float]:
        half_y = h / 2 / self.scale
        half_x = w / 2 / self.scale / self.kx
        return (
            self.lat0 - half_y,
            self.lat0 + half_y,
            self.lng0 - half_x,
            self.lng0 + half_x,
        )


def _points(route: Route, proj: Projection) -> list[tuple[int, int]]:
    pts: list[tuple[int, int]] = []
    for lat, lng in route.coords:
        p = proj(lat, lng)
        if not pts or pts[-1] != p:
            pts.append(p)
    return pts


class RouteIndex:
    """Spatial buckets over every route, used to sketch the surroundings."""

    CELL = 0.05

    def __init__(self, polylines: list[str]):
        self._pending = polylines
        self._cells: dict[tuple[int, int], list[Route]] = defaultdict(list)

    def _build(self) -> None:
        seen: set[tuple] = set()
        for encoded in self._pending:
            r = decode_route(encoded)
            if r is None or r.north - r.south > 1 or r.east - r.west > 1:
                continue
            # Skip near-duplicate loops so the backdrop stays varied and cheap.
            mid = r.coords[len(r.coords) // 2]
            key = tuple(round(v, 3) for v in (r.south, r.west, r.north, r.east, *mid))
            if key in seen:
                continue
            seen.add(key)
            lat, lng = r.center
            self._cells[(int(lat // self.CELL), int(lng // self.CELL))].append(r)
        self._pending = []

    def near(self, bounds: tuple[float, float, float, float], limit: int = 160):
        if self._pending:
            self._build()
        s, n, w, e = bounds
        y0, y1 = int(s // self.CELL) - 1, int(n // self.CELL) + 1
        x0, x1 = int(w // self.CELL) - 1, int(e // self.CELL) + 1
        if (y1 - y0) * (x1 - x0) > 400:
            return []
        found = [
            r
            for cy in range(y0, y1 + 1)
            for cx in range(x0, x1 + 1)
            for r in self._cells.get((cy, cx), ())
            if r.north >= s and r.south <= n and r.east >= w and r.west <= e
        ]
        if len(found) > limit:
            step = len(found) / limit
            found = [found[int(i * step)] for i in range(limit)]
        return found


def _nice_scale(max_m: float) -> tuple[float, str]:
    for m in (50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20):
        if m <= max_m:
            return m, f"{m // 1000} km" if m >= 1000 else f"{m} m"
    return 10, "10 m"


class RouteScene:
    """Pre-rasterised route that can be painted at any progress."""

    def __init__(
        self,
        route: Route,
        w: int,
        h: int,
        stops: tuple[str, ...],
        index: RouteIndex | None = None,
        bg: str = T.CARD,
    ):
        self.w, self.h, self.bg, self.stops = w, h, bg, stops
        self.route = route
        pad = max(4.0, min(w * 2, h * 4) * 0.1)
        self.proj = proj = Projection(route, w * 2, h * 4, pad)
        self.pts = pts = _points(route, proj)
        self.thick = w >= 50 and h >= 14

        lengths = [0.0]
        for a, b in pairwise(pts):
            lengths.append(lengths[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
        self.lengths = lengths

        self.backdrop = Canvas(w, h, bg)
        for y in range(1, h, 3):
            for x in range(2, w, 6):
                self.backdrop.put(x, y, "·", T.mix(bg, T.FAINT, 0.45))
        if index is not None:
            ghost = BrailleCanvas(w, h)
            counts: dict[int, int] = {}
            for other in index.near(proj.bounds(w * 2, h * 4)):
                if other is route:
                    continue
                seen: set[int] = set()
                prev = proj(*other.coords[0])
                for lat, lng in other.coords[1:]:
                    cur = proj(lat, lng)
                    if abs(cur[0] - prev[0]) + abs(cur[1] - prev[1]) < 2:
                        continue
                    ghost.draw_line(*prev, *cur)
                    if 0 <= cur[0] < ghost.w and 0 <= cur[1] < ghost.h:
                        cell = (cur[1] >> 2) * w + (cur[0] >> 1)
                        if cell not in seen:
                            seen.add(cell)
                            counts[cell] = counts.get(cell, 0) + 1
                    prev = cur
            peak = max(counts.values(), default=1)
            for i, bits in ghost.cells.items():
                t = math.sqrt(counts.get(i, 1) / peak)
                self.backdrop.put(
                    i % w,
                    i // w,
                    chr(BRAILLE_BASE + bits),
                    T.mix(bg, T.MUTED, 0.16 + 0.26 * t),
                )

    def paint(self, c: Canvas, x0: int, y0: int, progress: float = 1.0) -> None:
        c.blit(self.backdrop, x0, y0)
        total = self.lengths[-1] or 1.0
        limit = total * progress
        line = BrailleCanvas(self.w, self.h)
        head = self.pts[0]
        for i in range(1, len(self.pts)):
            a, b = self.pts[i - 1], self.pts[i]
            if self.lengths[i] > limit:
                seg = self.lengths[i] - self.lengths[i - 1] or 1
                f = (limit - self.lengths[i - 1]) / seg
                b = (round(a[0] + (b[0] - a[0]) * f), round(a[1] + (b[1] - a[1]) * f))
            line.draw_line(*a, *b, v=self.lengths[i] / total, thick=self.thick)
            head = b
            if self.lengths[i] > limit:
                break

        for i, bits in line.cells.items():
            c.put(
                x0 + i % self.w,
                y0 + i // self.w,
                chr(BRAILLE_BASE + bits),
                T.gradient(self.stops, line.value[i]),
            )

        sx, sy = self.pts[0][0] >> 1, self.pts[0][1] >> 2
        hx, hy = head[0] >> 1, head[1] >> 2
        if progress < 1:
            c.put(x0 + hx, y0 + hy, "●", T.BRIGHT, bold=True)
        elif (hx, hy) != (sx, sy):
            c.put(x0 + hx, y0 + hy, "◉", T.BRIGHT, bold=True)
        c.put(x0 + sx, y0 + sy, "●", T.GREEN, bold=True)

    def paint_overlay(self, c: Canvas, x0: int, y0: int) -> None:
        """Scale bar, compass and coordinates along the map edges."""
        if self.w < 30 or self.h < 8:
            return
        metres, label = _nice_scale(self.proj.metres_per_dot * 2 * (self.w // 5))
        cells = max(2, round(metres / self.proj.metres_per_dot / 2))
        y = y0 + self.h - 1
        c.fill(x0 + 1, y, cells + width_of(label) + 3, 1, self.bg)
        c.text(x0 + 2, y, "├" + "─" * (cells - 2) + "┤", T.MUTED)
        c.text(x0 + 3 + cells, y, label, T.MUTED)
        c.text(x0 + self.w - 4, y0, " ↑N ", T.MUTED, self.bg)
        lat, lng = self.route.center
        coords = f" {abs(lat):.3f}°{'N' if lat >= 0 else 'S'} {abs(lng):.3f}°{'E' if lng >= 0 else 'W'} "
        if self.w > cells + width_of(coords) + 12:
            c.rtext(x0 + self.w - 1, y, coords, T.FAINT, bg=self.bg)


@lru_cache(maxsize=2048)
def thumbnail(encoded: str, w: int, h: int) -> tuple[tuple[int, int, str, float], ...]:
    route = decode_route(encoded)
    if route is None or w < 2 or h < 1:
        return ()
    line = BrailleCanvas(w, h)
    pts = _points(route, Projection(route, line.w, line.h, pad=1))
    n = max(1, len(pts) - 1)
    for i in range(len(pts) - 1):
        line.draw_line(*pts[i], *pts[i + 1], v=i / n)
    return tuple(
        (i % w, i // w, chr(BRAILLE_BASE + bits), line.value[i])
        for i, bits in line.cells.items()
    )


def draw_track(c: Canvas, x: int, y: int, w: int, h: int, color: str) -> None:
    """Stadium outline shown when an activity has no GPS route."""
    line = BrailleCanvas(w, h)
    r = min(line.h * 0.36, line.w * 0.2)
    half = min(line.w * 0.4 - r, r * 1.3)
    cx, cy = line.w / 2, line.h / 2
    for lane in range(3):
        rr = r - lane * max(2.0, r * 0.16)
        if rr <= 1:
            break
        pts = []
        for side, start in ((1, -90), (-1, 90)):
            for deg in range(start, start + 181, 10):
                a = math.radians(deg)
                pts.append(
                    (
                        round(cx + side * half + rr * math.cos(a)),
                        round(cy + rr * math.sin(a)),
                    )
                )
        pts.append(pts[0])
        for a, b in pairwise(pts):
            line.draw_line(*a, *b, v=lane)
    for i, bits in line.cells.items():
        fg = T.mix(color, T.CARD, 0.35 + 0.25 * line.value[i])
        c.put(x + i % w, y + i // w, chr(BRAILLE_BASE + bits), fg)
