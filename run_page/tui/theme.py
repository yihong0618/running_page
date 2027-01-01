"""Palette, colour helpers and formatting shared by the TUI views."""

from __future__ import annotations

from functools import lru_cache

from .data import Activity

# Aligned with the dark dashboard theme in src/themes/dashboard/index.css.
BG = "#0e0f11"
CARD = "#18191c"
CARD_HI = "#212328"
LINE = "#2c2e34"
FAINT = "#7a808a"
MUTED = "#9b9fa8"
TEXT = "#d6d8dd"
BRIGHT = "#f7f7f8"
ON_ACCENT = "#121300"

ACCENT = "#b5e873"
ACCENT_DIM = "#283323"
TEAL = "#2dd4a7"
ORANGE = "#f97316"
AMBER = "#fbbf24"
RED = "#f43f5e"
BLUE = "#60a5fa"
GREEN = "#4ade80"
VIOLET = "#a78bfa"
CYAN = "#4dd2ff"

TYPE_COLORS = {
    "Run": ORANGE,
    "Ride": BLUE,
    "Hike": GREEN,
    "Walk": GREEN,
    "Swim": CYAN,
    "Ski": "#bae6fd",
    "Workout": VIOLET,
}

RACE_NAMES = {"全程马拉松": "Marathon", "半程马拉松": "Half", "10K": "10K+"}
RACE_COLORS = {"全程马拉松": RED, "半程马拉松": AMBER, "10K": TEAL}

MONTHS = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
]
WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def _rgb(color: str) -> tuple[int, int, int]:
    return int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16)


@lru_cache(maxsize=8192)
def _mix(a: str, b: str, step: int) -> str:
    t = step / 64
    return "#" + "".join(
        f"{round(x + (y - x) * t):02x}" for x, y in zip(_rgb(a), _rgb(b))
    )


def mix(a: str, b: str, t: float) -> str:
    """Blend colour `a` towards `b`."""
    return _mix(a, b, round(max(0.0, min(1.0, t)) * 64))


def gradient(stops: tuple[str, ...], t: float) -> str:
    t = max(0.0, min(1.0, t)) * (len(stops) - 1)
    i = min(int(t), len(stops) - 2)
    return mix(stops[i], stops[i + 1], t - i)


def sport_color(sport: str) -> str:
    return TYPE_COLORS.get(sport, CYAN)


def activity_color(a: Activity) -> str:
    """Colour used to draw an activity's route."""
    if a.sport_type_normalized == "Run":
        if a.distance_km >= 21:
            return RED
        if (a.subtype or "").lower() == "trail":
            return GREEN
    return sport_color(a.sport_type_normalized)


def route_stops(a: Activity) -> tuple[str, str, str]:
    base = activity_color(a)
    if base == ORANGE:
        return ("#fde047", ORANGE, "#f43f5e")
    if base == RED:
        return ("#fb923c", RED, "#d946ef")
    return (mix(base, "#ffffff", 0.45), base, mix(base, VIOLET, 0.6))


def heat_colors(accent: str = ACCENT) -> list[str]:
    return [CARD_HI] + [mix(CARD, accent, t) for t in (0.3, 0.5, 0.74, 1.0)]


# ── formatting ─────────────────────────────────────────────


def fmt_km(km: float) -> str:
    if km >= 10000:
        return f"{km:,.0f}"
    if km >= 100:
        return f"{km:,.1f}"
    return f"{km:.2f}"


def fmt_short(km: float) -> str:
    if km >= 1000:
        return f"{km / 1000:.1f}k"
    if km >= 10:
        return f"{km:.0f}"
    return f"{km:.1f}"


def fmt_clock(seconds: float) -> str:
    s = int(seconds)
    h, rem = divmod(s, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def fmt_pace(sec_per_km: float | None) -> str:
    if not sec_per_km or sec_per_km <= 0 or sec_per_km >= 6000:
        return "–"
    m, s = divmod(round(sec_per_km), 60)
    return f"{m}:{s:02d}"


def pace_of(km: float, seconds: float) -> float | None:
    return seconds / km if km > 0 and seconds > 0 else None


def fmt_date(a: Activity, year: bool = True) -> str:
    d = a.date_obj
    out = f"{WEEKDAYS[d.weekday()]}, {MONTHS[d.month - 1]} {d.day}"
    return f"{out}, {d.year}" if year else out


def plural(n: int, word: str, many: str | None = None) -> str:
    return f"{n:,} {word if n == 1 else (many or word + 's')}"
