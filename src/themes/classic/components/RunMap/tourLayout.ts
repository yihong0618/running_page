import type { MapRef } from 'react-map-gl/maplibre';
import type { CityClusterGroup } from '../../utils/geoUtils';

export interface Tour {
  stops: CityClusterGroup[];
  selectedIndex: number | null;
  play: boolean;
  isTotal: boolean;
}

interface Point {
  x: number;
  y: number;
}

const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);

// Keep close stops individually selectable at overview zoom. The offset
// vanishes as soon as zooming reveals enough space between the anchors.
function placeBadges(points: Point[], spacing: number) {
  const badges = points.map(({ x, y }) => ({ x, y }));
  for (let pass = 0; pass < 18; pass++) {
    let changed = false;
    for (const [i, a] of badges.entries()) {
      for (let j = 0; j < i; j++) {
        const b = badges[j];
        const gap = spacing - distance(a, b);
        if (gap < 0.1) continue;
        const angle = Math.atan2(a.y - b.y, a.x - b.x);
        const dx = (Math.cos(angle) * gap) / 2;
        const dy = (Math.sin(angle) * gap) / 2;
        a.x += dx;
        a.y += dy;
        b.x -= dx;
        b.y -= dy;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return badges;
}

function makeArc(a: Point, b: Point, width: number, height: number) {
  const length = distance(a, b);
  const bend = Math.min(length * 0.21, 108) * (b.x >= a.x ? -1 : 1);
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = ((a.y - b.y) * bend) / (length || 1);
  const dy = ((b.x - a.x) * bend) / (length || 1);
  // Bow back into the map near a toolbar or the edge of the viewport.
  const flip =
    mx + dx / 2 < 28 ||
    mx + dx / 2 > width - 48 ||
    my + dy / 2 < 65 ||
    my + dy / 2 > height - 75;
  const cx = mx + (flip ? -dx : dx);
  const cy = my + (flip ? -dy : dy);
  const path = `M${a.x},${a.y} Q${cx},${cy} ${b.x},${b.y}`;
  // Sample the same curve when positioning the captions.
  const samples = Array.from({ length: 25 }, (_, i) => {
    const t = i / 24;
    const u = 1 - t;
    return {
      x: u * u * a.x + 2 * u * t * cx + t * t * b.x,
      y: u * u * a.y + 2 * u * t * cy + t * t * b.y,
    };
  });
  return { path, samples, length };
}

export function projectTour(
  map: MapRef,
  { stops, isTotal }: Tour,
  cities: { city: string; distance: string }[]
) {
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  const compact = width < 540;
  const dense = stops.length > 10;
  const anchors = stops.map((stop) => map.project(stop.center));
  const badges = placeBadges(
    anchors,
    dense ? (compact ? 27 : 34) : compact ? 32 : 40
  );
  const arcs = badges
    .slice(1)
    .map((p, i) => makeArc(badges[i], p, width, height));
  const samples = arcs.flatMap((arc) => arc.samples);
  // Reserve space for the entire caption, including the mileage. Place
  // constrained stops first so isolated cities don't crowd out their neighbours.
  const halfHeight = compact ? 17 : dense ? 12 : 14;
  const pad = compact ? 12 : dense ? 14 : 16;
  const choices = badges.map(({ x, y }, index) => {
    const { city, distance } = cities[index];
    const nameWidth = Array.from(city).reduce(
      (w, char) => w + (char.charCodeAt(0) > 127 ? 12 : 8),
      0
    );
    const kmWidth = distance.length * 7 + 18;
    const halfWidth = Math.ceil(
      (compact
        ? Math.max(nameWidth, kmWidth) + 10
        : nameWidth + kmWidth + (dense ? 19 : 28)) / 2
    );
    const candidates: (Point & { cost: number })[] = [];
    const add = (dx: number, dy: number, cost: number) => {
      const cx = x + dx;
      const cy = y + dy;
      if (
        cx < halfWidth + 4 ||
        cx > width - halfWidth - 5 ||
        cy < halfHeight + 46 ||
        cy > height - halfHeight - 58 ||
        (cx + halfWidth > width - 45 && (cy < 110 || cy > height - 120))
      )
        return;
      if (
        badges.some(
          (p) =>
            Math.abs(p.x - cx) < halfWidth + pad &&
            Math.abs(p.y - cy) < halfHeight + pad
        )
      )
        return;
      if (
        samples.some(
          (p) =>
            Math.abs(p.x - cx) < halfWidth + 2 &&
            Math.abs(p.y - cy) < halfHeight + 2
        )
      )
        cost += 8;
      candidates.push({ x: cx, y: cy, cost });
    };
    const gap = pad + 3;
    for (const sign of [1, -1]) {
      add(sign * (gap + halfWidth), 0, 0);
      add(0, sign * (gap + halfHeight), 2);
      for (const side of [1, -1]) {
        add(side * (halfWidth + 4), sign * (gap + halfHeight), 5);
        add(side * halfWidth * 0.6, sign * (gap + halfHeight), 6);
      }
    }
    const free = candidates.length;
    if (dense) {
      // Allow a short leader when all immediate neighbours are occupied.
      for (const sign of [1, -1]) {
        for (const dy of [0, 26, -26, 52, -52]) {
          for (const extra of [0, 32, 64]) {
            add(
              sign * (gap + halfWidth + extra),
              dy,
              14 + Math.hypot(extra, dy)
            );
          }
        }
        for (const dx of [0, 32, -32]) {
          add(dx, sign * (gap + halfHeight + 28), 40 + Math.abs(dx));
        }
      }
    }
    return {
      index,
      halfWidth,
      free,
      candidates: candidates.sort((a, b) => a.cost - b.cost),
    };
  });
  const placed: (Point & { halfWidth: number })[] = [];
  const labels = new Map<number, Point & { leader: boolean }>();
  for (const { index, halfWidth, candidates } of choices.sort(
    (a, b) => a.free - b.free
  )) {
    const p = candidates.find(
      (p) =>
        !placed.some(
          (q) =>
            Math.abs(q.x - p.x) < q.halfWidth + halfWidth + 3 &&
            Math.abs(q.y - p.y) < 2 * halfHeight + 2
        )
    );
    if (!p) continue;
    placed.push({ ...p, halfWidth });
    const x = p.x - badges[index].x;
    const y = p.y - badges[index].y;
    labels.set(index, {
      x,
      y,
      leader: p.cost >= 14 || (Math.abs(x) > 1 && Math.abs(y) > 1),
    });
  }

  // Total follows first visits. Give each stop time to settle even when the
  // history spans many cities. Keep the shorter time budget for single years.
  const durations = arcs.map(
    (arc) => 400 + 850 * Math.sqrt(Math.min(1, arc.length / 600))
  );
  const pause = isTotal ? 680 : 440;
  const budget = isTotal ? 20000 : 10500;
  const pace = Math.min(
    1,
    budget / durations.reduce((sum, d) => sum + d + pause, 0)
  );
  let arrival = 60;
  return badges.map((badge, i) => {
    const arc = arcs[i - 1];
    const departure = arrival + pause * pace;
    const duration = (durations[i - 1] ?? 0) * pace;
    if (arc) arrival = departure + duration;
    return {
      ...badge,
      label: labels.get(i),
      arrival,
      leg: arc && { path: arc.path, departure, duration },
    };
  });
}
