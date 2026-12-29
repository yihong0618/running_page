import type { Activity, SportFilter } from './types';

// ── Province & Country Extraction (memoized on unique location strings) ──

const PROVINCE_PATTERNS: readonly string[] = [
  '北京市',
  '天津市',
  '上海市',
  '重庆市',
  '河北省',
  '山西省',
  '辽宁省',
  '吉林省',
  '黑龙江省',
  '江苏省',
  '浙江省',
  '安徽省',
  '福建省',
  '江西省',
  '山东省',
  '河南省',
  '湖北省',
  '湖南省',
  '广东省',
  '海南省',
  '四川省',
  '贵州省',
  '云南省',
  '陕西省',
  '甘肃省',
  '青海省',
  '内蒙古自治区',
  '广西壮族自治区',
  '西藏自治区',
  '宁夏回族自治区',
  '新疆维吾尔自治区',
  '香港特别行政区',
  '澳门特别行政区',
  '台湾省',
];

const FUZZY_PROVINCE_MAP: Record<string, string> = {
  上海: '上海市',
  北京: '北京市',
  天津: '天津市',
  重庆: '重庆市',
  江苏: '江苏省',
  浙江: '浙江省',
  广东: '广东省',
  河南: '河南省',
  四川: '四川省',
  湖北: '湖北省',
  湖南: '湖南省',
  福建: '福建省',
  安徽: '安徽省',
  山东: '山东省',
  河北: '河北省',
  山西: '山西省',
  云南: '云南省',
  贵州: '贵州省',
  陕西: '陕西省',
  甘肃: '甘肃省',
  辽宁: '辽宁省',
  吉林: '吉林省',
  黑龙江: '黑龙江省',
  海南: '海南省',
  内蒙古: '内蒙古自治区',
  广西: '广西壮族自治区',
  西藏: '西藏自治区',
  新疆: '新疆维吾尔自治区',
  宁夏: '宁夏回族自治区',
  香港: '香港特别行政区',
  澳门: '澳门特别行政区',
  台湾: '台湾省',
};

const FULL_PROVINCE_RE = new RegExp(PROVINCE_PATTERNS.join('|'));
const FUZZY_PROVINCE_RE = new RegExp(Object.keys(FUZZY_PROVINCE_MAP).join('|'));
const DICT_COUNTRY_RE = /'country'\s*:\s*'([^']+)'/;
const DICT_PROVINCE_RE = /'province'\s*:\s*'([^']+)'/;

const provinceCache = new Map<string, string | null>();
const countryCache = new Map<string, string | null>();

export function extractProvince(loc: string | null): string | null {
  if (!loc || loc === 'None') return null;
  const cached = provinceCache.get(loc);
  if (cached !== undefined) return cached;

  let result: string | null = null;
  if (loc.startsWith('{')) {
    const cm = DICT_COUNTRY_RE.exec(loc);
    if (cm && cm[1] === '中国') {
      const pm = DICT_PROVINCE_RE.exec(loc);
      if (pm && pm[1]) result = pm[1];
    }
    if (!result) {
      try {
        const d = JSON.parse(
          loc.replace(/'/g, '"').replace(/None/g, 'null')
        ) as Record<string, string>;
        if (d.country === '中国' && d.province) result = d.province;
      } catch {
        /* ignore malformed dict string */
      }
    }
  } else {
    const fullMatch = FULL_PROVINCE_RE.exec(loc);
    if (fullMatch) {
      result = fullMatch[0];
    } else {
      const fuzzyMatch = FUZZY_PROVINCE_RE.exec(loc);
      if (fuzzyMatch) result = FUZZY_PROVINCE_MAP[fuzzyMatch[0]] ?? null;
    }
  }

  provinceCache.set(loc, result);
  return result;
}

export function extractCountry(loc: string | null): string | null {
  if (!loc || loc === 'None') return null;
  const cached = countryCache.get(loc);
  if (cached !== undefined) return cached;

  let result: string | null = null;
  if (loc.startsWith('{')) {
    const cm = DICT_COUNTRY_RE.exec(loc);
    if (cm && cm[1]) {
      result = cm[1];
    } else {
      try {
        const d = JSON.parse(
          loc.replace(/'/g, '"').replace(/None/g, 'null')
        ) as Record<string, string>;
        if (d.country) result = d.country;
      } catch {
        /* ignore malformed dict string */
      }
    }
  } else if (loc.includes('泰国')) {
    result = '泰国';
  } else if (loc.includes('日本')) {
    result = '日本';
  } else {
    result = '中国';
  }

  countryCache.set(loc, result);
  return result;
}

// ── Moving Time Parser ──

const movingTimeCache = new Map<string, number>();

export function parseMovingTime(
  time: string | number | undefined | null
): number {
  if (!time) return 0;
  if (typeof time === 'number') return Number.isNaN(time) ? 0 : time;
  if (typeof time !== 'string') return 0;

  const cached = movingTimeCache.get(time);
  if (cached !== undefined) return cached;

  let str = time.trim();
  let extraDaysSeconds = 0;

  if (str.includes('day')) {
    const dayMatch = str.match(/(\d+)\s+day/);
    if (dayMatch) extraDaysSeconds = parseInt(dayMatch[1], 10) * 86400;
    str = str.split(',').pop()?.trim() || str;
  }

  if (str.includes(' ')) {
    const parts = str.split(' ');
    const datePart = parts[0];
    str = parts[1];
    const dateComponents = datePart.split('-');
    if (dateComponents.length === 3) {
      const dayNum = parseInt(dateComponents[2], 10);
      if (!Number.isNaN(dayNum) && dayNum > 1) {
        extraDaysSeconds += (dayNum - 1) * 86400;
      }
    }
  }

  const dotIdx = str.indexOf('.');
  if (dotIdx !== -1) str = str.slice(0, dotIdx);

  const timeParts = str.split(':').map(Number);
  if (timeParts.some(Number.isNaN)) {
    movingTimeCache.set(time, 0);
    return 0;
  }

  let seconds = 0;
  if (timeParts.length === 3) {
    seconds = timeParts[0] * 3600 + timeParts[1] * 60 + timeParts[2];
  } else if (timeParts.length === 2) {
    seconds = timeParts[0] * 60 + timeParts[1];
  } else if (timeParts.length === 1) {
    seconds = timeParts[0];
  }

  const total = seconds + extraDaysSeconds;
  if (movingTimeCache.size < 4096) movingTimeCache.set(time, total);
  return total;
}

// ── Calendar Math ──

const DAYS_BEFORE_MONTH = [
  0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334,
];
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m0: number): number {
  return m0 === 1 && isLeapYear(y) ? 29 : DAYS_IN_MONTH[m0];
}

export function dayOfYear(y: number, m0: number, d: number): number {
  return DAYS_BEFORE_MONTH[m0] + (m0 > 1 && isLeapYear(y) ? 1 : 0) + (d - 1);
}

/**
 * Pure integer days since 1970-01-01 (Howard Hinnant's civil-to-days algorithm).
 * Matches Math.floor(Date.UTC(y, m0, d) / 86400000) exactly with zero Date allocations.
 */
export function civilToEpochDay(y: number, m0: number, d: number): number {
  const m = m0 + 1;
  const yr = m <= 2 ? y - 1 : y;
  const era = Math.floor(yr / 400);
  const yoe = yr - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Day of week: 0=Sun, 1=Mon ... 6=Sat */
export function weekdayFromEpochDay(epochDay: number): number {
  return (((epochDay + 4) % 7) + 7) % 7;
}

/** ISO week key "YYYY-Www" from integer year, month (0-11), day (1-31). */
export function getIsoWeekKey(y: number, m0: number, d: number): string {
  const ed = civilToEpochDay(y, m0, d);
  const dow = (((ed + 4) % 7) + 7) % 7 || 7; // Mon=1..Sun=7
  const thursdayDay = ed + (4 - dow);
  let isoYear = y;
  const jan1This = civilToEpochDay(y, 0, 1);
  if (thursdayDay < jan1This) {
    isoYear = y - 1;
  } else {
    const jan1Next = civilToEpochDay(y + 1, 0, 1);
    if (thursdayDay >= jan1Next) isoYear = y + 1;
  }
  const jan1Iso = civilToEpochDay(isoYear, 0, 1);
  const week = Math.floor((thursdayDay - jan1Iso) / 7) + 1;
  return `${isoYear}-W${String(week).padStart(2, '0')}`;
}

export function parseYear(dateStr: string): number {
  return Number(dateStr.slice(0, 4));
}

export function parseMonth(dateStr: string): number {
  return Number(dateStr.slice(5, 7)) - 1;
}

export function parseDay(dateStr: string): number {
  return Number(dateStr.slice(8, 10));
}

export function parseDateToSeconds(dateStr: string): number {
  const ed = civilToEpochDay(
    parseYear(dateStr),
    parseMonth(dateStr),
    parseDay(dateStr)
  );
  if (dateStr.length >= 19) {
    const h = Number(dateStr.slice(11, 13));
    const min = Number(dateStr.slice(14, 16));
    const sec = Number(dateStr.slice(17, 19));
    return ed * 86400 + h * 3600 + min * 60 + sec;
  }
  return ed * 86400;
}

// ── Route & Duration Metadata Hints ──

const substantialRouteFlags = new WeakMap<Activity, boolean>();
const movingTimeSecCache = new WeakMap<Activity, number>();

export function setActivityMetaHints(
  activity: Activity,
  movingSec: number,
  hasSubstantialRoute: boolean
): void {
  movingTimeSecCache.set(activity, movingSec);
  substantialRouteFlags.set(activity, hasSubstantialRoute);
}

export function getActivityMovingSeconds(activity: Activity): number {
  const cached = movingTimeSecCache.get(activity);
  if (cached !== undefined) return cached;
  const sec = parseMovingTime(activity.moving_time);
  movingTimeSecCache.set(activity, sec);
  return sec;
}

export function hasSubstantialRoute(activity: Activity): boolean {
  if (activity.summary_polyline) {
    return activity.summary_polyline.length > 20;
  }
  return substantialRouteFlags.get(activity) === true;
}

// ── Precomputed Single-Pass Activity Index ──

export interface PersonalBestEntry {
  key: '5K' | '10K' | 'Half Marathon' | 'Marathon';
  activity: Activity | null;
  time: number;
}

export interface ProfileStats {
  totalDistance: number;
  totalCount: number;
  totalSeconds: number;
  yearsActive: number;
  countryCount: number;
  provinceCount: number;
  latest: Activity | null;
}

export interface ActivityIndex {
  length: number;
  years: Int16Array;
  months: Int8Array;
  days: Int8Array;
  epochDays: Int32Array;
  dayOfYears: Int16Array;
  movingSecs: Int32Array;
  dateSecs: Float64Array;
  availableYears: number[];
  availableYearStrings: string[];
  availableTypes: Set<string>;
  sortedTypes: string[];
  sortedDesc: Activity[];
  byYear: Map<number, Activity[]>;
  byType: Map<string, Activity[]>;
  byTypeAndYear: Map<string, Activity[]>;
  byMonth: Map<string, Map<number, Activity[]>>;
  provinceCounts: Map<string, number>;
  byProvince: Map<string, Activity[]>;
  countryCount: number;
  provinceCount: number;
  yearsActive: number;
  latest: Activity | null;
  personalBests: PersonalBestEntry[];
  profileByFilter: Map<string, ProfileStats>;
  // Streak precomputations (independent of `now` for longest streaks)
  sortedUniqueEpochDaysDesc: Int32Array;
  longestDayStreak: number;
  weekKeySet: Set<string>;
  longestWeekStreak: number;
}

const indexCache = new WeakMap<Activity[], ActivityIndex>();

const PB_BUCKETS = [
  { key: '5K' as const, min: 4800, max: 5500 },
  { key: '10K' as const, min: 9500, max: 11000 },
  { key: 'Half Marathon' as const, min: 20000, max: 22500 },
  { key: 'Marathon' as const, min: 41000, max: 44000 },
];

/** Exact match to StatsCards' getWeekNumber(d) using integer math. */
export function simpleWeekKeyFromYMD(y: number, m0: number, d: number): string {
  const jan1Epoch = civilToEpochDay(y, 0, 1);
  const jan1Dow = weekdayFromEpochDay(jan1Epoch);
  const doy = dayOfYear(y, m0, d);
  const weekNum = Math.floor((doy + jan1Dow) / 7);
  return `${y}-${weekNum}`;
}

export function getActivityIndex(activities: Activity[]): ActivityIndex {
  const cached = indexCache.get(activities);
  if (cached) return cached;

  const n = activities.length;
  const years = new Int16Array(n);
  const months = new Int8Array(n);
  const days = new Int8Array(n);
  const epochDays = new Int32Array(n);
  const dayOfYears = new Int16Array(n);
  const movingSecs = new Int32Array(n);
  const dateSecs = new Float64Array(n);

  const byYear = new Map<number, Activity[]>();
  const byType = new Map<string, Activity[]>();
  const byTypeAndYear = new Map<string, Activity[]>();
  const byMonth = new Map<string, Map<number, Activity[]>>();
  const provinceCounts = new Map<string, number>();
  const byProvince = new Map<string, Activity[]>();
  const countries = new Set<string>();
  const availableTypes = new Set<string>();
  const uniqueDayNums = new Set<number>();
  const weekKeySet = new Set<string>();

  let minYear = Infinity;
  let maxYear = -Infinity;
  let minEpochDay = Infinity;
  let maxEpochDay = -Infinity;
  let latest: Activity | null = null;
  let latestDateStr = '';

  const pbBestActivity: (Activity | null)[] = [null, null, null, null];
  const pbBestTime = [Infinity, Infinity, Infinity, Infinity];

  let allTotalDist = 0;
  let allTotalSecs = 0;
  const distByType = new Map<string, number>();
  const secsByType = new Map<string, number>();
  const countByType = new Map<string, number>();

  for (let i = 0; i < n; i++) {
    const a = activities[i];
    const dateStr = a.start_date_local;
    const y = parseYear(dateStr);
    const m0 = parseMonth(dateStr);
    const d = parseDay(dateStr);
    const ed = civilToEpochDay(y, m0, d);
    const doy = dayOfYear(y, m0, d);
    const secs = getActivityMovingSeconds(a);
    const ds = parseDateToSeconds(dateStr);

    years[i] = y;
    months[i] = m0;
    days[i] = d;
    epochDays[i] = ed;
    dayOfYears[i] = doy;
    movingSecs[i] = secs;
    dateSecs[i] = ds;

    if (y < minYear) minYear = y;
    if (y > maxYear) maxYear = y;
    if (ed < minEpochDay) minEpochDay = ed;
    if (ed > maxEpochDay) maxEpochDay = ed;
    if (dateStr > latestDateStr) {
      latestDateStr = dateStr;
      latest = a;
    }

    uniqueDayNums.add(ed);
    weekKeySet.add(simpleWeekKeyFromYMD(y, m0, d));

    // byYear
    let yrList = byYear.get(y);
    if (!yrList) {
      yrList = [];
      byYear.set(y, yrList);
    }
    yrList.push(a);

    // byType & byTypeAndYear
    const tp = a.type;
    availableTypes.add(tp);
    let tpList = byType.get(tp);
    if (!tpList) {
      tpList = [];
      byType.set(tp, tpList);
    }
    tpList.push(a);

    const tyKey = `${tp}:${y}`;
    let tyList = byTypeAndYear.get(tyKey);
    if (!tyList) {
      tyList = [];
      byTypeAndYear.set(tyKey, tyList);
    }
    tyList.push(a);

    // byMonth
    const monthKey = dateStr.slice(0, 7);
    let mMap = byMonth.get(monthKey);
    if (!mMap) {
      mMap = new Map();
      byMonth.set(monthKey, mMap);
    }
    let dList = mMap.get(d);
    if (!dList) {
      dList = [];
      mMap.set(d, dList);
    }
    dList.push(a);

    // Province & Country
    const loc = a.location_country;
    if (loc && loc !== 'None') {
      const c = extractCountry(loc);
      if (c) countries.add(c);
      const p = extractProvince(loc);
      if (p) {
        provinceCounts.set(p, (provinceCounts.get(p) ?? 0) + 1);
        let pList = byProvince.get(p);
        if (!pList) {
          pList = [];
          byProvince.set(p, pList);
        }
        pList.push(a);
      }
    }

    // Totals
    allTotalDist += a.distance;
    allTotalSecs += secs;
    distByType.set(tp, (distByType.get(tp) ?? 0) + a.distance);
    secsByType.set(tp, (secsByType.get(tp) ?? 0) + secs);
    countByType.set(tp, (countByType.get(tp) ?? 0) + 1);

    // Personal Best (single pass)
    if (tp === 'Run' && hasSubstantialRoute(a)) {
      const dist = a.distance;
      for (let b = 0; b < 4; b++) {
        const bucket = PB_BUCKETS[b];
        if (dist >= bucket.min && dist <= bucket.max) {
          const pacePerKm = (secs * 1000) / dist;
          if (pacePerKm >= 180 && pacePerKm <= 480 && secs < pbBestTime[b]) {
            pbBestTime[b] = secs;
            pbBestActivity[b] = a;
          }
          break;
        }
      }
    }
  }

  // Sort each calendar day's activities ascending by start_date_local
  for (const mMap of byMonth.values()) {
    for (const list of mMap.values()) {
      if (list.length > 1) {
        list.sort((a, b) =>
          a.start_date_local < b.start_date_local
            ? -1
            : a.start_date_local > b.start_date_local
              ? 1
              : 0
        );
      }
    }
  }

  // Pre-sort activities descending by timestamp once using index array
  const indices = new Int32Array(n);
  for (let i = 0; i < n; i++) indices[i] = i;
  indices.sort((i, j) => dateSecs[j] - dateSecs[i]);
  const sortedDesc = new Array<Activity>(n);
  for (let i = 0; i < n; i++) sortedDesc[i] = activities[indices[i]];

  const availableYears = Array.from(byYear.keys()).sort((a, b) => b - a);
  const availableYearStrings = availableYears.map(String);
  const sortedTypes = Array.from(availableTypes).sort();
  const yearsActive = n > 0 ? maxYear - minYear + 1 : 0;

  // Unique days sorted descending + longest consecutive day streak
  const uniqueDaysArr = new Int32Array(uniqueDayNums.size);
  let uIdx = 0;
  for (const ed of uniqueDayNums) uniqueDaysArr[uIdx++] = ed;
  uniqueDaysArr.sort((a, b) => b - a);

  let longestDayStreak = 0;
  if (uniqueDaysArr.length > 0) {
    let cur = 1;
    longestDayStreak = 1;
    for (let i = 1; i < uniqueDaysArr.length; i++) {
      if (uniqueDaysArr[i - 1] - uniqueDaysArr[i] === 1) {
        cur++;
        if (cur > longestDayStreak) longestDayStreak = cur;
      } else {
        cur = 1;
      }
    }
  }

  // Longest week streak using pure epoch-day +7 stepping (zero Date objects)
  let longestWeekStreak = 0;
  if (n > 0) {
    let cur = 0;
    for (let ed = minEpochDay; ed <= maxEpochDay; ed += 7) {
      // Convert epochDay back to (y, m0, d) with Hinnant's civil_from_days
      const z = ed + 719468;
      const era = Math.floor(z / 146097);
      const doe = z - era * 146097;
      const yoe = Math.floor(
        (doe -
          Math.floor(doe / 1460) +
          Math.floor(doe / 36524) -
          Math.floor(doe / 146096)) /
          365
      );
      const yr0 = yoe + era * 400;
      const doy0 =
        doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
      const mp = Math.floor((5 * doy0 + 2) / 153);
      const day = doy0 - Math.floor((153 * mp + 2) / 5) + 1;
      const month0 = mp + (mp < 10 ? 3 : -9) - 1;
      const year = yr0 + (month0 <= 1 ? 1 : 0);

      if (weekKeySet.has(simpleWeekKeyFromYMD(year, month0, day))) {
        cur++;
        if (cur > longestWeekStreak) longestWeekStreak = cur;
      } else {
        cur = 0;
      }
    }
  }

  const personalBests: PersonalBestEntry[] = PB_BUCKETS.map((b, i) => ({
    key: b.key,
    activity: pbBestActivity[i],
    time: pbBestActivity[i] ? pbBestTime[i] : 0,
  }));

  const profileByFilter = new Map<string, ProfileStats>();
  profileByFilter.set('all', {
    totalDistance: allTotalDist,
    totalCount: n,
    totalSeconds: allTotalSecs,
    yearsActive,
    countryCount: countries.size,
    provinceCount: provinceCounts.size,
    latest,
  });
  for (const tp of availableTypes) {
    profileByFilter.set(tp, {
      totalDistance: distByType.get(tp) ?? 0,
      totalCount: countByType.get(tp) ?? 0,
      totalSeconds: secsByType.get(tp) ?? 0,
      yearsActive,
      countryCount: countries.size,
      provinceCount: provinceCounts.size,
      latest,
    });
  }

  const index: ActivityIndex = {
    length: n,
    years,
    months,
    days,
    epochDays,
    dayOfYears,
    movingSecs,
    dateSecs,
    availableYears,
    availableYearStrings,
    availableTypes,
    sortedTypes,
    sortedDesc,
    byYear,
    byType,
    byTypeAndYear,
    byMonth,
    provinceCounts,
    byProvince,
    countryCount: countries.size,
    provinceCount: provinceCounts.size,
    yearsActive,
    latest,
    personalBests,
    profileByFilter,
    sortedUniqueEpochDaysDesc: uniqueDaysArr,
    longestDayStreak,
    weekKeySet,
    longestWeekStreak,
  };

  indexCache.set(activities, index);
  return index;
}

export function filterActivities(
  activities: Activity[],
  filter: SportFilter,
  year: number | null
): Activity[] {
  if (filter === 'all' && year === null) return activities;
  const idx = getActivityIndex(activities);
  if (filter === 'all') {
    return idx.byYear.get(year!) ?? EMPTY_ACTIVITIES;
  }
  if (year === null) {
    return idx.byType.get(filter) ?? EMPTY_ACTIVITIES;
  }
  return idx.byTypeAndYear.get(`${filter}:${year}`) ?? EMPTY_ACTIVITIES;
}

const EMPTY_ACTIVITIES: Activity[] = [];
