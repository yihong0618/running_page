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

const stylePromises = new Map<'dark' | 'light', Promise<BrandStyleSpec>>();
const resolvedStyles = new Map<'dark' | 'light', BrandStyleSpec>();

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

export function getBrandMapStyleSync(
  dark: boolean
): BrandStyleSpec | undefined {
  return resolvedStyles.get(dark ? 'dark' : 'light');
}

export function loadBrandMapStyle(dark: boolean): Promise<BrandStyleSpec> {
  const key = dark ? 'dark' : 'light';
  const resolved = resolvedStyles.get(key);
  if (resolved) return Promise.resolve(resolved);
  const pending = stylePromises.get(key);
  if (pending) return pending;

  const request = (async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(BASE_STYLE_URLS[key]);
        if (!response.ok) {
          throw new Error(`Map style HTTP ${response.status}`);
        }
        const raw = (await response.json()) as BrandStyleSpec;
        const styled = buildBrandStyle(raw, dark);
        resolvedStyles.set(key, styled);
        return styled;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  })();

  stylePromises.set(key, request);
  request.catch(() => {
    if (stylePromises.get(key) === request) stylePromises.delete(key);
  });
  return request;
}

export function clearBrandMapStyleCache(dark: boolean): void {
  const key = dark ? 'dark' : 'light';
  stylePromises.delete(key);
  resolvedStyles.delete(key);
}

export function useBrandMapStyle(
  dark: boolean,
  retry = 0
): BrandStyleSpec | null {
  const [style, setStyle] = useState<BrandStyleSpec | null>(
    () => getBrandMapStyleSync(dark) ?? null
  );

  useEffect(() => {
    let active = true;
    const cached = getBrandMapStyleSync(dark);
    const source = cached ? Promise.resolve(cached) : loadBrandMapStyle(dark);
    source
      .then((loaded) => {
        if (active) setStyle(loaded);
      })
      .catch((error) => {
        console.error('Failed to load map style:', error);
      });
    return () => {
      active = false;
    };
  }, [dark, retry]);

  return style;
}
