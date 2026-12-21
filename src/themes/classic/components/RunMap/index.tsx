import React, {
  useRef,
  useCallback,
  useState,
  useEffect,
  useMemo,
} from 'react';
import { setWorkerUrl } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import MapGL, {
  Layer,
  Source,
  FullscreenControl,
  NavigationControl,
  type MapRef,
  type MapInstance,
} from 'react-map-gl/maplibre';
import useActivities from '../../hooks/useActivities';
import {
  IS_CHINESE,
  MAP_TILE_VENDOR,
  MAP_TILE_ACCESS_TOKEN,
  ROAD_LABEL_DISPLAY,
  PROVINCE_FILL_COLOR,
  COUNTRY_FILL_COLOR,
  MAP_HEIGHT,
  PRIVACY_MODE,
  LIGHTS_ON,
  SINGLE_RUN_COLOR_DARK,
  SINGLE_RUN_COLOR_LIGHT,
} from '../../utils/const';
import {
  Coordinate,
  IViewState,
  geoJsonForMap,
  getMapStyle,
  isTouchDevice,
} from '../../utils/geoUtils';
import {
  fallbackBrandMapStyle,
  useBrandMapStyle,
} from '../../../../core/mapStyle';
import { RouteAnimator } from '../../utils/routeAnimation';
import RunMarker from './RunMarker';
import RunMapButtons from './RunMapButtons';
import styles from './style.module.css';
import type { FeatureCollection } from 'geojson';
import { WebMercatorViewport } from '@math.gl/web-mercator';
import type { RPGeometry } from '../../static/run_countries';
import LightsControl from './LightsControl';
import { getMapThemeFromCurrentTheme, useTheme } from '../../hooks/useTheme';

setWorkerUrl(maplibreWorkerUrl);

const KEEP_WHEN_LIGHTS_OFF = [
  'background',
  'runs2',
  'animated-run',
  'province',
  'countries',
  'overview-clusters-halo',
  'overview-clusters-dot',
  'tour-connections-glow',
  'tour-connections',
];

const CLUSTER_LAYER_IDS = ['overview-clusters-dot', 'overview-clusters-halo'];

export interface TourStopSummary {
  stopIndex: number;
  city: string;
  km: number;
  runCount: number;
}

interface TourLabelPoint {
  x: number;
  y: number;
  order: number;
  stopIndex: number;
  city: string;
  km: number;
  kmLabel: string | null;
  runCount: number;
  dotRadius: number;
}

const formatKmCompact = (km: number): string =>
  km >= 100
    ? `${Math.round(km).toLocaleString('en-US')} km`
    : `${km.toFixed(1)} km`;

const overlapArea = (
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  bx1: number,
  by1: number,
  bx2: number,
  by2: number
) =>
  Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1)) *
  Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));

const estimateTextWidth = (text: string, charPx: number) => {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    w += text.charCodeAt(i) > 127 ? charPx * 1.15 : charPx * 0.62;
  }
  return w;
};

interface PlacedCompactLabel {
  pt: TourLabelPoint;
  showLabel: boolean;
  lx: number;
  ly: number;
  labelW: number;
  labelH: number;
}

/**
 * Places tight, zero-leader-line cartographic labels directly beside dots.
 * Prioritizes major cities by distance; crowded neighbors omit static text
 * (remaining clean glowing beacons with full hover popover + bottom dock).
 */
const layoutCompactMapLabels = (
  points: TourLabelPoint[],
  width: number,
  height: number,
  sparseMode: boolean
): PlacedCompactLabel[] => {
  const placedRects: [number, number, number, number][] = [];
  const resultMap = new Map<number, PlacedCompactLabel>();

  // Prioritize larger-distance cities first so key hubs always get crisp labels
  const byPriority = [...points].sort((a, b) => b.km - a.km);

  for (const pt of byPriority) {
    const text =
      sparseMode && pt.kmLabel ? `${pt.city} · ${pt.kmLabel}` : pt.city;
    const labelW = Math.ceil(
      estimateTextWidth(text, sparseMode ? 11 : 11) + (sparseMode ? 18 : 8)
    );
    const labelH = sparseMode ? 24 : 18;
    const gap = pt.dotRadius + (sparseMode ? 8 : 6);

    // Tight 8-direction compass candidates directly adjacent to the dot
    const candidates: [number, number][] = [
      [pt.x + gap + labelW / 2, pt.y], // E
      [pt.x - gap - labelW / 2, pt.y], // W
      [pt.x, pt.y - gap - labelH / 2], // N
      [pt.x, pt.y + gap + labelH / 2], // S
      [pt.x + gap + labelW * 0.42, pt.y - gap - labelH * 0.35], // NE
      [pt.x - gap - labelW * 0.42, pt.y - gap - labelH * 0.35], // NW
      [pt.x + gap + labelW * 0.42, pt.y + gap + labelH * 0.35], // SE
      [pt.x - gap - labelW * 0.42, pt.y + gap + labelH * 0.35], // SW
    ];

    let chosen: { lx: number; ly: number } | null = null;
    for (const [lx, ly] of candidates) {
      const x1 = lx - labelW / 2;
      const y1 = ly - labelH / 2;
      const x2 = lx + labelW / 2;
      const y2 = ly + labelH / 2;

      // Stay well clear of top year bar (48px) and bottom city dock (58px)
      if (x1 < 10 || x2 > width - 44 || y1 < 48 || y2 > height - 60) continue;

      let collides = false;
      for (const r of placedRects) {
        if (overlapArea(x1 - 5, y1 - 4, x2 + 5, y2 + 4, ...r) > 0) {
          collides = true;
          break;
        }
      }
      if (collides) continue;

      for (const other of points) {
        const pad = other.dotRadius + 5;
        if (
          overlapArea(
            x1 - 2,
            y1 - 2,
            x2 + 2,
            y2 + 2,
            other.x - pad,
            other.y - pad,
            other.x + pad,
            other.y + pad
          ) > 0
        ) {
          collides = true;
          break;
        }
      }
      if (!collides) {
        chosen = { lx, ly };
        break;
      }
    }

    if (chosen) {
      placedRects.push([
        chosen.lx - labelW / 2,
        chosen.ly - labelH / 2,
        chosen.lx + labelW / 2,
        chosen.ly + labelH / 2,
      ]);
      resultMap.set(pt.stopIndex, {
        pt,
        showLabel: true,
        lx: chosen.lx,
        ly: chosen.ly,
        labelW,
        labelH,
      });
    } else {
      resultMap.set(pt.stopIndex, {
        pt,
        showLabel: false,
        lx: pt.x,
        ly: pt.y,
        labelW,
        labelH,
      });
    }
  }

  return points.map(
    (pt) =>
      resultMap.get(pt.stopIndex) ?? {
        pt,
        showLabel: false,
        lx: pt.x,
        ly: pt.y,
        labelW: 0,
        labelH: 0,
      }
  );
};

const CUSTOM_LAYER_IDS = new Set(KEEP_WHEN_LIGHTS_OFF);

interface IRunMapProps {
  title: string;
  viewState: IViewState;
  setViewState: (_viewState: IViewState) => void;
  changeYear: (_year: string) => void;
  geoData: FeatureCollection<RPGeometry>;
  overviewClusters?: FeatureCollection;
  tourConnections?: FeatureCollection;
  tourBeacons?: FeatureCollection;
  tourStops?: TourStopSummary[];
  activeTourCity?: string | null;
  onSelectTourStop?: (_stopIndex: number) => void;
  onBackToTourOverview?: () => void;
  disableSingleRunAnimation?: boolean;
  onUserInteract?: () => void;
  thisYear: string;
  animationTrigger?: number; // Optional trigger to force animation replay
}

type MapStyleLayer = {
  id: string;
  type?: string;
  layout?: Record<string, unknown>;
};

const RunMap = ({
  title,
  viewState,
  setViewState,
  changeYear,
  geoData,
  overviewClusters,
  tourConnections,
  tourBeacons,
  tourStops = [],
  activeTourCity,
  onSelectTourStop,
  onBackToTourOverview,
  disableSingleRunAnimation = false,
  onUserInteract,
  thisYear,
  animationTrigger,
}: IRunMapProps) => {
  const { countries, provinces } = useActivities();
  const mapRef = useRef<MapRef>(null);
  const [lights, setLights] = useState(PRIVACY_MODE ? false : LIGHTS_ON);
  const [mapGeoData, setMapGeoData] =
    useState<FeatureCollection<RPGeometry> | null>(null);
  const isLoadingMapDataRef = useRef(false);
  const [mapError, setMapError] = useState(false);
  const [hoveredStopIndex, setHoveredStopIndex] = useState<number | null>(null);

  const { theme } = useTheme();
  const styleUrl = getMapStyle(
    MAP_TILE_VENDOR,
    getMapThemeFromCurrentTheme(theme),
    MAP_TILE_ACCESS_TOKEN
  );
  const {
    style: brandMapStyle,
    error: styleError,
    retry,
  } = useBrandMapStyle(theme === 'dark', styleUrl);
  const fallbackMapStyle = useMemo(
    () => fallbackBrandMapStyle(theme === 'dark'),
    [theme]
  );
  const mapStyle = (brandMapStyle ?? fallbackMapStyle) as React.ComponentProps<
    typeof MapGL
  >['mapStyle'];
  const singleRunColor =
    theme === 'dark' ? SINGLE_RUN_COLOR_DARK : SINGLE_RUN_COLOR_LIGHT;

  /**
   * Toggle visibility of map layers based on lights setting
   * @param map - The MapLibre map instance
   * @param nextLights - Whether lights are on or off
   */
  const switchLayerVisibility = useCallback(
    (map: MapInstance, nextLights: boolean) => {
      if (!map || !map.isStyleLoaded()) return;
      try {
        const styleJson = map.getStyle();
        if (!styleJson?.layers) return;
        styleJson.layers.forEach((it: { id: string }) => {
          if (!CUSTOM_LAYER_IDS.has(it.id)) {
            map.setLayoutProperty(
              it.id,
              'visibility',
              nextLights ? 'visible' : 'none'
            );
          }
        });
      } catch (error) {
        console.warn('Error switching layer visibility:', error);
      }
    },
    []
  );

  const lightsRef = useRef(lights);
  useEffect(() => {
    lightsRef.current = lights;
  }, [lights]);

  // React-map-gl owns mapStyle and sources; re-apply visibility after each style load.
  useEffect(() => {
    const map = mapRef.current?.getMap();
    if (!map) return;

    const handleStyleLoad = () => {
      switchLayerVisibility(map, lightsRef.current);
      if (!ROAD_LABEL_DISPLAY) {
        const layers = (map.getStyle()?.layers ?? []) as MapStyleLayer[];
        layers
          .filter(
            (layer) =>
              (layer.type === 'symbol' || layer.type === 'composite') &&
              (layer.layout?.['text-field'] !== undefined ||
                layer.layout?.text_field !== undefined)
          )
          .forEach((layer) => {
            if (map.getLayer(layer.id)) map.removeLayer(layer.id);
          });
      }
    };

    map.on('style.load', handleStyleLoad);
    handleStyleLoad();
    return () => {
      map.off('style.load', handleStyleLoad);
    };
  }, [switchLayerVisibility]);

  useEffect(() => {
    if (mapRef.current) {
      const map = mapRef.current.getMap();

      // Track tile loading errors
      let tileErrorCount = 0;
      const MAX_TILE_ERRORS = 10;

      const handleStyleError = (e: {
        error?: { message?: string };
        sourceId?: string;
      }) => {
        const message = String(e.error?.message ?? '');
        if (e.sourceId) {
          tileErrorCount++;
          if (tileErrorCount === MAX_TILE_ERRORS) {
            console.error(
              `❌ ${MAX_TILE_ERRORS}+ tile loading errors detected`
            );
            console.warn('⚠️ Map tiles are not loading properly.');
            console.info(
              '💡 Try switching to a different provider in src/utils/const.ts'
            );
          }
          return;
        }
        if (
          /fonts\/|glyph|Could not load image|sprite|iconset/i.test(message)
        ) {
          return;
        }
        console.error('Map style error:', e);
        setMapError(true);
      };

      map.on('error', handleStyleError);

      // Cleanup
      return () => {
        map.off('error', handleStyleError);
      };
    }
  }, [mapRef]);

  // animation state (single run only)
  const [animatedPoints, setAnimatedPoints] = useState<Coordinate[]>([]);
  const routeAnimatorRef = useRef<RouteAnimator | null>(null);
  const lastRouteKeyRef = useRef<string | null>(null);

  // Memoize filter arrays to prevent recreating them on every render
  const filterProvinces = useMemo<['in', 'name', ...string[]]>(
    () => ['in', 'name', ...provinces],
    [provinces]
  );
  const filterCountries = useMemo<['in', 'name', ...string[]]>(
    () => ['in', 'name', ...countries],
    [countries]
  );

  // Apply layer visibility when lights setting changes
  useEffect(() => {
    const map = mapRef.current?.getMap();
    if (map) switchLayerVisibility(map, lights);
  }, [lights, switchLayerVisibility]);

  const mapWrapperRef = useRef<HTMLDivElement | null>(null);
  const [mapSize, setMapSize] = useState<{ width: number; height: number }>({
    width: 900,
    height: 520,
  });
  useEffect(() => {
    const updateSize = () => {
      const el = mapWrapperRef.current;
      if (!el) return;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) {
        setMapSize((prev) =>
          prev.width === w && prev.height === h ? prev : { width: w, height: h }
        );
      }
    };
    updateSize();
    window.addEventListener('resize', updateSize);
    const el = mapWrapperRef.current;
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateSize);
      observer.observe(el);
    }
    return () => {
      window.removeEventListener('resize', updateSize);
      observer?.disconnect();
    };
  }, []);

  const tourLabelLayout = useMemo(() => {
    if (!tourBeacons || tourBeacons.features.length === 0) return [];
    const { width, height } = mapSize;
    const viewport = new WebMercatorViewport({
      width,
      height,
      longitude: viewState.longitude ?? 121.5,
      latitude: viewState.latitude ?? 38.86,
      zoom: viewState.zoom ?? 10,
    });
    const pts: TourLabelPoint[] = [];
    for (const [i, f] of tourBeacons.features.entries()) {
      if (f.geometry.type !== 'Point') continue;
      const [lng, lat] = f.geometry.coordinates as number[];
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
      const [x, y] = viewport.project([lng, lat]);
      const km = typeof f.properties?.km === 'number' ? f.properties.km : 0;
      const runCount =
        typeof f.properties?.runCount === 'number' ? f.properties.runCount : 0;
      const dotRadius = Math.max(
        4.5,
        Math.min(7.5, 4 + Math.log10(Math.max(1, km)) * 0.85)
      );
      pts.push({
        x,
        y,
        order: Number(f.properties?.order ?? i + 1),
        stopIndex: Number(f.properties?.stopIndex ?? i),
        city: String(f.properties?.city ?? ''),
        km,
        kmLabel: km > 0 ? formatKmCompact(km) : null,
        runCount,
        dotRadius,
      });
    }
    pts.sort((a, b) => a.order - b.order);
    const sparseMode = pts.length <= 4;
    return layoutCompactMapLabels(pts, width, height, sparseMode);
  }, [tourBeacons, viewState, mapSize]);

  const sortedTourStops = useMemo(
    () => [...tourStops].sort((a, b) => b.km - a.km),
    [tourStops]
  );

  const hoveredBeacon = useMemo(
    () =>
      hoveredStopIndex === null
        ? null
        : (tourLabelLayout.find((l) => l.pt.stopIndex === hoveredStopIndex) ??
          null),
    [tourLabelLayout, hoveredStopIndex]
  );

  const isBigMap = (viewState.zoom ?? 0) <= 3;

  useEffect(() => {
    if (isBigMap && IS_CHINESE && !mapGeoData && !isLoadingMapDataRef.current) {
      isLoadingMapDataRef.current = true;
      geoJsonForMap()
        .then((data) => {
          setMapGeoData(data);
        })
        .catch(() => {
          // Keep map behavior unchanged; tile errors are reported separately.
        })
        .finally(() => {
          isLoadingMapDataRef.current = false;
        });
    }
  }, [isBigMap, mapGeoData]);

  const combinedGeoData = useMemo<FeatureCollection>(() => {
    if (isBigMap && IS_CHINESE && mapGeoData) {
      return {
        type: 'FeatureCollection',
        features: [...geoData.features, ...mapGeoData.features],
      } as FeatureCollection;
    }
    return geoData as FeatureCollection;
  }, [geoData, mapGeoData, isBigMap]);

  // Memoize expensive calculations
  const { isSingleRun, startLon, startLat, endLon, endLat, isIndoorRun } =
    useMemo(() => {
      const isSingle =
        !disableSingleRunAnimation &&
        geoData.features.length === 1 &&
        geoData.features[0].geometry.coordinates.length;

      let startLon = 0;
      let startLat = 0;
      let endLon = 0;
      let endLat = 0;
      let isIndoor = false;

      if (isSingle) {
        const points = geoData.features[0].geometry.coordinates as Coordinate[];
        [startLon, startLat] = points[0];
        [endLon, endLat] = points[points.length - 1];
        isIndoor = geoData.features[0].properties?.indoor === true;
      }

      return {
        isSingleRun: isSingle,
        startLon,
        startLat,
        endLon,
        endLat,
        isIndoorRun: isIndoor,
      };
    }, [geoData, disableSingleRunAnimation]);

  const showTourDock =
    sortedTourStops.length >= 2 && (!isSingleRun || activeTourCity != null);

  const onMove = useCallback(
    ({ viewState }: { viewState: IViewState }) => {
      setViewState(viewState);
    },
    [setViewState]
  );

  const wrapperStyle: React.CSSProperties = useMemo(
    () => ({
      position: 'relative',
      width: '100%',
      height: MAP_HEIGHT,
      maxWidth: '100%', // Prevent overflow on mobile
    }),
    []
  );

  const style: React.CSSProperties = useMemo(
    () => ({
      width: '100%',
      height: '100%',
    }),
    []
  );

  const fullscreenButton: React.CSSProperties = useMemo(
    () => ({
      position: 'absolute',
      marginTop: '29.2px',
      right: '0px',
      opacity: 0.3,
    }),
    []
  );

  useEffect(() => {
    const handleFullscreenChange = () => {
      if (mapRef.current) {
        mapRef.current.getMap().resize();
      }
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, []);

  // start route animation using RouteAnimator
  const startRouteAnimation = useCallback(() => {
    if (!isSingleRun) return;
    const points = geoData.features[0].geometry.coordinates as Coordinate[];
    if (!points || points.length < 2) return;

    // Stop any existing animation
    if (routeAnimatorRef.current) {
      routeAnimatorRef.current.stop();
    }

    // Create new animator
    routeAnimatorRef.current = new RouteAnimator(
      points,
      setAnimatedPoints,
      () => {
        routeAnimatorRef.current = null;
      }
    );

    // Start animation
    routeAnimatorRef.current.start();
  }, [geoData, isSingleRun]);

  // autoplay once when single run changes
  useEffect(() => {
    if (!isSingleRun) return;
    const pts = geoData.features[0].geometry.coordinates as Coordinate[];
    const key = `${pts.length}-${pts[0]?.join(',')}-${pts[pts.length - 1]?.join(',')}`;
    if (key && key !== lastRouteKeyRef.current) {
      lastRouteKeyRef.current = key;
      startRouteAnimation();
    }
    // cleanup on unmount
    return () => {
      if (routeAnimatorRef.current) {
        routeAnimatorRef.current.stop();
      }
    };
  }, [geoData, isSingleRun, startRouteAnimation]);

  // Force animation when animationTrigger changes (for table clicks)
  useEffect(() => {
    if (animationTrigger && animationTrigger > 0 && isSingleRun) {
      startRouteAnimation();
    }
  }, [animationTrigger, isSingleRun, startRouteAnimation]);

  const handleMapClick = useCallback(
    (event: {
      point?: { x: number; y: number };
      features?: { geometry?: { type?: string; coordinates?: unknown } }[];
    }) => {
      if (!isSingleRun) {
        if (onSelectTourStop && tourLabelLayout.length > 0 && event.point) {
          let bestStopIndex: number | null = null;
          let bestDist = 32;
          for (const { pt } of tourLabelLayout) {
            const d = Math.hypot(event.point.x - pt.x, event.point.y - pt.y);
            if (d <= bestDist) {
              bestDist = d;
              bestStopIndex = pt.stopIndex;
            }
          }
          if (bestStopIndex !== null) {
            onSelectTourStop(bestStopIndex);
            return;
          }
        }
        const coords = event.features?.[0]?.geometry?.coordinates;
        if (
          Array.isArray(coords) &&
          typeof coords[0] === 'number' &&
          typeof coords[1] === 'number'
        ) {
          onUserInteract?.();
          mapRef.current?.getMap().easeTo({
            center: [coords[0], coords[1]],
            zoom: 11.5,
            duration: 600,
          });
        }
        return;
      }
      startRouteAnimation();
    },
    [
      isSingleRun,
      startRouteAnimation,
      onUserInteract,
      onSelectTourStop,
      tourLabelLayout,
    ]
  );

  return (
    <div ref={mapWrapperRef} style={wrapperStyle}>
      <MapGL
        {...viewState}
        onMove={onMove}
        onClick={handleMapClick}
        onDragStart={onUserInteract}
        onWheel={onUserInteract}
        interactiveLayerIds={isSingleRun ? [] : CLUSTER_LAYER_IDS}
        style={style}
        mapStyle={mapStyle}
        ref={mapRef}
        cooperativeGestures={isTouchDevice()}
        localIdeographFontFamily="sans-serif"
      >
        {(styleError || mapError) && (
          <div className={styles.mapErrorNotification} role="alert">
            <span>
              {IS_CHINESE ? '底图加载失败' : 'Basemap failed to load'}
            </span>
            <button
              type="button"
              onClick={() => {
                setMapError(false);
                retry();
              }}
            >
              {IS_CHINESE ? '重试' : 'Retry'}
            </button>
            <a
              href="https://github.com/yihong0618/running_page#map-tiles-customization"
              target="_blank"
              rel="noopener noreferrer"
            >
              {IS_CHINESE ? '排查指南' : 'Troubleshooting Guide'}
            </a>
          </div>
        )}
        <RunMapButtons changeYear={changeYear} thisYear={thisYear} />
        <Source id="data" type="geojson" data={combinedGeoData}>
          <Layer
            id="province"
            type="fill"
            paint={{
              'fill-color': PROVINCE_FILL_COLOR,
            }}
            filter={filterProvinces}
          />
          <Layer
            id="countries"
            type="fill"
            paint={{
              'fill-color': COUNTRY_FILL_COLOR,
              // in China, fill a bit lighter while already filled provinces
              'fill-opacity': [
                'case',
                ['==', ['get', 'name'], '中国'],
                0.1,
                0.5,
              ],
            }}
            filter={filterCountries}
          />
          <Layer
            id="runs2"
            type="line"
            paint={{
              'line-color': ['get', 'color'],
              'line-width': isSingleRun
                ? 4
                : [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    4,
                    2.2,
                    8,
                    2.6,
                    12,
                    3.2,
                  ],
              'line-opacity': isSingleRun ? 0.3 : 0.85,
              'line-blur': 0,
            }}
            layout={{
              'line-join': 'round',
              'line-cap': 'round',
            }}
          />
        </Source>
        {!isSingleRun &&
          tourConnections &&
          tourConnections.features.length > 0 && (
            <Source id="tour-connections" type="geojson" data={tourConnections}>
              <Layer
                id="tour-connections-glow"
                type="line"
                paint={{
                  'line-color': singleRunColor,
                  'line-width': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    3,
                    4.5,
                    8,
                    3.5,
                  ],
                  'line-opacity': 0.14,
                  'line-blur': 2.5,
                }}
                layout={{
                  'line-join': 'round',
                  'line-cap': 'round',
                }}
              />
              <Layer
                id="tour-connections"
                type="line"
                paint={{
                  'line-color': singleRunColor,
                  'line-width': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    3,
                    1.5,
                    8,
                    1.3,
                  ],
                  'line-opacity': 0.48,
                }}
                layout={{
                  'line-join': 'round',
                  'line-cap': 'round',
                }}
              />
            </Source>
          )}
        {!isSingleRun &&
          !activeTourCity &&
          tourLabelLayout.length === 0 &&
          overviewClusters &&
          overviewClusters.features.length > 0 && (
            <Source
              id="overview-clusters"
              type="geojson"
              data={overviewClusters}
            >
              <Layer
                id="overview-clusters-halo"
                type="circle"
                maxzoom={10}
                paint={{
                  'circle-color': singleRunColor,
                  'circle-radius': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    3,
                    24,
                    6,
                    18,
                    10,
                    4,
                  ],
                  'circle-opacity': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    4,
                    0.25,
                    8,
                    0.12,
                    10,
                    0,
                  ],
                  'circle-blur': 0.7,
                }}
              />
              <Layer
                id="overview-clusters-dot"
                type="circle"
                maxzoom={10}
                paint={{
                  'circle-color': singleRunColor,
                  'circle-radius': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    3,
                    7,
                    6,
                    6,
                    10,
                    2,
                  ],
                  'circle-opacity': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    4,
                    0.95,
                    8,
                    0.75,
                    10,
                    0,
                  ],
                  'circle-stroke-width': 1.5,
                  'circle-stroke-color':
                    theme === 'dark' ? '#171717' : '#ffffff',
                }}
              />
            </Source>
          )}
        {isSingleRun && animatedPoints.length > 0 && (
          <Source
            id="animated-run"
            type="geojson"
            data={{
              type: 'FeatureCollection',
              features: [
                {
                  type: 'Feature',
                  properties: { color: singleRunColor },
                  geometry: {
                    type: 'LineString',
                    coordinates: animatedPoints,
                  },
                },
              ],
            }}
          >
            <Layer
              id="animated-run"
              type="line"
              paint={{
                'line-color': ['get', 'color'],
                'line-width': isIndoorRun ? 3.5 : 4.5,
                'line-opacity': 1,
              }}
              layout={{
                'line-join': 'round',
                'line-cap': 'round',
              }}
            />
          </Source>
        )}
        {isSingleRun && (
          <RunMarker
            startLat={startLat}
            startLon={startLon}
            endLat={endLat}
            endLon={endLon}
          />
        )}
        <span
          className={styles.runTitle}
          style={
            showTourDock
              ? {
                  bottom: 52,
                  left: 14,
                  fontSize: 12,
                  opacity: 0.78,
                  textShadow:
                    theme === 'dark'
                      ? '0 1px 4px rgba(0,0,0,0.85)'
                      : '0 1px 3px rgba(255,255,255,0.9)',
                }
              : undefined
          }
        >
          {title}
        </span>
        <FullscreenControl style={fullscreenButton} />
        {!PRIVACY_MODE && (
          <LightsControl setLights={setLights} lights={lights} />
        )}
        <NavigationControl
          showCompass={false}
          position={'bottom-right'}
          style={{ opacity: 0.3 }}
        />
      </MapGL>
      {tourLabelLayout.length > 0 && !isSingleRun && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 15,
          }}
        >
          <svg
            width="100%"
            height="100%"
            style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
          >
            {tourLabelLayout.map(({ pt }) => {
              const isHovered = hoveredStopIndex === pt.stopIndex;
              const dimmed =
                hoveredStopIndex !== null && hoveredStopIndex !== pt.stopIndex;
              const r = isHovered ? pt.dotRadius + 2 : pt.dotRadius;
              return (
                <g
                  key={`beacon-${pt.stopIndex}`}
                  style={{
                    opacity: dimmed ? 0.42 : 1,
                    transition: 'opacity 160ms ease',
                  }}
                >
                  {isHovered && (
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={r * 3.1}
                      fill={singleRunColor}
                      opacity={0.18}
                    />
                  )}
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={r * 2.15}
                    fill={singleRunColor}
                    opacity={isHovered ? 0.3 : 0.2}
                  />
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={r}
                    fill={singleRunColor}
                    stroke={theme === 'dark' ? '#141517' : '#ffffff'}
                    strokeWidth={isHovered ? 2.2 : 1.75}
                  />
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={17}
                    fill="transparent"
                    style={{
                      pointerEvents: onSelectTourStop ? 'auto' : 'none',
                      cursor: onSelectTourStop ? 'pointer' : 'default',
                    }}
                    onMouseEnter={() => setHoveredStopIndex(pt.stopIndex)}
                    onMouseLeave={() =>
                      setHoveredStopIndex((cur) =>
                        cur === pt.stopIndex ? null : cur
                      )
                    }
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      setHoveredStopIndex(null);
                      onSelectTourStop?.(pt.stopIndex);
                    }}
                  />
                </g>
              );
            })}
          </svg>
          {tourLabelLayout.map(({ pt, showLabel, lx, ly, labelW, labelH }) => {
            if (!showLabel) return null;
            const sparseMode = tourLabelLayout.length <= 4;
            const dimmed =
              hoveredStopIndex !== null && hoveredStopIndex !== pt.stopIndex;
            return (
              <button
                type="button"
                key={`label-${pt.stopIndex}`}
                onMouseEnter={() => setHoveredStopIndex(pt.stopIndex)}
                onMouseLeave={() =>
                  setHoveredStopIndex((cur) =>
                    cur === pt.stopIndex ? null : cur
                  )
                }
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setHoveredStopIndex(null);
                  onSelectTourStop?.(pt.stopIndex);
                }}
                style={{
                  position: 'absolute',
                  left: lx - labelW / 2,
                  top: ly - labelH / 2,
                  height: labelH,
                  padding: sparseMode ? '0 9px' : '0 4px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  whiteSpace: 'nowrap',
                  pointerEvents: onSelectTourStop ? 'auto' : 'none',
                  cursor: onSelectTourStop ? 'pointer' : 'default',
                  borderRadius: sparseMode ? 999 : 4,
                  border: sparseMode
                    ? theme === 'dark'
                      ? '1px solid rgba(255,255,255,0.16)'
                      : '1px solid rgba(0,0,0,0.12)'
                    : 'none',
                  background: sparseMode
                    ? theme === 'dark'
                      ? 'rgba(18, 19, 22, 0.78)'
                      : 'rgba(255, 255, 255, 0.86)'
                    : 'transparent',
                  backdropFilter: sparseMode ? 'blur(8px)' : undefined,
                  color: theme === 'dark' ? '#f3f4f6' : '#18181b',
                  fontSize: sparseMode ? 11.5 : 11,
                  fontWeight: 600,
                  letterSpacing: '0.01em',
                  textShadow: sparseMode
                    ? undefined
                    : theme === 'dark'
                      ? '0 1px 4px rgba(0,0,0,0.95), 0 0 8px rgba(0,0,0,0.85)'
                      : '0 1px 3px rgba(255,255,255,0.95), 0 0 6px rgba(255,255,255,0.9)',
                  opacity: dimmed ? 0.35 : 0.94,
                  transition: 'opacity 160ms ease',
                }}
              >
                <span>{pt.city}</span>
                {sparseMode && pt.kmLabel && (
                  <span
                    style={{
                      color: singleRunColor,
                      fontWeight: 700,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {pt.kmLabel}
                  </span>
                )}
              </button>
            );
          })}
          {hoveredBeacon && (
            <div
              style={{
                position: 'absolute',
                left: Math.max(
                  86,
                  Math.min(mapSize.width - 86, hoveredBeacon.pt.x)
                ),
                top: Math.max(54, hoveredBeacon.pt.y - 16),
                transform: 'translate(-50%, -100%)',
                zIndex: 30,
                pointerEvents: 'none',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 11px',
                borderRadius: 10,
                border: `1px solid ${singleRunColor}`,
                background:
                  theme === 'dark'
                    ? 'rgba(18, 19, 22, 0.92)'
                    : 'rgba(255, 255, 255, 0.95)',
                backdropFilter: 'blur(10px)',
                boxShadow: '0 6px 20px rgba(0,0,0,0.38)',
                whiteSpace: 'nowrap',
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: singleRunColor,
                  boxShadow: `0 0 8px ${singleRunColor}`,
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  color: theme === 'dark' ? '#f5f5f5' : '#18181b',
                  fontSize: 12.5,
                  fontWeight: 700,
                }}
              >
                {hoveredBeacon.pt.city}
              </span>
              {hoveredBeacon.pt.kmLabel && (
                <span
                  style={{
                    color: singleRunColor,
                    fontSize: 12,
                    fontWeight: 700,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {hoveredBeacon.pt.kmLabel}
                </span>
              )}
              {hoveredBeacon.pt.runCount > 0 && (
                <span
                  style={{
                    color: theme === 'dark' ? '#9ca3af' : '#6b7280',
                    fontSize: 11,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {hoveredBeacon.pt.runCount}
                  {IS_CHINESE ? '次' : ' runs'}
                </span>
              )}
              <span
                style={{
                  color: theme === 'dark' ? '#9ca3af' : '#6b7280',
                  fontSize: 11,
                }}
              >
                ↗
              </span>
            </div>
          )}
        </div>
      )}
      {showTourDock && onSelectTourStop && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            left: 10,
            right: 52,
            bottom: 10,
            zIndex: 20,
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            padding: '5px 7px',
            borderRadius: 12,
            border:
              theme === 'dark'
                ? '1px solid rgba(255,255,255,0.1)'
                : '1px solid rgba(0,0,0,0.08)',
            background:
              theme === 'dark'
                ? 'rgba(18, 19, 22, 0.78)'
                : 'rgba(255, 255, 255, 0.86)',
            backdropFilter: 'blur(12px)',
            boxShadow: '0 4px 16px rgba(0,0,0,0.28)',
            overflowX: 'auto',
            scrollbarWidth: 'none',
          }}
        >
          {onBackToTourOverview && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setHoveredStopIndex(null);
                onBackToTourOverview();
              }}
              style={{
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 10px',
                borderRadius: 8,
                border: 'none',
                cursor: 'pointer',
                fontSize: 11.5,
                fontWeight: 700,
                background:
                  activeTourCity === null
                    ? singleRunColor
                    : theme === 'dark'
                      ? 'rgba(255,255,255,0.07)'
                      : 'rgba(0,0,0,0.06)',
                color:
                  activeTourCity === null
                    ? theme === 'dark'
                      ? '#141517'
                      : '#ffffff'
                    : theme === 'dark'
                      ? '#d1d5db'
                      : '#374151',
                transition: 'background 140ms ease, color 140ms ease',
              }}
            >
              <span>
                {IS_CHINESE
                  ? `全部 (${sortedTourStops.length})`
                  : `All (${sortedTourStops.length})`}
              </span>
            </button>
          )}
          {sortedTourStops.map((stop) => {
            const isActive = activeTourCity === stop.city;
            const isHovered = hoveredStopIndex === stop.stopIndex;
            const kmText =
              stop.km >= 100
                ? `${Math.round(stop.km).toLocaleString('en-US')}km`
                : `${stop.km.toFixed(1)}km`;
            return (
              <button
                type="button"
                key={`dock-${stop.stopIndex}`}
                onMouseEnter={() => setHoveredStopIndex(stop.stopIndex)}
                onMouseLeave={() =>
                  setHoveredStopIndex((cur) =>
                    cur === stop.stopIndex ? null : cur
                  )
                }
                onClick={(e) => {
                  e.stopPropagation();
                  setHoveredStopIndex(null);
                  onSelectTourStop(stop.stopIndex);
                }}
                style={{
                  flexShrink: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '4px 9px',
                  borderRadius: 8,
                  border: isActive
                    ? `1px solid ${singleRunColor}`
                    : isHovered
                      ? theme === 'dark'
                        ? '1px solid rgba(255,255,255,0.28)'
                        : '1px solid rgba(0,0,0,0.22)'
                      : '1px solid transparent',
                  cursor: 'pointer',
                  fontSize: 11.5,
                  background: isActive
                    ? theme === 'dark'
                      ? 'rgba(224, 232, 82, 0.16)'
                      : 'rgba(132, 204, 22, 0.14)'
                    : isHovered
                      ? theme === 'dark'
                        ? 'rgba(255,255,255,0.1)'
                        : 'rgba(0,0,0,0.07)'
                      : 'transparent',
                  color:
                    isActive || isHovered
                      ? theme === 'dark'
                        ? '#ffffff'
                        : '#111827'
                      : theme === 'dark'
                        ? '#d1d5db'
                        : '#374151',
                  transition:
                    'background 140ms ease, border-color 140ms ease, color 140ms ease',
                }}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: singleRunColor,
                    opacity: isActive || isHovered ? 1 : 0.7,
                  }}
                />
                <span style={{ fontWeight: isActive ? 700 : 600 }}>
                  {stop.city}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontVariantNumeric: 'tabular-nums',
                    color: isActive
                      ? singleRunColor
                      : theme === 'dark'
                        ? '#9ca3af'
                        : '#6b7280',
                  }}
                >
                  {kmText}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default RunMap;
