import mapboxPolyline from '@mapbox/polyline';
import gcoord from 'gcoord';
import { WebMercatorViewport } from '@math.gl/web-mercator';
import type { FeatureCollection, LineString, Point, Feature } from 'geojson';
import type { GeoJsonProperties } from 'geojson';
import { decodePolylineWithBBox } from '@core/polyline';
import { MAPBOX_TOKEN as configuredMapboxToken } from '@core/config';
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
  MAPBOX_TOKEN,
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

interface CachedRunGeo {
  polyline: string | null | undefined;
  coords: Coordinate[];
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
  center: Coordinate | null;
  indoor: boolean;
}

const runGeoCache = new WeakMap<Activity, CachedRunGeo>();
const EMPTY_COORDS: Coordinate[] = [];

function getRunGeo(run: Activity): CachedRunGeo {
  const cached = runGeoCache.get(run);
  if (cached && cached.polyline === run.summary_polyline) return cached;

  let coords: Coordinate[] = EMPTY_COORDS;
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  if (run.summary_polyline) {
    const decoded = decodePolylineWithBBox(run.summary_polyline);
    if (decoded) {
      if (!NEED_FIX_MAP) {
        coords = decoded.coords;
        minLng = decoded.minLng;
        minLat = decoded.minLat;
        maxLng = decoded.maxLng;
        maxLat = decoded.maxLat;
      } else {
        coords = decoded.coords.map(([lng, lat]) => {
          const [tx, ty] = gcoord.transform(
            [lng, lat],
            gcoord.GCJ02,
            gcoord.WGS84
          );
          if (tx < minLng) minLng = tx;
          if (tx > maxLng) maxLng = tx;
          if (ty < minLat) minLat = ty;
          if (ty > maxLat) maxLat = ty;
          return [tx, ty] as Coordinate;
        });
      }

      if (
        coords.length === 2 &&
        coords[0][0] === coords[1][0] &&
        coords[0][1] === coords[1][1]
      ) {
        const { coordinate } = locationForRun(run);
        if (coordinate?.[0] && coordinate?.[1]) {
          coords = [coordinate, coordinate];
          minLng = maxLng = coordinate[0];
          minLat = maxLat = coordinate[1];
        }
      }
    }
  }

  const center: Coordinate | null =
    coords.length >= 2 && Number.isFinite(minLng) && Number.isFinite(minLat)
      ? [(minLng + maxLng) / 2, (minLat + maxLat) / 2]
      : null;

  const isIndoorTagged =
    run.subtype === 'indoor' || run.subtype === 'treadmill';
  const indoor = isIndoorTagged
    ? coords.length < 2 ||
      !Number.isFinite(minLng) ||
      Math.max(maxLng - minLng, maxLat - minLat) < 0.003
    : false;

  const entry: CachedRunGeo = {
    polyline: run.summary_polyline,
    coords,
    minLng,
    minLat,
    maxLng,
    maxLat,
    center,
    indoor,
  };
  runGeoCache.set(run, entry);
  return entry;
}

export const pathForRun = (run: Activity): Coordinate[] => {
  return getRunGeo(run).coords;
};

export const isIndoorActivity = (
  run: Activity,
  routePoints?: Coordinate[]
): boolean => {
  if (!routePoints) return getRunGeo(run).indoor;
  if (run.subtype !== 'indoor' && run.subtype !== 'treadmill') return false;
  if (routePoints.length < 2) return true;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < routePoints.length; i++) {
    const [x, y] = routePoints[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return true;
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

const darkFeatureCache = new WeakMap<
  Activity,
  { polyline: string | null | undefined; feature: Feature<LineString> }
>();
const lightFeatureCache = new WeakMap<
  Activity,
  { polyline: string | null | undefined; feature: Feature<LineString> }
>();

export function featureForRun(run: Activity, dark = true): Feature<LineString> {
  const cache = dark ? darkFeatureCache : lightFeatureCache;
  const cached = cache.get(run);
  if (cached && cached.polyline === run.summary_polyline) return cached.feature;

  const geo = getRunGeo(run);
  const feature: Feature<LineString> = {
    type: 'Feature',
    properties: {
      color: colorForRun(run, dark),
      indoor: geo.indoor,
    },
    geometry: {
      type: 'LineString',
      coordinates: geo.coords,
    },
  };
  cache.set(run, { polyline: run.summary_polyline, feature });
  return feature;
}

export const geoJsonForRuns = (
  runs: Activity[],
  dark = true
): FeatureCollection<LineString> => {
  const features = new Array<Feature<LineString>>(runs.length);
  for (let i = 0; i < runs.length; i++) {
    features[i] = featureForRun(runs[i], dark);
  }
  return {
    type: 'FeatureCollection',
    features,
  };
};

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

const DEG_TO_RAD = Math.PI / 180;

const distanceKm = (a: Coordinate, b: Coordinate): number => {
  const dLat = (b[1] - a[1]) * DEG_TO_RAD;
  const dLng = (b[0] - a[0]) * DEG_TO_RAD;
  const sinLat = Math.sin(dLat * 0.5);
  const sinLng = Math.sin(dLng * 0.5);
  const h =
    sinLat * sinLat +
    Math.cos(a[1] * DEG_TO_RAD) * Math.cos(b[1] * DEG_TO_RAD) * sinLng * sinLng;
  return 12742 * Math.asin(Math.sqrt(h));
};

interface ExtractedPathMeta {
  coords: Coordinate[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  center: Coordinate;
}

const featureMetaCache = new WeakMap<
  Feature<LineString>,
  ExtractedPathMeta | null
>();

function getFeatureMeta(f: Feature<LineString>): ExtractedPathMeta | null {
  const cached = featureMetaCache.get(f);
  if (cached !== undefined) return cached;

  const raw = f.geometry.coordinates as Coordinate[];
  if (!raw.length) {
    featureMetaCache.set(f, null);
    return null;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let hasInvalid = false;

  for (let i = 0; i < raw.length; i++) {
    const [x, y] = raw[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      hasInvalid = true;
      continue;
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    featureMetaCache.set(f, null);
    return null;
  }

  const coords = hasInvalid
    ? raw.filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat))
    : raw;

  const meta: ExtractedPathMeta = {
    coords,
    minX,
    maxX,
    minY,
    maxY,
    center: [(minX + maxX) / 2, (minY + maxY) / 2],
  };
  featureMetaCache.set(f, meta);
  return meta;
}

const extractRunPaths = (geoData: FeatureCollection<LineString>) => {
  const metas: ExtractedPathMeta[] = [];
  const centers: Coordinate[] = [];

  for (let i = 0; i < geoData.features.length; i++) {
    const meta = getFeatureMeta(geoData.features[i]);
    if (!meta) continue;
    metas.push(meta);
    centers.push(meta.center);
  }
  return { metas, centers };
};

interface RunCluster {
  center: Coordinate;
  indices: number[];
}

// Group into metro-scale clusters so 1-2 stray runs cannot zoom out the whole view,
// while places with meaningful running volume are all included.
const selectOverviewClusters = (centers: Coordinate[]): RunCluster[] => {
  const clusters: RunCluster[] = [];
  for (let i = 0; i < centers.length; i++) {
    const c = centers[i];
    let cluster: RunCluster | undefined;
    for (let k = 0; k < clusters.length; k++) {
      if (distanceKm(clusters[k].center, c) <= 30) {
        cluster = clusters[k];
        break;
      }
    }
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
  }

  const minCount = Math.max(5, Math.ceil(centers.length * 0.03));
  const kept = clusters.filter((cl) => cl.indices.length >= minCount);
  return kept.length
    ? kept
    : clusters.sort((a, b) => b.indices.length - a.indices.length).slice(0, 1);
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

const STREET_OR_LOCAL_RE =
  /(路|街|道|巷|号|村|街道|小区|社区|大厦|广场|公园|中心|丁目|線|タワー)$/;
const EXPLICIT_CITY_RE = /(市|自治州|特别行政区)$/;
const JAPAN_METRO_RE = /(都|府)(\/|$)/;
const ADMIN_DISTRICT_RE = /(区|县|旗)$/;
const PROVINCE_RE = /(省|自治区)$/;

interface CityResolutionContext {
  source: Activity[];
  districtToCity: Map<string, string>;
  anchors: Map<string, Coordinate>;
  explicitKeyCache: Map<string, string>;
}

let cityContextCache: CityResolutionContext | null = null;

const resolveExplicitCityKey = (
  loc: string,
  districtToCity: Map<string, string>,
  cache: Map<string, string>
): string => {
  if (!loc) return '';
  const cached = cache.get(loc);
  if (cached !== undefined) return cached;

  const segs = loc
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  let key = segs.find((s) => EXPLICIT_CITY_RE.test(s)) || '';

  if (!key) {
    const prov = segs.find((s) => PROVINCE_RE.test(s)) || '';
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (ADMIN_DISTRICT_RE.test(s) && !STREET_OR_LOCAL_RE.test(s)) {
        const mapped = districtToCity.get(`${prov}:${s}`);
        if (mapped) {
          key = mapped;
          break;
        }
      }
    }
  }

  if (!key) {
    const metro = segs.find((s) => JAPAN_METRO_RE.test(s));
    if (metro) {
      key = metro.split('/')[0].trim();
    }
  }

  cache.set(loc, key);
  return key;
};

const getCityResolutionContext = (
  allActivities: Activity[]
): CityResolutionContext => {
  if (cityContextCache?.source === allActivities) return cityContextCache;

  // Pass 1: learn unambiguous (province:district) -> city mappings from full OSM strings
  const districtToCity = new Map<string, string>();
  for (let i = 0; i < allActivities.length; i++) {
    const loc = allActivities[i].location_country || '';
    if (!loc) continue;
    const segs = loc
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const city = segs.find((s) => EXPLICIT_CITY_RE.test(s));
    if (!city) continue;
    const prov = segs.find((s) => PROVINCE_RE.test(s)) || '';
    for (let j = 0; j < segs.length; j++) {
      const s = segs[j];
      if (ADMIN_DISTRICT_RE.test(s) && !STREET_OR_LOCAL_RE.test(s)) {
        const k = `${prov}:${s}`;
        if (!districtToCity.has(k)) {
          districtToCity.set(k, city);
        }
      }
    }
  }

  // Pass 2: compute median outdoor GPS anchor for each resolved real city
  const explicitKeyCache = new Map<string, string>();
  const outdoorByCity = new Map<string, Coordinate[]>();

  for (let i = 0; i < allActivities.length; i++) {
    const r = allActivities[i];
    if (r.subtype === 'indoor' || r.subtype === 'treadmill') continue;
    const center = getRunGeo(r).center;
    const key = resolveExplicitCityKey(
      r.location_country || '',
      districtToCity,
      explicitKeyCache
    );
    if (!center || !key) continue;
    let list = outdoorByCity.get(key);
    if (!list) {
      list = [];
      outdoorByCity.set(key, list);
    }
    list.push(center);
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

  cityContextCache = {
    source: allActivities,
    districtToCity,
    anchors,
    explicitKeyCache,
  };
  return cityContextCache;
};

const findNearestCityKey = (
  coord: Coordinate | null,
  anchors: Map<string, Coordinate>,
  maxDistKm = 60
): string => {
  if (!coord) return '';
  let bestKey = '';
  let bestDist = maxDistKm;
  for (const [key, anchor] of anchors) {
    const d = distanceKm(coord, anchor);
    if (d <= bestDist) {
      bestDist = d;
      bestKey = key;
    }
  }
  return bestKey;
};

const resolveCityKeyForRun = (
  run: Activity,
  coord: Coordinate | null,
  ctx: CityResolutionContext
): string => {
  const loc = run.location_country || '';
  const explicit = resolveExplicitCityKey(
    loc,
    ctx.districtToCity,
    ctx.explicitKeyCache
  );
  if (explicit) return explicit;

  const nearest = findNearestCityKey(coord, ctx.anchors, 60);
  if (nearest) return nearest;

  if (!loc) return '';
  const segs = loc
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const adminFallback = segs.find(
    (s) => /(区|县|旗|町|郡|県|府)$/.test(s) && !STREET_OR_LOCAL_RE.test(s)
  );
  if (adminFallback) return adminFallback;
  const nonStreet = segs.find(
    (s) =>
      !STREET_OR_LOCAL_RE.test(s) &&
      !/^\d[\d-]*$/.test(s) &&
      !/^(中国|日本)$/.test(s)
  );
  return nonStreet || '';
};

const formatCityLabel = (key: string): string => {
  if (!key) return '地点';
  return key.replace(/(特别行政区|市|都)$/, '');
};

export interface CityClusterGroup {
  center: Coordinate;
  city: string;
  runs: Activity[];
  trackRuns: Activity[];
  view: IViewState;
}

const getMapContainerEl = (): HTMLElement | null => {
  if (typeof document === 'undefined') return null;
  return document.querySelector(
    '#map-container .maplibregl-map, #map-container .mapboxgl-map'
  ) as HTMLElement | null;
};

export const groupRunsByCityAnchor = (
  runs: Activity[],
  allActivities: Activity[]
): CityClusterGroup[] => {
  const ctx = getCityResolutionContext(allActivities);
  const { anchors, districtToCity, explicitKeyCache } = ctx;
  const items: {
    run: Activity;
    anchor: Coordinate;
    hasLocalTrack: boolean;
  }[] = [];

  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const geo = getRunGeo(run);
    const pc = geo.center;
    const explicitKey = resolveExplicitCityKey(
      run.location_country || '',
      districtToCity,
      explicitKeyCache
    );
    const ca = explicitKey ? anchors.get(explicitKey) : undefined;
    if (geo.indoor && ca && pc && distanceKm(pc, ca) > 60) {
      const shifted = geo.coords.map(([x, y]): Coordinate => [
        x - pc[0] + ca[0],
        y - pc[1] + ca[1],
      ]);
      const encoded = mapboxPolyline.encode(shifted.map(([x, y]) => [y, x]));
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

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    let cl: (typeof clusters)[number] | undefined;
    for (let k = 0; k < clusters.length; k++) {
      if (distanceKm(clusters[k].center, item.anchor) <= 30) {
        cl = clusters[k];
        break;
      }
    }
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

  // Resolve each spatial cluster's city name, then merge clusters that share the same
  // city name (e.g. Dalian downtown + Jinshitan 36.6km apart) or whose centroids drifted <= 30km.
  const labeled = clusters.map((cl) => {
    const cityCounts = new Map<string, number>();
    for (let idx = 0; idx < cl.items.length; idx++) {
      const item = cl.items[idx];
      const key = resolveCityKeyForRun(item.run, item.anchor, ctx);
      if (key) cityCounts.set(key, (cityCounts.get(key) || 0) + 1);
    }
    let topKey = '';
    let topCount = 0;
    for (const [k, cnt] of cityCounts) {
      if (cnt > topCount) {
        topCount = cnt;
        topKey = k;
      }
    }
    if (!topKey) {
      topKey = findNearestCityKey(cl.center, anchors, 60);
    }
    const city = formatCityLabel(topKey);
    return { center: cl.center, items: cl.items, city };
  });

  // Sort larger clusters first so smaller peripheral clusters merge into the city's main center
  labeled.sort((a, b) => b.items.length - a.items.length);

  const merged: typeof labeled = [];
  for (let i = 0; i < labeled.length; i++) {
    const cur = labeled[i];
    let target: (typeof labeled)[number] | undefined;
    for (let k = 0; k < merged.length; k++) {
      const existing = merged[k];
      const sameCity = cur.city !== '地点' && existing.city === cur.city;
      const closeCenter = distanceKm(existing.center, cur.center) <= 30;
      if (sameCity || closeCenter) {
        target = existing;
        break;
      }
    }
    if (target) {
      const prevN = target.items.length;
      const addN = cur.items.length;
      const totalN = prevN + addN;
      target.center = [
        (target.center[0] * prevN + cur.center[0] * addN) / totalN,
        (target.center[1] * prevN + cur.center[1] * addN) / totalN,
      ];
      for (let j = 0; j < addN; j++) {
        target.items.push(cur.items[j]);
      }
    } else {
      merged.push({
        center: cur.center,
        items: cur.items.slice(),
        city: cur.city,
      });
    }
  }

  const container = getMapContainerEl();
  const mapWidth = container?.clientWidth || 900;
  const mapHeight = container?.clientHeight || 520;

  return merged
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
        for (let t = 0; t < trackRuns.length; t++) {
          const g = getRunGeo(trackRuns[t]);
          if (g.coords.length === 0) continue;
          if (g.minLng < minX) minX = g.minLng;
          if (g.maxLng > maxX) maxX = g.maxLng;
          if (g.minLat < minY) minY = g.minLat;
          if (g.maxLat > maxY) maxY = g.maxLat;
        }
        if (Number.isFinite(minX) && Number.isFinite(minY)) {
          if (minX === maxX && minY === maxY) {
            view = { longitude: minX, latitude: minY, zoom: 16 };
          } else {
            const fit = new WebMercatorViewport({
              width: mapWidth,
              height: mapHeight,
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

      return {
        center: cl.center,
        city: cl.city,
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
  const { metas, centers } = extractRunPaths(geoData);
  if (!centers.length) {
    return { longitude: 20, latitude: 20, zoom: 3 };
  }

  const container = getMapContainerEl();
  const width = container?.clientWidth || 800;
  const height = container?.clientHeight || 600;

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  let maxZoom = 17.5;
  const padding = 80;

  if (metas.length > 1) {
    const selected = selectOverviewClusters(centers);
    for (let c = 0; c < selected.length; c++) {
      const indices = selected[c].indices;
      for (let k = 0; k < indices.length; k++) {
        const m = metas[indices[k]];
        if (m.minX < minLng) minLng = m.minX;
        if (m.maxX > maxLng) maxLng = m.maxX;
        if (m.minY < minLat) minLat = m.minY;
        if (m.maxY > maxLat) maxLat = m.maxY;
      }
    }
    maxZoom = 13;
  } else {
    const m = metas[0];
    minLng = m.minX;
    maxLng = m.maxX;
    minLat = m.minY;
    maxLat = m.maxY;
  }

  if (minLng === maxLng && minLat === maxLat) {
    return {
      longitude: minLng,
      latitude: minLat,
      zoom: metas.length > 1 ? 13 : 15,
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
  const styles = getMapTileVendorStyles(vendor);
  if (!styles) return MAP_TILE_STYLES.mapcn['osm-bright'];
  const style = styles[styleName] ?? Object.values(styles)[0];
  if (vendor === 'mapbox' && style.startsWith('mapbox://styles/')) {
    const id = style.slice('mapbox://styles/'.length);
    const accessToken = token || configuredMapboxToken || MAPBOX_TOKEN;
    return `https://api.mapbox.com/styles/v1/${id}?access_token=${encodeURIComponent(accessToken)}`;
  }
  if (vendor === 'maptiler' || vendor === 'stadiamaps') {
    return style + encodeURIComponent(token);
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
