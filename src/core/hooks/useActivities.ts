import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Activity, SportFilter } from '../types';
import { historicalCenters, type LngLat } from '../polyline';
import {
  filterActivities,
  getActivityIndex,
  setActivityMetaHints,
} from '../activityIndex';

export { extractProvince, parseMovingTime } from '../activityIndex';

interface BinaryMetaHeader {
  l: string[]; // locations
  t: string[]; // types
  s: string[]; // subtypes
  n: string[]; // names
  c: number; // activity count
  v?: number;
  deltaIds?: boolean;
}

const LOCAL_EPOCH_BASE = 946684800; // 2000-01-01 00:00:00 UTC
const textDecoder = new TextDecoder();

const PAD2: string[] = Array.from({ length: 100 }, (_, i) =>
  i < 10 ? `0${i}` : String(i)
);

function formatSecondsAsMovingTime(sec: number): string {
  const days = Math.floor(sec / 86400);
  const rem = sec % 86400;
  const h = Math.floor(rem / 3600);
  const m = Math.floor((rem % 3600) / 60);
  const s = rem % 60;
  const hms = `${h}:${PAD2[m]}:${PAD2[s]}`;
  if (days > 0) return `${days} ${days === 1 ? 'day' : 'days'}, ${hms}`;
  return hms;
}

// Pure integer Howard Hinnant inverse civil date: zero Date object allocations!
function offsetSecToLocalDateTime(offsetSec: number): string {
  const totalSec = offsetSec + LOCAL_EPOCH_BASE;
  const epochDays = Math.floor(totalSec / 86400);
  const rem = totalSec - epochDays * 86400;
  const hh = Math.floor(rem / 3600);
  const mm = Math.floor((rem % 3600) / 60);
  const ss = rem % 60;

  const z = epochDays + 719468;
  const era = Math.floor((z >= 0 ? z : z - 146096) / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe -
      Math.floor(doe / 1460) +
      Math.floor(doe / 36524) -
      Math.floor(doe / 146096)) /
      365
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  const year = y + (m <= 2 ? 1 : 0);

  return `${year}-${PAD2[m]}-${PAD2[d]} ${PAD2[hh]}:${PAD2[mm]}:${PAD2[ss]}`;
}

export function decodeBinaryMetaBuffer(buffer: ArrayBuffer): Activity[] {
  const view = new DataView(buffer);
  const headerLen = view.getUint32(0, true);
  const header = JSON.parse(
    textDecoder.decode(new Uint8Array(buffer, 4, headerLen))
  ) as BinaryMetaHeader;

  if (header.v !== undefined && header.v !== 2)
    throw new Error('Unsupported activity metadata');
  const { l, t, s, n, c } = header;
  let off = (4 + headerLen + 7) & ~7;

  // Version 2 stores each column as byte planes. Reverse the transform
  // into one aligned buffer, keeping the original layout for older data.
  const columns = header.v === 2 ? new ArrayBuffer(buffer.byteLength) : buffer;
  const source = new Uint8Array(buffer);
  const target = new Uint8Array(columns);
  function readColumn<T extends ArrayBufferView>(
    Type: new (buffer: ArrayBuffer, offset: number, count: number) => T
  ) {
    const view = new Type(columns, off, c);
    if (columns !== buffer && c) {
      const width = view.byteLength / c;
      let cursor = off;
      for (let byte = 0; byte < width; byte++) {
        for (let i = off + byte; i < off + view.byteLength; i += width) {
          target[i] = source[cursor++];
        }
      }
    }
    off += view.byteLength;
    return view;
  }
  const runIds = readColumn(Float64Array);
  const dtOffsets = readColumn(Int32Array);
  const distX10 = readColumn(Int32Array);
  const movingSecs = readColumn(Int32Array);
  const flagsArr = readColumn(Uint32Array);
  const nameIdxs = readColumn(Int32Array);
  const locIdxs = readColumn(Int32Array);
  const elevX10 = readColumn(Int32Array);
  const hrX10 = readColumn(Uint16Array);
  const speedX1000 = readColumn(Uint16Array);
  const streaks = readColumn(Uint16Array);
  if (header.v === 2) {
    for (let i = 1; i < c; i++) {
      if (header.deltaIds) runIds[i] += runIds[i - 1];
      dtOffsets[i] += dtOffsets[i - 1];
      streaks[i] += streaks[i - 1];
    }
  }

  const out: Activity[] = new Array(c);
  for (let i = 0; i < c; i++) {
    const movingSec = movingSecs[i];
    const flags = flagsArr[i];
    const typeIdx = flags >>> 12;
    const subtypeIdx = ((flags >>> 2) & 0x3ff) - 1;
    const routeFlag = flags & 0x03;
    const nameIdx = nameIdxs[i];
    const locIdx = locIdxs[i];
    const hr = hrX10[i];
    const elev = elevX10[i];
    const localDateTime = offsetSecToLocalDateTime(dtOffsets[i]);

    const act: Activity = {
      run_id: runIds[i],
      name: nameIdx >= 0 ? n[nameIdx] : '',
      distance: distX10[i] / 10,
      moving_time: formatSecondsAsMovingTime(movingSec),
      type: t[typeIdx],
      subtype: subtypeIdx >= 0 ? s[subtypeIdx] : undefined,
      start_date: localDateTime,
      start_date_local: localDateTime,
      location_country: locIdx >= 0 ? l[locIdx] : null,
      summary_polyline: null,
      average_heartrate: hr > 0 ? hr / 10 : null,
      average_speed: speedX1000[i] / 1000,
      elevation_gain: elev !== 0 ? elev / 10 : null,
      source: '',
      streak: streaks[i],
    };
    setActivityMetaHints(act, movingSec, routeFlag === 2);
    out[i] = act;
  }
  return out;
}

let activityDataCache: Activity[] | null = null;
let activityDataError: unknown = null;
let activityDataPromise: Promise<Activity[]> | null = null;

const dataLink = () =>
  document.querySelector<HTMLLinkElement>('#activity-data')!;

export function hydrateActivities(buffer: ArrayBuffer) {
  activityDataCache = decodeBinaryMetaBuffer(buffer);
  return activityDataCache;
}

export const loadActivityData = (): Promise<Activity[]> => {
  activityDataPromise ??= fetch(dataLink().href)
    .then((response) => {
      if (!response.ok) {
        throw new Error(`Failed to load activities: ${response.status}`);
      }
      return response.arrayBuffer();
    })
    .then(hydrateActivities)
    .catch((error: unknown) => {
      activityDataError = error;
      throw error;
    });

  return activityDataPromise;
};

type PolylineStatus = 'loading' | 'ready' | Error;
const polylineListeners = new Set<() => void>();

function routeResource(load: () => Promise<Activity[]>) {
  let status: PolylineStatus = 'loading';
  let promise: Promise<Activity[]> | null = null;

  function publish(next: PolylineStatus) {
    status = next;
    for (const listener of polylineListeners) listener();
  }

  return {
    status: () => status,
    load() {
      if (!promise) {
        const request = load();
        promise = request;
        request.then(
          () => {
            if (promise === request) publish('ready');
          },
          (error: unknown) => {
            if (promise === request)
              publish(
                error instanceof Error ? error : new Error(String(error))
              );
          }
        );
      }
      return promise;
    },
    reset() {
      promise = null;
      publish('loading');
    },
  };
}

async function fetchRoutes<T>(url: string): Promise<T[]> {
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(`Failed to load polylines: ${response.status}`);
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error('Invalid route data');
  return data;
}

// Both stages hydrate the same objects to preserve the activity index and selections.
const recentRoutes = routeResource(async () => {
  const [activities, routes] = await Promise.all([
    loadActivityData(),
    fetchRoutes<string | LngLat>(dataLink().dataset.routes!),
  ]);
  if (
    routes.length !== activities.length ||
    routes.some(
      (route) =>
        typeof route !== 'string' &&
        !(
          Array.isArray(route) &&
          route.length === 2 &&
          route.every(Number.isFinite)
        )
    )
  ) {
    throw new Error('Route data does not match activities');
  }
  routes.forEach((route, i) => {
    if (typeof route === 'string')
      activities[i].summary_polyline = route || null;
    else historicalCenters.set(activities[i], route);
  });
  return activities;
});

const allRoutes = routeResource(async () => {
  const [activities, history] = await Promise.all([
    recentRoutes.load(),
    fetchRoutes<string>(dataLink().dataset.history!),
  ]);
  const older = activities.filter((a) => historicalCenters.has(a));
  if (
    history.length !== older.length ||
    history.some((route) => typeof route !== 'string')
  ) {
    throw new Error('Route history does not match activities');
  }
  older.forEach((activity, i) => {
    activity.summary_polyline = history[i];
  });
  return activities;
});

export const loadActivityPolylines = allRoutes.load;

export const preloadActivityData = () => {
  // getActivityData throws the cached error when the lazy theme renders.
  void loadActivityData().catch(() => {});
};

const subscribePolylines = (listener: () => void) => {
  polylineListeners.add(listener);
  return () => {
    polylineListeners.delete(listener);
  };
};

export function retryActivityPolylines() {
  for (const resource of [recentRoutes, allRoutes]) {
    if (resource.status() instanceof Error) resource.reset();
  }
}

export function useActivityPolylines(scope: 'latest' | 'all' = 'all') {
  const resource = scope === 'latest' ? recentRoutes : allRoutes;
  const status = useSyncExternalStore(
    subscribePolylines,
    resource.status,
    resource.status
  );

  useEffect(() => {
    if (status === 'loading') void resource.load();
  }, [status, resource]);

  return {
    ready: status === 'ready',
    error: status instanceof Error ? status : null,
  };
}

export const resetActivityData = () => {
  activityDataCache = null;
  activityDataError = null;
  activityDataPromise = null;
  recentRoutes.reset();
  allRoutes.reset();
};

export const getActivityData = (): Activity[] => {
  if (activityDataError) throw activityDataError;
  if (activityDataCache) return activityDataCache;
  throw loadActivityData();
};

/**
 * Suspense helper for views that require polylines immediately (e.g. Classic summary).
 */
export const getActivityDataWithPolylines = (): Activity[] => {
  if (activityDataError) throw activityDataError;
  const polylineStatus = allRoutes.status();
  if (polylineStatus instanceof Error) throw polylineStatus;
  if (activityDataCache && polylineStatus === 'ready') return activityDataCache;
  throw loadActivityPolylines();
};

export const useActivities = getActivityData;

export function useFilteredActivities(
  activities: Activity[],
  filter: SportFilter,
  year: number | null
): Activity[] {
  return useMemo(
    () => filterActivities(activities, filter, year),
    [activities, filter, year]
  );
}

export function getAvailableYears(activities: Activity[]): number[] {
  return getActivityIndex(activities).availableYears;
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatPace(speedMs: number): string {
  if (!speedMs || speedMs <= 0) return '-';
  const secPerKm = 1000 / speedMs;
  const min = Math.floor(secPerKm / 60);
  const sec = Math.floor(secPerKm % 60);
  return `${min}'${sec.toString().padStart(2, '0')}"`;
}

export function formatDistance(meters: number): string {
  return (meters / 1000).toFixed(1);
}
