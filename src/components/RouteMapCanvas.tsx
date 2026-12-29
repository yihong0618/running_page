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
import type { Activity } from '../types';
import { hasRoute, routeForActivity } from '../core/routeFallback';
import {
  decodePolylineOverview,
  decodePolylineWithBBox,
} from '../core/polyline';
import { useActivityPolylines } from '../hooks/useActivities';
import { RouteLoadError } from './RouteLoadError';
import { useLocale } from '../hooks/useLocale';
import { fallbackBrandMapStyle, useBrandMapStyle } from '../core/mapStyle';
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
  geometry: { type: 'LineString'; coordinates: [number, number][] };
};

interface CachedFeatureEntry {
  feature: RouteFeature;
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
}

const fullFeatureCache = new WeakMap<Activity, CachedFeatureEntry | null>();
const overviewFeatureCache = new WeakMap<Activity, CachedFeatureEntry | null>();

function getRouteEntry(
  activity: Activity,
  overview: boolean
): CachedFeatureEntry | null {
  if (!activity.summary_polyline) return null;
  const cache = overview ? overviewFeatureCache : fullFeatureCache;
  const cached = cache.get(activity);
  if (cached !== undefined) return cached;

  const decoded = overview
    ? decodePolylineOverview(activity.summary_polyline)
    : decodePolylineWithBBox(activity.summary_polyline);
  if (!decoded) {
    cache.set(activity, null);
    return null;
  }

  const entry: CachedFeatureEntry = {
    feature: {
      type: 'Feature',
      properties: { type: activity.type },
      geometry: { type: 'LineString', coordinates: decoded.coords },
    },
    minLng: decoded.minLng,
    minLat: decoded.minLat,
    maxLng: decoded.maxLng,
    maxLat: decoded.maxLat,
  };
  cache.set(activity, entry);
  return entry;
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
  const { ready: polylinesReady, error: routeError } = useActivityPolylines();
  const panelRef = useRef<HTMLElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const styleReadyRef = useRef(false);
  const cameraRef = useRef<CameraOptions | null>(null);
  const fittedRef = useRef<unknown>(null);
  const lastUploadedRoutesRef = useRef<unknown>(null);
  const [mapStatus, setMapStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading'
  );
  const {
    style: brandStyle,
    error: styleError,
    retry,
  } = useBrandMapStyle(dark !== false);
  const status = styleError ? 'error' : brandStyle ? mapStatus : 'loading';
  const style = useMemo(
    () =>
      (brandStyle ?? fallbackBrandMapStyle(dark !== false)) as Parameters<
        MapLibreMap['setStyle']
      >[0],
    [brandStyle, dark]
  );

  const displayActivity = useMemo(
    () =>
      selectedActivity && polylinesReady
        ? routeForActivity(selectedActivity, allActivities)
        : null,
    [selectedActivity, allActivities, polylinesReady]
  );
  const fallbackActivity =
    selectedActivity && polylinesReady && !hasRoute(selectedActivity)
      ? displayActivity
      : null;

  // Build GeoJSON features + fast O(routes) bounds from pre-cached 4-number bboxes
  const { routes, routeBounds } = useMemo(() => {
    if (!polylinesReady) {
      return { routes: [] as RouteFeature[], routeBounds: new LngLatBounds() };
    }
    const isSingle = Boolean(selectedActivity);
    const items = isSingle
      ? displayActivity
        ? [displayActivity]
        : []
      : activities;
    const useOverview = !isSingle && items.length > 20;

    const features: RouteFeature[] = [];
    let minLng = Infinity;
    let minLat = Infinity;
    let maxLng = -Infinity;
    let maxLat = -Infinity;

    for (let i = 0; i < items.length; i++) {
      const entry = getRouteEntry(items[i], useOverview);
      if (!entry) continue;
      features.push(entry.feature);
      if (entry.minLng < minLng) minLng = entry.minLng;
      if (entry.minLat < minLat) minLat = entry.minLat;
      if (entry.maxLng > maxLng) maxLng = entry.maxLng;
      if (entry.maxLat > maxLat) maxLat = entry.maxLat;
    }

    const bounds =
      features.length > 0 && Number.isFinite(minLng)
        ? new LngLatBounds([minLng, minLat], [maxLng, maxLat])
        : new LngLatBounds();

    return { routes: features, routeBounds: bounds };
  }, [activities, selectedActivity, displayActivity, polylinesReady]);

  const fitRoutes = useCallback(() => {
    const map = mapRef.current;
    if (!map || routeBounds.isEmpty()) return;
    map.fitBounds(routeBounds, {
      padding: { top: 35, bottom: 35, left: 35, right: 65 },
      maxZoom: selectedActivity ? 17 : 13,
      duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 0
        : 500,
    });
  }, [routeBounds, selectedActivity]);

  const drawRoutes = useCallback(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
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
    if (source) {
      if (lastUploadedRoutesRef.current !== routes) {
        source.setData({
          type: 'FeatureCollection' as const,
          features: routes,
        });
        lastUploadedRoutesRef.current = routes;
      }
    } else {
      map.addSource('routes', {
        type: 'geojson',
        data: { type: 'FeatureCollection' as const, features: routes },
      });
      lastUploadedRoutesRef.current = routes;
      map.addLayer({
        id: 'routes',
        type: 'line',
        source: 'routes',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': lineColor },
      });
    }
    map.setPaintProperty('routes', 'line-color', lineColor);
    map.setPaintProperty('routes', 'line-width', selectedActivity ? 4 : 2);
    map.setPaintProperty(
      'routes',
      'line-opacity',
      selectedActivity ? 1 : dark === false ? 0.85 : 0.7
    );
    if (fittedRef.current !== routes && routes.length > 0) {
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
      lastUploadedRoutesRef.current = null;
    };
  }, [zh]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    let styleFailed = false;
    let timer = 0;
    const isNonFatalError = (event: MapEventType['error']) => {
      const message = String(event.error?.message ?? '');
      return (
        Boolean(
          (event as MapEventType['error'] & { sourceId?: string }).sourceId
        ) || /fonts\/|glyph|Could not load image|sprite|iconset/i.test(message)
      );
    };
    const onError = (event: MapEventType['error']) => {
      if (!isNonFatalError(event) && !map.isStyleLoaded()) {
        styleFailed = true;
        setMapStatus('error');
      }
    };
    const onStyleLoad = () => {
      window.clearTimeout(timer);
      if (!styleFailed) setMapStatus('ready');
    };
    const onIdle = () => {
      if (!styleFailed) setMapStatus('ready');
    };
    const onLoading = () => {
      styleFailed = false;
      setMapStatus('loading');
    };
    map.on('error', onError);
    map.on('idle', onIdle);
    map.on('style.load', onStyleLoad);
    map.on('styledataloading', onLoading);
    styleReadyRef.current = false;
    lastUploadedRoutesRef.current = null;
    map.setStyle(style, {
      diff: false,
      localIdeographFontFamily: 'sans-serif',
    });
    timer = window.setTimeout(() => {
      if (!map.isStyleLoaded()) {
        styleFailed = true;
        setMapStatus('error');
      }
    }, 15000);
    return () => {
      window.clearTimeout(timer);
      map.off('error', onError);
      map.off('idle', onIdle);
      map.off('style.load', onStyleLoad);
      map.off('styledataloading', onLoading);
    };
  }, [style, zh]);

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
  }, [drawRoutes, style, zh]);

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
          {routeError ? (
            <RouteLoadError />
          ) : (
            <p
              className="truncate text-xs text-[var(--color-muted)]"
              title={selectedActivity?.name}
            >
              {selectedActivity
                ? `${selectedActivity.name} · ${(selectedActivity.distance / 1000).toFixed(1)} km`
                : polylinesReady
                  ? `${routes.length.toLocaleString()} ${zh ? '条轨迹' : 'routes'}`
                  : zh
                    ? '正在加载轨迹…'
                    : 'Loading routes…'}
            </p>
          )}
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
        {polylinesReady && !routes.length && (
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
              : zh
                ? '底图 · CARTO'
                : 'Basemap · CARTO'}
        </span>
        {status === 'error' && (
          <button
            type="button"
            className="route-map-action"
            onClick={() => {
              setMapStatus('loading');
              retry();
            }}
          >
            {zh ? '重试' : 'Retry'}
          </button>
        )}
      </div>
    </section>
  );
}
