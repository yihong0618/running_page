import {
  type MouseEvent as ReactMouseEvent,
  lazy,
  Suspense,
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
import Layout from '../components/Layout';
import { hasRoute, routeForActivity } from '../../../core/routeFallback';
import LocationStat from '../components/LocationStat';
import { RouteLoadError } from '@/components/RouteLoadError';
import { useRunMap } from '../hooks/useRunMap';
import type { Tour } from '../components/RunMap/tourLayout';
import RunTable from '../components/RunTable';
import YearsStat from '../components/YearsStat';
import useActivities from '../hooks/useActivities';
import getSiteMetadata from '@core/hooks/useSiteMetadata';
import { useInterval } from '@core/hooks/useInterval';
import { IS_CHINESE, MAP_HEIGHT, NEED_FIX_MAP } from '../utils/const';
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
import type {
  CityClusterGroup,
  IViewState,
  geoJsonForRuns as buildRoutes,
} from '../utils/geoUtils';
import { useTheme } from '../hooks/useTheme';

const SVGStat = lazy(() => import('../components/SVGStat'));
const emptyRoutes: typeof buildRoutes = () => ({
  type: 'FeatureCollection',
  features: [],
});

const HASH_RUN_CHANGE_EVENT = 'running-page-hash-run-change';
const ANIMATION_STEPS = 30;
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

  // Coordinate correction needs every point before it can compute city anchors.
  const latestOnly =
    !NEED_FIX_MAP &&
    currentFilter.func === filterYearRuns &&
    currentFilter.item === thisYear;
  const { mapModule, mapError, routeError } = useRunMap(
    latestOnly ? 'latest' : 'all'
  );
  const RunMap = mapModule?.default;
  const geoJsonForRuns = mapModule?.geoJsonForRuns ?? emptyRoutes;

  // Track if we're showing a single run from URL hash
  const singleRunId = useRunHashId();

  // Animation trigger for single runs - increment this to force animation replay
  const [animationTrigger, setAnimationTrigger] = useState(0);
  const [tourReplay, setTourReplay] = useState(0);
  const [tour, setTour] = useState<Tour | null>(null);

  const selectedRunIdRef = useRef<number | null>(null);
  const selectedRunDateRef = useRef<string | null>(null);
  const pendingGridSelectionRef = useRef<RunIds | null>(null);

  // Memoize expensive calculations
  const runs = useMemo(() => {
    return filterAndSortRuns(
      activities,
      currentFilter.item,
      currentFilter.func,
      sortDateFunc
    );
  }, [activities, currentFilter.item, currentFilter.func]);

  // Polylines are attached in place, so the runs array alone cannot signal readiness.
  const geoData = useMemo(() => {
    return geoJsonForRuns(runs, theme === 'dark');
  }, [geoJsonForRuns, runs, theme]);
  const overviewClusters = useMemo(
    () => mapModule?.overviewClustersForGeoData(geoData),
    [mapModule, geoData]
  );

  // Bounds depend only on geometry (runs), not route colors / theme
  const bounds = useMemo(() => {
    return mapModule?.getBoundsForGeoData(mapModule.geoJsonForRuns(runs)) ?? {};
  }, [mapModule, runs]);

  const [viewState, setViewState] = useState<IViewState | null>(null);

  // Add state for animated geoData to handle the animation effect
  const [animatedGeoData, setAnimatedGeoData] = useState(geoData);
  const geoDataRef = useRef(geoData);
  const darkRef = useRef(theme === 'dark');
  const displayedRunsRef = useRef<Activity[]>([]);
  // Precompute the feature list for the current animation so each tick slices cleanly
  const animationFeaturesRef = useRef<typeof geoData.features>([]);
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
  const startAnimation = useCallback(
    (runsToAnimate: Activity[]) => {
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
    },
    [geoJsonForRuns]
  );

  const isTotal = currentFilter.item === 'Total';
  const showTour = useCallback(
    (stops: CityClusterGroup[], play: boolean) => {
      const tracks = stops.flatMap((stop) => stop.trackRuns);
      displayedRunsRef.current = tracks;
      setIsAnimating(false);
      setTour({ stops, selectedIndex: null, play, isTotal });
      setAnimatedGeoData(geoJsonForRuns(tracks, darkRef.current));
    },
    [isTotal, geoJsonForRuns]
  );

  const handleSelectTourStop = useCallback(
    (stopIndex: number) => {
      const stop = tour?.stops[stopIndex];
      if (!tour || !stop) return;
      setTour({ ...tour, selectedIndex: stopIndex, play: false });
      displayedRunsRef.current = stop.trackRuns;
      setAnimatedGeoData(geoJsonForRuns(stop.trackRuns, darkRef.current));
      const km =
        stop.runs.reduce((sum, r) => sum + (r.distance || 0), 0) / 1000;
      const kmStr =
        km >= 100 ? Math.round(km).toLocaleString('en-US') : km.toFixed(1);
      setTitle(
        IS_CHINESE
          ? `${stop.city} · ${stop.runs.length} 次活动 (${kmStr} km)`
          : `${stop.city} · ${stop.runs.length} activities (${kmStr} km)`
      );
      if (stop.trackRuns.length === 1) {
        setAnimationTrigger((prev) => prev + 1);
      }
    },
    [tour, geoJsonForRuns]
  );

  const handleBackToTourOverview = useCallback(() => {
    if (!tour) return;
    showTour(tour.stops, false);
    setTitle(`${year} Year Running Heatmap`);
  }, [tour, showTour, year]);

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
      pendingGridSelectionRef.current = null;
      setTour(null);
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
      setIsAnimating(false);
      setTourReplay((prev) => prev + 1);
    },
    [changeByItem]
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

      if (!mapModule) {
        // Table selections are replayed by the hash effect. Grid clicks have no hash.
        if (!updateHash) pendingGridSelectionRef.current = runIds;
        scrollToMap();
        return;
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
      const selectedGeoData = geoJsonForRuns(displayList, darkRef.current);
      const selectedBounds = mapModule.getBoundsForGeoData(selectedGeoData);

      // Stop any existing animation
      setIsAnimating(false);
      setTour(null);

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
      scrollToMap();
    },
    [runs, activities, mapModule, geoJsonForRuns]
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
    if (RunMap && singleRunId !== null && runs.length > 0) {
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
  }, [RunMap, runs, singleRunId, locateActivity]);

  // A multi-city tour frames its own overview. Applying the runs' bounds
  // first would jump the camera just before the flight starts.
  useEffect(() => {
    if (!mapModule || singleRunId !== null) return;
    const frameId = requestAnimationFrame(() => {
      if (pendingGridSelectionRef.current) {
        locateActivity(pendingGridSelectionRef.current, false);
        pendingGridSelectionRef.current = null;
        return;
      }
      const clusters = mapModule.groupRunsByCityAnchor(runs, activities);
      if (clusters.length >= 2) {
        if (isTotal) {
          clusters.sort((a, b) => a.firstVisit.localeCompare(b.firstVisit));
        }
        showTour(clusters, true);
        return;
      }
      const city = clusters[0];
      const tracks = city?.trackRuns ?? runs;
      setTour(
        city && !tracks.length
          ? { stops: clusters, selectedIndex: 0, play: false, isTotal }
          : null
      );
      setViewState(city?.view ?? bounds);
      if (tracks.length <= 1) {
        displayedRunsRef.current = tracks;
        setIsAnimating(false);
        setAnimatedGeoData(geoJsonForRuns(tracks, darkRef.current));
      } else {
        startAnimation(tracks);
      }
    });
    return () => cancelAnimationFrame(frameId);
  }, [
    mapModule,
    geoJsonForRuns,
    locateActivity,
    runs,
    activities,
    bounds,
    isTotal,
    startAnimation,
    singleRunId,
    tourReplay,
    showTour,
  ]);

  // Recolor the currently displayed subset on theme change without resetting camera or selection
  const prevThemeRef = useRef(theme);
  useEffect(() => {
    if (prevThemeRef.current === theme) return;
    prevThemeRef.current = theme;
    const frameId = requestAnimationFrame(() => {
      setIsAnimating(false);
      setAnimatedGeoData(
        geoJsonForRuns(displayedRunsRef.current, theme === 'dark')
      );
    });
    return () => cancelAnimationFrame(frameId);
  }, [theme, geoJsonForRuns]);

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
        {RunMap &&
        (viewState?.zoom ?? bounds.zoom ?? 0) <= 3 &&
        IS_CHINESE &&
        !tour ? (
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
        {RunMap ? (
          <RunMap
            title={title}
            viewState={viewState ?? bounds}
            geoData={animatedGeoData}
            overviewClusters={overviewClusters}
            tour={tour}
            onSelectTourStop={handleSelectTourStop}
            onBackToTourOverview={handleBackToTourOverview}
            setViewState={setViewState}
            changeYear={changeYear}
            thisYear={
              currentFilter.func === filterYearRuns ? currentFilter.item : ''
            }
            animationTrigger={animationTrigger}
          />
        ) : (
          <div
            className="flex items-center justify-center text-sm"
            style={{ height: MAP_HEIGHT }}
          >
            {mapError ? (
              <p role="alert">
                {IS_CHINESE ? '地图加载失败' : 'Failed to load map'}
                <button
                  type="button"
                  className="ml-2 cursor-pointer underline"
                  onClick={() => window.location.reload()}
                >
                  {IS_CHINESE ? '刷新页面' : 'Reload page'}
                </button>
              </p>
            ) : routeError ? (
              <RouteLoadError />
            ) : (
              <p role="status">
                {IS_CHINESE ? '正在加载地图…' : 'Loading map…'}
              </p>
            )}
          </div>
        )}
        {year === 'Total' ? (
          <Suspense fallback={null}>
            <SVGStat onGridClick={handleSvgGridClick} />
          </Suspense>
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
