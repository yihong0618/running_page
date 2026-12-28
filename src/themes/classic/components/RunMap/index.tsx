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
import CityTour from './CityTour';
import type { Tour } from './tourLayout';
import type { RPGeometry } from '../../static/run_countries';
import LightsControl from './LightsControl';
import { getMapThemeFromCurrentTheme, useTheme } from '../../hooks/useTheme';

// Expose geometry helpers through the same lazy boundary as MapLibre.
export {
  geoJsonForRuns,
  getBoundsForGeoData,
  groupRunsByCityAnchor,
  overviewClustersForGeoData,
} from '../../utils/geoUtils';

setWorkerUrl(maplibreWorkerUrl);

const KEEP_WHEN_LIGHTS_OFF = [
  'background',
  'runs2',
  'animated-run',
  'province',
  'countries',
  'overview-clusters-halo',
  'overview-clusters-dot',
];

const CLUSTER_LAYER_IDS = ['overview-clusters-dot', 'overview-clusters-halo'];

const CUSTOM_LAYER_IDS = new Set(KEEP_WHEN_LIGHTS_OFF);

interface IRunMapProps {
  title: string;
  viewState: IViewState;
  setViewState: (_viewState: IViewState) => void;
  changeYear: (_year: string) => void;
  geoData: FeatureCollection<RPGeometry>;
  overviewClusters?: FeatureCollection;
  tour?: Tour | null;
  onSelectTourStop?: (_stopIndex: number) => void;
  onBackToTourOverview?: () => void;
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
  tour,
  onSelectTourStop,
  onBackToTourOverview,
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
  const isOverview = tour?.selectedIndex === null;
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
  } = useBrandMapStyle(theme === 'dark', styleUrl, lights);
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

  const isBigMap = !tour && (viewState.zoom ?? 0) <= 3;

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
        !isOverview &&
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
    }, [geoData, isOverview]);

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
        const coords = event.features?.[0]?.geometry?.coordinates;
        if (
          Array.isArray(coords) &&
          typeof coords[0] === 'number' &&
          typeof coords[1] === 'number'
        ) {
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
    [isSingleRun, startRouteAnimation]
  );

  return (
    <div style={wrapperStyle}>
      <MapGL
        {...viewState}
        onMove={onMove}
        onClick={handleMapClick}
        interactiveLayerIds={isSingleRun || tour ? [] : CLUSTER_LAYER_IDS}
        style={style}
        mapStyle={mapStyle}
        ref={mapRef}
        attributionControl={{ compact: true }}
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
              'line-opacity': isSingleRun
                ? 0.3
                : isOverview
                  ? ['interpolate', ['linear'], ['zoom'], 7, 0, 10, 0.85]
                  : 0.85,
              'line-blur': 0,
            }}
            layout={{
              'line-join': 'round',
              'line-cap': 'round',
            }}
          />
        </Source>
        {!isSingleRun &&
          !tour &&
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
        {(!isOverview || !thisYear) && (
          <span
            className={styles.runTitle}
            style={
              tour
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
        )}
        <FullscreenControl style={fullscreenButton} />
        {!PRIVACY_MODE && (
          <LightsControl setLights={setLights} lights={lights} />
        )}
        <NavigationControl
          showCompass={false}
          position={'bottom-right'}
          style={{ opacity: 0.3 }}
        />
        {tour && onSelectTourStop && onBackToTourOverview && (
          <CityTour
            tour={tour}
            onSelect={onSelectTourStop}
            onOverview={onBackToTourOverview}
          />
        )}
      </MapGL>
    </div>
  );
};

export default RunMap;
