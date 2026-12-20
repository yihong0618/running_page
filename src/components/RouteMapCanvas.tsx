import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Map as MapLibreMap,
  NavigationControl,
  FullscreenControl,
  ScaleControl,
  LngLatBounds,
  setWorkerUrl,
} from 'maplibre-gl';
import type { CameraOptions, GeoJSONSource, MapEventType } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import * as polyline from '@mapbox/polyline';
import type { Activity } from '../types';
import { hasRoute, routeForActivity } from '../core/routeFallback';
import { MAPBOX_TOKEN } from '../config';
import { useLocale } from '../hooks/useLocale';
import './RouteMap.css';

setWorkerUrl(maplibreWorkerUrl);

export interface RouteMapProps {
  activities: Activity[];
  allActivities?: Activity[];
  selectedActivity?: Activity | null;
  dark?: boolean;
  onClearSelection?: () => void;
}

type RouteFeature = {
  type: 'Feature';
  properties: { type: string };
  geometry: { type: 'LineString'; coordinates: number[][] };
};

const routeCache = new WeakMap<Activity, RouteFeature[]>();

function mapboxTransformRequest(url: string) {
  if (url.startsWith('mapbox://')) {
    const rest = url.slice('mapbox://'.length);
    if (rest.startsWith('sprites/')) {
      const [, owner, styleId, ...tail] = rest.split('/');
      const suffix = tail.length ? `/${tail.join('/')}` : '';
      return {
        url: `https://api.mapbox.com/styles/v1/${owner}/${styleId}/sprite${suffix}?access_token=${MAPBOX_TOKEN}`,
      };
    }
    if (rest.startsWith('fonts/')) {
      return {
        url: `https://api.mapbox.com/fonts/v1/${rest.slice('fonts/'.length)}?access_token=${MAPBOX_TOKEN}`,
      };
    }
    if (rest.startsWith('styles/')) {
      return {
        url: `https://api.mapbox.com/${rest}?access_token=${MAPBOX_TOKEN}`,
      };
    }
    if (rest.startsWith('tiles/')) {
      return {
        url: `https://api.mapbox.com/v4/${rest.slice('tiles/'.length)}?access_token=${MAPBOX_TOKEN}`,
      };
    }
    return {
      url: `https://api.mapbox.com/v4/${rest}.json?access_token=${MAPBOX_TOKEN}`,
    };
  }
  if (
    MAPBOX_TOKEN &&
    url.startsWith('https://api.mapbox.com/') &&
    !url.includes('access_token=')
  ) {
    return {
      url: `${url}${url.includes('?') ? '&' : '?'}access_token=${MAPBOX_TOKEN}`,
    };
  }
  return { url };
}

function rewriteMapboxStyleSources(
  _previous: unknown,
  next: import('maplibre-gl').StyleSpecification
) {
  const sources = Object.fromEntries(
    Object.entries(next.sources ?? {}).map(([id, source]) => {
      if (
        source &&
        typeof source === 'object' &&
        'url' in source &&
        typeof source.url === 'string' &&
        source.url.startsWith('mapbox://')
      ) {
        return [
          id,
          {
            ...source,
            url: `https://api.mapbox.com/v4/${source.url.slice(10)}.json`,
          },
        ];
      }
      return [id, source];
    })
  );
  return {
    ...next,
    sources,
    sprite:
      typeof next.sprite === 'string'
        ? next.sprite.replace(
            /^mapbox:\/\/sprites\/([^/]+)\/([^/]+)$/,
            'https://api.mapbox.com/styles/v1/$1/$2/sprite'
          )
        : next.sprite,
    glyphs:
      typeof next.glyphs === 'string'
        ? next.glyphs.replace(
            /^mapbox:\/\/fonts\//,
            'https://api.mapbox.com/fonts/v1/'
          )
        : next.glyphs,
  };
}

export function RouteMapCanvas({
  activities,
  allActivities = activities,
  selectedActivity,
  dark,
  onClearSelection,
}: RouteMapProps) {
  const { locale } = useLocale();
  const zh = locale === 'zh';
  const panelRef = useRef<HTMLElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const styleReadyRef = useRef(false);
  const cameraRef = useRef<CameraOptions | null>(null);
  const fittedRef = useRef<unknown>(null);
  const [provider, setProvider] = useState(MAPBOX_TOKEN ? 'mapbox' : 'carto');
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading'
  );
  const [retry, setRetry] = useState(0);
  const style =
    provider === 'mapbox'
      ? `https://api.mapbox.com/styles/v1/mapbox/${dark === false ? 'light' : 'dark'}-v11?access_token=${MAPBOX_TOKEN}`
      : `https://basemaps.cartocdn.com/gl/${dark === false ? 'positron' : 'dark-matter'}-gl-style/style.json`;

  const displayActivity = useMemo(
    () =>
      selectedActivity
        ? routeForActivity(selectedActivity, allActivities)
        : null,
    [selectedActivity, allActivities]
  );
  const fallbackActivity =
    selectedActivity && !hasRoute(selectedActivity) ? displayActivity : null;

  const routes = useMemo(() => {
    const items = selectedActivity
      ? displayActivity
        ? [displayActivity]
        : []
      : activities;
    return items.flatMap((activity) => {
      const cached = routeCache.get(activity);
      if (cached) return cached;
      if (!activity.summary_polyline) return [];
      try {
        const coordinates = polyline
          .decode(activity.summary_polyline)
          .map(([lat, lng]) => [lng, lat])
          .filter(
            ([lng, lat]) =>
              Number.isFinite(lng) &&
              Number.isFinite(lat) &&
              Math.abs(lng) <= 180 &&
              Math.abs(lat) <= 90
          );
        if (coordinates.length < 2) return [];
        const features: RouteFeature[] = [
          {
            type: 'Feature',
            properties: { type: activity.type },
            geometry: { type: 'LineString', coordinates },
          },
        ];
        routeCache.set(activity, features);
        return features;
      } catch {
        return [];
      }
    });
  }, [activities, selectedActivity, displayActivity]);

  const routeBounds = useMemo(() => {
    const bounds = new LngLatBounds();
    for (const route of routes) {
      for (const coord of route.geometry.coordinates)
        bounds.extend(coord as [number, number]);
    }
    return bounds;
  }, [routes]);

  const fitRoutes = useCallback(() => {
    const map = mapRef.current;
    if (!map || routeBounds.isEmpty()) return;
    map.fitBounds(routeBounds, {
      padding: { top: 35, bottom: 35, left: 35, right: 65 },
      maxZoom: selectedActivity ? 16 : 13,
      duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 0
        : 500,
    });
  }, [routeBounds, selectedActivity]);

  const drawRoutes = useCallback(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    const data = { type: 'FeatureCollection' as const, features: routes };
    const lineColor: Parameters<MapLibreMap['setPaintProperty']>[2] = [
      'match',
      ['get', 'type'],
      'Run',
      dark === false ? '#2f6f8f' : '#f97316',
      'Ride',
      dark === false ? '#467ea2' : '#3b82f6',
      'Walk',
      dark === false ? '#4d8a6d' : '#22c55e',
      'Workout',
      dark === false ? '#64748b' : '#4dd2ff',
      dark === false ? '#64748b' : '#4dd2ff',
    ];
    const source = map.getSource('routes') as GeoJSONSource | undefined;
    if (source) source.setData(data);
    else {
      map.addSource('routes', { type: 'geojson', data });
      map.addLayer({
        id: 'routes',
        type: 'line',
        source: 'routes',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': lineColor },
      });
    }
    map.setPaintProperty('routes', 'line-color', lineColor);
    map.setPaintProperty('routes', 'line-width', selectedActivity ? 3.5 : 2);
    map.setPaintProperty(
      'routes',
      'line-opacity',
      selectedActivity ? 1 : dark === false ? 0.85 : 0.7
    );
    if (fittedRef.current !== routes) {
      fittedRef.current = routes;
      fitRoutes();
    }
  }, [routes, selectedActivity, fitRoutes, dark]);

  useEffect(() => {
    if (!containerRef.current || !panelRef.current) return;
    const map = new MapLibreMap({
      container: containerRef.current,
      style: { version: 8, sources: {}, layers: [] },
      center: [121.4, 31.2],
      zoom: 10,
      ...cameraRef.current,
      transformRequest: mapboxTransformRequest,
      locale: zh
        ? {
            'Map.Title': '跑步路线地图',
            'NavigationControl.ZoomIn': '放大',
            'NavigationControl.ZoomOut': '缩小',
            'NavigationControl.ResetBearing': '恢复朝北',
            'FullscreenControl.Enter': '全屏查看',
            'FullscreenControl.Exit': '退出全屏',
            'AttributionControl.ToggleAttribution': '地图来源',
          }
        : {},
    });
    mapRef.current = map;
    map.addControl(new NavigationControl(), 'top-right');
    map.addControl(
      new FullscreenControl({ container: panelRef.current }),
      'top-right'
    );
    map.addControl(
      new ScaleControl({ unit: 'metric', maxWidth: 90 }),
      'bottom-left'
    );
    const observer = new ResizeObserver(() => map.resize());
    observer.observe(containerRef.current);
    return () => {
      cameraRef.current = {
        center: map.getCenter(),
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      };
      observer.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, [zh]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    let styleFailed = false;
    let timer = 0;
    const isNonFatalError = (event: MapEventType['error']) => {
      const message = String(event.error?.message ?? '');
      // CARTO references Montserrat italic fontstacks that return 404; missing glyphs,
      // sprite decode races, and individual tile errors don't break the basemap itself.
      return (
        Boolean(
          (event as MapEventType['error'] & { sourceId?: string }).sourceId
        ) || /fonts\/|glyph|Could not load image|sprite|iconset/i.test(message)
      );
    };
    const onError = (event: MapEventType['error']) => {
      const code = (event.error as Error & { status?: number }).status;
      if (provider === 'mapbox' && (code === 401 || code === 403)) {
        setProvider('carto');
        return;
      }
      if (!isNonFatalError(event) && !map.isStyleLoaded()) {
        styleFailed = true;
        setStatus('error');
      }
    };
    const onStyleLoad = () => {
      window.clearTimeout(timer);
      if (!styleFailed) setStatus('ready');
    };
    const onIdle = () => {
      if (!styleFailed) setStatus('ready');
    };
    const onLoading = () => {
      styleFailed = false;
      setStatus('loading');
    };
    map.on('error', onError);
    map.on('idle', onIdle);
    map.on('style.load', onStyleLoad);
    map.on('styledataloading', onLoading);
    styleReadyRef.current = false;
    map.setStyle(style, {
      diff: false,
      localIdeographFontFamily: 'sans-serif',
      ...(provider === 'mapbox'
        ? { transformStyle: rewriteMapboxStyleSources }
        : {}),
    });
    timer = window.setTimeout(() => {
      if (!map.isStyleLoaded()) {
        styleFailed = true;
        setStatus('error');
      }
    }, 15000);
    return () => {
      window.clearTimeout(timer);
      map.off('error', onError);
      map.off('idle', onIdle);
      map.off('style.load', onStyleLoad);
      map.off('styledataloading', onLoading);
    };
  }, [style, provider, retry, zh]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const onStyleLoad = () => {
      styleReadyRef.current = true;
      drawRoutes();
    };
    map.on('style.load', onStyleLoad);
    drawRoutes();
    return () => {
      map.off('style.load', onStyleLoad);
    };
  }, [drawRoutes, style, retry, zh]);

  useEffect(() => {
    let wasFullscreen = document.fullscreenElement === panelRef.current;
    let frame = 0;
    const onFullscreen = () => {
      const isFullscreen = document.fullscreenElement === panelRef.current;
      if (isFullscreen || wasFullscreen) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          mapRef.current?.resize();
          fitRoutes();
        });
      }
      wasFullscreen = isFullscreen;
    };
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('fullscreenchange', onFullscreen);
    };
  }, [fitRoutes]);

  return (
    <section
      ref={panelRef}
      className="route-map"
      aria-label={zh ? '路线地图' : 'Route map'}
    >
      <div className="route-map-header">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">
            {zh ? '路线地图' : 'Route map'}
          </h2>
          <p
            className="truncate text-xs text-[var(--color-muted)]"
            title={selectedActivity?.name}
          >
            {selectedActivity
              ? `${selectedActivity.name} · ${(selectedActivity.distance / 1000).toFixed(1)} km`
              : `${routes.length.toLocaleString()} ${zh ? '条轨迹' : 'routes'}`}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          {selectedActivity && onClearSelection && (
            <button
              type="button"
              className="route-map-action"
              onClick={onClearSelection}
            >
              {zh ? '返回总览' : 'Overview'}
            </button>
          )}
          <button
            type="button"
            className="route-map-action"
            disabled={!routes.length}
            onClick={fitRoutes}
            aria-label={zh ? '定位轨迹' : 'Fit routes'}
            title={zh ? '将所有当前轨迹完整放入视野' : 'Fit all current routes'}
          >
            {zh ? '定位轨迹' : 'Fit routes'}
          </button>
        </div>
      </div>
      {fallbackActivity && (
        <p
          role="status"
          className="px-4 pb-2 text-xs text-[var(--color-muted)]"
        >
          {zh
            ? `此活动没有可用的 GPS 轨迹，现显示之前最近一次有轨迹的活动：${fallbackActivity.name}（${fallbackActivity.start_date_local}）。`
            : `This activity has no usable GPS route. Showing the most recent earlier mapped activity: ${fallbackActivity.name} (${fallbackActivity.start_date_local}).`}
        </p>
      )}
      <div className="route-map-body">
        <div ref={containerRef} className="h-full w-full" />
        {!routes.length && (
          <div className="route-map-empty" role="status">
            {zh
              ? selectedActivity
                ? '这次活动没有 GPS 轨迹'
                : '当前筛选没有 GPS 轨迹'
              : 'No GPS route available'}
          </div>
        )}
      </div>
      <div className="route-map-footer">
        <span role="status" aria-live="polite">
          {status === 'error'
            ? zh
              ? '底图加载失败，请重试'
              : 'Basemap failed to load'
            : status === 'loading'
              ? zh
                ? '正在加载地图…'
                : 'Loading map…'
              : provider === 'carto'
                ? zh
                  ? '备用底图 · CARTO'
                  : 'Alternative basemap · CARTO'
                : zh
                  ? '底图 · Mapbox'
                  : 'Basemap · Mapbox'}
        </span>
        {(status === 'error' || (provider === 'carto' && !!MAPBOX_TOKEN)) && (
          <button
            type="button"
            className="route-map-action"
            onClick={() => {
              setStatus('loading');
              setProvider(MAPBOX_TOKEN ? 'mapbox' : 'carto');
              setRetry((value) => value + 1);
            }}
          >
            {provider === 'carto' && MAPBOX_TOKEN
              ? zh
                ? '重试 Mapbox'
                : 'Retry Mapbox'
              : zh
                ? '重试'
                : 'Retry'}
          </button>
        )}
      </div>
    </section>
  );
}
