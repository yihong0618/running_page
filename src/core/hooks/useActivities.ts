import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Activity, SportFilter } from '../types';
import { metaUrl, polylinesUrl } from 'virtual:activities-split';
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

  const { l, t, s, n, c } = header;
  let off = (4 + headerLen + 7) & ~7;

  const runIds = new Float64Array(buffer, off, c);
  off += c * 8;
  const dtOffsets = new Int32Array(buffer, off, c);
  off += c * 4;
  const distX10 = new Int32Array(buffer, off, c);
  off += c * 4;
  const movingSecs = new Int32Array(buffer, off, c);
  off += c * 4;
  const flagsArr = new Uint32Array(buffer, off, c);
  off += c * 4;
  const nameIdxs = new Int32Array(buffer, off, c);
  off += c * 4;
  const locIdxs = new Int32Array(buffer, off, c);
  off += c * 4;
  const elevX10 = new Int32Array(buffer, off, c);
  off += c * 4;
  const hrX10 = new Uint16Array(buffer, off, c);
  off += c * 2;
  const speedX1000 = new Uint16Array(buffer, off, c);
  off += c * 2;
  const streaks = new Uint16Array(buffer, off, c);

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

type PolylineStatus = 'loading' | 'ready' | Error;
let polylineStatus: PolylineStatus = 'loading';
let polylinesPromise: Promise<Activity[]> | null = null;
const polylineListeners = new Set<() => void>();

function setPolylineStatus(status: PolylineStatus) {
  polylineStatus = status;
  for (const listener of polylineListeners) listener();
}

export const loadActivityData = (): Promise<Activity[]> => {
  activityDataPromise ??= fetch(metaUrl)
    .then((response) => {
      if (!response.ok) {
        throw new Error(`Failed to load activities: ${response.status}`);
      }
      return response.arrayBuffer();
    })
    .then((buffer) => {
      const hydrated = decodeBinaryMetaBuffer(buffer);
      activityDataCache = hydrated;
      return hydrated;
    })
    .catch((error: unknown) => {
      activityDataError = error;
      throw error;
    });

  return activityDataPromise;
};

/**
 * Lazily fetch the separate polylines payload (~1.1MB) and attach summary_polyline
 * onto the existing Activity objects in-place (preserving WeakMap index caches!).
 */
export const loadActivityPolylines = (): Promise<Activity[]> => {
  polylinesPromise ??= Promise.all([
    loadActivityData(),
    fetch(polylinesUrl).then((response) => {
      if (!response.ok) {
        throw new Error(`Failed to load polylines: ${response.status}`);
      }
      return response.json() as Promise<string[]>;
    }),
  ])
    .then(([activities, polylines]) => {
      if (!Array.isArray(polylines) || polylines.length !== activities.length) {
        throw new Error('Route data does not match activities');
      }
      for (let i = 0; i < activities.length; i++) {
        const poly = polylines[i];
        activities[i].summary_polyline = poly || null;
      }
      setPolylineStatus('ready');
      return activities;
    })
    .catch((error: unknown) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      setPolylineStatus(failure);
      throw failure;
    });

  return polylinesPromise;
};

export const preloadActivityData = () => {
  // getActivityData throws the cached error when the lazy theme renders.
  void loadActivityData().catch(() => {});
};

const getPolylineStatus = () => polylineStatus;

const subscribePolylines = (listener: () => void) => {
  polylineListeners.add(listener);
  return () => {
    polylineListeners.delete(listener);
  };
};

export function retryActivityPolylines() {
  if (!(polylineStatus instanceof Error)) return;
  polylinesPromise = null;
  setPolylineStatus('loading');
}

export function useActivityPolylines() {
  const status = useSyncExternalStore(
    subscribePolylines,
    getPolylineStatus,
    getPolylineStatus
  );

  useEffect(() => {
    if (status === 'loading') {
      // The store publishes failures to all readers, including Suspense.
      void loadActivityPolylines().catch(() => {});
    }
  }, [status]);

  return {
    ready: status === 'ready',
    error: status instanceof Error ? status : null,
  };
}

export const resetActivityData = () => {
  activityDataCache = null;
  activityDataError = null;
  activityDataPromise = null;
  polylinesPromise = null;
  setPolylineStatus('loading');
};

export const getActivityData = (): Activity[] => {
  if (activityDataError) throw activityDataError;
  if (activityDataCache) return activityDataCache;
  throw loadActivityData();
};

/**
 * Suspense helper for views that require polylines immediately (e.g. Classic map theme).
 */
export const getActivityDataWithPolylines = (): Activity[] => {
  if (activityDataError) throw activityDataError;
  if (polylineStatus instanceof Error) throw polylineStatus;
  if (activityDataCache && polylineStatus === 'ready') return activityDataCache;
  throw loadActivityPolylines();
};

export function useActivities(): Activity[] {
  return getActivityData();
}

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
