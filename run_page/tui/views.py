"""Widgets for browsing activities: list, detail, route map and gallery."""

from __future__ import annotations

import math
import time
from collections import defaultdict
from collections.abc import Callable, Sequence
from functools import partial

from textual import events
from textual.timer import Timer

from . import theme as T
from .braille import RouteIndex, RouteScene, decode_route, thumbnail
from .canvas import Canvas, ScrollSurface, Surface, clean, width_of
from .data import Activity
from .model import History, Summary

SORTS = ["Newest", "Oldest", "Longest", "Fastest"]
Callback = Callable[[Activity], None]


def sort_activities(acts: list[Activity], mode: str) -> list[Activity]:
    newest = sorted(acts, key=lambda a: (a.start_date_local, a.run_id), reverse=True)
    if mode == "Oldest":
        return newest[::-1]
    if mode == "Longest":
        return sorted(newest, key=lambda a: -a.distance)
    if mode == "Fastest":
        return sorted(newest, key=lambda a: a.pace_seconds_per_km or float("inf"))
    return newest


def empty_state(c: Canvas, title: str, hint: str = "") -> None:
    y = max(0, c.h // 2 - 1)
    c.ctext(0, y, c.w, title, T.TEXT, bold=True)
    if hint:
        c.ctext(0, y + 1, c.w, hint, T.MUTED)


Metric = tuple[str, str, str, str]  # label, value, unit, note


def draw_metrics(
    c: Canvas, x: int, y: int, w: int, metrics: Sequence[Metric], *, notes: bool = False
) -> None:
    """Align values and labels, keeping each metric within its own column."""
    for i, (label, value, unit, note) in enumerate(metrics):
        left = x + w * i // len(metrics)
        right = x + w * (i + 1) // len(metrics) - 1
        color = T.ACCENT if label == "Distance" else T.BRIGHT
        c.text(left, y, label, T.MUTED, width=right - left)
        c.spans(left, y + 1, (value, color, True), (" " + unit, T.MUTED), limit=right)
        if notes and width_of(note) <= right - left:
            c.text(left, y + 2, note, T.FAINT)


def draw_inline(c: Canvas, y: int, metrics: list[Metric]) -> None:
    x = 3
    for label, value, unit, _ in metrics:
        suffix = f" {unit}" if unit else ""
        if x + len(value) + len(suffix) > c.w - 3:
            break
        color = T.ACCENT if label == "Distance" else T.BRIGHT
        x = c.spans(x, y, (value, color, True), (suffix, T.MUTED)) + 3


def kpis(s: Summary) -> list[Metric]:
    """(label, value, unit, footnote) for the headline metrics."""
    d = s.data
    hours = d.total_time_sec / 3600
    avg = d.total_distance / d.total_count if d.total_count else 0
    avg_time = d.total_time_sec / d.total_count if d.total_count else 0
    delta = s.delta()
    note = ""
    if delta is not None and s.year.isdigit():
        note = f"{delta:+.0%} vs {int(s.year) - 1}"
    elif d.first_date and d.last_date:
        note = (
            f"{d.first_date[:4]} – {d.last_date[:4]}"
            if not s.single_year
            else f"since {d.first_date[:7]}"
        )
    return [
        ("Distance", T.fmt_km(d.total_distance), "km", note),
        (
            "Activities" if s.noun[0] != "run" else "Runs",
            f"{d.total_count:,}",
            "",
            f"{avg:.1f} km avg",
        ),
        (
            "Time",
            f"{hours:,.0f}" if hours >= 10 else f"{hours:.1f}",
            "h",
            f"{T.fmt_clock(avg_time)} avg",
        ),
        (
            "Avg pace",
            T.fmt_pace(s.pace),
            "/km",
            f"best {T.fmt_pace(s.fastest.pace_seconds_per_km)}" if s.fastest else "",
        ),
        ("Best streak", str(s.streak), "d", f"{len(s.daily):,} days"),
    ]


# ── summary strip ──────────────────────────────────────────


class SummaryStrip(Surface):
    def __init__(self, **kwargs) -> None:
        super().__init__(**kwargs)
        self.summary: Summary | None = None

    def show(self, summary: Summary) -> None:
        self.summary = summary
        self.repaint()

    def paint(self, c: Canvas) -> None:
        s = self.summary
        if s is None:
            return
        c.card(0, 0, c.w, c.h)
        metrics = kpis(s)
        if c.h >= 4:
            draw_metrics(c, 3, 1, c.w - 4, metrics[: max(1, (c.w - 4) // 13)])
            return

        units = {"Avg pace": "/km avg", "Best streak": "day streak"}
        draw_inline(
            c,
            1,
            [
                (name, value, units.get(name, unit or name.lower()), note)
                for name, value, unit, note in metrics
            ],
        )


# ── activity list ──────────────────────────────────────────


class ActivityList(ScrollSurface):
    FIRST_ROW = 2

    def __init__(self, on_select: Callback, on_sort: Callable[[], None], **kwargs):
        super().__init__(**kwargs)
        self.on_select = on_select
        self.on_sort = on_sort
        self.items: list[Activity] = []
        self.rows: list[int | str] = []  # item index, or "YYYY-MM" header
        self.row_of: list[int] = []
        self.cursor = 0
        self.hover = -1
        self.sort = "Newest"
        self.multi_year = False
        self.multi_type = False
        self.has_hr = False
        self.month_km: dict[str, float] = {}
        self.message = ("No activities", "")

    @property
    def current(self) -> Activity | None:
        return self.items[self.cursor] if 0 <= self.cursor < len(self.items) else None

    def set_items(self, items: list[Activity], sort: str, keep: Activity | None = None):
        self.items, self.sort = items, sort
        self.rows, self.row_of = [], []
        self.month_km = defaultdict(float)
        grouped = sort in ("Newest", "Oldest")
        last = None
        for i, a in enumerate(items):
            month = a.date_local[:7]
            self.month_km[month] += a.distance_km
            if grouped and month != last:
                self.rows.append(month)
                last = month
            self.row_of.append(len(self.rows))
            self.rows.append(i)
        self.multi_year = len({a.year for a in items}) > 1
        self.multi_type = len({a.sport_type_normalized for a in items}) > 1
        self.has_hr = any(a.average_heartrate for a in items)
        self.cursor, self.scroll_top, self.hover = 0, 0, -1
        if keep is not None:
            for i, a in enumerate(items):
                if a is keep:
                    self.cursor = i
                    self.scroll_top = max(0, self.row_of[i] - 5)
                    break
        self.repaint()

    def move_to(self, index: int) -> None:
        if not self.items:
            return
        index = max(0, min(index, len(self.items) - 1))
        row = self.row_of[index]
        top = row - 1 if row and isinstance(self.rows[row - 1], str) else row
        if top < self.scroll_top:
            self.scroll_top = top
        elif row >= self.scroll_top + self.page:
            self.scroll_top = row - self.page + 1
        changed = index != self.cursor
        self.cursor = index
        self.repaint()
        if changed:
            self.on_select(self.items[index])

    def _columns(self, w: int) -> list[tuple[str, int]]:
        dated = self.sort in ("Newest", "Oldest")
        date_w = 6
        if self.multi_year and not dated:
            date_w = 11 if w >= 37 else 8
        cols = [("Date", date_w), ("km", 6)]
        remaining = w - date_w - 8
        for name, cw in [("Time", 7), ("Pace", 6), ("Type", 7), ("HR", 3)]:
            if name == "Time" and self.sort == "Fastest" and remaining < 17:
                continue
            if name == "Type" and not self.multi_type:
                continue
            if name == "HR" and not self.has_hr:
                continue
            if remaining >= cw + 2:
                cols.append((name, cw))
                remaining -= cw + 2
        if remaining >= 23:
            cols.append(("City", 10))
            remaining -= 12
        if remaining >= 10:
            cols.insert(1, ("Name", remaining - 2))
        else:
            cols[0] = ("Date", date_w + max(0, remaining))
        return cols

    def paint(self, c: Canvas) -> None:
        c.card(0, 0, c.w, c.h)
        if not self.items:
            empty_state(c, *self.message)
            return
        if c.h < 4 or c.w < 20:
            return

        left, inner = 3, c.w - 6
        cols = self._columns(inner)
        sort_col = {"Longest": "km", "Fastest": "Pace"}.get(self.sort, "Date")
        arrow = "↑" if self.sort in ("Oldest", "Fastest") else "↓"
        x = left
        for name, cw in cols:
            label = f"{name} {arrow}" if name == sort_col else name
            color = T.TEXT if name == sort_col else T.MUTED
            if name in ("Date", "Name", "Type", "City"):
                c.text(x, 1, label, color)
            else:
                c.rtext(x + cw, 1, label, color)
            x += cw + 2
        c.hit(left, 1, inner, 1, self.on_sort)

        top = self.FIRST_ROW
        self.clamp(len(self.rows), c.h - top - 1)
        for i in range(self.page):
            r = self.scroll_top + i
            if r >= len(self.rows):
                break
            y, row = top + i, self.rows[r]
            if isinstance(row, str):
                title = T.MONTHS[int(row[5:7]) - 1]
                if self.multi_year:
                    title += f" {row[:4]}"
                c.fill(1, y, c.w - 3, 1, T.CARD_HI)
                c.text(left, y, title, T.TEXT, bold=True)
                km = f"{self.month_km[row]:,.1f} km"
                if len(title) + len(km) + 2 <= inner:
                    c.rtext(left + inner, y, km, T.MUTED)
                continue
            self._paint_row(c, row, y, left, cols)
            c.hit(0, y, c.w, 1, partial(self.move_to, row))
        c.scrollbar(c.w - 1, top, self.page, self.scroll_top, self.total)

    def _paint_row(self, c, idx, y, left, cols) -> None:
        a = self.items[idx]
        sel = idx == self.cursor
        if sel or idx == self.hover:
            c.fill(1, y, c.w - 3, 1, T.ACCENT_DIM if sel else T.CARD_HI)
        if sel:
            c.put(1, y, "▌", T.ACCENT)
        base = T.BRIGHT if sel else T.TEXT
        dim = T.TEXT if sel else T.MUTED
        d = a.date_obj
        x = left
        for name, cw in cols:
            if name == "Date":
                if self.sort in ("Newest", "Oldest"):
                    c.spans(
                        x,
                        y,
                        (f"{d.day:02d} ", base, sel),
                        (T.WEEKDAYS[d.weekday()], dim),
                    )
                else:
                    txt = f"{T.MONTHS[d.month - 1]} {d.day:02d}"
                    if self.multi_year:
                        txt = f"{txt} {d.year}" if cw >= 11 else a.date_local[2:]
                    c.text(x, y, txt, base, bold=sel)
            elif name == "City":
                c.text(x, y, clean(a.city), dim, width=cw)
            elif name == "Name":
                c.text(x, y, clean(a.name), dim, width=cw)
            elif name == "km":
                c.rtext(
                    x + cw,
                    y,
                    (
                        f"{a.distance_km:.2f}"
                        if a.distance_km < 1000
                        else f"{a.distance_km:.0f}"
                    ),
                    T.ACCENT if sel else base,
                    bold=sel,
                )
            elif name == "Time":
                c.rtext(x + cw, y, T.fmt_clock(a.moving_seconds), dim)
            elif name == "Pace":
                c.rtext(x + cw, y, T.fmt_pace(a.pace_seconds_per_km), base)
            elif name == "HR":
                hr = f"{a.average_heartrate:.0f}" if a.average_heartrate else "–"
                c.rtext(x + cw, y, hr, dim if a.average_heartrate else T.FAINT)
            elif name == "Type":
                c.text(
                    x,
                    y,
                    clean(a.sport_type_normalized),
                    dim,
                    width=cw,
                )
            x += cw + 2

    def on_mouse_move(self, event: events.MouseMove) -> None:
        r = self.scroll_top + event.y - self.FIRST_ROW
        row = self.rows[r] if event.y >= self.FIRST_ROW and r < len(self.rows) else -1
        hover = row if isinstance(row, int) else -1
        if hover != self.hover:
            self.hover = hover
            self.repaint()

    def on_leave(self, event: events.Leave) -> None:
        if self.hover != -1:
            self.hover = -1
            self.repaint()


# ── detail ─────────────────────────────────────────────────


class DetailPanel(Surface):
    def __init__(self, **kwargs) -> None:
        super().__init__(**kwargs)
        self.activity: Activity | None = None
        self.history: History | None = None

    def show(self, a: Activity | None, history: History | None) -> None:
        self.activity, self.history = a, history
        self.repaint()

    def paint(self, c: Canvas) -> None:
        c.card(0, 0, c.w, c.h)
        a = self.activity
        if a is None:
            return

        left, right = 3, c.w - 3
        sport = clean(a.sport_type_normalized)
        tags = []
        if a.race_label:
            tags.append(T.RACE_NAMES[a.race_label])
        elif (a.subtype or "").lower() == "trail":
            tags.append("Trail")
        elif a.name and a.name != sport:
            tags.append(sport)
        if (a.streak or 0) > 1:
            tags.append(f"{a.streak}-day streak")
        tag = " · ".join(tags)
        end = right
        if tag and width_of(tag) + 16 <= right - left:
            end = c.rtext(right, 1, tag, T.MUTED) - 2
        c.text(left, 1, clean(a.name) or sport, T.BRIGHT, bold=True, width=end - left)
        meta = [T.fmt_date(a), a.start_date_local[11:16], clean(a.city)]
        c.text(left, 2, " · ".join(filter(None, meta)), T.MUTED, width=right - left)

        metrics = [
            ("Distance", T.fmt_km(a.distance_km), "km", ""),
            ("Time", T.fmt_clock(a.moving_seconds), "", ""),
            ("Pace", T.fmt_pace(a.pace_seconds_per_km), "/km", ""),
        ]
        if a.average_heartrate:
            metrics.append(
                (
                    "Heart rate" if right - left >= 56 else "HR",
                    f"{a.average_heartrate:.0f}",
                    "bpm",
                    "",
                )
            )
        if a.elevation_gain:
            metrics.append(("Elevation", f"{a.elevation_gain:,.0f}", "m", ""))
        if c.h < 9:
            draw_inline(c, 3, metrics)
            return

        draw_metrics(c, left, 4, right - left, metrics)
        ctx = self.history.context(a) if self.history else None
        if ctx:
            totals = [
                f"Week {ctx.week_km:.1f} km",
                f"{T.MONTHS[a.date_obj.month - 1]} {ctx.month_km:.1f} km",
                f"{a.year} {ctx.year_km:,.0f} km",
            ]
            if ctx.pace_rank and ctx.pace_rank >= 0.5:
                totals.append(f"Pace top {max(1, round((1 - ctx.pace_rank) * 100))}%")
            x = left
            for label in totals:
                if x + len(label) > right:
                    break
                x = c.text(x, 7, label, T.MUTED) + 3


# ── route map ──────────────────────────────────────────────


class RouteMap(Surface):
    MODES = ("Nearby tracks", "Wide area", "Route only")

    def __init__(self, on_expand: Callable[[], None], **kwargs) -> None:
        super().__init__(**kwargs)
        self.on_expand = on_expand
        self.activity: Activity | None = None
        self.index: RouteIndex | None = None
        self.scene: RouteScene | None = None
        self.scene_key: tuple | None = None
        self.progress = 1.0
        self.mode = self.MODES[0]
        self.quick = False
        self.started = 0.0
        self.last_change: float | None = None
        self.timer: Timer | None = None
        self.expanded = False

    def show(self, a: Activity | None, index: RouteIndex | None) -> None:
        if a is self.activity and index is self.index:
            return
        self.activity, self.index = a, index
        now = time.monotonic()
        # Show the full route on startup and when moving quickly through the list.
        animate = self.last_change is not None and now - self.last_change >= 0.25
        self.last_change = now
        if animate and a is not None and self.app.animation_level != "none":
            self.replay(quick=True)
        else:
            self._stop()
        self.repaint()

    @property
    def has_route(self) -> bool:
        return (
            self.activity is not None
            and decode_route(self.activity.summary_polyline) is not None
        )

    def cycle_mode(self) -> None:
        if self.has_route:
            self.mode = self.MODES[(self.MODES.index(self.mode) + 1) % len(self.MODES)]
            self.repaint()

    def _stop(self) -> None:
        if self.timer:
            self.timer.stop()
            self.timer = None
        self.progress = 1.0

    def replay(self, *, quick: bool = False) -> None:
        self._stop()
        if not self.has_route:
            return
        self.progress = 0.0
        self.quick = quick
        self.started = time.monotonic()
        self.timer = self.set_interval(1 / 30, self._tick)

    def _tick(self) -> None:
        t = (time.monotonic() - self.started) / (0.55 if self.quick else 5.0)
        if t >= 1:
            self._stop()
        else:
            self.progress = 1 - (1 - t) ** 2 if self.quick else t
        self.repaint()

    def paint(self, c: Canvas) -> None:
        c.card(0, 0, c.w, c.h)
        a = self.activity
        if a is None:
            return
        c.hit(0, 0, c.w, c.h, self.on_expand)
        if c.h < 6 or c.w < 16:
            empty_state(c, "Press f to expand")
            return

        x, y, w, h = 1, 1, c.w - 2, c.h - 2
        route = decode_route(a.summary_polyline)
        if self.expanded:
            right = c.rtext(c.w - 3, 1, "esc close", T.MUTED)
            if route and c.w >= 46:
                right = c.rtext(right - 3, 1, f"m {self.mode}", T.ACCENT)
                c.hit(right, 1, len(self.mode) + 2, 1, self.cycle_mode)
            title = f"{clean(a.name) or 'Route'} · {a.distance_km:.2f} km"
            city = clean(a.city)
            located = f"{title} · {a.date_local} · {city}"
            title = (
                located
                if city and width_of(located) <= right - 5
                else f"{title} · {T.fmt_date(a)}"
            )
            c.text(3, 1, title, T.BRIGHT, bold=True, width=right - 5)
            y, h = 2, c.h - 3
        if route is None:
            empty_state(c, "No GPS route for this activity")
            return
        mode = self.mode if self.expanded else "Route only"
        index = None if mode == "Route only" else self.index
        key = (id(a), w, h, id(index), mode)
        if key != self.scene_key or self.scene is None:
            self.scene = RouteScene(
                route,
                w,
                h,
                T.route_stops(a),
                index,
                distance_km=a.distance_km,
                zoom=0.4 if mode == "Wide area" else 1.0,
            )
            self.scene_key = key
        self.scene.paint(c, x, y, self.progress)
        self.scene.paint_overlay(
            c,
            x,
            y,
            expanded=self.expanded,
            progress=1.0 if self.quick else self.progress,
        )


# ── gallery ────────────────────────────────────────────────


class Gallery(ScrollSurface):
    def __init__(self, on_open: Callback, **kwargs) -> None:
        super().__init__(**kwargs)
        self.on_open = on_open
        self.items: list[Activity] = []
        self.cursor = 0
        self.cols = 1
        self.multi_year = False
        self.follow = True

    def set_items(self, items: list[Activity]) -> None:
        self.items = [a for a in items if a.summary_polyline]
        self.multi_year = len({a.year for a in self.items}) > 1
        self.cursor = self.scroll_top = 0
        self.follow = True
        self.repaint()

    def move_by(self, delta: int) -> None:
        if self.items:
            self.cursor = max(0, min(self.cursor + delta, len(self.items) - 1))
            self.follow = True
            self.repaint()

    def open_current(self) -> None:
        if self.items:
            self.on_open(self.items[self.cursor])

    def scroll_by(self, delta: int) -> None:
        self.follow = False
        super().scroll_by(1 if delta > 0 else -1)

    def paint(self, c: Canvas) -> None:
        if not self.items:
            c.card(0, 0, c.w, c.h)
            empty_state(c, "No routes here", "Try another year or activity type")
            return
        width = c.w - 2
        self.cols = max(1, (width + 1) // 24)
        tw = (width - (self.cols - 1)) // self.cols
        rows_vis = max(1, round(c.h / 11))
        th = max(6, c.h // rows_vis)
        self._fit_rows(rows_vis)
        pad = (width - (tw * self.cols + self.cols - 1)) // 2
        for r in range(rows_vis):
            for k in range(self.cols):
                i = (self.scroll_top + r) * self.cols + k
                if i >= len(self.items):
                    break
                self._tile(c, i, pad + k * (tw + 1), r * th, tw, th)
        c.scrollbar(c.w - 1, 0, c.h, self.scroll_top * th, self.total * th)

    def _fit_rows(self, rows_vis: int) -> None:
        n_rows = -(-len(self.items) // self.cols)
        row = self.cursor // self.cols
        if self.follow:
            if row < self.scroll_top:
                self.scroll_top = row
            elif row >= self.scroll_top + rows_vis:
                self.scroll_top = row - rows_vis + 1
        self.clamp(n_rows, rows_vis)

    def _tile(self, c: Canvas, i: int, x: int, y: int, w: int, h: int) -> None:
        a = self.items[i]
        sel = i == self.cursor
        bg = T.ACCENT_DIM if sel else T.CARD
        c.card(x, y, w, h, bg)
        stops = T.route_stops(a)
        cells = thumbnail(a.summary_polyline, w - 4, h - 4)
        for cx, cy, ch, v in cells:
            fg = T.gradient(stops, v) if sel else T.MUTED
            c.put(x + 2 + cx, y + 1 + cy, ch, fg)
        if not cells:
            c.ctext(x, y + h // 2 - 1, w, "·", T.FAINT)
        d = a.date_obj
        end = c.spans(
            x + 2,
            y + h - 2,
            (f"{a.distance_km:.1f}", T.ACCENT if sel else T.TEXT, sel),
            (" km", T.MUTED),
        )
        label = f"{T.MONTHS[d.month - 1]} {d.day}"
        if self.multi_year:
            label = a.date_local if end + 11 <= x + w - 2 else a.date_local[2:]
        if end + len(label) + 1 <= x + w - 2:
            c.rtext(x + w - 2, y + h - 2, label, T.TEXT if sel else T.MUTED)
        c.hit(x, y, w, h, partial(self._click, i))

    def _click(self, i: int) -> None:
        if i == self.cursor:
            self.open_current()
        else:
            self.cursor = i
            self.repaint()


class RoutePoster(Gallery):
    """A continuous sheet of routes with a single caption for the selection."""

    def __init__(self, on_open: Callback, **kwargs) -> None:
        super().__init__(on_open, **kwargs)
        self.source: list[Activity] | None = None
        self.title = self.totals = ""

    def show(self, items: list[Activity], year: str, sport: str) -> None:
        # Only decode the full selection when the poster is opened.
        if items is self.source:
            return
        self.source = items
        self.set_items([a for a in items if decode_route(a.summary_polyline)])
        period = "All years" if year == "All" else year
        self.title = f"{period} · {clean(sport) if sport != 'All' else 'All types'}"
        km = sum(a.distance_km for a in self.items)
        self.totals = f"{T.plural(len(self.items), 'route')} · {T.fmt_km(km)} km"

    def paint(self, c: Canvas) -> None:
        c.card(0, 0, c.w, c.h)
        if not self.items:
            empty_state(c, "No GPS routes", "Try another year or activity type")
            return
        if c.w < 12 or c.h < 8:
            empty_state(c, "Enlarge the terminal")
            return
        w, h = c.w - 4, c.h - 6
        c.heading(2, 1, w, self.title, self.totals)
        # Terminal cells are twice as tall as they are wide. Enlarge sparse
        # selections, but keep dense grids large enough to read and scroll.
        n = len(self.items)
        self.cols = min(n, max(1, w // 16), math.ceil(math.sqrt(n * w / (2 * h))))
        rows = min(max(1, h // 7), math.ceil(n / self.cols))
        self._fit_rows(rows)
        tw, th = w // self.cols, h // rows
        first = self.scroll_top * self.cols
        last = min(n, first + rows * self.cols)
        if not self.follow:
            self.cursor = max(first, min(self.cursor, last - 1))
        for i in range(first, last):
            row, col = divmod(i - first, self.cols)
            x, y = 2 + col * w // self.cols, 3 + row * h // rows
            a = self.items[i]
            if i == self.cursor:
                c.fill(x, y, tw, th, T.ACCENT_DIM)
            stops = T.route_stops(a)
            # Match the SVG's diagonal gradient even where several laps overlap.
            for dx, dy, ch, _ in thumbnail(a.summary_polyline, tw - 2, th):
                v = ((dx + 0.5) / (tw - 2) + (dy + 0.5) / th) / 2
                c.put(x + 1 + dx, y + dy, ch, T.gradient(stops, v))
            c.hit(x, y, tw, th, partial(self._click, i))
        c.scrollbar(
            c.w - 1,
            3,
            h,
            round(self.scroll_top * h / rows),
            round(self.total * h / rows),
        )
        a = self.items[self.cursor]
        y = c.h - 2
        right = c.rtext(c.w - 2, y, f"{self.cursor + 1:,} / {n:,}", T.MUTED)
        c.spans(
            2,
            y,
            (f"{a.distance_km:.2f} km", T.ACCENT, True),
            (f"   {a.date_local}   {clean(a.name)}", T.TEXT),
            limit=right - 2,
        )
