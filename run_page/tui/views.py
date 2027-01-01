"""Widgets for browsing activities: list, detail, route map and gallery."""

from __future__ import annotations

import time
from collections import defaultdict
from collections.abc import Callable
from functools import partial

from textual import events
from textual.timer import Timer

from . import theme as T
from .braille import RouteIndex, RouteScene, decode_route, draw_track, thumbnail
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


def delta_span(delta: float | None, year: str) -> list[tuple]:
    if delta is None or not year.isdigit():
        return []
    up = delta >= 0
    return [
        (f"{'▲' if up else '▼'} {abs(delta) * 100:.0f}%", T.GREEN if up else T.RED),
        (f" vs {int(year) - 1}", T.MUTED),
    ]


def kpis(s: Summary) -> list[tuple[str, str, str, str]]:
    """(label, value, unit, footnote) for the headline metrics."""
    d = s.data
    hours = d.total_time_sec / 3600
    avg = d.total_distance / d.total_count if d.total_count else 0
    active = len(s.daily)
    return [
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
            f"{T.plural(active, 'active day')}",
        ),
        (
            "Avg pace",
            T.fmt_pace(s.pace),
            "/km",
            f"best {T.fmt_pace(s.fastest.pace_seconds_per_km)}" if s.fastest else "",
        ),
        ("Best streak", str(s.streak), "d", f"longest {d.total_max_distance:.1f} km"),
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
        d = s.data
        label = "All time" if s.year == "All" else s.year
        if s.sport != "All":
            label += f" · {clean(s.sport)}"
        total = T.fmt_km(d.total_distance)
        if d.total_distance >= 1000:
            total = f"{d.total_distance:,.0f}"

        if c.h < 5:
            x = c.spans(
                2,
                1 if c.h > 2 else 0,
                (label + "  ", T.MUTED),
                (total, T.ACCENT, True),
                (" km", T.MUTED),
            )
            for name, val, unit, _ in kpis(s):
                part = f"   {val}{unit} {name.lower()}"
                if x + width_of(part) > c.w - 2:
                    break
                x = c.spans(
                    x,
                    1 if c.h > 2 else 0,
                    ("   ", T.MUTED),
                    (val + unit, T.BRIGHT, True),
                    (" " + name.lower(), T.MUTED),
                )
            return

        x = c.big(3, 1, total, T.ACCENT, T.TEAL)
        delta = delta_span(s.delta(), s.year)
        if not delta and d.first_date and d.first_date[:4] != d.last_date[:4]:
            delta = [(f"{d.first_date[:4]} – {d.last_date[:4]}", T.FAINT)]
        c.text(x + 2, 1, label, T.BRIGHT, bold=True)
        c.spans(x + 2, 2, *delta)
        c.text(x + 2, 3, "km", T.MUTED)
        x += 2 + max(width_of(label), sum(width_of(p[0]) for p in delta), 4) + 3

        for name, val, unit, note in kpis(s):
            w = max(width_of(name), width_of(val) + len(unit) + 1, width_of(note))
            if x + w + 4 > c.w:
                return
            for y in (1, 2, 3):
                c.put(x, y, "│", T.LINE)
            x += 3
            c.text(x, 1, name, T.MUTED)
            c.spans(x, 2, (val, T.BRIGHT, True), (" " + unit if unit else "", T.MUTED))
            c.text(x, 3, note, T.FAINT)
            x += w + 3

        room = c.w - x - 3
        if room >= 16 and s.series:
            w = min(room, len(s.series))
            c.sparkline(c.w - 3 - w, 1, w, 3, s.series, T.ACCENT)


# ── activity list ──────────────────────────────────────────


class ActivityList(ScrollSurface):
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
        self.scale = 1.0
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
        dists = sorted(a.distance_km for a in items)
        self.scale = (dists[int(len(dists) * 0.95)] if dists else 1.0) or 1.0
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
        date_w = 6 if dated else (11 if self.multi_year else 6)
        cols = [("Date", date_w), ("Dist", 6), ("Time", 7), ("Pace", 5)]
        used = sum(cw + 2 for _, cw in cols)
        extra = [("HR", 3)]
        if self.multi_type:
            extra.insert(0, ("Type", 7))
        for name, cw in extra:
            if used + cw + 2 <= w:
                cols.append((name, cw))
                used += cw + 2
        rest = w - used
        bar = min(12, rest)
        if bar >= 4:
            cols.insert(2, ("", bar - 1))
            rest -= bar
        if rest >= 26:
            cols.insert(1, ("Name", rest - 14))
            cols.append(("City", 10))
        elif rest >= 10:
            cols.insert(1, ("Name", rest - 2))
        elif rest > 0:
            cols[0] = ("Date", date_w + rest)
        return cols

    @staticmethod
    def _gap(cols: list[tuple[str, int]], k: int) -> int:
        return 1 if k + 1 < len(cols) and cols[k + 1][0] == "" else 2

    def paint(self, c: Canvas) -> None:
        c.card(0, 0, c.w, c.h)
        if c.h < 6 or c.w < 20:
            return
        sort_label = f"{"↑" if self.sort in ("Oldest", "Fastest") else "↓"} {self.sort}"
        c.heading(2, 1, c.w - 4, "Activities")
        c.text(15, 1, f"{len(self.items):,}", T.MUTED)
        sx = c.rtext(c.w - 2, 1, sort_label, T.MUTED)
        c.hit(sx, 1, width_of(sort_label), 1, self.on_sort)
        if not self.items:
            empty_state(c, *self.message)
            return

        left, inner = 3, c.w - 6
        cols = self._columns(inner)
        x = left
        for k, (name, cw) in enumerate(cols):
            if name in ("Date", "Name", "Type", "City"):
                c.text(x, 3, name, T.FAINT)
            elif name:
                c.rtext(x + cw, 3, "km" if name == "Dist" else name, T.FAINT)
            x += cw + self._gap(cols, k)

        top = 4
        self.clamp(len(self.rows), c.h - top - 1)
        for i in range(self.page):
            r = self.scroll_top + i
            if r >= len(self.rows):
                break
            y, row = top + i, self.rows[r]
            if isinstance(row, str):
                title = f"{T.MONTHS[int(row[5:7]) - 1]} {row[:4]}"
                end = c.text(left, y, title, T.ACCENT, bold=True)
                km = f"{self.month_km[row]:,.1f} km"
                start = c.rtext(left + inner, y, km, T.MUTED)
                c.hline(end + 1, y, start - end - 2)
                continue
            self._paint_row(c, row, y, left, cols)
            c.hit(0, y, c.w, 1, partial(self.move_to, row))
        c.scrollbar(c.w - 1, top, self.page, self.scroll_top, self.total)

    def _paint_row(self, c, idx, y, left, cols) -> None:
        a = self.items[idx]
        sel = idx == self.cursor
        if sel or idx == self.hover:
            c.fill(
                1, y, c.w - 3, 1, T.mix(T.CARD, T.ACCENT, 0.13) if sel else T.CARD_HI
            )
        if sel:
            c.put(1, y, "▌", T.ACCENT)
        base = T.BRIGHT if sel else T.TEXT
        dim = T.TEXT if sel else T.MUTED
        race = T.RACE_COLORS.get(a.race_label or "")
        d = a.date_obj
        x = left
        for k, (name, cw) in enumerate(cols):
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
                    c.text(
                        x,
                        y,
                        f"{txt} {d.year}" if self.multi_year else txt,
                        base,
                        bold=sel,
                    )
            elif name == "City":
                c.text(x, y, clean(a.city), dim, width=cw)
            elif name == "Name":
                c.text(x, y, clean(a.name), dim, width=cw)
            elif name == "Dist":
                c.rtext(
                    x + cw,
                    y,
                    (
                        f"{a.distance_km:.2f}"
                        if a.distance_km < 1000
                        else f"{a.distance_km:.0f}"
                    ),
                    race or base,
                    bold=True,
                )
            elif name == "":
                color = race or (T.ACCENT if sel else T.mix(T.CARD, T.ACCENT, 0.5))
                c.meter(x, y, cw, a.distance_km / self.scale, color, track=None)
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
                    T.sport_color(a.sport_type_normalized),
                    width=cw,
                )
            x += cw + self._gap(cols, k)

    def on_mouse_move(self, event: events.MouseMove) -> None:
        r = self.scroll_top + event.y - 4
        row = self.rows[r] if event.y >= 4 and r < len(self.rows) else -1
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
            empty_state(c, "Nothing selected")
            return
        x0, w = 3, c.w - 6
        right = x0 + w

        badges = []
        if a.race_label:
            badges.append(
                (T.RACE_NAMES[a.race_label], T.RACE_COLORS[a.race_label], True)
            )
        if (a.streak or 0) > 1:
            badges.append((f"{a.streak}-day streak", T.ORANGE, False))
        if (a.subtype or "").lower() == "trail":
            badges.append(("Trail", T.GREEN, False))
        badges.append(
            (
                clean(a.sport_type_normalized),
                T.sport_color(a.sport_type_normalized),
                False,
            )
        )
        bx = right
        for text, color, solid in badges:
            bw = width_of(text) + 2
            if bx - bw < x0 + 16:
                break
            bx -= bw
            c.badge(bx, 1, text, color, solid)
            bx -= 1
        c.text(
            x0,
            1,
            clean(a.name) or a.sport_type_normalized,
            T.BRIGHT,
            bold=True,
            width=bx - x0 - 1,
        )

        place = clean(a.city)
        meta = f"{T.fmt_date(a)} · {a.start_date_local[11:16]} · {a.period}"
        c.text(x0, 2, meta + (f" · {place}" if place else ""), T.MUTED, width=w)

        metrics = [
            ("Time", T.fmt_clock(a.moving_seconds), "", T.BRIGHT),
            ("Pace", T.fmt_pace(a.pace_seconds_per_km), "/km", T.BRIGHT),
        ]
        if a.average_heartrate:
            metrics.append(("Heart rate", f"{a.average_heartrate:.0f}", "bpm", T.RED))
        if a.elevation_gain:
            metrics.append(("Elevation", f"{a.elevation_gain:,.0f}", "m", T.TEAL))

        dist = f"{a.distance_km:.2f}" if a.distance_km < 100 else f"{a.distance_km:.1f}"
        stops = T.route_stops(a)
        compact = c.h < 9
        if compact:
            x = c.spans(x0, 3, (dist, stops[1], True), (" km", T.MUTED))
            for _, val, unit, color in metrics:
                if x + len(val) + len(unit) + 4 > right:
                    break
                x = c.spans(
                    x,
                    3,
                    ("   ", T.MUTED),
                    (val, color, True),
                    (" " + unit if unit else "", T.MUTED),
                )
            return

        ctx = self.history.context(a) if self.history else None
        x = c.big(x0, 4, dist, stops[0], stops[2])
        c.text(x + 1, 6, "km", T.MUTED)
        mx = x + 6
        room = right - mx
        need = [max(len(m[0]), len(m[1]) + len(m[2]) + 1) for m in metrics]
        while metrics and sum(need) + 2 * (len(metrics) - 1) > room:
            metrics.pop()
            need.pop()
        if metrics:
            gap = min(6, (room - sum(need)) // max(1, len(metrics)))
            gap = max(2, gap)
            for (name, val, unit, color), mw in zip(metrics, need):
                c.text(mx, 4, name, T.MUTED)
                c.spans(
                    mx, 5, (val, color, True), (" " + unit if unit else "", T.MUTED)
                )
                rank = (ctx.pace_rank or 0) if ctx and name == "Pace" else 0
                if rank >= 0.5:
                    top = max(1, round((1 - rank) * 100))
                    c.text(mx, 6, f"top {top}%", T.ACCENT if top <= 20 else T.FAINT)
                mx += mw + gap
        spare = right - mx - 2
        if spare >= 16 and self.history:
            recent = self.history.recent(a, min(30, spare))
            sx = right - len(recent)
            c.rtext(right, 4, f"Last {len(recent)}", T.MUTED)
            peak = max(r.distance_km for r in recent) or 1
            for i, r in enumerate(recent):
                color = stops[1] if r is a else T.mix(T.CARD, stops[1], 0.4)
                c.vbar(sx + i, 6, 1, 2, max(0.07, r.distance_km / peak), color)

        if not ctx or c.h < 11:
            return
        y = 8
        c.hline(x0, y - 1, w, T.LINE, "╌")
        d = a.date_obj
        cells = [
            (f"Week {ctx.week_no}", f"{ctx.week_km:.1f}", None),
            (
                f"{T.MONTHS[d.month - 1]} · #{ctx.month_idx}/{ctx.month_count}",
                f"{ctx.month_km:.1f}",
                None,
            ),
            (
                f"{d.year} · #{ctx.year_idx}/{ctx.year_count}",
                f"{ctx.year_km:,.0f}",
                ctx.year_km / (ctx.year_total or 1),
            ),
        ]
        cw = w // 3
        for i, (name, val, frac) in enumerate(cells):
            cx = x0 + i * cw
            c.text(cx, y, name, T.MUTED, width=cw - 2)
            end = c.spans(
                cx, y + 1, (val, T.BRIGHT, True), (" km", T.MUTED), limit=cx + cw - 1
            )
            spare = cx + cw - 3 - end - 1
            if i == 0 and spare >= 7:
                peak = max(ctx.week_days) or 1
                for k, v in enumerate(ctx.week_days):
                    color = (
                        T.ACCENT if k == d.weekday() else T.mix(T.CARD, T.ACCENT, 0.4)
                    )
                    if v > 0:
                        c.vbar(end + 2 + k, y + 1, 1, 1, max(0.15, v / peak), color)
                    else:
                        c.put(end + 2 + k, y + 1, "·", T.FAINT)
            elif frac is not None and spare >= 5:
                c.meter(end + 2, y + 1, spare, frac, T.ACCENT, start=T.TEAL)


# ── route map ──────────────────────────────────────────────


class RouteMap(Surface):
    DURATION = 0.55

    def __init__(self, on_expand: Callable[[], None], **kwargs) -> None:
        super().__init__(**kwargs)
        self.on_expand = on_expand
        self.activity: Activity | None = None
        self.index: RouteIndex | None = None
        self.scene: RouteScene | None = None
        self.scene_key: tuple | None = None
        self.progress = 1.0
        self.started = 0.0
        self.last_change = 0.0
        self.timer: Timer | None = None
        self.expanded = False

    def show(self, a: Activity | None, index: RouteIndex | None) -> None:
        if a is self.activity and index is self.index:
            return
        self.activity, self.index = a, index
        now = time.monotonic()
        rapid = now - self.last_change < 0.25
        self.last_change = now
        if rapid or a is None or self.app.animation_level == "none":
            self._stop()
        else:
            self.replay()
        self.repaint()

    def _stop(self) -> None:
        if self.timer:
            self.timer.stop()
            self.timer = None
        self.progress = 1.0

    def replay(self) -> None:
        self._stop()
        if self.activity is None or not decode_route(self.activity.summary_polyline):
            return
        self.progress = 0.0
        self.started = time.monotonic()
        self.timer = self.set_interval(1 / 30, self._tick)

    def _tick(self) -> None:
        t = (time.monotonic() - self.started) / self.DURATION
        if t >= 1:
            self._stop()
        else:
            self.progress = 1 - (1 - t) ** 2
        self.repaint()

    def paint(self, c: Canvas) -> None:
        c.card(0, 0, c.w, c.h)
        a = self.activity
        if a is None or c.h < 6 or c.w < 16:
            empty_state(c, "No route to show")
            return
        route = decode_route(a.summary_polyline)
        title = "Route"
        if self.expanded:
            title = (
                f"{clean(a.name) or 'Route'} · {a.distance_km:.2f} km · {T.fmt_date(a)}"
            )
        c.heading(2, 1, c.w - 20, title, color=T.activity_color(a))
        toggle = "esc close" if self.expanded else "f expand"
        tx = c.rtext(c.w - 2, 1, toggle, T.MUTED)
        c.hit(tx, 1, width_of(toggle), 1, self.on_expand)

        x, y, w, h = 1, 2, c.w - 2, c.h - 3
        if route is None:
            draw_track(c, x, y, w, h - 2, T.activity_color(a))
            c.ctext(0, c.h - 3, c.w, "No GPS route for this activity", T.MUTED)
            return
        if tx - 20 > 12 and not self.expanded:
            c.spans(
                tx - 18,
                1,
                ("● ", T.GREEN),
                ("start  ", T.MUTED),
                ("◉ ", T.BRIGHT),
                ("end", T.MUTED),
            )
        key = (id(a), w, h, id(self.index))
        if key != self.scene_key or self.scene is None:
            self.scene = RouteScene(route, w, h, T.route_stops(a), self.index)
            self.scene_key = key
        self.scene.paint(c, x, y, self.progress)
        self.scene.paint_overlay(c, x, y)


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
        n_rows = -(-len(self.items) // self.cols)
        row = self.cursor // self.cols
        if self.follow:
            if row < self.scroll_top:
                self.scroll_top = row
            elif row >= self.scroll_top + rows_vis:
                self.scroll_top = row - rows_vis + 1
        self.clamp(n_rows, rows_vis)
        pad = (width - (tw * self.cols + self.cols - 1)) // 2
        for r in range(rows_vis):
            for k in range(self.cols):
                i = (self.scroll_top + r) * self.cols + k
                if i >= len(self.items):
                    break
                self._tile(c, i, pad + k * (tw + 1), r * th, tw, th)
        c.scrollbar(c.w - 1, 0, c.h, self.scroll_top * th, n_rows * th)

    def _tile(self, c: Canvas, i: int, x: int, y: int, w: int, h: int) -> None:
        a = self.items[i]
        sel = i == self.cursor
        color = T.activity_color(a)
        bg = T.mix(T.CARD_HI, color, 0.12) if sel else T.CARD
        c.card(x, y, w, h, bg)
        if sel:
            for cy in range(y + 1, y + h - 1):
                c.put(x, cy, "▌", color)
        stops = T.route_stops(a)
        cells = thumbnail(a.summary_polyline, w - 4, h - 4)
        for cx, cy, ch, v in cells:
            fg = T.gradient(stops, v)
            c.put(x + 2 + cx, y + 1 + cy, ch, fg if sel else T.mix(fg, bg, 0.15))
        if not cells:
            c.ctext(x, y + h // 2 - 1, w, "·", T.FAINT)
        d = a.date_obj
        end = c.spans(
            x + 2,
            y + h - 2,
            (f"{a.distance_km:.1f}", T.BRIGHT if sel else color, True),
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
