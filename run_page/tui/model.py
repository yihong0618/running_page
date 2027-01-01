"""Pre-computed context and chart series derived from the activity list."""

from __future__ import annotations

from bisect import bisect_left
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from itertools import pairwise

from .data import Activity, AggregatedData, aggregate_activities
from .theme import MONTHS, pace_of


@dataclass
class RunContext:
    week_no: int
    week_km: float
    week_days: list[float]
    month_km: float
    year_km: float
    month_idx: int
    month_count: int
    year_idx: int
    year_count: int
    year_total: float
    pace_rank: float | None  # share of the year's activities that were slower


class History:
    """The full, unfiltered activity history with per-run context."""

    def __init__(self, activities: list[Activity]):
        self.activities = sorted(
            activities, key=lambda a: (a.start_date_local, a.run_id)
        )
        self.data = aggregate_activities(self.activities)
        self._ctx: dict[int, RunContext] = {}
        self._pos = {id(a): i for i, a in enumerate(self.activities)}
        self._build()

    def recent(self, a: Activity, n: int) -> list[Activity]:
        """The `n` activities up to and including `a`."""
        i = self._pos.get(id(a), 0)
        return self.activities[max(0, i - n + 1) : i + 1]

    def context(self, a: Activity) -> RunContext | None:
        return self._ctx.get(id(a))

    def _build(self) -> None:
        by_year: dict[str, list[Activity]] = defaultdict(list)
        by_week: dict[tuple[int, int], list[float]] = defaultdict(lambda: [0.0] * 7)
        month_counts: dict[str, int] = defaultdict(int)
        for a in self.activities:
            by_year[a.year].append(a)
            iso = a.date_obj.isocalendar()
            by_week[(iso[0], iso[1])][iso[2] - 1] += a.distance_km
            month_counts[a.date_local[:7]] += 1

        week_km: dict[tuple[int, int], float] = defaultdict(float)
        for year, acts in by_year.items():
            paces = sorted(p for a in acts if (p := a.pace_seconds_per_km))
            total = self.data.year_stats[year].total_distance
            ytd = 0.0
            mtd: dict[str, float] = defaultdict(float)
            midx: dict[str, int] = defaultdict(int)
            for i, a in enumerate(acts, 1):
                iso = a.date_obj.isocalendar()
                wk, mo = (iso[0], iso[1]), a.date_local[:7]
                km = a.distance_km
                ytd += km
                week_km[wk] += km
                mtd[mo] += km
                midx[mo] += 1
                pace = a.pace_seconds_per_km
                self._ctx[id(a)] = RunContext(
                    week_no=iso[1],
                    week_km=week_km[wk],
                    week_days=by_week[wk],
                    month_km=mtd[mo],
                    year_km=ytd,
                    month_idx=midx[mo],
                    month_count=month_counts[mo],
                    year_idx=i,
                    year_count=len(acts),
                    year_total=total,
                    pace_rank=(
                        1 - bisect_left(paces, pace) / max(1, len(paces) - 1)
                        if pace and len(paces) > 1
                        else None
                    ),
                )


def longest_streak(days: set[date]) -> int:
    best = run = 0
    prev = None
    for d in sorted(days):
        run = run + 1 if prev and (d - prev).days == 1 else 1
        best = max(best, run)
        prev = d
    return best


class Summary:
    """Chart series for the currently filtered activities."""

    def __init__(
        self,
        data: AggregatedData,
        year: str = "All",
        sport: str = "All",
        previous: AggregatedData | None = None,
    ):
        self.data = data
        self.year = year
        self.sport = sport
        self.previous = previous
        acts = data.activities
        self.single_year = len(data.years) <= 1
        self.focus_year = (
            year if year != "All" else (data.years[0] if data.years else "")
        )

        self.daily: dict[date, float] = defaultdict(float)
        self.by_day: dict[date, Activity] = {}
        self.hours = [0] * 24
        self.weekdays = [0.0] * 7
        self.weekday_counts = [0] * 7
        self.monthly = [0.0] * 12
        self.monthly_counts = [0] * 12
        weekly: dict[date, float] = defaultdict(float)

        for a in acts:
            d, km = a.date_obj, a.distance_km
            self.daily[d] += km
            if d not in self.by_day or km > self.by_day[d].distance_km:
                self.by_day[d] = a
            self.hours[a.hour % 24] += 1
            self.weekdays[d.weekday()] += km
            self.weekday_counts[d.weekday()] += 1
            self.monthly[d.month - 1] += km
            self.monthly_counts[d.month - 1] += 1
            weekly[d - timedelta(days=d.weekday())] += km

        self.streak = longest_streak(set(self.daily))
        self.pace = pace_of(data.total_distance, data.total_time_sec)
        self.longest = max(acts, key=lambda a: a.distance_km, default=None)
        paced = [
            a for a in acts if a.distance_km >= 3 and (a.pace_seconds_per_km or 0) > 120
        ]
        self.fastest = min(paced, key=lambda a: a.pace_seconds_per_km, default=None)
        self.best_week = max(weekly.items(), key=lambda kv: kv[1], default=None)
        per_month: dict[tuple[int, int], float] = defaultdict(float)
        for d, km in self.daily.items():
            per_month[(d.year, d.month)] += km
        self.best_month = max(per_month.items(), key=lambda kv: kv[1], default=None)

        # Trend series: months within a year, years across several.
        if self.single_year:
            self.trend_labels = list(MONTHS)
            self.trend = self.monthly
            self.trend_counts = self.monthly_counts
        else:
            years = sorted(data.years)
            self.trend_labels = years
            self.trend = [data.year_stats[y].total_distance for y in years]
            self.trend_counts = [data.year_stats[y].count for y in years]

        # Dense series for sparklines.
        self.series: list[float] = []
        if weekly and self.single_year and self.focus_year.isdigit():
            y = int(self.focus_year)
            d = date(y, 1, 1)
            d -= timedelta(days=d.weekday())
            while d <= date(y, 12, 31):
                self.series.append(weekly.get(d, 0.0))
                d += timedelta(days=7)
        elif per_month:
            (y, m), end = min(per_month), max(per_month)
            while (y, m) <= end:
                self.series.append(per_month.get((y, m), 0.0))
                y, m = (y + 1, 1) if m == 12 else (y, m + 1)

        self.buckets = self._buckets(acts)

    def _buckets(self, acts: list[Activity]) -> list[tuple[str, int]]:
        if self.sport == "Ride":
            edges = [0, 10, 20, 40, 60, 100]
        else:
            edges = [0, 3, 5, 10, 21, 42]
        counts = [0] * len(edges)
        for a in acts:
            counts[max(0, bisect_left(edges, a.distance_km + 1e-9) - 1)] += 1
        labels = [f"<{edges[1]}"]
        labels += [f"{lo}–{hi}" for lo, hi in pairwise(edges[1:])]
        labels.append(f"{edges[-1]}+")
        return list(zip(labels, counts))

    @property
    def noun(self) -> tuple[str, str]:
        if set(self.data.type_counts) == {"Run"}:
            return "run", "runs"
        if set(self.data.type_counts) == {"Ride"}:
            return "ride", "rides"
        return "activity", "activities"

    def delta(self) -> float | None:
        """Relative change against the previous year, if comparable."""
        if not self.previous:
            return None
        before = self.previous.total_distance
        today = date.today()
        if self.year == str(today.year):
            # Compare an unfinished year with the same span of the last one.
            cutoff = today.isoformat()[5:]
            before = sum(
                a.distance_km
                for a in self.previous.activities
                if a.date_local[5:] <= cutoff
            )
        if before <= 0:
            return None
        return self.data.total_distance / before - 1


def cumulative(data: AggregatedData) -> list[float]:
    """Running total for each day of the year."""
    per_day = [0.0] * 366
    for a in data.activities:
        per_day[a.date_obj.timetuple().tm_yday - 1] += a.distance_km
    out, total = [], 0.0
    for v in per_day:
        total += v
        out.append(total)
    return out
