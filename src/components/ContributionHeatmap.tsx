import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from 'react';
import { exportCard } from '../utils/exportCard';
import type { Activity, SportFilter } from '../types';
import {
  getAvailableYears,
  formatDistance,
  formatPace,
} from '../hooks/useActivities';
import {
  civilToEpochDay,
  daysInMonth,
  getActivityIndex,
  getActivityMovingSeconds,
  isLeapYear,
  parseDay,
  parseMonth,
  weekdayFromEpochDay,
} from '../core/activityIndex';
import { useLocale } from '../hooks/useLocale';
import { useTheme } from '../hooks/useTheme';

const MAX_VISIBLE_YEARS = 10;
const HEATMAP_GAP = 3;
const HEATMAP_LABEL_OFFSET = 19;
const MIN_HEATMAP_CELL = 12;
const MAX_HEATMAP_CELL = 20;

function getHeatmapGridMetrics(containerWidth: number, weekCount: number) {
  const minColumnsWidth =
    weekCount * MIN_HEATMAP_CELL + (weekCount - 1) * HEATMAP_GAP;
  const minRowWidth = HEATMAP_LABEL_OFFSET + minColumnsWidth;
  const availableForCells =
    containerWidth - HEATMAP_LABEL_OFFSET - (weekCount - 1) * HEATMAP_GAP;
  const cellSize =
    containerWidth > 0
      ? Math.min(
          MAX_HEATMAP_CELL,
          Math.max(MIN_HEATMAP_CELL, availableForCells / weekCount)
        )
      : MIN_HEATMAP_CELL;
  const columnsWidth = weekCount * cellSize + (weekCount - 1) * HEATMAP_GAP;
  return { cellSize, columnsWidth, minRowWidth };
}

const weekdayIds = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const EN_MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const EMPTY_ACTS: Activity[] = [];

interface HeatmapProps {
  activities: Activity[];
  year: number;
  filter: SportFilter;
  onSelectActivity?: (a: Activity | null) => void;
}

type DisplayType = 'Run' | 'Ride' | 'Hike' | 'Training';

function toDisplayType(type: string): DisplayType {
  if (type === 'Run') return 'Run';
  if (type === 'Ride') return 'Ride';
  if (type === 'Hike') return 'Hike';
  return 'Training';
}

const TYPE_PALETTES: Record<string, string[]> = {
  Run: ['#fed7aa', '#fb923c', '#f97316', '#ea580c'],
  Ride: ['#bfdbfe', '#60a5fa', '#3b82f6', '#2563eb'],
  Hike: ['#bbf7d0', '#4ade80', '#22c55e', '#16a34a'],
  Training: ['#fce7f3', '#f9a8d4', '#ec4899', '#db2777'],
};

const LIGHT_TYPE_PALETTES: Record<string, string[]> = {
  Run: ['#cfe2ee', '#84b0cc', '#3580a8', '#0c4a6e'],
  Ride: ['#d3e2ee', '#8ab0ca', '#467ea2', '#234f70'],
  Hike: ['#d6e5dc', '#94bba5', '#578e73', '#2e5c46'],
  Training: ['#e3e1ea', '#b9b4cb', '#7d7599', '#4b4368'],
};

const TYPE_LABELS: Record<string, { zh: string; en: string }> = {
  Run: { zh: '跑步', en: 'Run' },
  Ride: { zh: '骑行', en: 'Ride' },
  Hike: { zh: '徒步', en: 'Hike' },
  Training: { zh: '训练', en: 'Training' },
  WeightTraining: { zh: '力量训练', en: 'Weight Training' },
  Workout: { zh: '综合训练', en: 'Workout' },
  StairStepper: { zh: '楼梯机', en: 'Stair Stepper' },
  WaterSport: { zh: '水上运动', en: 'Water Sport' },
};

function emptyCellColor(dark: boolean): string {
  return dark
    ? 'var(--color-border)'
    : 'color-mix(in srgb, var(--color-border) 28%, var(--color-card))';
}

function getColor(
  distance: number,
  max: number,
  filter: SportFilter,
  dark: boolean
): string {
  if (distance === 0) return emptyCellColor(dark);
  const level = Math.ceil(Math.min(distance / max, 1) * 4);
  const palettes = dark ? TYPE_PALETTES : LIGHT_TYPE_PALETTES;
  const palette =
    filter === 'all'
      ? dark
        ? ['#eef2bd', '#dce68a', '#b7c64b', '#879629']
        : palettes.Run
      : (palettes[filter] ?? palettes.Run);
  return palette[level - 1] ?? palette[0];
}

function getColorAll(
  typeRatio: number,
  displayType: string,
  dark: boolean
): string {
  if (typeRatio === 0) return emptyCellColor(dark);
  const level = Math.ceil(Math.min(typeRatio, 1) * 4);
  const palettes = dark ? TYPE_PALETTES : LIGHT_TYPE_PALETTES;
  const palette = palettes[displayType] ?? palettes.Training;
  return palette[level - 1] ?? palette[0];
}

interface DayCell {
  date: string;
  distance: number;
  rawDistanceKm: string;
  timeSecs: number;
  activities: Activity[];
  domType: DisplayType;
  typeRatio: number;
  titleText: string;
}

interface BuiltYearGrid {
  year: number;
  grid: DayCell[][];
  max: number;
  monthPositions: { label: string; weekIdx: number }[];
  presentTypes: Set<DisplayType>;
  dayLookup: Map<string, Activity[]>;
  stats: {
    count: number;
    distance: number;
    time: number;
    pace: number;
  };
}

const yearGridCache = new WeakMap<Activity[], Map<string, BuiltYearGrid>>();

function getCachedYearGrid(
  activities: Activity[],
  yr: number,
  isAll: boolean
): BuiltYearGrid {
  let byKey = yearGridCache.get(activities);
  if (!byKey) {
    byKey = new Map();
    yearGridCache.set(activities, byKey);
  }
  const cacheKey = `${yr}:${isAll ? 1 : 0}`;
  const cached = byKey.get(cacheKey);
  if (cached) return cached;

  const built = buildYearGrid(activities, yr, isAll);
  byKey.set(cacheKey, built);
  return built;
}

function buildYearGrid(
  activities: Activity[],
  yr: number,
  isAll: boolean
): BuiltYearGrid {
  const idx = getActivityIndex(activities);
  const yearActivities = idx.byYear.get(yr) ?? EMPTY_ACTS;

  const totalDays = isLeapYear(yr) ? 366 : 365;
  const jan1Epoch = civilToEpochDay(yr, 0, 1);
  const startDay = weekdayFromEpochDay(jan1Epoch);

  const dayDist = new Float64Array(totalDays);
  const dayRawDist = new Float64Array(totalDays);
  const dayTime = new Float64Array(totalDays);
  const dayMaxActDist = new Float64Array(totalDays);
  const dayDomType: (DisplayType | undefined)[] = new Array(totalDays);
  const dayActsArr: (Activity[] | undefined)[] = new Array(totalDays);
  const presentTypes = new Set<DisplayType>();

  let totalDist = 0;
  let totalTime = 0;
  let runDistance = 0;
  let runTime = 0;

  // Month start day-of-year offsets
  const monthStartDoy = new Int16Array(12);
  let accDoy = 0;
  for (let m = 0; m < 12; m++) {
    monthStartDoy[m] = accDoy;
    accDoy += daysInMonth(yr, m);
  }

  for (let i = 0; i < yearActivities.length; i++) {
    const a = yearActivities[i];
    const secs = getActivityMovingSeconds(a);
    const dist = a.distance;
    totalDist += dist;
    totalTime += secs;

    const dt = toDisplayType(a.type);
    presentTypes.add(dt);

    if (a.type === 'Run') {
      runDistance += dist;
      runTime += secs;
    }

    const m0 = parseMonth(a.start_date_local);
    const d = parseDay(a.start_date_local);
    const doy = monthStartDoy[m0] + (d - 1);
    if (doy < 0 || doy >= totalDays) continue;

    dayDist[doy] += dist > 0 ? dist : 1;
    if (dist > 0) dayRawDist[doy] += dist;
    dayTime[doy] += secs;

    if (!dayActsArr[doy]) {
      dayActsArr[doy] = [a];
      dayMaxActDist[doy] = dist;
      dayDomType[doy] = dt;
    } else {
      dayActsArr[doy]!.push(a);
      if (dist > dayMaxActDist[doy]) {
        dayMaxActDist[doy] = dist;
        dayDomType[doy] = dt;
      }
    }
  }

  const avgPace = runTime > 0 && runDistance > 0 ? runDistance / runTime : 0;

  // Compute maxVal and per-type max in a single scan of 365 days
  const typeMaxMap: Record<DisplayType, number> = {
    Run: 1,
    Ride: 1,
    Hike: 1,
    Training: 1,
  };
  let maxVal = 1;
  for (let d = 0; d < totalDays; d++) {
    const dd = dayDist[d];
    if (dd > maxVal) maxVal = dd;
    if (isAll && dayActsArr[d]) {
      const dom = dayDomType[d]!;
      const val = dom === 'Training' ? dayTime[d] : dayRawDist[d];
      if (val > typeMaxMap[dom]) typeMaxMap[dom] = val;
    }
  }

  const numWeeks = Math.floor((totalDays - 1 + startDay) / 7) + 1;
  const grid: DayCell[][] = new Array(numWeeks);
  for (let w = 0; w < numWeeks; w++) grid[w] = [];

  const monthPositions: { label: string; weekIdx: number }[] = [];
  const dayLookup = new Map<string, Activity[]>();

  let doy = 0;
  for (let m0 = 0; m0 < 12; m0++) {
    const monthNum = m0 + 1;
    const monthStr = monthNum < 10 ? `0${monthNum}` : String(monthNum);
    const dim = daysInMonth(yr, m0);
    monthPositions.push({
      label: String(monthNum),
      weekIdx: Math.floor((doy + startDay) / 7),
    });

    for (let dayNum = 1; dayNum <= dim; dayNum++, doy++) {
      const weekIdx = Math.floor((doy + startDay) / 7);
      const key = `${yr}-${monthStr}-${dayNum < 10 ? '0' : ''}${dayNum}`;
      const acts = dayActsArr[doy] ?? EMPTY_ACTS;
      const dist = dayDist[doy];
      const timeSecs = dayTime[doy];
      const domType: DisplayType = dayDomType[doy] ?? 'Training';
      const typeValue = domType === 'Training' ? timeSecs : dayRawDist[doy];
      const typeRatio = acts.length > 0 ? typeValue / typeMaxMap[domType] : 0;
      const rawKm = (dayRawDist[doy] / 1000).toFixed(1);
      const titleText =
        acts.length === 0
          ? key
          : domType === 'Training'
            ? `${key}: ${Math.round(timeSecs / 60)}min`
            : `${key}: ${rawKm} km`;

      if (acts.length > 0) dayLookup.set(key, acts);

      grid[weekIdx].push({
        date: key,
        distance: dist,
        rawDistanceKm: rawKm,
        timeSecs,
        activities: acts,
        domType,
        typeRatio,
        titleText,
      });
    }
  }

  return {
    year: yr,
    grid,
    max: maxVal,
    monthPositions,
    presentTypes,
    dayLookup,
    stats: {
      count: yearActivities.length,
      distance: totalDist,
      time: totalTime,
      pace: avgPace,
    },
  };
}

export const ContributionHeatmap = memo(function ContributionHeatmap({
  activities,
  year: defaultYear,
  filter,
  onSelectActivity,
}: HeatmapProps) {
  const { t, locale } = useLocale();
  const { dark } = useTheme();
  const allYears = useMemo(() => getAvailableYears(activities), [activities]);
  const [selectedYear, setSelectedYear] = useState<number | 'all'>(defaultYear);
  const [lastSpecificYear, setLastSpecificYear] = useState<number>(defaultYear);
  const [previousDefaultYear, setPreviousDefaultYear] = useState(defaultYear);
  const [yearWindowEnd, setYearWindowEnd] = useState(
    Math.min(MAX_VISIBLE_YEARS - 1, allYears.length - 1)
  );
  const captureRef = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
  const [exportUrl, setExportUrl] = useState('');
  const [dayActivities, setDayActivities] = useState<Activity[]>([]);
  const [gridWidth, setGridWidth] = useState(0);
  const gridWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = gridWrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width > 0) {
        setGridWidth((prev) => (Math.abs(prev - width) > 0.5 ? width : prev));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  if (previousDefaultYear !== defaultYear) {
    setPreviousDefaultYear(defaultYear);
    setSelectedYear(defaultYear);
    setLastSpecificYear(defaultYear);
    setDayActivities([]);
    setExportUrl('');
    setExportMessage('');
    const index = allYears.indexOf(defaultYear);
    if (index >= 0)
      setYearWindowEnd(
        Math.min(allYears.length - 1, Math.max(MAX_VISIBLE_YEARS - 1, index))
      );
  }

  const isAll = filter === 'all';

  const yearData = useMemo(() => {
    if (selectedYear === 'all') {
      return allYears.map((yr) => getCachedYearGrid(activities, yr, isAll));
    }
    return [getCachedYearGrid(activities, selectedYear, isAll)];
  }, [activities, selectedYear, allYears, isAll]);

  // Delegated click handler — 1 handler instead of 5,475 per-button closures!
  const handleGridClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const btn = (event.target as Element | null)?.closest?.(
        'button[data-day]'
      ) as HTMLButtonElement | null;
      if (!btn || btn.disabled) return;
      const dateKey = btn.dataset.day;
      const yearNum = Number(btn.dataset.yr);
      if (!dateKey) return;
      const row = yearData.find((d) => d.year === yearNum);
      const acts = row?.dayLookup.get(dateKey);
      if (!acts || acts.length === 0) return;
      setDayActivities(acts);
      if (acts.length === 1) onSelectActivity?.(acts[0]);
    },
    [yearData, onSelectActivity]
  );

  const dayLabels =
    locale === 'zh'
      ? ['', '一', '', '三', '', '五', '']
      : ['', 'M', '', 'W', '', 'F', ''];

  const presentDisplayTypes = useMemo(() => {
    if (!isAll) return [];
    const merged = new Set<DisplayType>();
    for (let i = 0; i < yearData.length; i++) {
      for (const tp of yearData[i].presentTypes) merged.add(tp);
    }
    return (['Run', 'Ride', 'Hike', 'Training'] as const).filter((tp) =>
      merged.has(tp)
    );
  }, [yearData, isAll]);

  const heatmapTitle =
    filter === 'Run'
      ? locale === 'zh'
        ? '跑步热力图'
        : 'Run Heatmap'
      : t('heatmapTitle');

  const handleSelectYear = (yr: number | 'all') => {
    setExportUrl('');
    setExportMessage('');
    setSelectedYear(yr);
    setDayActivities([]);
    if (typeof yr === 'number') {
      setLastSpecificYear(yr);
      const index = allYears.indexOf(yr);
      if (index >= 0) {
        setYearWindowEnd((prev) => {
          const start = Math.max(0, prev - MAX_VISIBLE_YEARS + 1);
          if (index >= start && index <= prev) return prev;
          return Math.min(
            allYears.length - 1,
            Math.max(MAX_VISIBLE_YEARS - 1, index)
          );
        });
      }
    }
  };

  const handleAllClick = () => {
    if (selectedYear !== 'all') {
      handleSelectYear('all');
      return;
    }
    const target = allYears.includes(lastSpecificYear)
      ? lastSpecificYear
      : (allYears[0] ?? defaultYear);
    handleSelectYear(target);
  };

  const yearWindowStart = Math.max(0, yearWindowEnd - MAX_VISIBLE_YEARS + 1);
  const visibleYears = allYears.slice(yearWindowStart, yearWindowEnd + 1);
  const canScrollLeft = yearWindowStart > 0;
  const canScrollRight = yearWindowEnd < allYears.length - 1;

  const shiftWindow = (dir: -1 | 1) => {
    setExportUrl('');
    setExportMessage('');
    setYearWindowEnd((prev) =>
      Math.min(Math.max(prev + dir, MAX_VISIBLE_YEARS - 1), allYears.length - 1)
    );
  };

  const handleExport = async () => {
    if (!captureRef.current || exporting) return;
    setExporting(true);
    setExportMessage('');
    try {
      setExportUrl(
        await exportCard(captureRef.current, `heatmap-${selectedYear}.png`)
      );
      setExportMessage(locale === 'zh' ? '图片已生成' : 'Image ready');
    } catch (err) {
      console.error('Export failed:', err);
      setExportMessage(
        locale === 'zh' ? '导出失败，请重试' : 'Export failed. Please retry.'
      );
    } finally {
      setExporting(false);
    }
  };

  const allStats = useMemo(() => {
    if (selectedYear !== 'all') return null;
    let count = 0;
    let distance = 0;
    let time = 0;
    for (let i = 0; i < yearData.length; i++) {
      count += yearData[i].stats.count;
      distance += yearData[i].stats.distance;
      time += yearData[i].stats.time;
    }
    return { count, distance, time };
  }, [yearData, selectedYear]);

  const emptyColor = emptyCellColor(dark);

  return (
    <div
      ref={captureRef}
      role="region"
      aria-label={heatmapTitle}
      className="heatmap-card overflow-x-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] p-5"
    >
      {/* Header */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{heatmapTitle}</h2>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={selectedYear === 'all'}
            title={
              selectedYear === 'all'
                ? locale === 'zh'
                  ? `返回 ${lastSpecificYear}`
                  : `Back to ${lastSpecificYear}`
                : locale === 'zh'
                  ? '查看全部年份'
                  : 'Show all years'
            }
            onClick={handleAllClick}
            className={`rounded px-2.5 py-1 text-xs font-medium ${
              selectedYear === 'all'
                ? 'bg-[var(--color-accent)] text-[var(--color-on-accent)]'
                : 'text-[var(--color-muted)] hover:text-[var(--color-text)]'
            }`}
          >
            {locale === 'zh' ? '全部' : 'ALL'}
          </button>

          <span className="h-3 w-px bg-[var(--color-border)]" />

          <button
            type="button"
            aria-label={
              locale === 'zh' ? '较新的热力图年份' : 'Newer heatmap years'
            }
            onClick={() => shiftWindow(-1)}
            disabled={!canScrollLeft}
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--color-muted)] transition-all hover:text-[var(--color-text)] disabled:cursor-not-allowed disabled:opacity-20"
          >
            <svg
              className="h-3 w-3"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M15 19l-7-7 7-7"
              />
            </svg>
          </button>

          {visibleYears.map((y) => (
            <button
              type="button"
              key={y}
              aria-pressed={selectedYear === y}
              onClick={() => handleSelectYear(y)}
              className={`rounded px-2.5 py-1 text-xs font-medium ${
                selectedYear === y
                  ? 'bg-[var(--color-accent)] text-[var(--color-on-accent)]'
                  : 'text-[var(--color-muted)] hover:text-[var(--color-text)]'
              }`}
            >
              {y}
            </button>
          ))}

          <button
            type="button"
            aria-label={
              locale === 'zh' ? '较早的热力图年份' : 'Older heatmap years'
            }
            onClick={() => shiftWindow(1)}
            disabled={!canScrollRight}
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--color-muted)] transition-all hover:text-[var(--color-text)] disabled:cursor-not-allowed disabled:opacity-20"
          >
            <svg
              className="h-3 w-3"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9 5l7 7-7 7"
              />
            </svg>
          </button>

          <span className="h-3 w-px bg-[var(--color-border)]" />

          <button
            type="button"
            onClick={handleExport}
            disabled={exporting}
            data-export-hidden
            aria-label={locale === 'zh' ? '导出图片' : 'Export as image'}
            className="flex h-6 w-6 items-center justify-center rounded text-[var(--color-muted)] transition-all hover:text-[var(--color-text)] disabled:opacity-50"
            title={locale === 'zh' ? '导出图片' : 'Export as image'}
          >
            {exporting ? (
              <svg
                className="h-3.5 w-3.5 animate-spin"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
            ) : (
              <svg
                className="h-3.5 w-3.5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                />
              </svg>
            )}
          </button>
        </div>
      </div>

      <p
        data-export-hidden
        className="heatmap-scroll-hint mb-2 text-xs text-[var(--color-muted)]"
      >
        {locale === 'zh' ? '左右滑动查看全年' : 'Swipe to see the full year'}
      </p>

      {/* Year grid(s) with single delegated click handler */}
      <div ref={gridWrapRef} className="w-full" onClick={handleGridClick}>
        <div
          className={
            selectedYear === 'all' ? 'heatmap-all-years space-y-8' : 'space-y-6'
          }
          key={String(selectedYear)}
        >
          {yearData.map(
            ({ year: yr, grid, max, monthPositions, stats }, idx) => {
              const { cellSize, columnsWidth, minRowWidth } =
                getHeatmapGridMetrics(gridWidth, grid.length);
              const rowStyle = {
                minWidth: `${minRowWidth}px`,
                animationDelay: `${idx * 60}ms`,
                '--hm-cell': `${cellSize}px`,
              } as CSSProperties;

              return (
                <div key={yr} className="heatmap-year-row" style={rowStyle}>
                  {selectedYear === 'all' && (
                    <div className="mb-2 flex items-center gap-2">
                      <span className="text-xs font-semibold text-[var(--color-accent)]">
                        {yr}
                      </span>
                      <span className="text-xs text-[var(--color-muted)]">
                        {stats.count} {locale === 'zh' ? '次' : 'sessions'} ·{' '}
                        {formatDistance(stats.distance)} km
                      </span>
                    </div>
                  )}
                  <div
                    className="relative ml-[19px]"
                    style={{ width: `${columnsWidth}px`, height: '18px' }}
                  >
                    {monthPositions.map((m) => (
                      <div
                        key={m.label}
                        className="absolute top-0 text-xs whitespace-nowrap text-[var(--color-muted)]"
                        style={{
                          left: `${m.weekIdx * (cellSize + HEATMAP_GAP)}px`,
                        }}
                      >
                        {locale === 'zh'
                          ? `${m.label}月`
                          : EN_MONTH_SHORT[Number(m.label) - 1]}
                      </div>
                    ))}
                  </div>
                  <div className="mt-1 flex gap-[3px]">
                    <div className="mr-1 flex flex-col gap-[3px]">
                      {dayLabels.map((d, i) => (
                        <div
                          key={weekdayIds[i]}
                          className="flex w-3 items-center justify-center text-[10px] text-[var(--color-muted)]"
                          style={{ height: 'var(--hm-cell)' }}
                        >
                          {d}
                        </div>
                      ))}
                    </div>
                    {grid.map((week, weekIdx) => (
                      <div
                        key={week[0].date}
                        className="flex flex-col gap-[3px]"
                        style={{ width: 'var(--hm-cell)' }}
                      >
                        {weekIdx === 0 &&
                          Array.from({ length: 7 - week.length }, (_, i) => (
                            <div
                              key={`pad-${i}`}
                              className="heatmap-day shrink-0"
                            />
                          ))}
                        {week.map((day) => {
                          const bgColor =
                            day.distance === 0
                              ? emptyColor
                              : isAll
                                ? getColorAll(day.typeRatio, day.domType, dark)
                                : getColor(day.distance, max, filter, dark);
                          return (
                            <button
                              type="button"
                              disabled={!day.activities.length}
                              data-day={
                                day.activities.length ? day.date : undefined
                              }
                              data-yr={day.activities.length ? yr : undefined}
                              aria-label={day.titleText}
                              key={day.date}
                              className="heatmap-day shrink-0 rounded-sm transition-colors hover:ring-1 hover:ring-[var(--color-muted)]"
                              style={{ backgroundColor: bgColor }}
                              title={day.titleText}
                            />
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              );
            }
          )}
        </div>
      </div>

      {exportMessage && (
        <p
          role="status"
          data-export-hidden
          className="mt-3 text-xs text-[var(--color-muted)]"
        >
          {exportMessage}
          {exportUrl && (
            <a
              href={exportUrl}
              download={`heatmap-${selectedYear}.png`}
              className="ml-3 underline"
            >
              {locale === 'zh' ? '下载图片' : 'Download image'}
            </a>
          )}
        </p>
      )}
      {dayActivities.length > 0 && (
        <div
          data-export-hidden
          className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--color-border)] pt-3"
        >
          <span className="text-xs text-[var(--color-muted)]">
            {dayActivities[0].start_date_local.slice(0, 10)}
          </span>
          {dayActivities.map((activity) => (
            <button
              type="button"
              key={activity.run_id}
              className="rounded-md border border-[var(--color-border)] px-2 text-xs hover:bg-[var(--color-bg)]"
              onClick={() => onSelectActivity?.(activity)}
            >
              {activity.start_date_local.slice(11, 16)} · {activity.name} ·{' '}
              {(activity.distance / 1000).toFixed(1)} km
            </button>
          ))}
          <button
            type="button"
            aria-label={
              locale === 'zh' ? '关闭当日活动' : 'Close daily activities'
            }
            className="px-2 text-sm"
            onClick={() => setDayActivities([])}
          >
            ×
          </button>
        </div>
      )}

      {/* Legend */}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {isAll ? (
          presentDisplayTypes.map((tp) => (
            <span
              key={tp}
              className="flex items-center gap-1.5 text-[11px] text-[var(--color-muted)]"
            >
              <span className="flex gap-[2px]">
                {(dark ? TYPE_PALETTES : LIGHT_TYPE_PALETTES)[tp].map((c) => (
                  <span
                    key={c}
                    className="inline-block h-2.5 w-2.5 rounded-sm"
                    style={{ backgroundColor: c }}
                  />
                ))}
              </span>
              {TYPE_LABELS[tp]?.[locale] ?? tp}
            </span>
          ))
        ) : (
          <>
            <span className="text-xs text-[var(--color-muted)]">
              {t('less')}
            </span>
            {[0.1, 0.35, 0.6, 0.82, 1].map((ratio) => (
              <div
                key={ratio}
                className="h-3 w-3 rounded-sm"
                style={{
                  backgroundColor: getColor(
                    ratio * (yearData[0]?.max || 1),
                    yearData[0]?.max || 1,
                    filter,
                    dark
                  ),
                }}
              />
            ))}
            <span className="text-xs text-[var(--color-muted)]">
              {t('more')}
            </span>
          </>
        )}
      </div>

      {/* Stats row */}
      {selectedYear === 'all'
        ? allStats && (
            <div className="mt-4 flex items-center justify-end gap-4 border-t border-[var(--color-border)] pt-4 text-sm text-[var(--color-muted)]">
              <span className="mr-auto text-xs text-[var(--color-muted)]">
                {locale === 'zh' ? '全部年份汇总' : 'All-time total'}
              </span>
              <span className="flex items-center gap-1 font-mono">
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M13 10V3L4 14h7v7l9-11h-7z"
                  />
                </svg>
                {allStats.count} {locale === 'zh' ? '次' : 'sessions'}
              </span>
              <span className="flex items-center gap-1 font-mono">
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
                {(allStats.time / 3600).toFixed(0)}h
              </span>
              <span className="flex items-center gap-1 font-mono">
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6"
                  />
                </svg>
                {formatDistance(allStats.distance)} km
              </span>
            </div>
          )
        : yearData[0] && (
            <div className="mt-4 flex items-center justify-end gap-4 border-t border-[var(--color-border)] pt-4 text-sm text-[var(--color-muted)]">
              <span className="flex items-center gap-1 font-mono">
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M13 10V3L4 14h7v7l9-11h-7z"
                  />
                </svg>
                {yearData[0].stats.count} {locale === 'zh' ? '次' : 'sessions'}
              </span>
              <span className="flex items-center gap-1 font-mono">
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
                {(yearData[0].stats.time / 3600).toFixed(0)}h
              </span>
              <span className="flex items-center gap-1 font-mono">
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6"
                  />
                </svg>
                {formatDistance(yearData[0].stats.distance)} km
              </span>
              {filter === 'Run' && yearData[0].stats.pace > 0 && (
                <span className="flex items-center gap-1 font-mono">
                  <svg
                    className="h-3.5 w-3.5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z"
                    />
                  </svg>
                  {formatPace(yearData[0].stats.pace)}
                </span>
              )}
            </div>
          )}
    </div>
  );
});
