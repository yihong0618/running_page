"""running_page TUI — full-featured terminal UI for browsing running activities."""

from __future__ import annotations

import asyncio
from functools import partial
from pathlib import Path

from textual import work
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
from .poster import save_poster
from .stats import StatsView
from .views import (
    SORTS,
    ActivityList,
    DetailPanel,
    Gallery,
    RouteMap,
    RoutePoster,
    SummaryStrip,
    sort_activities,
)

VIEWS = [
    ("list", "Activities"),
    ("stats", "Stats"),
    ("tracks", "Tracks"),
    ("poster", "Poster"),
]

GRID_HINTS = [
    ("↑↓←→", "move"),
    ("enter", "open"),
    ("[ ]", "year"),
    ("t", "type"),
    ("s", "sort"),
]

HINTS = {
    "list": [
        ("↑↓", "move"),
        ("←→", "year"),
        ("f", "map"),
        ("s", "sort"),
        ("t", "type"),
        ("space", "replay"),
    ],
    "map": [
        ("esc", "back"),
        ("m", "map view"),
        ("↑↓", "activity"),
        ("space", "replay"),
    ],
    "stats": [
        ("↑↓", "scroll"),
        ("←→", "year"),
        ("t", "type"),
        ("a", "all years"),
    ],
    "tracks": GRID_HINTS,
    "poster": [("e", "save SVG"), *GRID_HINTS],
}

HELP = [
    (
        "Navigate",
        [
            ("1 2 3 4", "Switch view"),
            ("Tab", "Next view"),
            ("↑ ↓  j k", "Move or scroll"),
            ("n p", "Next / previous activity"),
            ("PgUp PgDn", "Page up / down"),
            ("g G", "Jump to start / end"),
            ("e", "Save SVG in Poster view"),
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
            ("m", "Cycle expanded map views"),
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
            x = c.text(x, y, "running_page", T.TEXT, bold=True) + 4
        for i, (key, name) in enumerate(VIEWS, 1):
            active = key == app.view
            if c.w < 64 and key == "list":
                name = "List"
            label = f"{i} {name}" if c.w >= 44 else name if c.w >= 32 else str(i)
            c.text(x, y, label, T.ACCENT if active else T.MUTED, bold=active)
            c.hit(x, y, len(label), 1, partial(app.show_view, key))
            x += len(label) + (3 if c.w >= 44 else 2)

        right = c.w
        if app.years and right - x >= 8:
            # The centre toggles all years. The arrows step through the history.
            left = right - 8
            c.text(left, y, "‹ ", T.MUTED)
            c.ctext(left + 2, y, 4, app.year, T.TEXT, bold=True)
            c.text(right - 2, y, " ›", T.MUTED)
            c.hit(left, y, 2, 1, partial(app.action_shift_year, 1))
            c.hit(left + 2, y, 4, 1, app.action_all_years)
            c.hit(right - 2, y, 2, 1, partial(app.action_shift_year, -1))
            right = left - 3

        if len(app.sports) > 1 and right - x >= 5:
            sport = "All types" if app.sport == "All" else clean(app.sport)
            label = truncate(sport, min(16, right - x))
            sx = c.rtext(right, y, label, T.MUTED if app.sport == "All" else T.TEXT)
            c.hit(sx, y, right - sx, 1, app.action_next_type)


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
        right = c.w
        for key, desc, action in (
            ("q", "quit", app.exit),
            ("?", "help", app.action_help),
        ):
            start = right - len(desc) - 2
            c.spans(start, 0, (key, T.TEXT, True), (" " + desc, T.MUTED))
            c.hit(start, 0, right - start, 1, action)
            right = start - 3

        if self.status:
            c.text(0, 0, self.status, self.status_color, width=right)
            return
        view = "map" if app.view == "list" and app.route_map.expanded else app.view
        x = 0
        for key, desc in HINTS[view]:
            if key == "f" and not app.run_list.current:
                continue
            if key in ("m", "space") and not app.route_map.has_route:
                continue
            if key == "t" and len(app.sports) < 2:
                continue
            if x + width_of(key) + len(desc) + 1 > right:
                break
            x = c.spans(x, 0, (key, T.TEXT, True), (" " + desc, T.MUTED)) + 3


class HelpBody(Surface):
    def paint(self, c: Canvas) -> None:
        c.fill(0, 0, c.w, c.h, T.CARD)
        c.heading(3, 1, c.w - 6, "Keyboard shortcuts", "esc to close")
        two = c.w >= 80
        gap = 1 if c.h >= 26 or two else 0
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
    SummaryStrip {{ height: 4; }}
    #view-list, #view-stats, #view-tracks, #view-poster {{ height: 1fr; }}
    #run-list {{ width: 42%; max-width: 84; margin-right: 2; }}
    #list-right {{ width: 1fr; }}
    #detail {{ height: 9; }}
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

    #view-list.empty #list-right {{ display: none; }}
    #view-list.empty #run-list {{ width: 1fr; max-width: 100%; margin-right: 0; }}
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
        Binding("4", "view('poster')", "Poster"),
        Binding("e", "export_poster", "Save Poster"),
        Binding("tab", "cycle_view(1)", "Next View", priority=True),
        Binding("shift+tab", "cycle_view(-1)", "Prev View", priority=True),
        Binding("f", "expand", "Expand Map"),
        Binding("m", "map_mode", "Map View"),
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
        self.poster = RoutePoster(self._open, id="view-poster")
        yield self.top
        yield self.strip
        with Horizontal(id="view-list"):
            yield self.run_list
            with Vertical(id="list-right"):
                yield self.detail
                yield self.route_map
        yield self.stats
        yield self.gallery
        yield self.poster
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
        if not acts:
            self.route_map.expanded = False
        self._sync_chrome()
        self.status.repaint()
        self.strip.show(self.summary)
        self.stats.show(self.summary)
        self.top.repaint()
        self.sub_title = (
            f"{self.year} · {len(acts)}/{len(self.history.activities)} activities"
        )

    def _reorder(self) -> None:
        items = sort_activities(self.summary.data.activities, self.sort)
        self.run_list.set_items(items, self.sort)
        self.gallery.set_items(items)
        if self.view == "poster":
            self.poster.show(self.gallery.items, self.year, self.sport)
        self._select(self.run_list.current)

    def _select(self, a: Activity | None) -> None:
        self.detail.show(a, self.history)
        had_route = self.route_map.has_route
        self.route_map.show(a, self.routes)
        if had_route != self.route_map.has_route:
            self.status.repaint()

    def _open(self, a: Activity) -> None:
        self.run_list.set_items(self.run_list.items, self.sort, keep=a)
        self._select(a)
        self.show_view("list")

    def set_year(self, year: str) -> None:
        if year != self.year:
            self.year = year
            self._apply()

    def show_view(self, name: str) -> None:
        self.view = name
        if name == "poster":
            self.poster.show(self.gallery.items, self.year, self.sport)
        for key, _ in VIEWS:
            self.screen_stack[0].query_one(f"#view-{key}").display = key == name
        self._sync_chrome()
        self.top.repaint()
        self.status.repaint()

    def _sync_chrome(self) -> None:
        expanded = self.route_map.expanded
        panel = self.screen_stack[0].query_one("#view-list")
        panel.set_class(expanded, "expanded")
        panel.set_class(not self.run_list.items, "empty")
        self.strip.display = bool(self.run_list.items) and (
            self.view == "tracks" or (self.view == "list" and not expanded)
        )

    # ── actions ─────────────────────────────────────────────

    def check_action(self, action: str, parameters: tuple[object, ...]) -> bool | None:
        return not isinstance(self.screen, HelpScreen) if self.screen_stack else True

    def action_view(self, name: str) -> None:
        self.show_view(name)

    def action_cycle_view(self, step: int) -> None:
        keys = [k for k, _ in VIEWS]
        self.show_view(keys[(keys.index(self.view) + step) % len(keys)])

    @property
    def grid(self) -> Gallery | None:
        if self.view == "poster":
            return self.poster
        if self.view == "tracks":
            return self.gallery
        return None

    def action_move(self, dx: int, dy: int) -> None:
        if grid := self.grid:
            grid.move_by(dx + dy * grid.cols)
        elif dx:
            self.action_shift_year(-dx)
        elif self.view == "stats":
            self.stats.scroll_by(dy * 2)
        else:
            self.action_step(dy)

    def action_step(self, step: int) -> None:
        if grid := self.grid:
            grid.move_by(step)
        else:
            self.run_list.move_to(self.run_list.cursor + step)

    def action_page(self, step: int) -> None:
        if self.view == "stats":
            self.stats.scroll_by(step * max(1, self.stats.page - 2))
        elif grid := self.grid:
            grid.move_by(step * grid.cols * grid.page)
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
        self.status.repaint()
        self._sync_chrome()

    def action_expand(self) -> None:
        if self.view == "list" and self.run_list.current:
            self._set_expanded(not self.route_map.expanded)

    def action_collapse(self) -> None:
        self._set_expanded(False)

    def action_map_mode(self) -> None:
        if self.view == "list" and self.route_map.expanded:
            self.route_map.cycle_mode()

    def action_open(self) -> None:
        if grid := self.grid:
            grid.open_current()
        else:
            self.action_expand()

    def action_export_poster(self) -> None:
        if self.view != "poster":
            return
        if not self.poster.items:
            self.status.flash("No GPS routes to save", T.MUTED)
            return
        self._export(self.poster.items, self.poster.title, self.poster.totals)

    @work
    async def _export(self, items: list[Activity], title: str, totals: str) -> None:
        self.status.flash("Saving poster…")
        try:
            path = await asyncio.to_thread(save_poster, items, title, totals)
        except Exception as exc:  # noqa: BLE001
            self.notify(f"Export failed: {exc}", severity="error", markup=False)
        else:
            self.status.flash(f"Saved {path}")

    def action_replay(self) -> None:
        if self.view == "list":
            if not self.route_map.display and self.run_list.current:
                self._set_expanded(True)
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
