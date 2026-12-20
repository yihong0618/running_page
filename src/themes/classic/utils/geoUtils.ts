import * as mapboxPolyline from '@mapbox/polyline';
import gcoord from 'gcoord';
import { WebMercatorViewport } from '@math.gl/web-mercator';
import type {
  FeatureCollection,
  LineString,
  Point,
  Feature,
} from 'geojson';
import type { GeoJsonProperties } from 'geojson';
import type { RPGeometry } from '../static/run_countries';
import worldGeoJsonUrl from '../static/world.zh.json?url';
import { getMapThemeFromCurrentTheme } from '../hooks/useTheme';
import {
  CYCLING_COLOR,
  getMapTileVendorStyles,
  HIKING_COLOR,
  MAIN_COLOR,
  MAP_TILE_STYLE_DARK,
  MAP_TILE_STYLES,
  NEED_FIX_MAP,
  RUN_COLOR_DARK,
  RUN_COLOR_LIGHT,
  RUN_TRAIL_COLOR,
  SWIMMING_COLOR,
  WALKING_COLOR,
} from './const';
import type { Activity } from './utils';
import { locationForRun } from './utils';

export type Coordinate = [number, number];

export interface IViewState {
  longitude?: number;
  latitude?: number;
  zoom?: number;
}

export const pathForRun = (run: Activity): Coordinate[] => {
  try {
    if (!run.summary_polyline) {
      return [];
    }
    const c = mapboxPolyline.decode(run.summary_polyline);
    // reverse lat long for mapbox
    c.forEach((arr) => {
      [arr[0], arr[1]] = !NEED_FIX_MAP
        ? [arr[1], arr[0]]
        : gcoord.transform([arr[1], arr[0]], gcoord.GCJ02, gcoord.WGS84);
    });
    // try to use location city coordinate instead, if runpath is incomplete
    if (c.length === 2 && String(c[0]) === String(c[1])) {
      const { coordinate } = locationForRun(run);
      if (coordinate?.[0] && coordinate?.[1]) {
        return [coordinate, coordinate];
      }
    }
    return c;
  } catch (_err) {
    return [];
  }
};

export const isIndoorActivity = (
  run: Activity,
  routePoints?: Coordinate[]
): boolean => {
  if (run.subtype !== 'indoor' && run.subtype !== 'treadmill') return false;
  const points = routePoints ?? pathForRun(run);
  if (points.length < 2) return true;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return true;
  // Some providers mislabel outdoor runs with GPS tracks as indoor; treat those as outdoor.
  // Treadmill GPS drift typically stays within ~300m even for multi-km sessions.
  return Math.max(maxX - minX, maxY - minY) < 0.003;
};

const colorForRun = (run: Activity, dark: boolean): string => {
  const dynamicRunColor = dark ? RUN_COLOR_DARK : RUN_COLOR_LIGHT;

  switch (run.type) {
    case 'Run': {
      if (run.subtype === 'trail') {
        return RUN_TRAIL_COLOR;
      }
      return dynamicRunColor;
    }
    case 'cycling':
    case 'Ride':
      return CYCLING_COLOR;
    case 'hiking':
    case 'Hike':
      return HIKING_COLOR;
    case 'walking':
    case 'Walk':
      return WALKING_COLOR;
    case 'swimming':
    case 'Swim':
      return SWIMMING_COLOR;
    default:
      return MAIN_COLOR;
  }
};

export const geoJsonForRuns = (
  runs: Activity[],
  dark = true
): FeatureCollection<LineString> => ({
  type: 'FeatureCollection',
  features: runs.map((run) => {
    const points = pathForRun(run);
    const indoor = isIndoorActivity(run, points);
    const color = colorForRun(run, dark);
    return {
      type: 'Feature',
      properties: {
        color: color,
        indoor,
      },
      geometry: {
        type: 'LineString',
        coordinates: points,
      },
    };
  }),
});

let worldGeoJsonPromise: Promise<FeatureCollection<RPGeometry>> | undefined;

const loadWorldGeoJson = () => {
  worldGeoJsonPromise ??= fetch(worldGeoJsonUrl).then((response) => {
    if (!response.ok) {
      throw new Error(`Failed to load world GeoJSON: ${response.status}`);
    }
    return response.json() as Promise<FeatureCollection<RPGeometry>>;
  });
  return worldGeoJsonPromise;
};

export const geoJsonForMap = async (): Promise<
  FeatureCollection<RPGeometry>
> => {
  const [{ chinaGeojson }, worldGeoJson] = await Promise.all([
    import('../static/run_countries'),
    loadWorldGeoJson(),
  ]);

  return {
    type: 'FeatureCollection',
    features: [...worldGeoJson.features, ...chinaGeojson.features] as Feature<
      RPGeometry,
      GeoJsonProperties
    >[],
  };
};

const distanceKm = (a: Coordinate, b: Coordinate): number => {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b[1] - a[1]);
  const dLng = rad(b[0] - a[0]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

const extractRunPaths = (geoData: FeatureCollection<LineString>) => {
  const paths: Coordinate[][] = [];
  const centers: Coordinate[] = [];

  for (const f of geoData.features) {
    const coords = (f.geometry.coordinates as Coordinate[]).filter(
      ([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat)
    );
    if (!coords.length) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [x, y] of coords) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    paths.push(coords);
    centers.push([(minX + maxX) / 2, (minY + maxY) / 2]);
  }
  return { paths, centers };
};

interface RunCluster {
  center: Coordinate;
  indices: number[];
}

// Group into metro-scale clusters so 1-2 stray runs cannot zoom out the whole view,
// while places with meaningful running volume are all included.
const selectOverviewClusters = (centers: Coordinate[]): RunCluster[] => {
  const clusters: RunCluster[] = [];
  centers.forEach((c, i) => {
    const cluster = clusters.find((cl) => distanceKm(cl.center, c) <= 30);
    if (cluster) {
      cluster.indices.push(i);
      const n = cluster.indices.length;
      cluster.center = [
        (cluster.center[0] * (n - 1) + c[0]) / n,
        (cluster.center[1] * (n - 1) + c[1]) / n,
      ];
    } else {
      clusters.push({ center: c, indices: [i] });
    }
  });

  const minCount = Math.max(5, Math.ceil(centers.length * 0.03));
  const kept = clusters.filter((cl) => cl.indices.length >= minCount);
  return kept.length
    ? kept
    : clusters
        .sort((a, b) => b.indices.length - a.indices.length)
        .slice(0, 1);
};

export const overviewClustersForGeoData = (
  geoData: FeatureCollection<LineString>
): FeatureCollection<Point> => {
  const { centers } = extractRunPaths(geoData);
  if (centers.length < 2) return { type: 'FeatureCollection', features: [] };
  const selected = selectOverviewClusters(centers);
  if (selected.length < 2) {
    return { type: 'FeatureCollection', features: [] };
  }
  return {
    type: 'FeatureCollection',
    features: selected.map((cl) => ({
      type: 'Feature',
      properties: { count: cl.indices.length },
      geometry: { type: 'Point', coordinates: cl.center },
    })),
  };
};

const bboxCenterOf = (coords: Coordinate[]): Coordinate | null => {
  if (coords.length < 2) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of coords) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2];
};

const getCityKey = (run: Activity): string => {
  const loc = run.location_country || '';
  if (!loc) return '';
  const segs = loc.split(',').map((s) => s.trim());
  return segs.find((s) => /市$|自治州$/.test(s)) || segs[0] || '';
};

let cityAnchorCache: {
  source: Activity[];
  anchors: Map<string, Coordinate>;
} | null = null;

const getCityAnchors = (allActivities: Activity[]): Map<string, Coordinate> => {
  if (cityAnchorCache?.source === allActivities) return cityAnchorCache.anchors;
  const outdoorByCity = new Map<string, Coordinate[]>();

  for (const r of allActivities) {
    if (r.subtype === 'indoor' || r.subtype === 'treadmill') continue;
    const center = bboxCenterOf(pathForRun(r));
    const key = getCityKey(r);
    if (!center || !key) continue;
    if (!outdoorByCity.has(key)) outdoorByCity.set(key, []);
    outdoorByCity.get(key)!.push(center);
  }

  const anchors = new Map<string, Coordinate>();
  for (const [key, list] of outdoorByCity) {
    const xs = list.map((p) => p[0]).sort((a, b) => a - b);
    const ys = list.map((p) => p[1]).sort((a, b) => a - b);
    const m = list.length >> 1;
    anchors.set(key, [
      list.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2,
      list.length % 2 ? ys[m] : (ys[m - 1] + ys[m]) / 2,
    ]);
  }

  cityAnchorCache = { source: allActivities, anchors };
  return anchors;
};

export interface CityClusterGroup {
  center: Coordinate;
  city: string;
  runs: Activity[];
  trackRuns: Activity[];
  view: IViewState;
}

export const groupRunsByCityAnchor = (
  runs: Activity[],
  allActivities: Activity[]
): CityClusterGroup[] => {
  const anchors = getCityAnchors(allActivities);
  const items: {
    run: Activity;
    anchor: Coordinate;
    hasLocalTrack: boolean;
  }[] = [];

  for (const run of runs) {
    const rawCoords = pathForRun(run);
    const pc = bboxCenterOf(rawCoords);
    const ca = anchors.get(getCityKey(run));
    if (ca && pc && distanceKm(pc, ca) > 60) {
      // Indoor/placeholder polylines recorded at a different city: shift shape onto this city
      const shifted = rawCoords.map(([x, y]): Coordinate => [
        x - pc[0] + ca[0],
        y - pc[1] + ca[1],
      ]);
      const encoded = mapboxPolyline.encode(
        shifted.map(([x, y]) => [y, x])
      );
      items.push({
        run: { ...run, summary_polyline: encoded },
        anchor: ca,
        hasLocalTrack: true,
      });
    } else if (pc) {
      items.push({ run, anchor: pc, hasLocalTrack: true });
    } else if (ca) {
      items.push({ run, anchor: ca, hasLocalTrack: false });
    }
  }

  const clusters: {
    center: Coordinate;
    items: typeof items;
  }[] = [];

  for (const item of items) {
    const cl = clusters.find(
      (c) => distanceKm(c.center, item.anchor) <= 30
    );
    if (cl) {
      cl.items.push(item);
      const n = cl.items.length;
      cl.center = [
        (cl.center[0] * (n - 1) + item.anchor[0]) / n,
        (cl.center[1] * (n - 1) + item.anchor[1]) / n,
      ];
    } else {
      clusters.push({ center: item.anchor, items: [item] });
    }
  }

  return clusters
    .map((cl) => {
      const trackRuns = cl.items
        .filter((i) => i.hasLocalTrack)
        .map((i) => i.run);
      let view: IViewState = {
        longitude: cl.center[0],
        latitude: cl.center[1],
        zoom: 12,
      };
      if (trackRuns.length > 0) {
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const tr of trackRuns) {
          for (const [x, y] of pathForRun(tr)) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
        if (Number.isFinite(minX) && Number.isFinite(minY)) {
          if (minX === maxX && minY === maxY) {
            view = { longitude: minX, latitude: minY, zoom: 16 };
          } else {
            const container =
              typeof document !== 'undefined'
                ? (document.querySelector(
                    '#map-container .mapboxgl-map'
                  ) as HTMLElement | null)
                : null;
            const fit = new WebMercatorViewport({
              width: container?.clientWidth || 900,
              height: container?.clientHeight || 520,
            }).fitBounds(
              [
                [minX, minY],
                [maxX, maxY],
              ],
              { padding: 90, maxZoom: 16.5 }
            );
            view = {
              longitude: fit.longitude,
              latitude: fit.latitude,
              zoom: fit.zoom,
            };
          }
        }
      }
      const cityCounts = new Map<string, number>();
      for (const item of cl.items) {
        const key = getCityKey(item.run);
        if (key) cityCounts.set(key, (cityCounts.get(key) || 0) + 1);
      }
      const topKey = [...cityCounts.entries()].sort(
        (a, b) => b[1] - a[1]
      )[0]?.[0] ?? '';
      const city = topKey
        ? topKey.replace(/市$/, '')
        : '地点';

      return {
        center: cl.center,
        city,
        runs: cl.items.map((i) => i.run),
        trackRuns,
        view,
      };
    })
    .sort((a, b) => b.runs.length - a.runs.length);
};

export const getBoundsForGeoData = (
  geoData: FeatureCollection<LineString>
): IViewState => {
  const { paths, centers } = extractRunPaths(geoData);
  if (!centers.length) {
    return { longitude: 20, latitude: 20, zoom: 3 };
  }

  const container =
    typeof document !== 'undefined'
      ? document.querySelector('#map-container .mapboxgl-map')
      : null;
  const width = container?.clientWidth || 800;
  const height = container?.clientHeight || 600;

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  const extendBounds = (coords: Coordinate[]) => {
    for (const [lng, lat] of coords) {
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  };

  let maxZoom = 17.5;
  let padding = 80;

  if (paths.length > 1) {
    const selectedIndices = selectOverviewClusters(centers).flatMap(
      (cl) => cl.indices
    );
    for (const i of selectedIndices) extendBounds(paths[i]);
    maxZoom = 13;
  } else {
    extendBounds(paths[0]);
  }

  if (minLng === maxLng && minLat === maxLat) {
    return {
      longitude: minLng,
      latitude: minLat,
      zoom: paths.length > 1 ? 13 : 15,
    };
  }

  const cornersLongLat: [Coordinate, Coordinate] = [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
  const viewState = new WebMercatorViewport({
    width,
    height,
  }).fitBounds(cornersLongLat, { padding, maxZoom });
  const { longitude, latitude, zoom } = viewState;
  return { longitude, latitude, zoom };
};

export const getMapStyle = (
  vendor: string,
  styleName: string,
  token: string
) => {
  const style = getMapTileVendorStyles(vendor)?.[styleName];
  if (!style) {
    return MAP_TILE_STYLES.default;
  }
  if (vendor === 'maptiler' || vendor === 'stadiamaps') {
    return style + token;
  }
  return style;
};

export const isTouchDevice = () => {
  if (typeof window === 'undefined') return false;
  return (
    'ontouchstart' in window ||
    navigator.maxTouchPoints > 0 ||
    window.innerWidth <= 768
  );
};

export const getMapTheme = (): string => {
  if (typeof window === 'undefined') return MAP_TILE_STYLE_DARK;

  const dataTheme = document.documentElement.getAttribute('data-theme') as
    'light' | 'dark' | null;
  const savedTheme = localStorage.getItem('theme') as 'light' | 'dark' | null;

  if (dataTheme) {
    return getMapThemeFromCurrentTheme(dataTheme);
  }
  if (savedTheme) {
    return getMapThemeFromCurrentTheme(savedTheme);
  }
  return getMapThemeFromCurrentTheme('dark');
};
