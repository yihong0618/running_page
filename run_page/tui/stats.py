"""Scrollable statistics dashboard."""

from __future__ import annotations

from bisect import bisect_right
from collections.abc import Callable
from datetime import date, timedelta
from functools import partial
from itertools import pairwise

from . import theme as T
from .braille import BRAILLE_BASE, BrailleCanvas
from .canvas import Canvas, ScrollSurface, big_width, clean, width_of
from .data import PERIOD_RANGES, Activity
from .model import Summary, cumulative
from .views import delta_span, empty_state, kpis

Painter = Callable[[Canvas, int, int, int, int], None]


class StatsView(ScrollSurface):
    def __init__(
        self,
        on_open: Callable[[Activity], None],
        on_year: Callable[[str], None],
        **kwargs,
    ) -> None:
        super().__init__(**kwargs)
        self.on_open = on_open
        self.on_year = on_year
        self.summary: Summary | None = None
        self.content: Canvas | None = None

    def show(self, summary: Summary) -> None:
        self.summary = summary
        self.content = None
        self.scroll_top = 0
        self.repaint()

    def paint(self, c: Canvas) -> None:
        s = self.summary
        if s is None or not s.data.total_count or c.w < 30:
            c.card(0, 0, c.w, c.h)
            empty_state(c, "No statistics yet", "Try another year or activity type")
            return
        if self.content is None or self.content.w != c.w - 2:
            self.content = self._build(s, c.w - 2)
        self.clamp(self.content.h, c.h)
        c.blit(self.content, 0, 0, self.scroll_top, c.h)
        c.scrollbar(c.w - 1, 0, c.h, self.scroll_top, self.total)

    # ── layout ─────────────────────────────────────────────

    def _build(self, s: Summary, w: int) -> Canvas:
        d = s.data
        wide = w >= 110
        rows: list[list[tuple[float, int, Painter]]] = []
        rows.append([(1, 9 if w >= 100 else 13, self._hero)])
        rows.append([(1, self._heat_height(s, w), self._heatmap)])

        trend = (3, 17, self._trend)
        side = (2, 17, self._cumulative if s.single_year else self._season)
        rows += [[trend, side]] if wide else [[trend], [side]]

        trio = [(1, 13, self._hours), (1, 13, self._weekdays), (1, 13, self._buckets)]
        if w >= 120:
            rows.append(trio)
        elif w >= 80:
            rows += [trio[:2], [(1, 10, self._buckets)]]
        else:
            rows += [[t] for t in trio]

        n_cities = min(8, len(d.city_details))
        h = max(11, n_cities + 5)
        pair = [(1, h, self._highlights)]
        if n_cities:
            pair.append((1, h, self._cities))
        rows += [pair] if w >= 90 else [[p] for p in pair]

        if len(d.years) > 1:
            rows.append([(1, len(d.years) + 6, self._years)])
        if len(d.type_counts) > 1:
            rows.append([(1, len(d.type_counts) + 5, self._types)])

        c = Canvas(w, sum(max(p[1] for p in r) for r in rows))
        y = 0
        for r in rows:
            h = max(p[1] for p in r)
            weight = sum(p[0] for p in r)
            avail = w - 2 * (len(r) - 1)
            x = 0
            for i, (wt, _, painter) in enumerate(r):
                cw = w - x if i == len(r) - 1 else int(avail * wt / weight)
                c.card(x, y, cw, h)
                painter(c, x + 3, y + 1, cw - 6, h - 2)
                x += cw + 2
            y += h
        return c

    # ── hero ───────────────────────────────────────────────

    def _hero(self, c: Canvas, x: int, y: int, w: int, h: int) -> None:
        s, d = self.summary, self.summary.data
        total = (
            f"{d.total_distance:,.0f}"
            if d.total_distance >= 1000
            else f"{d.total_distance:.1f}"
        )
        label = "All-time distance" if s.year == "All" else f"{s.year} distance"
        if s.sport != "All":
            label += f" · {clean(s.sport)}"
        c.text(x, y, label, T.MUTED)
        end = c.big(x, y + 2, total, T.ACCENT, T.TEAL)
        c.text(end + 1, y + 4, "km", T.MUTED)
        delta = delta_span(s.delta(), s.year)
        if not delta and d.first_date:
            delta = [(f"{d.first_date} → {d.last_date}", T.FAINT)]
        c.spans(x, y + 5, *delta, limit=x + w)

        items = kpis(s)
        if h > 7:
            cw = w // 2
            for i, (name, val, unit, note) in enumerate(items):
                cx, cy = x + (i % 2) * cw, y + 7 + (i // 2) * 2
                c.text(cx, cy, name, T.MUTED)
                e = c.spans(
                    cx,
                    cy + 1,
                    (val, T.BRIGHT, True),
                    (f" {unit}  " if unit else "  ", T.MUTED),
                )
                c.text(e, cy + 1, note, T.FAINT, width=cx + cw - e - 1)
            return

        left = x + max(end - x + 4, width_of(label), 24) + 4
        cw = (x + w - left) // 4
        colors = [T.BRIGHT, T.BLUE, T.ORANGE, T.AMBER]
        roomy = all(big_width(v) + len(u) + 3 <= cw - 1 for _, v, u, _ in items)
        if not roomy:
            items = [(n, v.replace(",", ""), u, f) for n, v, u, f in items]
            roomy = all(big_width(v) + 2 <= cw - 1 for _, v, _, _ in items)
        for i, (name, val, unit, note) in enumerate(items):
            cx = left + i * cw
            for r in range(6):
                c.put(cx - 2, y + r, "│", T.LINE)
            inline = big_width(val) + len(unit) + 3 <= cw - 1
            suffix = {"d": "days", "h": "hours"}.get(unit, unit)
            c.text(
                cx + 1,
                y,
                name if inline or not roomy or not unit else f"{name} ({suffix})",
                T.MUTED,
                width=cw - 2,
            )
            if roomy:
                e = c.big(cx + 1, y + 2, val, colors[i], T.mix(colors[i], T.CARD, 0.25))
                if inline:
                    c.text(e + 1, y + 4, unit, T.MUTED)
            else:
                c.spans(cx + 1, y + 3, (val, colors[i], True), (" " + unit, T.MUTED))
            c.text(cx + 1, y + 5, note, T.FAINT, width=cw - 3)

    # ── heatmap ────────────────────────────────────────────

    @staticmethod
    def _levels(values: list[float]) -> Callable[[float], int]:
        vals = sorted(v for v in values if v > 0)
        cuts = [vals[len(vals) * q // 4] for q in (1, 2, 3)] if vals else [0, 0, 0]
        return lambda v: 0 if v <= 0 else 1 + bisect_right(cuts, v)

    def _heat_height(self, s: Summary, w: int) -> int:
        if not s.single_year:
            return len(s.data.years) + 6
        return 14 if w - 6 >= 58 else 13

    def _heatmap(self, c: Canvas, x: int, y: int, w: int, h: int) -> None:
        s = self.summary
        colors = T.heat_colors()
        colors[0] = T.mix(T.CARD, T.LINE, 0.7)
        if not s.single_year:
            soft = [colors[0]] + [
                T.mix(T.CARD, T.ACCENT, t) for t in (0.1, 0.2, 0.34, 0.62)
            ]
            self._year_matrix(c, x, y, w, soft)
            return
        year = int(s.focus_year)
        c.heading(x, y, w, f"Activity · {year}", T.plural(len(s.daily), "active day"))
        level = self._levels(list(s.daily.values()))
        if w < 58:
            self._month_rows(c, x, y + 2, w, year, colors, level)
            return

        start = date(year, 1, 1)
        first = start - timedelta(days=start.weekday())
        weeks = ((date(year, 12, 31) - first).days) // 7 + 1
        step = 2 if w >= weeks * 2 + 4 else 1
        side = step == 1 and w >= weeks + 4 + 30
        gx = x + 4 if side else x + 4 + max(0, (w - 4 - weeks * step) // 2)
        rows, top = 7, y + 3
        for r in range(0, 7, 2):
            c.text(gx - 4, top + r, T.WEEKDAYS[r], T.FAINT)
        for wk in range(weeks):
            cx = gx + wk * step
            for r in range(7):
                day = first + timedelta(days=wk * 7 + r)
                if day.year != year:
                    continue
                if day.day == 1:
                    c.text(cx, y + 2, T.MONTHS[day.month - 1], T.MUTED)
                c.put(
                    cx,
                    top + r,
                    "■" if step == 2 else "▪",
                    colors[level(s.daily.get(day, 0))],
                )
                if day in s.by_day:
                    c.hit(cx, top + r, step, 1, partial(self.on_open, s.by_day[day]))

        ly = top + rows + 1
        c.text(gx, ly, "Click a day to open it", T.FAINT)
        lx = c.text(gx + weeks * step - 19, ly, "Less ", T.FAINT)
        for col in colors:
            lx = c.text(lx, ly, "■ ", col)
        c.text(lx, ly, "More", T.FAINT)

        if side:
            sx = gx + weeks + 5
            d = s.data
            facts = [
                ("Avg per week", f"{d.total_distance / 52.18:.1f} km"),
                (
                    "Avg per active day",
                    f"{d.total_distance / max(1, len(s.daily)):.1f} km",
                ),
                ("Biggest day", f"{max(s.daily.values()):.1f} km"),
                ("Share of year active", f"{len(s.daily) / 365 * 100:.0f}%"),
            ]
            for i, (k, v) in enumerate(facts):
                c.text(sx, top + i * 2, k, T.MUTED, width=x + w - sx - len(v) - 1)
                c.rtext(x + w, top + i * 2, v, T.BRIGHT, bold=True)

    def _month_rows(self, c, x, y, w, year, colors, level) -> None:
        """Compact heatmap: one row per two months using half blocks."""
        s = self.summary
        for m in range(0, 12, 2):
            cy = y + m // 2
            c.text(x, cy, T.MONTHS[m], T.FAINT)
            for dd in range(31):
                pair = []
                for mm in (m, m + 1):
                    try:
                        day = date(year, mm + 1, dd + 1)
                        pair.append(colors[level(s.daily.get(day, 0))])
                    except ValueError:
                        pair.append(T.CARD)
                if x + 4 + dd < x + w:
                    c.put(x + 4 + dd, cy, "▀", pair[0], pair[1])
        c.text(x, y + 7, "Each row holds two months, days 1–31", T.FAINT, width=w)

    def _year_matrix(self, c, x, y, w, colors) -> None:
        s, d = self.summary, self.summary.data
        c.heading(x, y, w, "Distance by month", "click a year to focus")
        grid = {yr: [0.0] * 12 for yr in d.years}
        for day, km in s.daily.items():
            grid[str(day.year)][day.month - 1] += km
        level = self._levels([v for row in grid.values() for v in row])
        cw = max(2, min(12, (w - 16) // 12))
        for m in range(12):
            c.ctext(
                x + 6 + m * cw,
                y + 2,
                cw - 1,
                T.MONTHS[m] if cw >= 4 else T.MONTHS[m][0],
                T.MUTED,
            )
        for i, yr in enumerate(d.years):
            cy = y + 3 + i
            c.text(x, cy, yr, T.TEXT, bold=True)
            for m, v in enumerate(grid[yr]):
                lv = level(v)
                cx = x + 6 + m * cw
                c.fill(cx, cy, cw - 1, 1, colors[lv])
                if v and cw >= 5:
                    c.ctext(
                        cx, cy, cw - 1, f"{v:.0f}", T.ON_ACCENT if lv == 4 else T.TEXT
                    )
            c.rtext(
                x + 6 + 12 * cw + 9,
                cy,
                f"{d.year_stats[yr].total_distance:,.0f} km",
                T.MUTED,
            )
            c.hit(x, cy, w, 1, partial(self.on_year, yr))

    # ── trend bars ─────────────────────────────────────────

    def _trend(self, c: Canvas, x: int, y: int, w: int, h: int) -> None:
        s = self.summary
        vals = s.trend
        peak = max(vals) or 1
        active = [v for v in vals if v > 0]
        avg = sum(active) / len(active) if active else 0
        unit = "month" if s.single_year else "year"
        c.heading(x, y, w, f"Distance per {unit}", f"avg {avg:,.0f} km")
        n = len(vals)
        if n > w:
            vals, labels, counts = vals[-w:], s.trend_labels[-w:], s.trend_counts[-w:]
            n = w
        else:
            labels, counts = s.trend_labels, s.trend_counts
        slot = w // n
        bw = max(1, min(8, slot - (2 if slot >= 6 else 1)))
        gx = x + (w - slot * n) // 2
        ch = h - 6
        base = y + 2 + ch
        whole = peak >= 100

        def center(i: int, row: int, text: str, fg: str, bold: bool = False) -> None:
            if len(text) < slot or len(text) == 1:
                left = gx + i * slot + (bw - len(text) + 1) // 2
                c.text(max(x, left), row, text, fg, bold=bold)

        for i, v in enumerate(vals):
            bx = gx + i * slot
            top = v == peak
            color = T.ACCENT if top else T.mix(T.ACCENT, T.TEAL, 0.55)
            if v > 0:
                c.vbar(bx, base, bw, ch, v / peak, color, T.mix(T.CARD, color, 0.3))
                used = -(-max(1, round(v / peak * ch * 8)) // 8)
                label = f"{v:.0f}" if whole else f"{v:.1f}"
                if len(label) >= slot:
                    label = T.fmt_short(v) if v >= 1000 else f"{v:.0f}"
                center(i, base - used, label, T.ACCENT if top else T.TEXT, top)
            else:
                c.hline(bx, base, bw, T.LINE, "▁")
            name = labels[i]
            if len(name) >= slot:
                name = name[0] if s.single_year else name[2:]
            center(i, base + 1, name, T.BRIGHT if top else T.MUTED)
            center(i, base + 2, str(counts[i]) if counts[i] else "·", T.FAINT)
            if not s.single_year:
                c.hit(bx, y + 2, slot, ch + 4, partial(self.on_year, labels[i]))

    # ── cumulative ─────────────────────────────────────────

    def _area(self, c, x, y, w, h, series, peak, color, ghost=None) -> None:
        def sample(vals, n):
            return [vals[min(len(vals) - 1, int(i * len(vals) / n))] for i in range(n)]

        cols = sample(series, w)
        for i, v in enumerate(cols):
            if v > 0:
                c.vbar(
                    x + i,
                    y + h - 1,
                    1,
                    h,
                    v / peak,
                    T.mix(T.CARD, color, 0.7),
                    T.mix(T.CARD, color, 0.12),
                )
        if ghost:
            line = BrailleCanvas(w, h)
            pts = [
                (i, round((h * 4 - 1) * (1 - v / peak)))
                for i, v in enumerate(sample(ghost, w * 2))
            ]
            for a, b in pairwise(pts):
                line.draw_line(*a, *b)
            for i, bits in line.cells.items():
                cx, cy = x + i % w, y + i // w
                under = c.ch[cy][cx]
                if under == "█":
                    c.put(cx, cy, chr(BRAILLE_BASE + bits), T.BRIGHT, c.fg[cy][cx])
                elif under == " ":
                    c.put(cx, cy, chr(BRAILLE_BASE + bits), T.BLUE)

    def _cumulative(self, c: Canvas, x: int, y: int, w: int, h: int) -> None:
        s = self.summary
        cur = cumulative(s.data)
        prev = cumulative(s.previous) if s.previous and s.previous.total_count else None
        c.heading(x, y, w, "Cumulative distance")
        lx = c.spans(
            x,
            y + 2,
            ("■ ", T.ACCENT),
            (f"{s.focus_year}  ", T.TEXT),
            (f"{cur[-1]:,.0f} km", T.BRIGHT, True),
        )
        if prev:
            c.spans(
                lx,
                y + 2,
                ("    ┅ ", T.BLUE),
                (f"{int(s.focus_year) - 1}  ", T.TEXT),
                (f"{prev[-1]:,.0f} km", T.MUTED),
                limit=x + w,
            )
        peak = max(cur[-1], prev[-1] if prev else 0) or 1
        ch = h - 6
        last = max(s.daily).timetuple().tm_yday
        shown = cur[:last] if date.today().year == int(s.focus_year) else cur
        cw = max(1, round(w * len(shown) / len(cur)))
        if prev:
            self._area(c, x, y + 4, w, ch, [0.0], peak, T.ACCENT, prev)
        self._area(
            c,
            x,
            y + 4,
            cw,
            ch,
            shown,
            peak,
            T.ACCENT,
            prev[: len(shown)] if prev else None,
        )
        for m in (0, 3, 6, 9):
            c.text(x + w * m // 12, y + h - 2, T.MONTHS[m], T.MUTED)
        c.rtext(x + w, y + h - 2, "Dec", T.MUTED)

    def _season(self, c: Canvas, x: int, y: int, w: int, h: int) -> None:
        s = self.summary
        n = len(s.data.years)
        avg = [v / n for v in s.monthly]
        peak = max(avg) or 1
        c.heading(x, y, w, "Average month", "km")
        for m, v in enumerate(avg):
            cy = y + 2 + m
            c.text(x, cy, T.MONTHS[m], T.MUTED)
            color = T.ACCENT if v == peak else T.TEAL
            c.meter(
                x + 5, cy, w - 12, v / peak, color, start=T.mix(T.CARD, color, 0.35)
            )
            c.rtext(x + w, cy, f"{v:.0f}", T.TEXT)

    # ── distributions ──────────────────────────────────────

    def _hours(self, c: Canvas, x: int, y: int, w: int, h: int) -> None:
        s = self.summary
        periods = {n: sum(s.hours[lo:hi]) for n, lo, hi in PERIOD_RANGES}
        best = max(periods, key=periods.get)
        total = sum(s.hours) or 1
        c.heading(
            x, y, w, "Time of day", f"{best} {periods[best] * 100 // total}%", T.AMBER
        )
        lo = 0
        if 24 < w < 48:
            # Drop quiet early hours so each bar can be two cells wide.
            first = next((i for i, v in enumerate(s.hours) if v), 0)
            if first >= 24 - w // 2:
                lo = 24 - w // 2
        n = 24 - lo
        slot = max(1, w // n)
        bw = slot - 1 if slot >= 3 else slot
        gx = x + max(0, (w - slot * n) // 2)
        peak = max(s.hours) or 1
        ch = h - 5
        stops = (T.VIOLET, T.BLUE, T.AMBER, T.ORANGE, T.RED, T.VIOLET)
        for hr in range(lo, 24):
            v = s.hours[hr]
            bx = gx + (hr - lo) * slot
            if bx + bw > x + w:
                break
            col = T.gradient(stops, hr / 23)
            if v:
                c.vbar(bx, y + 1 + ch, bw, ch, v / peak, col, T.mix(T.CARD, col, 0.35))
            else:
                c.hline(bx, y + 1 + ch, bw, T.LINE, "▁")
            if hr % 6 == 0 and bx + 2 <= x + w:
                c.text(bx, y + 2 + ch, f"{hr:02d}", T.MUTED)
        top = sorted(periods.items(), key=lambda kv: -kv[1])[:3]
        c.text(
            x, y + h - 1, " · ".join(f"{k} {v}" for k, v in top if v), T.FAINT, width=w
        )

    def _weekdays(self, c: Canvas, x: int, y: int, w: int, h: int) -> None:
        s = self.summary
        peak = max(s.weekdays) or 1
        best = max(range(7), key=lambda i: s.weekdays[i])
        c.heading(x, y, w, "Day of week", f"most on {T.WEEKDAYS[best]}", T.BLUE)
        for i, v in enumerate(s.weekdays):
            cy = y + 2 + i
            col = T.BLUE if v == peak else T.mix(T.CARD, T.BLUE, 0.6)
            c.text(x, cy, T.WEEKDAYS[i], T.BRIGHT if v == peak else T.MUTED)
            c.meter(x + 5, cy, w - 19, v / peak, col, start=T.mix(T.CARD, col, 0.4))
            c.rtext(x + w - 6, cy, T.fmt_short(v), T.TEXT)
            c.rtext(x + w, cy, f"{s.weekday_counts[i]}×", T.FAINT)

    def _buckets(self, c: Canvas, x: int, y: int, w: int, h: int) -> None:
        s = self.summary
        peak = max(v for _, v in s.buckets) or 1
        total = sum(v for _, v in s.buckets) or 1
        c.heading(x, y, w, "Distance mix", "km", T.ORANGE)
        stops = (T.TEAL, T.ACCENT, T.AMBER, T.ORANGE, T.RED)
        for i, (name, v) in enumerate(s.buckets):
            cy = y + 2 + i
            col = T.gradient(stops, i / 5)
            c.text(x, cy, name, T.MUTED)
            c.meter(x + 8, cy, w - 20, v / peak, col, start=T.mix(T.CARD, col, 0.4))
            c.rtext(x + w - 6, cy, f"{v:,}", T.TEXT if v else T.FAINT)
            c.rtext(x + w, cy, f"{v * 100 / total:.0f}%", T.FAINT)

    # ── highlights & cities ────────────────────────────────

    def _highlights(self, c: Canvas, x: int, y: int, w: int, h: int) -> None:
        s, d = self.summary, self.summary.data
        c.heading(x, y, w, "Highlights", color=T.AMBER)
        rows: list[tuple[str, str, str, str, Activity | None]] = []

        def when(a: Activity) -> str:
            return T.fmt_date(a, year=not s.single_year)

        if s.longest:
            rows.append(
                (
                    "★",
                    "Longest",
                    f"{s.longest.distance_km:.2f} km",
                    when(s.longest),
                    s.longest,
                )
            )
        if s.fastest:
            rows.append(
                (
                    "»",
                    "Fastest (3K+)",
                    f"{T.fmt_pace(s.fastest.pace_seconds_per_km)} /km",
                    when(s.fastest),
                    s.fastest,
                )
            )
        if s.best_week:
            day, km = s.best_week
            stamp = f"{T.MONTHS[day.month - 1]} {day.day}" + (
                "" if s.single_year else f", {day.year}"
            )
            rows.append(("◆", "Best week", f"{km:.1f} km", stamp, None))
        if s.best_month:
            (yr, mo), km = s.best_month
            stamp = T.MONTHS[mo - 1] + ("" if s.single_year else f" {yr}")
            rows.append(("◆", "Best month", f"{km:,.0f} km", stamp, None))
        rows.append(("▲", "Longest streak", T.plural(s.streak, "day"), "", None))
        if d.overall_avg_hr:
            rows.append(
                ("♥", "Avg heart rate", f"{d.overall_avg_hr:.0f} bpm", "", None)
            )
        if d.total_elevation:
            rows.append(
                ("△", "Elevation gain", f"{d.total_elevation:,.0f} m", "", None)
            )
        for i, (icon, name, val, note, act) in enumerate(rows[: h - 4]):
            cy = y + 2 + i
            c.put(x, cy, icon, T.AMBER)
            c.text(x + 2, cy, name, T.MUTED)
            c.text(x + 19, cy, val, T.BRIGHT, bold=True)
            if x + 19 + len(val) + len(note) + 2 <= x + w:
                c.rtext(x + w, cy, note, T.FAINT)
            if act:
                c.hit(x, cy, w, 1, partial(self.on_open, act))
        if s.noun[0] == "run" or "Run" in d.type_counts:
            bx = x
            for key, n in d.races.items():
                text = f"{T.RACE_NAMES[key]} × {n}"
                if n and bx + len(text) + 2 <= x + w:
                    bx = c.badge(bx, y + h - 1, text, T.RACE_COLORS[key]) + 1

    def _cities(self, c: Canvas, x: int, y: int, w: int, h: int) -> None:
        d = self.summary.data
        note = f"{T.plural(len(d.city_details), 'city', 'cities')} · {T.plural(len(d.countries), 'country', 'countries')}"
        c.heading(x, y, w, "Places", note, T.TEAL)
        cities = sorted(d.city_details.values(), key=lambda v: -v.total_distance)[
            : h - 3
        ]
        peak = cities[0].total_distance or 1
        nw = min(16, max(width_of(clean(v.city)) for v in cities))
        for i, v in enumerate(cities):
            cy = y + 2 + i
            c.text(x, cy, f"{i + 1}", T.FAINT)
            c.text(x + 3, cy, clean(v.city), T.TEXT, width=nw)
            c.meter(
                x + nw + 5,
                cy,
                w - nw - 24,
                v.total_distance / peak,
                T.TEAL,
                start=T.mix(T.CARD, T.TEAL, 0.35),
            )
            c.rtext(x + w - 8, cy, f"{T.fmt_short(v.total_distance)} km", T.TEXT)
            c.rtext(x + w, cy, f"{v.count}×", T.FAINT)

    # ── tables ─────────────────────────────────────────────

    def _years(self, c: Canvas, x: int, y: int, w: int, h: int) -> None:
        d = self.summary.data
        c.heading(x, y, w, "Year by year", "click to open")
        cols = [
            ("Count", 7),
            ("km", 8),
            ("Pace", 7),
            ("HR", 6),
            ("Longest", 9),
            ("Streak", 8),
            ("Elev", 8),
        ]
        while len(cols) > 3 and sum(cw for _, cw in cols) > w - 20:
            cols.pop()
        bw = w - 7 - sum(cw for _, cw in cols) - 1
        tx = x + 7 + bw + 1
        c.text(x, y + 2, "Year", T.FAINT)
        cx = tx
        for name, cw in cols:
            cx += cw
            c.rtext(cx, y + 2, name, T.FAINT)
        peak = max(v.total_distance for v in d.year_stats.values()) or 1
        for i, yr in enumerate(d.years):
            ys, cy = d.year_stats[yr], y + 3 + i
            c.text(x, cy, yr, T.BRIGHT, bold=True)
            col = (
                T.ACCENT if ys.total_distance == peak else T.mix(T.ACCENT, T.TEAL, 0.6)
            )
            c.meter(
                x + 7,
                cy,
                bw,
                ys.total_distance / peak,
                col,
                start=T.mix(T.CARD, col, 0.35),
            )
            vals = [
                f"{ys.count:,}",
                f"{ys.total_distance:,.0f}",
                T.fmt_pace(T.pace_of(ys.total_distance, ys.total_time_sec)),
                f"{ys.avg_heart_rate:.0f}" if ys.avg_heart_rate else "–",
                f"{ys.max_distance:.1f}",
                f"{ys.streak}d",
                f"{ys.total_elevation:,.0f}" if ys.total_elevation else "–",
            ]
            cx = tx
            for (_, cw), v in zip(cols, vals):
                cx += cw
                c.rtext(cx, cy, v, T.FAINT if v == "–" else T.TEXT)
            c.hit(x, cy, w, 1, partial(self.on_year, yr))

    def _types(self, c: Canvas, x: int, y: int, w: int, h: int) -> None:
        d = self.summary.data
        c.heading(x, y, w, "By activity type")
        peak = max(d.type_distances.values()) or 1
        for i, name in enumerate(
            sorted(d.type_counts, key=lambda k: -d.type_counts[k])
        ):
            cy, col = y + 2 + i, T.sport_color(name)
            c.put(x, cy, "●", col)
            c.text(x + 2, cy, clean(name), T.TEXT, width=12)
            c.meter(
                x + 16,
                cy,
                w - 38,
                d.type_distances[name] / peak,
                col,
                start=T.mix(T.CARD, col, 0.35),
            )
            c.rtext(x + w - 9, cy, f"{d.type_distances[name]:,.0f} km", T.TEXT)
            c.rtext(x + w, cy, f"{d.type_counts[name]:,}×", T.FAINT)
