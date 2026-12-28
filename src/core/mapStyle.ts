import { useEffect, useState } from 'react';

interface StyleLayer {
  id: string;
  type: string;
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface BrandStyleSpec {
  version: 8;
  sources: Record<string, unknown>;
  layers: StyleLayer[];
  [key: string]: unknown;
}

interface Palette {
  bg: string;
  water: string;
  building: string;
  buildingOutline: string;
  roadMajor: string;
  roadMid: string;
  roadMinor: string;
  roadService: string;
  roadPath: string;
  caseMajor: string;
  caseMinor: string;
  tunnelFill: string;
  tunnelCase: string;
  rail: string;
  railDash: string;
  aeroway: string;
  borderStrong: string;
  borderWeak: string;
  labelPrimary: string;
  labelSecondary: string;
  labelCountry: string;
  labelRoad: string;
  labelWater: string;
  labelPoi: string;
  halo: string;
}

const DARK_PALETTE: Palette = {
  bg: '#171717',
  water: '#222222',
  building: '#1e1e1e',
  buildingOutline: '#181818',
  roadMajor: '#3d3d3d',
  roadMid: '#333333',
  roadMinor: '#2b2b2b',
  roadService: '#252525',
  roadPath: '#232323',
  caseMajor: '#1d1d1d',
  caseMinor: '#181818',
  tunnelFill: '#262626',
  tunnelCase: '#171717',
  rail: '#262626',
  railDash: '#1e1e1e',
  aeroway: '#202020',
  borderStrong: '#3a3a3a',
  borderWeak: '#282828',
  labelPrimary: '#b8b8b8',
  labelSecondary: '#969696',
  labelCountry: '#747474',
  labelRoad: '#6e6e6e',
  labelWater: '#555555',
  labelPoi: '#5c5c5c',
  halo: 'rgba(23, 23, 23, 0.88)',
};

const LIGHT_PALETTE: Palette = {
  bg: '#f5f5f5',
  water: '#e6e6e6',
  building: '#ebebeb',
  buildingOutline: '#e4e4e4',
  roadMajor: '#ffffff',
  roadMid: '#ffffff',
  roadMinor: '#ffffff',
  roadService: '#fbfbfb',
  roadPath: '#eeeeee',
  caseMajor: '#dcdcdc',
  caseMinor: '#e4e4e4',
  tunnelFill: '#f2f2f2',
  tunnelCase: '#f5f5f5',
  rail: '#d0d0d0',
  railDash: '#c4c4c4',
  aeroway: '#e8e8e8',
  borderStrong: '#c4c4c4',
  borderWeak: '#dcdcdc',
  labelPrimary: '#3d3d3d',
  labelSecondary: '#5e5e5e',
  labelCountry: '#8a8a8a',
  labelRoad: '#8f8f8f',
  labelWater: '#8c8c8c',
  labelPoi: '#929292',
  halo: '#f5f5f5',
};

const BASE_STYLE_URLS = {
  dark: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
  light: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
} as const;

const stylePromises = new Map<string, Promise<BrandStyleSpec>>();
const resolvedStyles = new Map<string, BrandStyleSpec>();

function buildBrandStyle(raw: BrandStyleSpec, dark: boolean): BrandStyleSpec {
  const p = dark ? DARK_PALETTE : LIGHT_PALETTE;
  const spec = structuredClone(raw);
  const layers: StyleLayer[] = [];

  for (const layer of spec.layers) {
    const id = layer.id;
    const paint: Record<string, unknown> = { ...(layer.paint ?? {}) };
    const layout: Record<string, unknown> = { ...(layer.layout ?? {}) };

    if (layer.type === 'background') {
      paint['background-color'] = p.bg;
      paint['background-opacity'] = 1;
    } else if (layer.type === 'fill') {
      if (id === 'water') {
        paint['fill-color'] = p.water;
        paint['fill-opacity'] = 1;
      } else if (id === 'water_shadow') {
        paint['fill-color'] = 'transparent';
        layout.visibility = 'none';
      } else if (id === 'building' || id === 'building-top') {
        paint['fill-color'] = p.building;
        paint['fill-outline-color'] = p.buildingOutline;
      } else {
        paint['fill-color'] = p.bg;
        paint['fill-opacity'] = 1;
      }
    } else if (layer.type === 'line') {
      paint['line-opacity'] = 1;
      if (id === 'waterway') {
        paint['line-color'] = p.water;
      } else if (id.startsWith('boundary_')) {
        paint['line-color'] = id.startsWith('boundary_country')
          ? p.borderStrong
          : p.borderWeak;
        paint['line-opacity'] = 0.75;
      } else if (id.startsWith('aeroway')) {
        paint['line-color'] = p.aeroway;
      } else if (id.includes('rail')) {
        paint['line-color'] = id.includes('dash') ? p.railDash : p.rail;
      } else if (id.startsWith('tunnel_')) {
        paint['line-color'] = id.endsWith('_case')
          ? p.tunnelCase
          : p.tunnelFill;
      } else if (id.includes('_case')) {
        const major = /mot|trunk|pri/.test(id);
        paint['line-color'] = major ? p.caseMajor : p.caseMinor;
      } else if (/mot|trunk|pri/.test(id)) {
        paint['line-color'] = p.roadMajor;
      } else if (id.includes('sec')) {
        paint['line-color'] = p.roadMid;
      } else if (id.includes('path')) {
        paint['line-color'] = p.roadPath;
      } else if (id.includes('service')) {
        paint['line-color'] = p.roadService;
      } else {
        paint['line-color'] = p.roadMinor;
      }
    } else if (layer.type === 'symbol') {
      if (id === 'housenumber') {
        layout.visibility = 'none';
      } else if (!layout['icon-image'] || layout['text-field']) {
        layout['text-field'] = [
          'coalesce',
          ['get', 'name:zh'],
          ['get', 'name:zh-Hans'],
          ['get', 'name'],
        ];
      }

      let color = p.labelSecondary;
      if (id.startsWith('water')) {
        color = p.labelWater;
      } else if (id.startsWith('roadname')) {
        color = p.labelRoad;
      } else if (id.startsWith('poi_')) {
        color = p.labelPoi;
      } else if (id.startsWith('place_')) {
        if (/city|town|capital/.test(id)) color = p.labelPrimary;
        else if (/country|continent/.test(id)) color = p.labelCountry;
        else color = p.labelSecondary;
      }

      paint['text-color'] = color;
      paint['text-halo-color'] = p.halo;
      paint['text-halo-width'] = 1.2;
      paint['text-halo-blur'] = 0.5;
    }

    layers.push({ ...layer, layout, paint });
  }

  return { ...spec, layers };
}

export function fallbackBrandMapStyle(dark: boolean): BrandStyleSpec {
  return {
    version: 8,
    sources: {},
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: { 'background-color': dark ? '#171717' : '#f5f5f5' },
      },
    ],
  };
}

// MapLibre needs HTTP URLs for resources inside a Mapbox style as well.
function resolveMapboxResources(style: BrandStyleSpec, url: string) {
  const { origin, search } = new URL(url);
  if (
    typeof style.sprite === 'string' &&
    style.sprite.startsWith('mapbox://sprites/')
  ) {
    style.sprite = `${origin}/styles/v1/${style.sprite.slice('mapbox://sprites/'.length)}/sprite${search}`;
  }
  if (
    typeof style.glyphs === 'string' &&
    style.glyphs.startsWith('mapbox://fonts/')
  ) {
    style.glyphs = `${origin}/fonts/v1/${style.glyphs.slice('mapbox://fonts/'.length)}${search}`;
  }
  for (const source of Object.values(style.sources) as { url?: string }[]) {
    if (source.url?.startsWith('mapbox://')) {
      const tileset = source.url.slice('mapbox://'.length);
      source.url = `${origin}/v4/${tileset}.json${search}&secure`;
    }
  }
}

export function loadBrandMapStyle(url: string): Promise<BrandStyleSpec> {
  const pending = stylePromises.get(url);
  if (pending) return pending;

  const request = (async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`Map style HTTP ${response.status}`);
        }
        const raw = (await response.json()) as BrandStyleSpec;
        if (raw.version !== 8 || !raw.sources || !Array.isArray(raw.layers)) {
          throw new Error('Invalid map style');
        }
        if (url.startsWith('https://api.mapbox.com/styles/v1/')) {
          resolveMapboxResources(raw, url);
        }
        // Only the built-in CARTO styles use the layer IDs in our palette.
        if (url === BASE_STYLE_URLS.dark) return buildBrandStyle(raw, true);
        if (url === BASE_STYLE_URLS.light) return buildBrandStyle(raw, false);
        return raw;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  })();

  stylePromises.set(url, request);
  request.then(
    (style) => {
      if (stylePromises.get(url) === request) resolvedStyles.set(url, style);
    },
    () => {
      if (stylePromises.get(url) === request) stylePromises.delete(url);
    }
  );
  return request;
}

export function useBrandMapStyle(
  dark: boolean,
  url: string = BASE_STYLE_URLS[dark ? 'dark' : 'light'],
  enabled = true
) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    url: string;
    style: BrandStyleSpec | null;
    error: Error | null;
  } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    loadBrandMapStyle(url).then(
      (style) => {
        if (active) setResult({ url, style, error: null });
      },
      (error) => {
        if (active) setResult({ url, style: null, error });
      }
    );
    return () => {
      active = false;
    };
  }, [url, attempt, enabled]);

  function retry() {
    stylePromises.delete(url);
    resolvedStyles.delete(url);
    setResult(null);
    setAttempt((value) => value + 1);
  }

  return {
    style:
      result?.url === url ? result.style : (resolvedStyles.get(url) ?? null),
    error: enabled && result?.url === url ? result.error : null,
    retry,
  };
}
