import {
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useState,
  useMemo,
  useCallback,
  useRef,
  useSyncExternalStore,
} from 'react';
import { Analytics } from '@vercel/analytics/react';
import { Helmet } from 'react-helmet-async';
import { Link } from 'react-router-dom';
import type { FeatureCollection } from 'geojson';
import Layout from '../components/Layout';
import { hasRoute, routeForActivity } from '../../../core/routeFallback';
import LocationStat from '../components/LocationStat';
import RunMap from '../components/RunMap';
import RunTable from '../components/RunTable';
import SVGStat from '../components/SVGStat';
import YearsStat from '../components/YearsStat';
import useActivities from '../hooks/useActivities';
import getSiteMetadata from '@core/hooks/useSiteMetadata';
import { useInterval } from '@core/hooks/useInterval';
import { IS_CHINESE } from '../utils/const';
import {
  Activity,
  filterAndSortRuns,
  filterCityRuns,
  filterTitleRuns,
  filterYearRuns,
  scrollToMap,
  sortDateFunc,
  titleForShow,
  RunIds,
} from '../utils/utils';
import {
  geoJsonForRuns,
  getBoundsForGeoData,
  groupRunsByCityAnchor,
  overviewClustersForGeoData,
  type CityClusterGroup,
  type IViewState,
} from '../utils/geoUtils';
import { WebMercatorViewport } from '@math.gl/web-mercator';
import { useTheme } from '../hooks/useTheme';

const HASH_RUN_CHANGE_EVENT = 'running-page-hash-run-change';
const ANIMATION_STEPS = 30;
const EMPTY_TOUR_CONNECTIONS: FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

const makeCurvedArc = (
  from: [number, number],
  to: [number, number],
  steps = 28
): [number, number][] => {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-5) return [from, to];
  const mx = (from[0] + to[0]) / 2;
  const my = (from[1] + to[1]) / 2;
  // Gentle northward-biased perpendicular offset for graceful cartographic arcs
  let nx = -dy / dist;
  let ny = dx / dist;
  if (ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  const bend = Math.min(dist * 0.16, 3.2);
  const cx = mx + nx * bend;
  const cy = my + ny * bend;
  const coords: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const inv = 1 - t;
    coords.push([
      inv * inv * from[0] + 2 * inv * t * cx + t * t * to[0],
      inv * inv * from[1] + 2 * inv * t * cy + t * t * to[1],
    ]);
  }
  return coords;
};

const beaconsForStops = (
  stops: CityClusterGroup[],
  from = 0,
  to = stops.length
): FeatureCollection => ({
  type: 'FeatureCollection',
  features: stops.slice(from, to).map((s, i) => ({
    type: 'Feature',
    properties: {
      order: from + i + 1,
      stopIndex: from + i,
      city: s.city,
      km: s.runs.reduce((sum, r) => sum + (r.distance || 0), 0) / 1000,
      runCount: s.runs.length,
    },
    geometry: { type: 'Point', coordinates: s.center },
  })),
});
const sliceSizeFor = (total: number) =>
  Math.max(1, Math.ceil(total / ANIMATION_STEPS));

const getRunIdFromHash = () => {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash.replace('#', '');
  if (!hash.startsWith('run_')) return null;
  const runId = parseInt(hash.replace('run_', ''), 10);
  return Number.isNaN(runId) ? null : runId;
};

const subscribeToRunHash = (onStoreChange: () => void) => {
  window.addEventListener('hashchange', onStoreChange);
  window.addEventListener(HASH_RUN_CHANGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener('hashchange', onStoreChange);
    window.removeEventListener(HASH_RUN_CHANGE_EVENT, onStoreChange);
  };
};

const notifyRunHashChange = () => {
  window.dispatchEvent(new Event(HASH_RUN_CHANGE_EVENT));
};

const clearRunHash = () => {
  if (window.location.hash) {
    window.history.pushState(
      null,
      '',
      `${window.location.pathname}${window.location.search}`
    );
    notifyRunHashChange();
  }
};

const setRunHash = (runId: number) => {
  const newHash = `#run_${runId}`;
  if (window.location.hash !== newHash) {
    window.history.pushState(null, '', newHash);
    notifyRunHashChange();
  }
};

const useRunHashId = () =>
  useSyncExternalStore(subscribeToRunHash, getRunIdFromHash, () => null);

const Index = () => {
  const { siteTitle } = getSiteMetadata();
  const { activities, thisYear } = useActivities();
  const { theme } = useTheme();
  const [year, setYear] = useState(thisYear);
  const [runIndex, setRunIndex] = useState(-1);
  const [title, setTitle] = useState('');
  const [fallbackActivity, setFallbackActivity] = useState<Activity | null>(
    null
  );
  // Animation states for replacing intervalIdRef
  const [isAnimating, setIsAnimating] = useState(false);
  const [currentAnimationIndex, setCurrentAnimationIndex] = useState(0);
  const [animationRuns, setAnimationRuns] = useState<Activity[]>([]);
  const [currentFilter, setCurrentFilter] = useState<{
    item: string;
    func: (_run: Activity, _value: string) => boolean;
  }>({ item: thisYear, func: filterYearRuns });

  // Track if we're showing a single run from URL hash
  const singleRunId = useRunHashId();

  // Animation trigger for single runs - increment this to force animation replay
  const [animationTrigger, setAnimationTrigger] = useState(0);
  const [tourReplay, setTourReplay] = useState(0);
  const [tourConnections, setTourConnections] = useState<FeatureCollection>(
    EMPTY_TOUR_CONNECTIONS
  );
  const [tourBeacons, setTourBeacons] = useState<FeatureCollection>(
    EMPTY_TOUR_CONNECTIONS
  );
  const [disableSingleRunAnimation, setDisableSingleRunAnimation] =
    useState(false);
  const [activeTourCity, setActiveTourCity] = useState<string | null>(null);
  const [tourStops, setTourStops] = useState<
    { stopIndex: number; city: string; km: number; runCount: number }[]
  >([]);
  const tourTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const tourStopsRef = useRef<CityClusterGroup[]>([]);

  const selectedRunIdRef = useRef<number | null>(null);
  const selectedRunDateRef = useRef<string | null>(null);

  // Memoize expensive calculations
  const runs = useMemo(() => {
    return filterAndSortRuns(
      activities,
      currentFilter.item,
      currentFilter.func,
      sortDateFunc
    );
  }, [activities, currentFilter.item, currentFilter.func]);

  const geoData = useMemo(() => {
    return geoJsonForRuns(runs, theme === 'dark');
  }, [runs, theme]);
  const overviewClusters = useMemo(
    () => overviewClustersForGeoData(geoData),
    [geoData]
  );

  // Bounds depend only on geometry (runs), not route colors / theme
  const bounds = useMemo(() => {
    return getBoundsForGeoData(geoJsonForRuns(runs));
  }, [runs]);

  const [viewState, setViewState] = useState<IViewState>(() => ({
    ...bounds,
  }));

  // Add state for animated geoData to handle the animation effect
  const [animatedGeoData, setAnimatedGeoData] = useState(geoData);
  const geoDataRef = useRef(geoData);
  const darkRef = useRef(theme === 'dark');
  const displayedRunsRef = useRef<Activity[]>(runs);
  // Precompute the feature list for the current animation so each tick slices cleanly
  const animationFeaturesRef = useRef<FeatureCollection['features']>([]);
  useEffect(() => {
    geoDataRef.current = geoData;
    darkRef.current = theme === 'dark';
  }, [geoData, theme]);

  // Use useInterval for animation instead of intervalIdRef
  useInterval(
    () => {
      if (!isAnimating || animationRuns.length === 0) return;

      const runsNum = animationRuns.length;
      if (currentAnimationIndex >= runsNum) {
        setIsAnimating(false);
        return;
      }

      const sliceNum = sliceSizeFor(runsNum);
      const nextIndex = Math.min(currentAnimationIndex + sliceNum, runsNum);
      setAnimatedGeoData({
        type: 'FeatureCollection',
        features: animationFeaturesRef.current.slice(0, nextIndex),
      });
      setCurrentAnimationIndex(nextIndex);

      if (nextIndex >= runsNum) {
        setIsAnimating(false);
      }
    },
    isAnimating ? 80 : null
  );

  // Helper function to start animation
  const startAnimation = useCallback((runsToAnimate: Activity[]) => {
    displayedRunsRef.current = runsToAnimate;
    if (runsToAnimate.length === 0) {
      setIsAnimating(false);
      setAnimationRuns([]);
      animationFeaturesRef.current = [];
      setCurrentAnimationIndex(0);
      setAnimatedGeoData(geoDataRef.current);
      return;
    }

    const fullGeo = geoJsonForRuns(runsToAnimate, darkRef.current);
    animationFeaturesRef.current = fullGeo.features;
    const totalFeatures = fullGeo.features.length;
    const sliceNum = Math.min(
      sliceSizeFor(runsToAnimate.length),
      runsToAnimate.length
    );
    setAnimationRuns(runsToAnimate);
    setCurrentAnimationIndex(sliceNum);
    setAnimatedGeoData({
      type: 'FeatureCollection',
      features: fullGeo.features.slice(0, Math.min(sliceNum, totalFeatures)),
    });
    setIsAnimating(true);
  }, []);

  const stopTour = useCallback(() => {
    for (const timer of tourTimersRef.current) clearTimeout(timer);
    tourTimersRef.current = [];
  }, []);

  useEffect(() => stopTour, [stopTour]);

  const chainViewForStops = useCallback(
    (stops: CityClusterGroup[], count: number): IViewState => {
      const subset = stops.slice(0, count);
      const lngs = subset.map((s) => s.center[0]);
      const lats = subset.map((s) => s.center[1]);
      const container = document.querySelector(
        '#map-container .maplibregl-map, #map-container .mapboxgl-map'
      ) as HTMLElement | null;
      const fit = new WebMercatorViewport({
        width: container?.clientWidth || 900,
        height: container?.clientHeight || 520,
      }).fitBounds(
        [
          [Math.min(...lngs), Math.min(...lats)],
          [Math.max(...lngs), Math.max(...lats)],
        ],
        {
          padding: { top: 58, bottom: 76, left: 64, right: 64 },
          maxZoom: 10.5,
        }
      );
      return {
        longitude: fit.longitude,
        latitude: fit.latitude,
        zoom: fit.zoom,
      };
    },
    []
  );

  const showTourChain = useCallback(
    (stops: CityClusterGroup[], count: number) => {
      const chainRuns = stops.slice(0, count).flatMap((s) => s.trackRuns);
      const connections: FeatureCollection = {
        type: 'FeatureCollection',
        features: stops.slice(0, count - 1).map((s, i) => ({
          type: 'Feature',
          properties: {
            fromIndex: i,
            toIndex: i + 1,
          },
          geometry: {
            type: 'LineString',
            coordinates: makeCurvedArc(s.center, stops[i + 1].center),
          },
        })),
      };
      displayedRunsRef.current = chainRuns;
      setAnimationRuns(chainRuns);
      setCurrentAnimationIndex(chainRuns.length);
      setIsAnimating(false);
      setDisableSingleRunAnimation(true);
      setActiveTourCity(null);
      setViewState(chainViewForStops(stops, count));
      setAnimatedGeoData(geoJsonForRuns(chainRuns, darkRef.current));
      setTourConnections(connections);
      setTourBeacons(beaconsForStops(stops, 0, count));
    },
    [chainViewForStops]
  );

  const handleSelectTourStop = useCallback(
    (stopIndex: number) => {
      const stop = tourStopsRef.current[stopIndex];
      if (!stop) return;
      stopTour();
      setActiveTourCity(stop.city);
      setTourConnections(EMPTY_TOUR_CONNECTIONS);
      setTourBeacons(EMPTY_TOUR_CONNECTIONS);
      setDisableSingleRunAnimation(stop.trackRuns.length > 1);
      displayedRunsRef.current = stop.trackRuns;
      setAnimationRuns(stop.trackRuns);
      setCurrentAnimationIndex(stop.trackRuns.length);
      setIsAnimating(false);
      setAnimatedGeoData(geoJsonForRuns(stop.trackRuns, darkRef.current));
      setViewState({ ...stop.view });
      const km =
        stop.runs.reduce((sum, r) => sum + (r.distance || 0), 0) / 1000;
      const kmStr =
        km >= 100 ? Math.round(km).toLocaleString('en-US') : km.toFixed(1);
      setTitle(
        IS_CHINESE
          ? `${stop.city} · ${stop.trackRuns.length} 条轨迹 (${kmStr} km)`
          : `${stop.city} · ${stop.trackRuns.length} routes (${kmStr} km)`
      );
      if (stop.trackRuns.length === 1) {
        setAnimationTrigger((prev) => prev + 1);
      }
    },
    [stopTour]
  );

  const handleBackToTourOverview = useCallback(() => {
    const stops = tourStopsRef.current;
    if (stops.length < 2) return;
    stopTour();
    showTourChain(stops, stops.length);
    setTitle(`${year} Year Running Heatmap`);
  }, [stopTour, showTourChain, year]);

  const startClusterTour = useCallback(
    (stops: CityClusterGroup[]) => {
      stopTour();
      tourStopsRef.current = stops;
      setTourStops(
        stops.map((s, idx) => ({
          stopIndex: idx,
          city: s.city,
          km: s.runs.reduce((sum, r) => sum + (r.distance || 0), 0) / 1000,
          runCount: s.runs.length,
        }))
      );
      setActiveTourCity(null);
      setDisableSingleRunAnimation(true);

      const applyCity = (index: number) => {
        const stop = stops[index];
        // Multi-city mode: draw the whole city's tracks at once (no progressive slices)
        setTourConnections(EMPTY_TOUR_CONNECTIONS);
        setViewState({ ...stop.view });
        displayedRunsRef.current = stop.trackRuns;
        setAnimationRuns(stop.trackRuns);
        setCurrentAnimationIndex(stop.trackRuns.length);
        setIsAnimating(false);
        setAnimatedGeoData(geoJsonForRuns(stop.trackRuns, darkRef.current));
        setTourBeacons(EMPTY_TOUR_CONNECTIONS);
      };

      const steps: { run: () => void; durationMs: number }[] = [];
      for (let i = 0; i < stops.length; i++) {
        steps.push({
          run: () => applyCity(i),
          durationMs: stops[i].trackRuns.length === 0 ? 2300 : 2200,
        });
        if (i + 2 <= stops.length) {
          const count = i + 2;
          steps.push({
            run: () => showTourChain(stops, count),
            durationMs: 2000,
          });
        }
      }
      // Final resting view: the full 1-2-3-...-n chain with km labels and arrows
      steps.push({
        run: () => showTourChain(stops, stops.length),
        durationMs: 0,
      });

      const runStep = (index: number) => {
        if (index >= steps.length) return;
        steps[index].run();
        if (index + 1 < steps.length) {
          tourTimersRef.current.push(
            setTimeout(() => runStep(index + 1), steps[index].durationMs)
          );
        }
      };

      runStep(0);
    },
    [stopTour, showTourChain]
  );

  const changeByItem = useCallback(
    (
      item: string,
      name: string,
      func: (_run: Activity, _value: string) => boolean
    ) => {
      scrollToMap();
      if (name != 'Year') {
        setYear(thisYear);
      }
      setCurrentFilter({ item, func });
      setRunIndex(-1);
      setFallbackActivity(null);
      setTitle(`${item} ${name} Running Heatmap`);
      selectedRunIdRef.current = null;
      selectedRunDateRef.current = null;
      setTourConnections(EMPTY_TOUR_CONNECTIONS);
      setTourBeacons(EMPTY_TOUR_CONNECTIONS);
      setActiveTourCity(null);
      setTourStops([]);
      tourStopsRef.current = [];
      // Reset single run state when changing filters
      clearRunHash();
    },
    [thisYear]
  );

  const changeYear = useCallback(
    (y: string) => {
      // default year
      setYear(y);
      changeByItem(y, 'Year', filterYearRuns);
      // Stop current animation; bounds effect moves camera and runs effect restarts animation
      stopTour();
      setIsAnimating(false);
      setTourReplay((prev) => prev + 1);
    },
    [changeByItem, stopTour]
  );

  const changeCity = useCallback(
    (city: string) => {
      changeByItem(city, 'City', filterCityRuns);
    },
    [changeByItem]
  );

  const changeTitle = useCallback(
    (title: string) => {
      changeByItem(title, 'Title', filterTitleRuns);
    },
    [changeByItem]
  );

  const locateActivity = useCallback(
    (runIds: RunIds, updateHash = true) => {
      const ids = new Set(runIds);

      const selectedRuns = !runIds.length
        ? runs
        : runs.filter((run: Activity) => ids.has(run.run_id));

      if (!selectedRuns.length) {
        return;
      }

      const lastRun = selectedRuns.slice().sort(sortDateFunc)[0];

      if (!lastRun) {
        return;
      }

      // Set runIndex for table highlighting when single run is selected
      if (runIds.length === 1) {
        const runId = runIds[0];
        const runIdx = runs.findIndex((run) => run.run_id === runId);
        setRunIndex(runIdx);
      } else {
        setRunIndex(-1);
      }

      if (updateHash) {
        // Update URL hash when a single run is located
        if (runIds.length === 1) {
          setRunHash(runIds[0]);
        } else {
          clearRunHash();
        }
      }

      // Create geoData for selected runs and calculate new bounds
      const displayRun =
        selectedRuns.length === 1
          ? routeForActivity(lastRun, activities)
          : null;
      setFallbackActivity(
        selectedRuns.length === 1 && !hasRoute(lastRun) ? displayRun : null
      );
      const displayList =
        selectedRuns.length === 1
          ? displayRun
            ? [displayRun]
            : []
          : selectedRuns;
      displayedRunsRef.current = displayList;
      const selectedGeoData = geoJsonForRuns(displayList, theme === 'dark');
      const selectedBounds = getBoundsForGeoData(selectedGeoData);

      // Stop any existing animation
      setIsAnimating(false);
      setActiveTourCity(null);
      setTourConnections(EMPTY_TOUR_CONNECTIONS);
      setTourBeacons(EMPTY_TOUR_CONNECTIONS);

      // Update the animated geoData immediately to trigger RunMap animation
      setAnimatedGeoData(selectedGeoData);

      // For single run, trigger animation by incrementing the trigger
      if (runIds.length === 1) {
        setAnimationTrigger((prev) => prev + 1);
      }

      // Update view state
      setViewState({
        ...selectedBounds,
      });
      if (runIds.length === 1) {
        setTitle(titleForShow(lastRun));
      } else if (runIds.length > 1) {
        setTitle(
          IS_CHINESE
            ? `已选 ${runIds.length} 次活动`
            : `${runIds.length} selected runs`
        );
      } else {
        setTitle('');
      }
      stopTour();
      setDisableSingleRunAnimation(false);
      scrollToMap();
    },
    [runs, activities, theme, stopTour]
  );

  // Auto locate activity when singleRunId is set and activities are loaded
  // First, detect the run's year and switch to it if needed
  useEffect(() => {
    if (singleRunId !== null && activities.length > 0) {
      const frameId = requestAnimationFrame(() => {
        const targetRun = activities.find((run) => run.run_id === singleRunId);
        if (targetRun) {
          const runYear = targetRun.start_date_local.slice(0, 4);
          if (year !== runYear) {
            setYear(runYear);
            setCurrentFilter({ item: runYear, func: filterYearRuns });
          }
        } else {
          // If run doesn't exist, clear the hash and show a warning
          console.warn(`Run with ID ${singleRunId} not found in activities`);
          window.history.replaceState(null, '', window.location.pathname);
          notifyRunHashChange();
        }
      });
      return () => cancelAnimationFrame(frameId);
    }
  }, [singleRunId, activities, year]);

  useEffect(() => {
    if (singleRunId !== null && runs.length > 0) {
      const frameId = requestAnimationFrame(() => {
        const runExistsInCurrentRuns = runs.some(
          (run) => run.run_id === singleRunId
        );
        if (runExistsInCurrentRuns) {
          locateActivity([singleRunId]);
        }
      });
      return () => cancelAnimationFrame(frameId);
    }
  }, [runs, singleRunId, locateActivity]);

  // Update bounds when geoData changes
  useEffect(() => {
    if (singleRunId === null) {
      const frameId = requestAnimationFrame(() => {
        setViewState((prev) => ({
          ...prev,
          ...bounds,
        }));
      });
      return () => cancelAnimationFrame(frameId);
    }
  }, [bounds, singleRunId]);

  // Animate geoData when runs change; multi-city years tour each cluster one by one
  useEffect(() => {
    if (singleRunId !== null) return;
    const frameId = requestAnimationFrame(() => {
      const clusters = groupRunsByCityAnchor(runs, activities);
      if (clusters.length >= 2) {
        startClusterTour(clusters);
      } else {
        stopTour();
        setTourStops([]);
        tourStopsRef.current = [];
        setActiveTourCity(null);
        setTourBeacons(EMPTY_TOUR_CONNECTIONS);
        setDisableSingleRunAnimation(false);
        if (runs.length <= 1) {
          setIsAnimating(false);
          setAnimatedGeoData(geoJsonForRuns(runs, darkRef.current));
        } else {
          startAnimation(runs);
        }
      }
    });
    return () => {
      cancelAnimationFrame(frameId);
      stopTour();
    };
  }, [
    runs,
    activities,
    startAnimation,
    singleRunId,
    tourReplay,
    startClusterTour,
    stopTour,
  ]);

  // Recolor the currently displayed subset on theme change without resetting camera or selection
  const prevThemeRef = useRef(theme);
  useEffect(() => {
    if (prevThemeRef.current === theme) return;
    prevThemeRef.current = theme;
    stopTour();
    const frameId = requestAnimationFrame(() => {
      setTourConnections(EMPTY_TOUR_CONNECTIONS);
      setTourBeacons(EMPTY_TOUR_CONNECTIONS);
      setIsAnimating(false);
      setAnimatedGeoData(
        geoJsonForRuns(displayedRunsRef.current, theme === 'dark')
      );
    });
    return () => cancelAnimationFrame(frameId);
  }, [theme, stopTour]);

  const locateFromSvgElement = useCallback(
    (target: Element | null) => {
      if (!target) return;

      const descEl = target.querySelector('desc');
      if (descEl) {
        const runId = Number(descEl.textContent?.trim());
        if (!runId) return;
        if (selectedRunIdRef.current === runId) {
          selectedRunIdRef.current = null;
          locateActivity([], false);
        } else {
          selectedRunIdRef.current = runId;
          selectedRunDateRef.current = null;
          locateActivity([runId], false);
        }
        return;
      }

      const titleText = target.querySelector('title')?.textContent ?? '';
      const match = titleText.match(/\d{4}-\d{1,2}-\d{1,2}/);
      if (!match) return;
      const [y, m, d] = match[0].split('-');
      const runDate = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
      const runIDsOnDate = runs
        .filter((r) => r.start_date_local.slice(0, 10) === runDate)
        .map((r) => r.run_id);
      if (!runIDsOnDate.length) return;
      if (selectedRunDateRef.current === runDate) {
        selectedRunDateRef.current = null;
        locateActivity([], false);
      } else {
        selectedRunDateRef.current = runDate;
        selectedRunIdRef.current = null;
        locateActivity(runIDsOnDate, false);
      }
    },
    [runs, locateActivity]
  );

  const handleSvgGridClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const target = (e.target as Element | null)?.closest?.(
        'path, polyline, rect'
      );
      if (!target || !e.currentTarget.contains(target)) return;
      locateFromSvgElement(target);
    },
    [locateFromSvgElement]
  );

  return (
    <Layout>
      <Helmet>
        <html lang="en" />
      </Helmet>
      <div className="w-full lg:w-1/3">
        <h1 className="my-12 mt-6 text-5xl font-extrabold italic">
          <Link to="/">{siteTitle}</Link>
        </h1>
        {(viewState.zoom ?? 0) <= 3 && IS_CHINESE ? (
          <LocationStat
            changeYear={changeYear}
            changeCity={changeCity}
            changeTitle={changeTitle}
          />
        ) : (
          <YearsStat year={year} onClick={changeYear} />
        )}
      </div>
      <div className="w-full lg:w-2/3" id="map-container">
        {fallbackActivity && (
          <p role="status" className="p-2 text-sm">
            {IS_CHINESE
              ? `此活动没有可用的 GPS 轨迹，现显示之前最近一次有轨迹的活动：${fallbackActivity.name}（${fallbackActivity.start_date_local}）。`
              : `This activity has no usable GPS route. Showing the most recent earlier mapped activity: ${fallbackActivity.name} (${fallbackActivity.start_date_local}).`}
          </p>
        )}
        <RunMap
          title={title}
          viewState={viewState}
          geoData={animatedGeoData}
          overviewClusters={overviewClusters}
          tourConnections={tourConnections}
          tourBeacons={tourBeacons}
          tourStops={tourStops}
          activeTourCity={activeTourCity}
          onSelectTourStop={handleSelectTourStop}
          onBackToTourOverview={handleBackToTourOverview}
          disableSingleRunAnimation={disableSingleRunAnimation}
          onUserInteract={stopTour}
          setViewState={setViewState}
          changeYear={changeYear}
          thisYear={
            currentFilter.func === filterYearRuns ? currentFilter.item : ''
          }
          animationTrigger={animationTrigger}
        />
        {year === 'Total' ? (
          <SVGStat onGridClick={handleSvgGridClick} />
        ) : (
          <>
            {currentFilter.func !== filterYearRuns && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--color-hr)] px-3 py-2 text-sm">
                <span>
                  {IS_CHINESE
                    ? `当前筛选：${currentFilter.item}`
                    : `Filtered by ${currentFilter.item}`}
                </span>
                <button
                  type="button"
                  onClick={() => changeYear('Total')}
                  className="cursor-pointer rounded border border-[var(--color-primary)] bg-transparent px-3 py-1 text-[var(--color-primary)]"
                >
                  {IS_CHINESE ? '清除筛选，查看全部' : 'Clear filter'}
                </button>
              </div>
            )}
            <RunTable
              runs={runs}
              locateActivity={locateActivity}
              runIndex={runIndex}
              setRunIndex={setRunIndex}
            />
          </>
        )}
      </div>
      {/* Enable Audiences in Vercel Analytics: https://vercel.com/docs/concepts/analytics/audiences/quickstart */}
      {import.meta.env.VERCEL && <Analytics />}
    </Layout>
  );
};

export default Index;
