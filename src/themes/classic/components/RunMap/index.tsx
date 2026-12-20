import React, {
  useRef,
  useCallback,
  useState,
  useEffect,
  useMemo,
} from 'react';
import Map, {
  Layer,
  Source,
  FullscreenControl,
  NavigationControl,
  MapRef,
  MapInstance,
} from 'react-map-gl/mapbox';
import useActivities from '../../hooks/useActivities';
import {
  IS_CHINESE,
  ROAD_LABEL_DISPLAY,
  MAPBOX_TOKEN,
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
import './mapbox.css';
import LightsControl from './LightsControl';
import { useTheme } from '../../hooks/useTheme';

const KEEP_WHEN_LIGHTS_OFF = [
  'background',
  'runs2',
  'animated-run',
  'province',
  'countries',
  'overview-clusters-halo',
  'overview-clusters-dot',
  'tour-connections',
  'tour-connection-arrows',
];

const CLUSTER_LAYER_IDS = ['overview-clusters-dot', 'overview-clusters-halo'];

interface TourLabelPoint {
  x: number;
  y: number;
  order: number;
  city: string;
  kmLabel: string | null;
}

const CARD_W = 124;
const CARD_H = 48;

const LABEL_OFFSETS: [number, number][] = [
  [108, -46],
  [-108, -46],
  [108, 54],
  [-108, 54],
  [126, 2],
  [-126, 2],
  [10, -82],
  [10, 88],
  [172, -62],
  [-172, -62],
  [172, 78],
  [-172, 78],
  [190, 4],
  [-190, 4],
  [8, -140],
  [8, 146],
  [235, -80],
  [-235, -80],
  [235, 95],
  [-235, 95],
  [255, 0],
  [-255, 0],
];

const overlapArea = (
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  bx1: number,
  by1: number,
  bx2: number,
  by2: number
) => Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1)) * Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));

const layoutTourLabels = (
  points: TourLabelPoint[],
  width: number,
  height: number
) => {
  const placed: {
    lx: number;
    ly: number;
    pt: TourLabelPoint;
  }[] = [];
  const rects: [number, number, number, number][] = [];

  for (const pt of points) {
    let best: { lx: number; ly: number } | null = null;
    let bestScore = Infinity;

    for (const [dx, dy] of LABEL_OFFSETS) {
      const lx = pt.x + dx;
      const ly = pt.y + dy;
      const x1 = lx - CARD_W / 2;
      const y1 = ly - CARD_H / 2;
      const x2 = x1 + CARD_W;
      const y2 = y1 + CARD_H;

      let score = 0;
      for (const r of rects) {
        score +=
          overlapArea(x1 - 10, y1 - 8, x2 + 10, y2 + 8, ...r) * 10;
      }
      for (const other of points) {
        // Keep labels clear of other city dots
        score +=
          overlapArea(x1 - 6, y1 - 6, x2 + 6, y2 + 6, other.x - 14, other.y - 14, other.x + 14, other.y + 14) * 5;
      }
      // Keep cards inside viewport bounds
      if (x1 < 10) score += (10 - x1) * 80;
      if (y1 < 44) score += (44 - y1) * 80;
      if (x2 > width - 10) score += (x2 - (width - 10)) * 80;
      if (y2 > height - 10) score += (y2 - (height - 10)) * 80;

      if (score < bestScore) {
        bestScore = score;
        best = { lx, ly };
      }
    }

    const chosen = best ?? { lx: pt.x + 110, ly: pt.y - 50 };
    placed.push({ ...chosen, pt });
    rects.push([
      chosen.lx - CARD_W / 2,
      chosen.ly - CARD_H / 2,
      chosen.lx + CARD_W / 2,
      chosen.ly + CARD_H / 2,
    ]);
  }

  return placed;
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
  const [mapError, setMapError] = useState<string | null>(null);

  const { theme } = useTheme();
  const brandMapStyle = useBrandMapStyle(theme === 'dark');
  const fallbackMapStyle = useMemo(
    () => fallbackBrandMapStyle(theme === 'dark'),
    [theme]
  );
  const mapStyle = (brandMapStyle ?? fallbackMapStyle) as React.ComponentProps<
    typeof Map
  >['mapStyle'];
  const singleRunColor =
    theme === 'dark' ? SINGLE_RUN_COLOR_DARK : SINGLE_RUN_COLOR_LIGHT;

  // Register a custom directional arrow icon for tour connection lines
  useEffect(() => {
    const map = mapRef.current?.getMap();
    if (!map) return;

    const ensureArrow = () => {
      if (map.hasImage('tour-direction-arrow')) return;
      const size = 48;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.beginPath();
      ctx.moveTo(11, 8);
      ctx.lineTo(39, 24);
      ctx.lineTo(11, 40);
      ctx.closePath();
      ctx.fillStyle = singleRunColor;
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = theme === 'dark' ? '#171717' : '#ffffff';
      ctx.stroke();
      map.addImage('tour-direction-arrow', ctx.getImageData(0, 0, size, size), {
        pixelRatio: 2,
      });
    };

    ensureArrow();
    map.on('style.load', ensureArrow);
    return () => {
      map.off('style.load', ensureArrow);
    };
  }, [mapRef, mapStyle, singleRunColor, theme]);

  // Mapbox GL JS requires a token even when using other vendors
  // Always use the MAPBOX_TOKEN from const.ts (user may have set their own token)
  const mapboxAccessToken = MAPBOX_TOKEN;

  /**
   * Toggle visibility of map layers based on lights setting
   * @param map - The Mapbox map instance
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

      const handleStyleError = (e: { error?: Error; sourceId?: string }) => {
        const message = String(e.error?.message ?? '');
        if (
          e.sourceId ||
          /fonts\/|glyph|Could not load image|sprite|iconset/i.test(message)
        ) {
          return;
        }
        console.error('Map style error:', e);
        setMapError(
          'Map tiles failed to load. Please check your internet connection.'
        );
      };

      const handleTileError = () => {
        tileErrorCount++;

        if (tileErrorCount === MAX_TILE_ERRORS) {
          console.error(`❌ ${MAX_TILE_ERRORS}+ tile loading errors detected`);
          console.warn('⚠️ Map tiles are not loading properly.');
          console.info(
            '💡 Try switching to a different provider in src/utils/const.ts'
          );
        }
      };

      map.on('error', handleStyleError);
      map.on('tileerror', handleTileError);

      // Cleanup
      return () => {
        map.off('error', handleStyleError);
        map.off('tileerror', handleTileError);
      };
    }
  }, [mapRef]);

  // animation state (single run only)
  const [animatedPoints, setAnimatedPoints] = useState<Coordinate[]>([]);
  const routeAnimatorRef = useRef<RouteAnimator | null>(null);
  const lastRouteKeyRef = useRef<string | null>(null);

  // Memoize filter arrays to prevent recreating them on every render
  const filterProvinces = useMemo(() => {
    const filtered = provinces.slice();
    filtered.unshift('in', 'name');
    return filtered;
  }, [provinces]);

  const filterCountries = useMemo(() => {
    const filtered = countries.slice();
    filtered.unshift('in', 'name');
    return filtered;
  }, [countries]);

  // Apply layer visibility when lights setting changes
  useEffect(() => {
    const map = mapRef.current?.getMap();
    if (map) switchLayerVisibility(map, lights);
  }, [lights, switchLayerVisibility]);

  const [resizeTick, setResizeTick] = useState(0);
  useEffect(() => {
    const onResize = () => setResizeTick((t) => t + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const tourLabelLayout = useMemo(() => {
    void resizeTick;
    if (!tourBeacons || tourBeacons.features.length === 0) return [];
    const mapContainer = document.querySelector(
      '#map-container .mapboxgl-map'
    ) as HTMLElement | null;
    const width = mapContainer?.clientWidth || 900;
    const height = mapContainer?.clientHeight || 520;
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
      const km = typeof f.properties?.km === 'number' ? f.properties.km : null;
      pts.push({
        x,
        y,
        order: Number(f.properties?.order ?? i + 1),
        city: String(f.properties?.city ?? ''),
        kmLabel:
          km === null
            ? null
            : `${km >= 100 ? Math.round(km).toLocaleString('en-US') : km.toFixed(1)} km`,
      });
    }
    pts.sort((a, b) => a.order - b.order);
    return layoutTourLabels(pts, width, height);
  }, [tourBeacons, viewState, resizeTick]);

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

  const onMove = useCallback(
    ({ viewState }: { viewState: IViewState }) => {
      setViewState(viewState);
    },
    [setViewState]
  );

  const style: React.CSSProperties = useMemo(
    () => ({
      width: '100%',
      height: MAP_HEIGHT,
      maxWidth: '100%', // Prevent overflow on mobile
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
      features?: { geometry?: { type?: string; coordinates?: unknown } }[];
    }) => {
      if (!isSingleRun) {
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
    [isSingleRun, startRouteAnimation, onUserInteract]
  );

  return (
    <Map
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
      mapboxAccessToken={mapboxAccessToken}
      localIdeographFontFamily="sans-serif"
    >
      {mapError && (
        <div className={styles.mapErrorNotification}>
          <span>⚠️ {mapError}</span>
          <button type="button" onClick={() => window.location.reload()}>
            Reload Page
          </button>
          <a
            href="https://github.com/yihong0618/running_page#map-tiles-customization"
            target="_blank"
            rel="noopener noreferrer"
          >
            Troubleshooting Guide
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
            'fill-opacity': ['case', ['==', ['get', 'name'], '中国'], 0.1, 0.5],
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
              : ['interpolate', ['linear'], ['zoom'], 4, 2.2, 8, 2.6, 12, 3.2],
            'line-opacity': isSingleRun ? 0.3 : 0.85,
            'line-blur': 0,
          }}
          layout={{
            'line-join': 'round',
            'line-cap': 'round',
          }}
        />
      </Source>
      {tourLabelLayout.length > 0 && !isSingleRun && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 5,
          }}
        >
          <svg
            width="100%"
            height="100%"
            style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
          >
            {tourLabelLayout.map(({ pt, lx, ly }) => (
              <g key={`line-${pt.order}`}>
                <line
                  x1={pt.x}
                  y1={pt.y}
                  x2={lx}
                  y2={ly}
                  stroke={singleRunColor}
                  strokeWidth={1.5}
                  opacity={0.75}
                />
                <circle cx={pt.x} cy={pt.y} r={11} fill={singleRunColor} opacity={0.2} />
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={6.5}
                  fill={singleRunColor}
                  stroke={theme === 'dark' ? '#171717' : '#ffffff'}
                  strokeWidth={2}
                />
              </g>
            ))}
          </svg>
          {tourLabelLayout.map(({ pt, lx, ly }) => (
            <div
              key={`card-${pt.order}`}
              style={{
                position: 'absolute',
                left: lx - CARD_W / 2,
                top: ly - CARD_H / 2,
                width: CARD_W,
                height: CARD_H,
                boxSizing: 'border-box',
                background: theme === 'dark' ? 'rgba(23,23,23,0.92)' : 'rgba(255,255,255,0.94)',
                border: `1.5px solid ${singleRunColor}`,
                borderRadius: 12,
                padding: '5px 9px',
                boxShadow: '0 2px 10px rgba(0,0,0,0.4)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  lineHeight: '18px',
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 20,
                    height: 20,
                    borderRadius: '50%',
                    background: singleRunColor,
                    color: theme === 'dark' ? '#171717' : '#ffffff',
                    fontSize: 12,
                    fontWeight: 800,
                    flexShrink: 0,
                  }}
                >
                  {pt.order}
                </span>
                <span
                  style={{
                    color: theme === 'dark' ? '#f2f2f2' : '#1a1a1a',
                    fontSize: 13,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {pt.city}
                </span>
              </div>
              {pt.kmLabel && (
                <div
                  style={{
                    color: singleRunColor,
                    fontSize: 12,
                    fontWeight: 700,
                    lineHeight: '18px',
                    paddingLeft: 26,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {pt.kmLabel}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {!isSingleRun && tourConnections && tourConnections.features.length > 0 && (
        <Source id="tour-connections" type="geojson" data={tourConnections}>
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
                3,
                8,
                2.4,
              ],
              'line-opacity': 0.85,
            }}
            layout={{
              'line-join': 'round',
              'line-cap': 'round',
            }}
          />
          <Layer
            id="tour-connection-arrows"
            type="symbol"
            layout={{
              'symbol-placement': 'line',
              'symbol-spacing': 85,
              'icon-image': 'tour-direction-arrow',
              'icon-size': 1,
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
              'icon-rotation-alignment': 'map',
            }}
          />
        </Source>
      )}
      {!isSingleRun && overviewClusters && overviewClusters.features.length > 0 && (
        <Source id="overview-clusters" type="geojson" data={overviewClusters}>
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
              'circle-stroke-color': theme === 'dark' ? '#171717' : '#ffffff',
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
      <span className={styles.runTitle}>{title}</span>
      <FullscreenControl style={fullscreenButton} />
      {!PRIVACY_MODE && <LightsControl setLights={setLights} lights={lights} />}
      <NavigationControl
        showCompass={false}
        position={'bottom-right'}
        style={{ opacity: 0.3 }}
      />
    </Map>
  );
};

export default RunMap;
