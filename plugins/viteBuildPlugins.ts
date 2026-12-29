import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { isValidPolyline, routeCenter } from '../src/core/polyline.ts';
import svgoPlugin from '@svgr/plugin-svgo';

// ── 1. Split activities.json into compact meta + lazy polylines ──────────────

interface RawActivity {
  run_id: number;
  name: string;
  distance: number;
  moving_time: string;
  type: string;
  subtype: string | null;
  start_date?: string;
  start_date_local: string;
  location_country: string | null;
  summary_polyline: string | null;
  average_heartrate: number | null;
  average_speed: number;
  elevation_gain: number | null;
  streak: number;
}

function parseMovingTimeToSec(
  time: string | number | null | undefined
): number {
  if (!time) return 0;
  if (typeof time === 'number')
    return Number.isNaN(time) ? 0 : Math.round(time);
  let str = String(time).trim();
  let extra = 0;
  if (str.includes('day')) {
    const m = str.match(/(\d+)\s+day/);
    if (m) extra = parseInt(m[1], 10) * 86400;
    str = str.split(',').pop()?.trim() || str;
  }
  if (str.includes(' ')) {
    const parts = str.split(' ');
    const dc = parts[0].split('-');
    str = parts[1];
    if (dc.length === 3) {
      const dn = parseInt(dc[2], 10);
      if (!Number.isNaN(dn) && dn > 1) extra += (dn - 1) * 86400;
    }
  }
  const dotIdx = str.indexOf('.');
  if (dotIdx !== -1) str = str.slice(0, dotIdx);
  const tp = str.split(':').map(Number);
  if (tp.some(Number.isNaN)) return 0;
  let secs = 0;
  if (tp.length === 3) secs = tp[0] * 3600 + tp[1] * 60 + tp[2];
  else if (tp.length === 2) secs = tp[0] * 60 + tp[1];
  else if (tp.length === 1) secs = tp[0];
  return Math.round(secs + extra);
}

// Epoch base: 2000-01-01 00:00:00 UTC in seconds (pure integer, timezone-independent)
const LOCAL_EPOCH_BASE = 946684800;

function localDateTimeToOffsetSec(str: string): number {
  const y = Number(str.slice(0, 4));
  const m = Number(str.slice(5, 7));
  const d = Number(str.slice(8, 10));
  const hh = Number(str.slice(11, 13)) || 0;
  const mm = Number(str.slice(14, 16)) || 0;
  const ss = Number(str.slice(17, 19)) || 0;
  return (
    Math.floor(Date.UTC(y, m - 1, d, hh, mm, ss) / 1000) - LOCAL_EPOCH_BASE
  );
}

export function buildSplitActivities(raw: RawActivity[]) {
  const locations: string[] = [];
  const locMap = new Map<string, number>();
  const types: string[] = [];
  const typeMap = new Map<string, number>();
  const subtypes: string[] = [];
  const subtypeMap = new Map<string, number>();
  const names: string[] = [];
  const nameMap = new Map<string, number>();

  const count = raw.length;
  const polylines: string[] = new Array(count);

  const runIds = new Float64Array(count);
  const dtOffsets = new Int32Array(count);
  const distX10 = new Int32Array(count);
  const movingSecs = new Int32Array(count);
  const flagsArr = new Uint32Array(count);
  const nameIdxs = new Int32Array(count);
  const locIdxs = new Int32Array(count);
  const elevX10 = new Int32Array(count);
  const hrX10 = new Uint16Array(count);
  const speedX1000 = new Uint16Array(count);
  const streaks = new Uint16Array(count);

  for (let i = 0; i < count; i++) {
    const a = raw[i];

    let locIdx = -1;
    if (a.location_country) {
      const existing = locMap.get(a.location_country);
      if (existing !== undefined) {
        locIdx = existing;
      } else {
        locIdx = locations.length;
        locMap.set(a.location_country, locIdx);
        locations.push(a.location_country);
      }
    }

    let typeIdx = typeMap.get(a.type);
    if (typeIdx === undefined) {
      typeIdx = types.length;
      typeMap.set(a.type, typeIdx);
      types.push(a.type);
    }

    let subtypeIdx = -1;
    if (a.subtype) {
      const existing = subtypeMap.get(a.subtype);
      if (existing !== undefined) {
        subtypeIdx = existing;
      } else {
        subtypeIdx = subtypes.length;
        subtypeMap.set(a.subtype, subtypeIdx);
        subtypes.push(a.subtype);
      }
    }

    let nameIdx = -1;
    if (a.name) {
      const existing = nameMap.get(a.name);
      if (existing !== undefined) {
        nameIdx = existing;
      } else {
        nameIdx = names.length;
        nameMap.set(a.name, nameIdx);
        names.push(a.name);
      }
    }

    const poly = a.summary_polyline || '';
    polylines[i] = poly;
    const routeFlag = poly.length > 20 ? 2 : poly.length > 0 ? 1 : 0;

    runIds[i] = a.run_id;
    dtOffsets[i] = localDateTimeToOffsetSec(a.start_date_local);
    distX10[i] = Math.round((a.distance || 0) * 10);
    movingSecs[i] = parseMovingTimeToSec(a.moving_time);
    flagsArr[i] = (typeIdx << 12) | ((subtypeIdx + 1) << 2) | routeFlag;
    nameIdxs[i] = nameIdx;
    locIdxs[i] = locIdx;
    elevX10[i] = a.elevation_gain ? Math.round(a.elevation_gain * 10) : 0;
    hrX10[i] = a.average_heartrate ? Math.round(a.average_heartrate * 10) : 0;
    speedX1000[i] = Math.min(
      65535,
      Math.max(0, Math.round((a.average_speed || 0) * 1000))
    );
    streaks[i] = Math.min(65535, Math.max(0, a.streak || 0));
  }

  // Delta encode increasing columns, then group bytes of equal significance.
  // Gzip/Brotli compress the repeated high bytes across thousands of rows.
  const deltaIds = runIds.every((id) => Number.isSafeInteger(id) && id >= 0);
  for (let i = count - 1; i > 0; i--) {
    if (deltaIds) runIds[i] -= runIds[i - 1];
    dtOffsets[i] -= dtOffsets[i - 1];
    streaks[i] -= streaks[i - 1];
  }

  // Binary layout: [uint32 headerLen][UTF-8 JSON header][pad to 8B][aligned TypedArray columns]
  const headerBuf = Buffer.from(
    JSON.stringify({
      l: locations,
      t: types,
      s: subtypes,
      n: names,
      c: count,
      v: 2,
      deltaIds,
    }),
    'utf-8'
  );
  const dataOffset = (4 + headerBuf.byteLength + 7) & ~7;
  const colBytes =
    runIds.byteLength +
    dtOffsets.byteLength +
    distX10.byteLength +
    movingSecs.byteLength +
    flagsArr.byteLength +
    nameIdxs.byteLength +
    locIdxs.byteLength +
    elevX10.byteLength +
    hrX10.byteLength +
    speedX1000.byteLength +
    streaks.byteLength;

  const metaBin = new Uint8Array(dataOffset + colBytes);
  new DataView(metaBin.buffer).setUint32(0, headerBuf.byteLength, true);
  metaBin.set(headerBuf, 4);

  let off = dataOffset;
  const writeCol = (arr: ArrayBufferView) => {
    if (!count) return;
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    const width = arr.byteLength / count;
    for (let byte = 0; byte < width; byte++) {
      for (let i = byte; i < bytes.length; i += width)
        metaBin[off++] = bytes[i];
    }
  };
  writeCol(runIds);
  writeCol(dtOffsets);
  writeCol(distX10);
  writeCol(movingSecs);
  writeCol(flagsArr);
  writeCol(nameIdxs);
  writeCol(locIdxs);
  writeCol(elevX10);
  writeCol(hrX10);
  writeCol(speedX1000);
  writeCol(streaks);

  // The first Classic map needs this year's tracks, lifetime city anchors,
  // and the last earlier GPS track for activities without a usable route.
  const latestYear = raw.reduce(
    (year, a) => Math.max(year, Number(a.start_date_local.slice(0, 4))),
    0
  );
  const previous = raw.reduce((best, a, i) => {
    if (Number(a.start_date_local.slice(0, 4)) >= latestYear) return best;
    if (best >= 0 && a.start_date_local <= raw[best].start_date_local)
      return best;
    return isValidPolyline(polylines[i]) ? i : best;
  }, -1);
  const history: string[] = [];
  const recent = polylines.map((line, i) => {
    if (
      !line ||
      i === previous ||
      Number(raw[i].start_date_local.slice(0, 4)) === latestYear
    )
      return line;
    const center = routeCenter(line);
    if (!center) return line;
    history.push(line);
    return center;
  });

  return {
    'activities-meta.bin': metaBin,
    'activities-polylines.json': JSON.stringify(recent),
    'activities-history.json': JSON.stringify(history),
  };
}

export function activitiesSplitPlugin(rootDir: string): Plugin {
  const activitiesPath = path.resolve(rootDir, 'src/static/activities.json');
  let isBuild = false;
  let baseUrl = '/';
  let cachedMtime = -1;
  let cachedPayloads: ReturnType<typeof buildSplitActivities> | null = null;

  const getPayloads = () => {
    const stat = fs.statSync(activitiesPath);
    if (!cachedPayloads || stat.mtimeMs !== cachedMtime) {
      cachedPayloads = buildSplitActivities(
        JSON.parse(fs.readFileSync(activitiesPath, 'utf-8'))
      );
      cachedMtime = stat.mtimeMs;
    }
    return cachedPayloads;
  };

  return {
    name: 'activities-split-plugin',
    configResolved(config) {
      isBuild = config.command === 'build';
      baseUrl = config.base;
    },
    buildStart() {
      if (!isBuild) return;
      this.addWatchFile(activitiesPath);
      for (const [name, source] of Object.entries(getPayloads())) {
        this.emitFile({ type: 'asset', name, source });
      }
    },
    transformIndexHtml(_, { bundle }) {
      // Keep rotating data hashes out of the app bundle. A new run should
      // invalidate only the data and HTML.
      function url(name: string) {
        if (!bundle) return baseUrl + '@' + name;
        const asset = Object.values(bundle).find(
          (file) => file.type === 'asset' && file.names.includes(name)
        );
        if (!asset) throw new Error('Missing activity asset: ' + name);
        return baseUrl + asset.fileName;
      }
      return [
        {
          tag: 'link',
          injectTo: 'head-prepend',
          attrs: {
            id: 'activity-data',
            rel: 'preload',
            as: 'fetch',
            crossorigin: 'anonymous',
            href: url('activities-meta.bin'),
            'data-routes': url('activities-polylines.json'),
            'data-history': url('activities-history.json'),
          },
        },
      ];
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split('?')[0] ?? '';
        const name = url.slice(url.startsWith(baseUrl) ? baseUrl.length : 1);
        if (
          name !== '@activities-meta.bin' &&
          name !== '@activities-polylines.json' &&
          name !== '@activities-history.json'
        )
          return next();
        const payloads = getPayloads();
        const data = payloads[name.slice(1) as keyof typeof payloads];
        res.setHeader(
          'Content-Type',
          typeof data === 'string'
            ? 'application/json; charset=utf-8'
            : 'application/octet-stream'
        );
        res.setHeader('Cache-Control', 'no-cache');
        res.end(data);
      });
    },
  };
}

// ── 2. Pre-projected & Douglas-Peucker Simplified China Map Paths ────────────

interface ChinaGeoFeature {
  properties: { name: string; adcode: number };
  geometry: {
    type: 'Polygon' | 'MultiPolygon';
    coordinates: number[][][] | number[][][][];
  };
}

const CHINA_BOUNDS = { minLng: 73, maxLng: 136, minLat: 15, maxLat: 54 };
const CHINA_SVG_W = 260;
const CHINA_SVG_H = 190;

function simplifyProjectedRing(
  ring: number[][],
  toleranceSq: number
): [number, number][] {
  const n = ring.length;
  if (n < 3) return [];

  const px = new Float64Array(n);
  const py = new Float64Array(n);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < n; i++) {
    const x =
      ((ring[i][0] - CHINA_BOUNDS.minLng) /
        (CHINA_BOUNDS.maxLng - CHINA_BOUNDS.minLng)) *
      CHINA_SVG_W;
    const y =
      CHINA_SVG_H -
      ((ring[i][1] - CHINA_BOUNDS.minLat) /
        (CHINA_BOUNDS.maxLat - CHINA_BOUNDS.minLat)) *
        CHINA_SVG_H;
    px[i] = x;
    py[i] = y;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  if (toleranceSq === 0) return ring.map((_, i) => [px[i], py[i]]);
  // Drop sub-pixel island specks (< 0.7px wide AND < 0.7px tall)
  if (maxX - minX < 0.7 && maxY - minY < 0.7) return [];

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: number[] = [0, n - 1];

  while (stack.length > 0) {
    const end = stack.pop()!;
    const start = stack.pop()!;
    const ax = px[start];
    const ay = py[start];
    const bx = px[end];
    const by = py[end];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;

    let maxDistSq = -1;
    let maxIdx = -1;
    for (let i = start + 1; i < end; i++) {
      let dSq: number;
      if (lenSq === 0) {
        const vx = px[i] - ax;
        const vy = py[i] - ay;
        dSq = vx * vx + vy * vy;
      } else {
        let t = ((px[i] - ax) * dx + (py[i] - ay) * dy) / lenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const ex = ax + t * dx - px[i];
        const ey = ay + t * dy - py[i];
        dSq = ex * ex + ey * ey;
      }
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }

    if (maxDistSq > toleranceSq && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push(start, maxIdx, maxIdx, end);
    }
  }

  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push([px[i], py[i]]);
  }
  // A closed GeoJSON ring repeats its first point at the end.
  return out.length >= 4 ? out : [];
}

function ringToSvgPath(pts: [number, number][], precision = 1): string {
  if (pts.length < 3) return '';
  let d = `M${pts[0][0].toFixed(precision)},${pts[0][1].toFixed(precision)}`;
  for (let i = 1; i < pts.length; i++) {
    d += `L${pts[i][0].toFixed(precision)},${pts[i][1].toFixed(precision)}`;
  }
  return d + 'Z';
}

export function chinaMapPathsPlugin(rootDir: string): Plugin {
  const VIRTUAL_ID = 'virtual:china-provinces-paths';
  const RESOLVED_ID = '\0' + VIRTUAL_ID;
  const geoPath = path.resolve(rootDir, 'src/assets/china-provinces.json');

  return {
    name: 'china-map-paths-plugin',
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_ID;
      return null;
    },
    load(id) {
      if (id !== RESOLVED_ID) return null;
      const raw = JSON.parse(fs.readFileSync(geoPath, 'utf-8')) as {
        features: ChinaGeoFeature[];
      };
      const toleranceSq = 0.45 * 0.45; // 0.45px in 260x190 SVG space
      const items: {
        name: string;
        adcode: number;
        path: string;
        tiny: boolean;
      }[] = [];

      for (const f of raw.features) {
        if (!f.properties?.name) continue;
        const rings: number[][][] =
          f.geometry.type === 'Polygon'
            ? (f.geometry.coordinates as number[][][])
            : (f.geometry.coordinates as number[][][][]).flat();
        const segs: string[] = [];
        for (const ring of rings) {
          const simplified = simplifyProjectedRing(ring, toleranceSq);
          if (simplified.length >= 3) {
            segs.push(ringToSvgPath(simplified));
          }
        }
        // Keep the original outlines if simplification erased a whole region (Macau).
        const tiny = segs.length === 0;
        if (tiny) {
          for (const ring of rings) {
            const path = ringToSvgPath(simplifyProjectedRing(ring, 0), 2);
            if (path) segs.push(path);
          }
        }
        if (segs.length > 0) {
          items.push({
            name: f.properties.name,
            adcode: f.properties.adcode,
            path: segs.join(' '),
            tiny,
          });
        }
      }

      return `export default ${JSON.stringify(items)};`;
    },
  };
}

// ── 3. Inline SVG Component Plugin ───────────────────────────────────────────

const COLOR_CLASS_MAPPING: Record<string, string> = {
  '#1a1a1a': 'svg-color-bg',
  '#222': 'svg-color-bg',
  '#444': 'svg-color-inactive-cell',
  '#4dd2ff': 'svg-color-active-cell',
  '#fff': 'svg-color-text',
  '#ffffff': 'svg-color-text',
  '#e1ed5e': 'svg-color-text',
};

const SPECIAL_YELLOW = new Set(['#ffff00', 'yellow']);
const SPECIAL_RED = new Set(['#ff0000', 'red']);

function parseSvgRootAttributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(attrStr)) !== null) {
    const [, rawKey, value] = match;
    if (rawKey === 'xmlns' || rawKey.startsWith('xmlns:')) continue;
    // Map common SVG attribute names to React props
    const key =
      rawKey === 'class'
        ? 'className'
        : rawKey === 'xml:space'
          ? 'xmlSpace'
          : rawKey.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    attrs[key] = value;
  }
  return attrs;
}

export function inlineSvgPlugin(): Plugin {
  return {
    name: 'inline-svg-plugin',
    enforce: 'pre',
    load(id) {
      const cleanId = id.split('?')[0];
      if (!cleanId.endsWith('.svg')) return null;
      if (id.includes('?url') || id.includes('?raw')) return null;

      const rawSvg = fs.readFileSync(cleanId, 'utf-8');
      const optimized = svgoPlugin(
        rawSvg,
        {
          svgo: true,
          svgoConfig: {
            floatPrecision: 2,
            plugins: [
              {
                name: 'preset-default',
                params: {
                  overrides: {
                    removeTitle: false,
                    removeDesc: false,
                    removeViewBox: false,
                  },
                },
              },
              {
                name: 'addClassesByFillColor',
                fn: () => ({
                  element: {
                    enter: (node: {
                      attributes: {
                        fill?: string;
                        stroke?: string;
                        class?: string;
                      };
                    }) => {
                      const addClass = (cls: string) => {
                        const existing = node.attributes.class || '';
                        if (!existing.includes(cls)) {
                          node.attributes.class = `${existing} ${cls}`.trim();
                        }
                      };
                      const fill = node.attributes.fill?.toLowerCase();
                      if (fill) {
                        if (COLOR_CLASS_MAPPING[fill]) {
                          addClass(COLOR_CLASS_MAPPING[fill]);
                        } else if (SPECIAL_YELLOW.has(fill)) {
                          delete node.attributes.fill;
                          addClass('svg-special-color');
                        } else if (SPECIAL_RED.has(fill)) {
                          delete node.attributes.fill;
                          addClass('svg-special-color2');
                        }
                      }
                      const stroke = node.attributes.stroke?.toLowerCase();
                      if (stroke) {
                        if (COLOR_CLASS_MAPPING[stroke]) {
                          addClass(COLOR_CLASS_MAPPING[stroke]);
                        } else if (SPECIAL_YELLOW.has(stroke)) {
                          delete node.attributes.stroke;
                          addClass('svg-special-color');
                        } else if (SPECIAL_RED.has(stroke)) {
                          delete node.attributes.stroke;
                          addClass('svg-special-color2');
                        }
                      }
                    },
                  },
                }),
              },
            ],
          },
        } as never,
        { filePath: cleanId } as never
      );

      const openMatch = optimized.match(/<svg\b([^>]*)>([\s\S]*)<\/svg>/i);
      if (!openMatch) {
        return `export const ReactComponent = () => null;`;
      }

      const rootAttrs = parseSvgRootAttributes(openMatch[1]);
      const innerHtml = openMatch[2];

      return [
        `import { createElement, memo } from 'react';`,
        `const __attrs = ${JSON.stringify(rootAttrs)};`,
        `const __markup = { __html: ${JSON.stringify(innerHtml)} };`,
        `export const ReactComponent = memo(function InlineSvg(props) {`,
        `  const className = __attrs.className && props.className ? __attrs.className + ' ' + props.className : (props.className ?? __attrs.className);`,
        `  return createElement('svg', { ...__attrs, ...props, className, dangerouslySetInnerHTML: __markup });`,
        `});`,
        `export default ReactComponent;`,
      ].join('\n');
    },
  };
}
