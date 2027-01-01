"""Braille canvas and route rendering for the TUI maps."""

from __future__ import annotations

import math
from bisect import bisect_left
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
        self,
        x0: int,
        y0: int,
        x1: int,
        y1: int,
        v: float = 0.0,
        thick: bool = False,
        end_v: float | None = None,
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
        step = (end_v - v) / max(dx, -dy, 1) if end_v is not None else 0.0
        while True:
            self._set(x0, y0, v)
            if thick:
                if dx >= -dy:
                    self._set(x0, y0 + 1, v)
                else:
                    self._set(x0 + 1, y0, v)
            if x0 == x1 and y0 == y1:
                break
            v += step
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

    def __init__(
        self, route: Route, w: int, h: int, pad: float = 0.0, zoom: float = 1.0
    ):
        self.lat0, self.lng0 = route.center
        self.kx = max(0.05, math.cos(math.radians(self.lat0)))
        span_x = max((route.east - route.west) * self.kx, 1e-6)
        span_y = max(route.north - route.south, 1e-6)
        avail_w, avail_h = max(1.0, w - 1 - 2 * pad), max(1.0, h - 1 - 2 * pad)
        self.scale = min(avail_w / span_x, avail_h / span_y) * zoom
        self.cx, self.cy = (w - 1) / 2, (h - 1) / 2

    def project(self, lat: float, lng: float) -> tuple[float, float]:
        return (
            self.cx + (lng - self.lng0) * self.kx * self.scale,
            self.cy - (lat - self.lat0) * self.scale,
        )

    def __call__(self, lat: float, lng: float) -> tuple[int, int]:
        x, y = self.project(lat, lng)
        return round(x), round(y)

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


def project_points(route: Route, proj: Projection) -> list[tuple[int, int]]:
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


def _nice_step(value: float) -> float:
    """Largest 1, 2 or 5 times a power of ten that fits."""
    unit = 10 ** math.floor(math.log10(value))
    return unit * (5 if value >= 5 * unit else 2 if value >= 2 * unit else 1)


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
        *,
        distance_km: float = 0.0,
        zoom: float = 1.0,
    ):
        self.w, self.h, self.bg, self.stops = w, h, bg, stops
        self.route = route
        pad = max(4.0, min(w * 2, h * 4) * 0.1)
        self.proj = proj = Projection(route, w * 2, h * 4, pad, zoom)
        self.pts = [proj(*p) for p in route.coords]
        self.start = self.pts[0][0] // 2, self.pts[0][1] // 4
        self.finish = self.pts[-1][0] // 2, self.pts[-1][1] // 4
        self.thick = w >= 50 and h >= 14

        # Measure before rounding to terminal dots so resizing and zooming keep
        # the same splits. Summary polylines have no per-point distance data.
        lengths = [0.0]
        for a, b in pairwise(route.coords):
            lengths.append(
                lengths[-1] + math.hypot(b[0] - a[0], (b[1] - a[1]) * proj.kx)
            )
        self.distance_km = (
            distance_km
            if 0 < distance_km < math.inf
            else lengths[-1] * _M_PER_DEG / 1000
        )
        self.fractions = [d / (lengths[-1] or 1) for d in lengths]
        self.markers = self._km_markers()

        self.backdrop = Canvas(w, h, bg)
        if index is not None:
            self._draw_history(index)
        self.line, _ = self._trace(1.0)
        for i, bits in self.line.cells.items():
            self.backdrop.put(
                i % w, i // w, chr(BRAILLE_BASE + bits), T.mix(bg, stops[0], 0.35)
            )

    def _draw_history(self, index: RouteIndex) -> None:
        cells: dict[int, int] = defaultdict(int)
        counts: dict[int, int] = defaultdict(int)
        for other in index.near(self.proj.bounds(2 * self.w, 4 * self.h)):
            if other is self.route:
                continue
            path = BrailleCanvas(self.w, self.h)
            prev = self.proj(*other.coords[0])
            for lat, lng in other.coords[1:]:
                cur = self.proj(lat, lng)
                if abs(cur[0] - prev[0]) + abs(cur[1] - prev[1]) < 2:
                    continue
                path.draw_line(*prev, *cur)
                prev = cur
            # Each route contributes once per cell, even on repeated laps.
            for i, bits in path.cells.items():
                cells[i] |= bits
                counts[i] += 1
        peak = max(counts.values(), default=1)
        for i, bits in cells.items():
            if self.h >= 8 and i // self.w in (0, self.h - 1):
                continue
            t = math.sqrt(counts[i] / peak)
            self.backdrop.put(
                i % self.w,
                i // self.w,
                chr(BRAILLE_BASE + bits),
                T.mix(self.bg, T.BLUE, 0.18 + 0.35 * t),
            )

    def _position(self, progress: float) -> tuple[int, tuple[int, int]]:
        i = bisect_left(self.fractions, progress, lo=1, hi=len(self.pts) - 1)
        a, b = self.pts[i - 1], self.pts[i]
        span = self.fractions[i] - self.fractions[i - 1]
        f = (progress - self.fractions[i - 1]) / span if span else 0
        return i, (round(a[0] + (b[0] - a[0]) * f), round(a[1] + (b[1] - a[1]) * f))

    def _km_markers(self) -> list[tuple[float, int, int, str]]:
        if self.w < 30 or self.h < 8 or self.distance_km <= 1:
            return []
        budget = max(5, min(12, self.h // 2))
        step = max(1, round(1 / _nice_step(budget / self.distance_km)))
        occupied = [self.start, self.finish]
        markers = []
        for km in range(step, math.ceil(self.distance_km), step):
            fraction = km / self.distance_km
            _, (dx, dy) = self._position(fraction)
            x, y = dx // 2, dy // 4
            label = str(km)
            if y <= 0 or y >= self.h - 1 or x + len(label) >= self.w:
                continue
            if any(abs(x - px) < 5 and abs(y - py) < 2 for px, py in occupied):
                continue
            markers.append((fraction, x, y, label))
            occupied.append((x, y))
        return markers

    def _trace(self, progress: float) -> tuple[BrailleCanvas, tuple[int, int]]:
        line = BrailleCanvas(self.w, self.h)
        last, head = self._position(progress)
        for i in range(1, last + 1):
            a = self.pts[i - 1]
            b = head if i == last else self.pts[i]
            if a != b:
                line.draw_line(
                    *a,
                    *b,
                    v=self.fractions[i - 1],
                    thick=self.thick,
                    end_v=progress if i == last else self.fractions[i],
                )
        return line, head

    def paint(self, c: Canvas, x0: int, y0: int, progress: float = 1.0) -> None:
        c.blit(self.backdrop, x0, y0)
        line, head = (
            self._trace(progress) if progress < 1 else (self.line, self.pts[-1])
        )
        for i, bits in line.cells.items():
            c.put(
                x0 + i % self.w,
                y0 + i // self.w,
                chr(BRAILLE_BASE + bits),
                T.gradient(self.stops, line.value[i]),
            )

        sx, sy = self.start
        hx, hy = head[0] >> 1, head[1] >> 2
        for fraction, x, y, label in self.markers:
            if fraction <= progress and not (y == hy and x <= hx < x + len(label)):
                c.text(
                    x0 + x,
                    y0 + y,
                    label,
                    T.ON_ACCENT,
                    T.gradient(self.stops, fraction),
                    bold=True,
                )

        if progress >= 1 and self.start == self.finish:
            c.put(x0 + sx, y0 + sy, "◎", T.GREEN, bold=True)
        else:
            c.put(x0 + sx, y0 + sy, "●", T.GREEN, bold=True)
            c.put(x0 + hx, y0 + hy, "●" if progress < 1 else "◉", T.BRIGHT, bold=True)

    def paint_overlay(
        self,
        c: Canvas,
        x0: int,
        y0: int,
        *,
        expanded: bool = True,
        progress: float = 1.0,
    ) -> None:
        """Keep navigation cues on the padded rows outside the route."""
        if self.w < 30 or self.h < 8:
            return
        metres_per_cell = 2 * self.proj.metres_per_dot
        metres = _nice_step(metres_per_cell * (self.w // 5))
        label = f"{metres / 1000:g} km" if metres >= 1000 else f"{metres:g} m"
        cells = max(2, round(metres / metres_per_cell))
        y = y0 + self.h - 1
        scale = " ├" + "─" * (cells - 2) + "┤ " + label + " "
        c.text(x0 + 1, y, scale, T.MUTED, self.bg)
        c.text(x0 + self.w - 5, y0, " ↑N ", T.MUTED, self.bg)
        if progress < 1:
            km = f" {progress * self.distance_km:.2f} / {self.distance_km:.2f} km "
            end = c.text(x0 + 1, y0, km, T.TEXT, self.bg, width=self.w - 7)
            width = min(20, x0 + self.w - end - 6)
            if width >= 6:
                c.meter(end, y0, width, progress, self.stops[-1], start=self.stops[0])
        if not expanded:
            return
        if progress >= 1:
            if self.start == self.finish:
                end = c.spans(x0 + 2, y0, ("◎ ", T.GREEN), ("Start / finish", T.MUTED))
            else:
                end = c.spans(
                    x0 + 2,
                    y0,
                    ("● ", T.GREEN),
                    ("Start   ", T.MUTED),
                    ("◉ ", T.BRIGHT),
                    ("Finish", T.MUTED),
                )
            if self.markers and self.w >= 40:
                fraction, _, _, mark = self.markers[0]
                end = c.text(
                    end + 3,
                    y0,
                    mark,
                    T.ON_ACCENT,
                    T.gradient(self.stops, fraction),
                    bold=True,
                )
                c.text(end, y0, " km mark", T.MUTED)
        lat, lng = self.route.center
        coords = f" {abs(lat):.3f}°{'N' if lat >= 0 else 'S'} {abs(lng):.3f}°{'E' if lng >= 0 else 'W'} "
        if self.w > width_of(scale) + width_of(coords) + 4:
            c.rtext(x0 + self.w - 1, y, coords, T.FAINT, bg=self.bg)


@lru_cache(maxsize=2048)
def thumbnail(encoded: str, w: int, h: int) -> tuple[tuple[int, int, str, float], ...]:
    route = decode_route(encoded)
    if route is None or w < 2 or h < 1:
        return ()
    line = BrailleCanvas(w, h)
    pts = project_points(route, Projection(route, line.w, line.h, pad=1))
    n = max(1, len(pts) - 1)
    for i in range(len(pts) - 1):
        line.draw_line(*pts[i], *pts[i + 1], v=i / n)
    return tuple(
        (i % w, i // w, chr(BRAILLE_BASE + bits), line.value[i])
        for i, bits in line.cells.items()
    )
