"""Export a filtered route grid independently of terminal size."""

from __future__ import annotations

import math
from datetime import datetime
from pathlib import Path

from . import theme as T
from .braille import Projection, decode_route
from .data import Activity


def save_poster(items: list[Activity], title: str, totals: str) -> Path:
    import svgwrite

    cols = math.ceil(math.sqrt(len(items) * 0.8))
    rows = math.ceil(len(items) / cols)
    cell = 1080 / cols
    height = round(180 + rows * cell)
    svg = svgwrite.Drawing(size=(1200, height), debug=False)
    svg.viewbox(0, 0, 1200, height)
    svg.add(svg.rect(size=(1200, height), fill=T.BG))
    svg.add(svg.rect(insert=(60, 54), size=(8, 40), fill=T.ACCENT))
    heading = svg.g(font_family="sans-serif")
    heading.add(
        svg.text(
            title, insert=(88, 88), font_size=38, font_weight="bold", fill=T.BRIGHT
        )
    )
    heading.add(
        svg.text(
            totals, insert=(1140, 88), text_anchor="end", font_size=30, fill=T.ACCENT
        )
    )
    svg.add(heading)

    # Project into independent tiles. No GPS coordinates or activity IDs are saved.
    scale = cell / 256
    # Scale line weight more slowly than tile size, with a cap for dense grids.
    grid = svg.g(
        fill="none",
        stroke_width=min(4, 2 / math.sqrt(scale)),
        stroke_linecap="round",
        stroke_linejoin="round",
    )
    grid.translate(60, 120)
    grid.scale(scale)
    gradients = {}
    for i, activity in enumerate(items):
        route = decode_route(activity.summary_polyline)
        if route is None:
            continue
        stops = T.route_stops(activity)
        if stops not in gradients:
            gradient = svg.linearGradient(
                start=(0, 0), end=(256, 256), gradientUnits="userSpaceOnUse"
            )
            for offset, color in zip((0, 0.5, 1), stops):
                gradient.add_stop_color(offset, color)
            svg.defs.add(gradient)
            gradients[stops] = gradient.get_paint_server()
        proj = Projection(route, 256, 256, pad=24)
        points = []
        for lat, lng in route.coords:
            x, y = proj.project(lat, lng)
            point = round(x, 2), round(y, 2)
            if not points or points[-1] != point:
                points.append(point)
        line = svg.polyline(points, stroke=gradients[stops])
        line.translate(i % cols * 256, i // cols * 256)
        line.set_desc(title=f"{activity.date_local} · {activity.distance_km:.2f} km")
        grid.add(line)
    svg.add(grid)

    path = Path(f"routes-{datetime.now():%Y%m%d-%H%M%S-%f}.svg")
    with path.open("x", encoding="utf-8") as out:
        svg.write(out)
    return path
