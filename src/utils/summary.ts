import type { Activity } from '../types';
import {
  civilToEpochDay,
  daysInMonth,
  getActivityMovingSeconds,
  getIsoWeekKey,
  parseDay,
  parseMonth,
  parseYear,
  weekdayFromEpochDay,
} from '../core/activityIndex';

export type SummaryPeriod = 'year' | 'month' | 'week' | 'day' | 'life';

// Use the recorded local calendar date, independent of the viewer's timezone.
export function summaryKey(date: string, period: SummaryPeriod): string {
  if (period === 'life') return 'Life';
  if (period === 'year') return date.slice(0, 4);
  if (period === 'month') return date.slice(0, 7);
  if (period === 'day') return date.slice(0, 10);
  return getIsoWeekKey(parseYear(date), parseMonth(date), parseDay(date));
}

export function summarize(activities: Activity[]) {
  const n = activities.length;
  let distance = 0;
  let seconds = 0;
  let maxDistance = 0;
  let maxSpeed = 0;
  let elevation = 0;
  let hrSum = 0;
  let hrCount = 0;

  for (let i = 0; i < n; i++) {
    const a = activities[i];
    const dist = a.distance;
    const time = getActivityMovingSeconds(a);
    distance += dist;
    seconds += time;
    if (dist > maxDistance) maxDistance = dist;
    if (time > 0) {
      const sp = dist / time;
      if (sp > maxSpeed) maxSpeed = sp;
    }
    if (a.elevation_gain) elevation += a.elevation_gain;
    if (a.average_heartrate && a.average_heartrate > 0) {
      hrSum += a.average_heartrate;
      hrCount++;
    }
  }

  return {
    distance,
    seconds,
    count: n,
    speed: seconds > 0 ? distance / seconds : 0,
    maxDistance,
    maxSpeed,
    elevation,
    heartRate: hrCount > 0 ? hrSum / hrCount : null,
  };
}

const groupSummaryCache = new WeakMap<
  Activity[],
  Map<SummaryPeriod, [string, Activity[]][]>
>();

export function groupSummary(activities: Activity[], period: SummaryPeriod) {
  let byPeriod = groupSummaryCache.get(activities);
  if (byPeriod) {
    const cached = byPeriod.get(period);
    if (cached) return cached;
  }

  const groups = new Map<string, Activity[]>();
  for (let i = 0; i < activities.length; i++) {
    const activity = activities[i];
    const key = summaryKey(activity.start_date_local, period);
    let group = groups.get(key);
    if (!group) {
      group = [];
      groups.set(key, group);
    }
    group.push(activity);
  }
  const result = [...groups.entries()].sort(([a], [b]) =>
    a < b ? 1 : a > b ? -1 : 0
  );

  if (!byPeriod) {
    byPeriod = new Map();
    groupSummaryCache.set(activities, byPeriod);
  }
  byPeriod.set(period, result);
  return result;
}

export function summaryChart(
  activities: Activity[],
  period: SummaryPeriod,
  key: string
) {
  if (period === 'year') {
    const totals = new Float64Array(12);
    for (let i = 0; i < activities.length; i++) {
      const m0 = parseMonth(activities[i].start_date_local);
      if (m0 >= 0 && m0 < 12) totals[m0] += activities[i].distance;
    }
    return Array.from({ length: 12 }, (_, i) => ({
      label: i + 1 < 10 ? `0${i + 1}` : String(i + 1),
      km: Number((totals[i] / 1000).toFixed(2)),
    }));
  }

  if (period === 'month') {
    const y = Number(key.slice(0, 4));
    const m0 = Number(key.slice(5, 7)) - 1;
    const length = daysInMonth(y, m0);
    const totals = new Float64Array(length);
    for (let i = 0; i < activities.length; i++) {
      const d = parseDay(activities[i].start_date_local) - 1;
      if (d >= 0 && d < length) totals[d] += activities[i].distance;
    }
    return Array.from({ length }, (_, i) => ({
      label: i + 1 < 10 ? `0${i + 1}` : String(i + 1),
      km: Number((totals[i] / 1000).toFixed(2)),
    }));
  }

  if (period === 'week') {
    const totals = new Float64Array(7);
    for (let i = 0; i < activities.length; i++) {
      const s = activities[i].start_date_local;
      const dow = weekdayFromEpochDay(
        civilToEpochDay(parseYear(s), parseMonth(s), parseDay(s))
      );
      const monIdx = (dow + 6) % 7;
      totals[monIdx] += activities[i].distance;
    }
    return Array.from({ length: 7 }, (_, i) => ({
      label: String(i + 1),
      km: Number((totals[i] / 1000).toFixed(2)),
    }));
  }

  const buckets = new Map<string, number>();
  for (let i = 0; i < activities.length; i++) {
    const a = activities[i];
    const bucket =
      period === 'life'
        ? a.start_date_local.slice(0, 4)
        : a.start_date_local.slice(11, 16);
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + a.distance / 1000);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([label, km]) => ({ label, km: Number(km.toFixed(2)) }));
}
