export type LngLat = [number, number];

// Bounding-box centers for older activities whose routes are still deferred.
export const historicalCenters = new WeakMap<object, LngLat>();

export interface DecodedRoute {
  coords: LngLat[];
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
}

export interface PolylineEndpoints {
  startLat: number;
  startLng: number;
  endLat: number;
  endLng: number;
  count: number;
}

// Reusable scratch buffers for zero-allocation decoding in thumbnails & simplification.
let scratchX = new Float64Array(1024);
let scratchY = new Float64Array(1024);

function ensureScratch(capacity: number) {
  if (scratchX.length >= capacity) return;
  let next = scratchX.length * 2;
  while (next < capacity) next *= 2;
  const nx = new Float64Array(next);
  const ny = new Float64Array(next);
  nx.set(scratchX);
  ny.set(scratchY);
  scratchX = nx;
  scratchY = ny;
}

/**
 * Decode an encoded polyline directly into scratchX (lng) / scratchY (lat)
 * with finite & geographic bounds validation and bbox calculation in one pass.
 * Returns the number of valid points written to scratchX/scratchY.
 */
function decodeIntoScratch(str: string): {
  count: number;
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
} {
  const len = str.length;
  let index = 0;
  let lat = 0;
  let lng = 0;
  let count = 0;
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  while (index < len) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      if (index >= len) return { count, minLng, minLat, maxLng, maxLat };
      byte = str.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      if (index >= len) return { count, minLng, minLat, maxLng, maxLat };
      byte = str.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;

    const fLat = lat / 1e5;
    const fLng = lng / 1e5;
    if (fLng >= -180 && fLng <= 180 && fLat >= -90 && fLat <= 90) {
      if (count >= scratchX.length) ensureScratch(count + 1);
      scratchX[count] = fLng;
      scratchY[count] = fLat;
      count++;
      if (fLng < minLng) minLng = fLng;
      if (fLng > maxLng) maxLng = fLng;
      if (fLat < minLat) minLat = fLat;
      if (fLat > maxLat) maxLat = fLat;
    }
  }

  return { count, minLng, minLat, maxLng, maxLat };
}

/**
 * Compute the same bounding-box center as Classic without retaining route points.
 * Keep two-point tracks intact for Classic's location-based correction.
 */
export function routeCenter(str: string): LngLat | null {
  const { count, minLng, minLat, maxLng, maxLat } = decodeIntoScratch(str);
  return count > 2 ? [(minLng + maxLng) / 2, (minLat + maxLat) / 2] : null;
}

/**
 * Iterative Douglas-Peucker simplification operating directly on scratchX/scratchY.
 * Avoids recursion limits and intermediate object allocations.
 */
function simplifyScratch(count: number, toleranceSq: number): LngLat[] {
  if (count <= 2 || toleranceSq <= 0) {
    const out = new Array<LngLat>(count);
    for (let i = 0; i < count; i++) out[i] = [scratchX[i], scratchY[i]];
    return out;
  }

  const keep = new Uint8Array(count);
  keep[0] = 1;
  keep[count - 1] = 1;

  const stack: number[] = [0, count - 1];
  while (stack.length > 0) {
    const end = stack.pop()!;
    const start = stack.pop()!;
    const ax = scratchX[start];
    const ay = scratchY[start];
    const bx = scratchX[end];
    const by = scratchY[end];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;

    let maxDistSq = -1;
    let maxIdx = -1;

    if (lenSq === 0) {
      for (let i = start + 1; i < end; i++) {
        const px = scratchX[i] - ax;
        const py = scratchY[i] - ay;
        const dSq = px * px + py * py;
        if (dSq > maxDistSq) {
          maxDistSq = dSq;
          maxIdx = i;
        }
      }
    } else {
      for (let i = start + 1; i < end; i++) {
        const px = scratchX[i] - ax;
        const py = scratchY[i] - ay;
        let t = (px * dx + py * dy) / lenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const projX = ax + t * dx - scratchX[i];
        const projY = ay + t * dy - scratchY[i];
        const dSq = projX * projX + projY * projY;
        if (dSq > maxDistSq) {
          maxDistSq = dSq;
          maxIdx = i;
        }
      }
    }

    if (maxDistSq > toleranceSq && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push(start, maxIdx, maxIdx, end);
    }
  }

  const out: LngLat[] = [];
  for (let i = 0; i < count; i++) {
    if (keep[i]) out.push([scratchX[i], scratchY[i]]);
  }
  return out;
}

const fullRouteCache = new Map<string, DecodedRoute | null>();
const simplifiedRouteCache = new Map<string, DecodedRoute | null>();
const endpointsCache = new Map<string, PolylineEndpoints | null>();
const svgPointsCache = new Map<string, string>();
const validRouteCache = new Map<string, boolean>();

/**
 * Single-pass polyline decoder returning [lng, lat][] coordinates and bounds,
 * cached by polyline string for repeated renders.
 */
export function decodePolylineWithBBox(str: string): DecodedRoute | null {
  if (!str) return null;
  const cached = fullRouteCache.get(str);
  if (cached !== undefined) return cached;

  const { count, minLng, minLat, maxLng, maxLat } = decodeIntoScratch(str);
  if (count < 2) {
    fullRouteCache.set(str, null);
    return null;
  }
  const coords = new Array<LngLat>(count);
  for (let i = 0; i < count; i++) {
    coords[i] = [scratchX[i], scratchY[i]];
  }
  const decoded: DecodedRoute = { coords, minLng, minLat, maxLng, maxLat };
  fullRouteCache.set(str, decoded);
  return decoded;
}

/**
 * Decodes and simplifies a polyline for multi-route overview rendering.
 * Tolerance ~0.00045 deg (~50m) reduces vertex count by ~8-12x while looking identical
 * at city/region zoom levels. Full precision is always used for single-route selection.
 */
export function decodePolylineOverview(
  str: string,
  toleranceDeg = 0.00045
): DecodedRoute | null {
  if (!str) return null;
  const cached = simplifiedRouteCache.get(str);
  if (cached !== undefined) return cached;

  const { count, minLng, minLat, maxLng, maxLat } = decodeIntoScratch(str);
  if (count < 2) {
    simplifiedRouteCache.set(str, null);
    return null;
  }
  const coords = simplifyScratch(count, toleranceDeg * toleranceDeg);
  const decoded: DecodedRoute = { coords, minLng, minLat, maxLng, maxLat };
  simplifiedRouteCache.set(str, decoded);
  return decoded;
}

/**
 * Zero-allocation extractor for polyline start & end coordinates.
 * Used by track clustering to avoid allocating 400k+ coordinate tuples.
 */
export function decodePolylineEndpoints(str: string): PolylineEndpoints | null {
  if (!str) return null;
  const cached = endpointsCache.get(str);
  if (cached !== undefined) return cached;

  const len = str.length;
  let index = 0;
  let lat = 0;
  let lng = 0;
  let count = 0;
  let startLat = 0;
  let startLng = 0;

  while (index < len) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      if (index >= len) break;
      byte = str.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      if (index >= len) break;
      byte = str.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;

    if (count === 0) {
      startLat = lat / 1e5;
      startLng = lng / 1e5;
    }
    count++;
  }

  if (count < 2) {
    endpointsCache.set(str, null);
    return null;
  }

  const res: PolylineEndpoints = {
    startLat,
    startLng,
    endLat: lat / 1e5,
    endLng: lng / 1e5,
    count,
  };
  endpointsCache.set(str, res);
  return res;
}

/**
 * Zero-allocation polyline validity check for routeFallback.hasRoute.
 */
export function isValidPolyline(str: string | null | undefined): boolean {
  if (!str) return false;
  const cached = validRouteCache.get(str);
  if (cached !== undefined) return cached;

  const len = str.length;
  let index = 0;
  let lat = 0;
  let lng = 0;
  let count = 0;

  while (index < len) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      if (index >= len) {
        validRouteCache.set(str, false);
        return false;
      }
      byte = str.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      if (index >= len) {
        validRouteCache.set(str, false);
        return false;
      }
      byte = str.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;

    const fLat = lat / 1e5;
    const fLng = lng / 1e5;
    if (
      !Number.isFinite(fLat) ||
      !Number.isFinite(fLng) ||
      Math.abs(fLat) > 90 ||
      Math.abs(fLng) > 180
    ) {
      validRouteCache.set(str, false);
      return false;
    }
    count++;
  }

  const valid = count >= 2;
  validRouteCache.set(str, valid);
  return valid;
}

/**
 * SVG <polyline points="..."> generator for 80x80 track wall thumbnails.
 * Decodes with pixel-space decimation (1.4px threshold) and caches the SVG string.
 */
export function renderTrackSVGPoints(
  summaryPolyline: string,
  size = 80
): string {
  if (!summaryPolyline) return '';
  const cacheKey = size === 80 ? summaryPolyline : `${size}:${summaryPolyline}`;
  const cached = svgPointsCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const { count, minLng, minLat, maxLng, maxLat } =
    decodeIntoScratch(summaryPolyline);
  if (count < 2) {
    svgPointsCache.set(cacheKey, '');
    return '';
  }

  const latRange = maxLat - minLat || 0.001;
  const lngRange = maxLng - minLng || 0.001;
  const scale = Math.min((size - 8) / lngRange, (size - 8) / latRange);
  const offsetX = (size - lngRange * scale) / 2;
  const offsetY = (size - latRange * scale) / 2;

  const minStepSq = 1.96; // 1.4px squared in 80x80 thumbnail space
  let lastX = -1e9;
  let lastY = -1e9;
  const parts: string[] = [];

  for (let i = 0; i < count; i++) {
    const x = (scratchX[i] - minLng) * scale + offsetX;
    const y = size - ((scratchY[i] - minLat) * scale + offsetY);
    if (i === 0 || i === count - 1) {
      parts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      lastX = x;
      lastY = y;
    } else {
      const dx = x - lastX;
      const dy = y - lastY;
      if (dx * dx + dy * dy >= minStepSq) {
        parts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
        lastX = x;
        lastY = y;
      }
    }
  }

  const points = parts.join(' ');
  svgPointsCache.set(cacheKey, points);
  return points;
}
