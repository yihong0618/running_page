"""running_page TUI — full-featured terminal UI for browsing running activities."""

from __future__ import annotations

from functools import partial
from pathlib import Path

from textual.app import App, ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.theme import Theme

from . import theme as T
from .braille import RouteIndex
from .canvas import Canvas, Surface, clean, truncate, width_of
from .data import Activity, aggregate_activities, find_data_file, load_activities
from .model import History, Summary
from .stats import StatsView
from .views import (
    SORTS,
    ActivityList,
    DetailPanel,
    Gallery,
    RouteMap,
    SummaryStrip,
    sort_activities,
)

VIEWS = [("list", "Activities"), ("stats", "Stats"), ("tracks", "Tracks")]

HINTS = {
    "list": [
        ("↑↓", "move"),
        ("←→", "year"),
        ("a", "all"),
        ("t", "type"),
        ("s", "sort"),
        ("f", "map"),
        ("space", "replay"),
    ],
    "stats": [
        ("↑↓", "scroll"),
        ("←→", "year"),
        ("a", "all"),
        ("t", "type"),
        ("r", "refresh"),
    ],
    "tracks": [
        ("↑↓←→", "move"),
        ("enter", "open"),
        ("[ ]", "year"),
        ("a", "all"),
        ("t", "type"),
        ("s", "sort"),
    ],
}

HELP = [
    (
        "Navigate",
        [
            ("1 2 3", "Switch view"),
            ("Tab", "Next view"),
            ("↑ ↓  j k", "Move or scroll"),
            ("n p", "Next / previous activity"),
            ("PgUp PgDn", "Page up / down"),
            ("g G", "Jump to start / end"),
        ],
    ),
    (
        "Filter",
        [
            ("← →  [ ]", "Older / newer year"),
            ("y", "Cycle years"),
            ("a", "Toggle all years"),
            ("t", "Cycle activity types"),
            ("s", "Change sort order"),
        ],
    ),
    (
        "Explore",
        [
            ("f", "Expand the route map"),
            ("Space", "Replay the route"),
            ("Enter", "Open track / expand map"),
            ("r", "Reload data"),
            ("q", "Quit"),
        ],
    ),
]


class TopBar(Surface):
    def paint(self, c: Canvas) -> None:
        app: RunningTUI = self.app
        y = c.h // 2
        x = 0
        if c.w >= 96:
            x = (
                c.spans(
                    x,
                    y,
                    ("◆ ", T.ACCENT, True),
                    ("running", T.BRIGHT, True),
                    ("_page", T.ACCENT, True),
                )
                + 3
            )
        for i, (key, name) in enumerate(VIEWS, 1):
            active = key == app.view
            label = (
                f" {i} {name} "
                if c.w >= 72
                else f" {'List' if key == 'list' else name} "
            )
            if active:
                c.text(x, y, label, T.ON_ACCENT, T.ACCENT, bold=True)
            else:
                c.text(x, y, label, T.MUTED, T.CARD)
            if not active and c.w >= 72:
                c.put(x + 1, y, str(i), T.FAINT)
            c.hit(x, y, len(label), 1, partial(app.show_view, key))
            x += len(label) + 1

        right = c.w
        if len(app.sports) > 1:
            sport = (
                "All types" if app.sport == "All" else truncate(clean(app.sport), 14)
            )
            color = T.MUTED if app.sport == "All" else T.sport_color(app.sport)
            label = f" ● {sport} "
            right -= width_of(label)
            c.text(right, y, label, T.TEXT, T.CARD_HI)
            c.put(right + 1, y, "●", color)
            c.hit(right, y, width_of(label), 1, app.action_next_type)
            right -= 2

        years = app.years[::-1]
        if not years:
            return
        room = (right - x - 2) // 6 - 1
        if room < 3:
            label = f" ‹ {app.year} › "
            cx = right - len(label)
            if cx > x:
                c.text(cx, y, label, T.ACCENT, T.ACCENT_DIM, bold=True)
                c.hit(cx, y, len(label), 1, app.action_next_year)
            return
        idx = years.index(app.year) if app.year in years else len(years) - 1
        start = max(0, min(idx - room // 2, len(years) - room))
        shown = ["All", *years[start : start + room]]
        cx = right - len(shown) * 6
        if start > 0:
            c.put(cx + 5, y, "‹", T.FAINT)
        for yr in shown:
            label = f"{yr:^6}"[:6] if yr != "All" else " All "
            if yr == app.year:
                c.text(cx, y, label, T.ACCENT, T.ACCENT_DIM, bold=True)
            else:
                c.text(cx, y, label, T.MUTED)
            c.hit(cx, y, len(label), 1, partial(app.set_year, yr))
            cx += 6


class StatusBar(Surface):
    def __init__(self, **kwargs) -> None:
        super().__init__(**kwargs)
        self.status = ""
        self.status_color = T.MUTED

    def flash(self, text: str, color: str = T.ACCENT) -> None:
        self.status, self.status_color = text, color
        self.repaint()
        self.set_timer(2.5, partial(self._clear, text))

    def _clear(self, text: str) -> None:
        if self.status == text:
            self.status = ""
            self.repaint()

    def paint(self, c: Canvas) -> None:
        app: RunningTUI = self.app
        right = c.rtext(c.w, 0, " quit", T.MUTED)
        right = c.rtext(right, 0, " q ", T.TEXT, bg=T.CARD_HI, bold=True)
        c.hit(right, 0, 8, 1, app.exit)
        end = right - 2
        right = c.rtext(end, 0, " help", T.MUTED)
        right = c.rtext(right, 0, " ? ", T.TEXT, bg=T.CARD_HI, bold=True)
        c.hit(right, 0, end - right, 1, app.action_help)
        if self.status and width_of(self.status) < right - 20:
            right = c.rtext(right - 3, 0, self.status, self.status_color)
        x = 0
        for key, desc in HINTS[app.view]:
            if x + width_of(key) + len(desc) + 5 > right:
                break
            x = c.text(x, 0, f" {key} ", T.TEXT, T.CARD_HI, bold=True)
            x = c.text(x, 0, f" {desc}  ", T.MUTED)


class HelpBody(Surface):
    def paint(self, c: Canvas) -> None:
        c.fill(0, 0, c.w, c.h, T.CARD)
        c.heading(3, 1, c.w - 6, "Keyboard shortcuts", "esc to close")
        two = c.w >= 80
        gap = 1 if c.h >= 25 or two else 0
        y = 3 if gap else 2
        for i, (group, keys) in enumerate(HELP):
            x, w = (44, c.w - 46) if two and i else (3, 38 if two else c.w - 5)
            if two and i == 1:
                y = 3 if gap else 2
            c.text(x, y, group.upper(), T.ACCENT, bold=True)
            y += 1
            for key, desc in keys:
                c.text(x, y, key, T.BRIGHT, bold=True)
                c.text(x + 12, y, desc, T.MUTED, width=w - 12)
                y += 1
            y += gap


class HelpScreen(ModalScreen):
    BINDINGS = [Binding("escape,q,enter,question_mark", "dismiss")]  # noqa: RUF012

    def compose(self) -> ComposeResult:
        yield HelpBody(id="help")

    def on_click(self) -> None:
        self.dismiss()


class RunningTUI(App):
    """running_page TUI — browse your running history in the terminal."""

    ENABLE_COMMAND_PALETTE = False
    HORIZONTAL_BREAKPOINTS = [(0, "-narrow"), (100, "-wide")]  # noqa: RUF012
    VERTICAL_BREAKPOINTS = [(0, "-short"), (34, "-tall")]  # noqa: RUF012

    CSS = f"""
    Screen {{ background: {T.BG}; color: {T.TEXT}; padding: 0 2; }}
    TopBar {{ height: 3; }}
    StatusBar {{ height: 1; margin-bottom: 0; }}
    SummaryStrip {{ height: 5; }}
    #view-list, #view-stats, #view-tracks {{ height: 1fr; }}
    #run-list {{ width: 42%; max-width: 84; margin-right: 2; }}
    #list-right {{ width: 1fr; }}
    #detail {{ height: 11; }}
    #map {{ height: 1fr; }}

    .-short TopBar {{ height: 1; }}
    .-short SummaryStrip {{ height: 3; }}
    .-short #detail {{ height: 5; }}
    .-narrow {{ padding: 0 1; }}
    .-narrow #help {{ height: 27; }}
    .-narrow #view-list {{ layout: vertical; }}
    .-narrow #run-list {{ width: 1fr; max-width: 100%; height: 1fr; margin-right: 0; }}
    .-narrow #list-right {{ height: 1fr; }}
    .-narrow #detail {{ height: 5; }}
    .-narrow.-short #map {{ display: none; }}
    .-narrow.-short #list-right {{ height: 5; }}

    #view-list.expanded #run-list, #view-list.expanded #detail {{ display: none; }}
    #view-list.expanded #list-right {{ height: 1fr; }}
    #view-list.expanded #map {{ display: block; }}

    HelpScreen {{ align: center middle; background: {T.BG} 70%; }}
    #help {{ width: 88; max-width: 100%; height: 19; max-height: 100%; border: round {T.LINE}; background: {T.CARD}; }}
    Toast {{ background: {T.CARD_HI}; color: {T.TEXT}; }}
    """

    BINDINGS = [  # noqa: RUF012
        Binding("q", "quit", "Quit"),
        Binding("r", "refresh", "Refresh"),
        Binding("s", "toggle_sort", "Sort"),
        Binding("n", "step(1)", "Next"),
        Binding("p", "step(-1)", "Prev"),
        Binding("down,j", "move(0, 1)", "Down"),
        Binding("up,k", "move(0, -1)", "Up"),
        Binding("left", "move(-1, 0)", "Older Year"),
        Binding("right", "move(1, 0)", "Newer Year"),
        Binding("h", "move(-1, 0)", show=False),
        Binding("l", "move(1, 0)", show=False),
        Binding("left_square_bracket", "shift_year(1)", "Older Year"),
        Binding("right_square_bracket", "shift_year(-1)", "Newer Year"),
        Binding("pagedown,ctrl+d", "page(1)", "Page Down"),
        Binding("pageup,ctrl+u", "page(-1)", "Page Up"),
        Binding("home,g", "jump(0)", "Top"),
        Binding("end,G", "jump(1)", "Bottom"),
        Binding("y", "next_year", "Year"),
        Binding("a", "all_years", "All Years"),
        Binding("t", "next_type", "Type"),
        Binding("1", "view('list')", "Activities"),
        Binding("2", "view('stats')", "Stats"),
        Binding("3", "view('tracks')", "Tracks"),
        Binding("tab", "cycle_view(1)", "Next View", priority=True),
        Binding("shift+tab", "cycle_view(-1)", "Prev View", priority=True),
        Binding("f", "expand", "Expand Map"),
        Binding("enter", "open", "Open"),
        Binding("escape", "collapse", "Close"),
        Binding("space", "replay", "Replay"),
        Binding("question_mark", "help", "Help"),
    ]

    def __init__(self, data_path: str | Path | None = None) -> None:
        super().__init__()
        self.register_theme(
            Theme(
                name="running",
                primary=T.ACCENT,
                secondary=T.TEAL,
                accent=T.ORANGE,
                success=T.GREEN,
                warning=T.AMBER,
                error=T.RED,
                foreground=T.TEXT,
                background=T.BG,
                surface=T.CARD,
                panel=T.CARD_HI,
            )
        )
        self.theme = "running"
        self.data_path = Path(data_path) if data_path else find_data_file()
        self.history: History | None = None
        self.routes: RouteIndex | None = None
        self.summary: Summary | None = None
        self.years: list[str] = []
        self.sports: list[str] = []
        self.year = "All"
        self.sport = "All"
        self.sort = SORTS[0]
        self.view = "list"

    # ── lifecycle ───────────────────────────────────────────

    def compose(self) -> ComposeResult:
        self.top = TopBar()
        self.strip = SummaryStrip()
        self.status = StatusBar()
        self.run_list = ActivityList(
            self._select, self.action_toggle_sort, id="run-list"
        )
        self.detail = DetailPanel(id="detail")
        self.route_map = RouteMap(self.action_expand, id="map")
        self.stats = StatsView(self._open, self.set_year, id="view-stats")
        self.gallery = Gallery(self._open, id="view-tracks")
        yield self.top
        yield self.strip
        with Horizontal(id="view-list"):
            yield self.run_list
            with Vertical(id="list-right"):
                yield self.detail
                yield self.route_map
        yield self.stats
        yield self.gallery
        yield self.status

    def on_mount(self) -> None:
        self.title = "running_page TUI"
        self.show_view("list")
        try:
            self._load()
        except Exception as exc:  # noqa: BLE001
            self.run_list.message = ("Could not load activities", clean(str(exc)))
            self.run_list.repaint()
            self.notify(
                f"Failed to load data: {exc}",
                severity="error",
                timeout=10,
                markup=False,
            )

    def _load(self) -> None:
        activities = load_activities(self.data_path)
        first = self.history is None
        self.history = History(activities)
        self.routes = RouteIndex(
            [a.summary_polyline for a in self.history.activities if a.summary_polyline]
        )
        data = self.history.data
        self.years = list(data.years)
        self.sports = sorted(data.type_counts, key=lambda k: -data.type_counts[k])
        if first or (self.year != "All" and self.year not in self.years):
            self.year = self.years[0] if self.years else "All"
        if self.sport not in self.sports:
            self.sport = "All"
        self._apply()

    # ── state ───────────────────────────────────────────────

    def _filtered(self, year: str) -> list[Activity]:
        return [
            a
            for a in self.history.activities
            if (year == "All" or a.year == year)
            and (self.sport == "All" or a.sport_type_normalized == self.sport)
        ]

    def _apply(self) -> None:
        if self.history is None:
            return
        acts = self._filtered(self.year)
        previous = None
        if self.year.isdigit():
            previous = aggregate_activities(self._filtered(str(int(self.year) - 1)))
        self.summary = Summary(
            aggregate_activities(acts), self.year, self.sport, previous
        )
        self.run_list.message = (
            ("No activities match", "Press a for all years or t to change type")
            if self.history.activities
            else ("No activities yet", "Sync your data, then press r to reload")
        )
        self._reorder()
        self.strip.show(self.summary)
        self.stats.show(self.summary)
        self.top.repaint()
        self.sub_title = (
            f"{self.year} · {len(acts)}/{len(self.history.activities)} activities"
        )

    def _reorder(self, keep: Activity | None = None) -> None:
        items = sort_activities(self.summary.data.activities, self.sort)
        self.run_list.set_items(items, self.sort, keep)
        self.gallery.set_items(items)
        self._select(self.run_list.current)

    def _select(self, a: Activity | None) -> None:
        self.detail.show(a, self.history)
        self.route_map.show(a, self.routes)

    def _open(self, a: Activity) -> None:
        self._reorder(keep=a)
        self.show_view("list")

    def set_year(self, year: str) -> None:
        if year != self.year:
            self.year = year
            self._apply()

    def show_view(self, name: str) -> None:
        self.view = name
        for key, _ in VIEWS:
            self.screen_stack[0].query_one(f"#view-{key}").display = key == name
        self._sync_chrome()
        self.top.repaint()
        self.status.repaint()

    def _sync_chrome(self) -> None:
        expanded = self.route_map.expanded
        self.screen_stack[0].query_one("#view-list").set_class(expanded, "expanded")
        self.strip.display = self.view != "stats" and not (
            expanded and self.view == "list"
        )

    # ── actions ─────────────────────────────────────────────

    def check_action(self, action: str, parameters: tuple[object, ...]) -> bool | None:
        return not isinstance(self.screen, HelpScreen) if self.screen_stack else True

    def action_view(self, name: str) -> None:
        self.show_view(name)

    def action_cycle_view(self, step: int) -> None:
        keys = [k for k, _ in VIEWS]
        self.show_view(keys[(keys.index(self.view) + step) % len(keys)])

    def action_move(self, dx: int, dy: int) -> None:
        if self.view == "tracks":
            self.gallery.move_by(dx + dy * self.gallery.cols)
        elif dx:
            self.action_shift_year(-dx)
        elif self.view == "stats":
            self.stats.scroll_by(dy * 2)
        else:
            self.action_step(dy)

    def action_step(self, step: int) -> None:
        if self.view == "tracks":
            self.gallery.move_by(step)
        else:
            self.run_list.move_to(self.run_list.cursor + step)

    def action_page(self, step: int) -> None:
        if self.view == "stats":
            self.stats.scroll_by(step * max(1, self.stats.page - 2))
        elif self.view == "tracks":
            self.gallery.move_by(step * self.gallery.cols * self.gallery.page)
        else:
            self.action_step(step * max(1, self.run_list.page - 2))

    def action_jump(self, end: int) -> None:
        far = 10**9 if end else -(10**9)
        if self.view == "stats":
            self.stats.scroll_by(far)
        else:
            self.action_step(far)

    def action_shift_year(self, step: int) -> None:
        if not self.years:
            return
        if self.year == "All":
            self.set_year(self.years[0])
            return
        i = max(0, min(self.years.index(self.year) + step, len(self.years) - 1))
        self.set_year(self.years[i])

    def action_next_year(self) -> None:
        options = ["All", *self.years]
        self.set_year(options[(options.index(self.year) + 1) % len(options)])

    def action_all_years(self) -> None:
        if self.years:
            self.set_year(self.years[0] if self.year == "All" else "All")

    def action_next_type(self) -> None:
        if len(self.sports) < 2:
            self.status.flash("Only one activity type", T.MUTED)
            return
        options = ["All", *self.sports]
        self.sport = options[(options.index(self.sport) + 1) % len(options)]
        self._apply()

    def action_toggle_sort(self) -> None:
        if self.summary is None:
            return
        self.sort = SORTS[(SORTS.index(self.sort) + 1) % len(SORTS)]
        self._reorder()
        self.status.flash(f"Sorted by {self.sort.lower()}")

    def _set_expanded(self, on: bool) -> None:
        self.route_map.expanded = on
        self.route_map.repaint()
        self._sync_chrome()

    def action_expand(self) -> None:
        if self.view == "list" and self.run_list.current:
            self._set_expanded(not self.route_map.expanded)

    def action_collapse(self) -> None:
        self._set_expanded(False)

    def action_open(self) -> None:
        if self.view == "tracks":
            self.gallery.open_current()
        else:
            self.action_expand()

    def action_replay(self) -> None:
        if self.view == "list":
            self.route_map.replay()
        elif self.view == "stats":
            self.action_page(1)

    def action_help(self) -> None:
        self.push_screen(HelpScreen())

    def action_refresh(self) -> None:
        try:
            self._load()
            self.status.flash(f"Reloaded {len(self.history.activities):,} activities")
        except Exception as exc:  # noqa: BLE001
            self.notify(f"Refresh failed: {exc}", severity="error", markup=False)


# ── entry point ────────────────────────────────────────────


def main() -> None:
    import sys

    path = sys.argv[1] if len(sys.argv) > 1 else None
    app = RunningTUI(path)
    app.run()


if __name__ == "__main__":
    main()
