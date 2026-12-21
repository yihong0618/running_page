import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { exportCard } from '../utils/exportCard';
import { RouteMap } from './RouteMap';
import { RouteLoadError } from './RouteLoadError';
import type { Activity } from '../types';
import {
  getAvailableYears,
  formatDistance,
  formatPace,
  useActivityPolylines,
} from '../hooks/useActivities';
import {
  filterActivities,
  getActivityIndex,
  getActivityMovingSeconds,
  parseDateToSeconds,
} from '../core/activityIndex';
import { clusterTracks } from '../core/clusterTracks';
import { renderTrackSVGPoints } from '../core/polyline';
import { useLocale } from '../hooks/useLocale';

type SportType = string;
const trackPlaceholders = Array.from({ length: 40 }, (_, id) => ({
  id,
  delay: id * 20,
}));

interface TracksPageProps {
  activities: Activity[];
  filter: string;
  dark?: boolean;
  onBack: () => void;
  onSelectActivity?: (a: Activity | null) => void;
}

const TrackThumb = memo(function TrackThumb({
  activity,
  color,
  selected,
  dark,
  onClick,
}: {
  activity: Activity;
  color: string;
  selected: boolean;
  dark: boolean;
  onClick: (activity: Activity) => void;
}) {
  const size = 80;
  const points = useMemo(
    () =>
      activity.summary_polyline
        ? renderTrackSVGPoints(activity.summary_polyline, size)
        : '',
    [activity.summary_polyline]
  );
  if (!points) return null;
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`${activity.start_date_local.slice(0, 16)} · ${activity.name} · ${(activity.distance / 1000).toFixed(1)} km`}
      className={`track-thumb group relative block cursor-pointer rounded transition-all ${selected ? 'ring-2 ring-[var(--color-accent)] ring-inset' : ''}`}
      onClick={() => onClick(activity)}
      title={`${activity.name} — ${(activity.distance / 1000).toFixed(1)} km`}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className={`block transition-opacity ${
          selected || !dark
            ? 'opacity-100 group-hover:opacity-100'
            : 'opacity-60 group-hover:opacity-100'
        }`}
      >
        <polyline
          points={points}
          fill="none"
          stroke={color}
          strokeWidth={selected ? '2' : dark ? '1.5' : '1.75'}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
});

const TRACK_COLORS = {
  dark: {
    Run: '#f97316',
    RunLong: '#ef4444',
    Walk: '#22c55e',
    Workout: '#4dd2ff',
    Other: '#4dd2ff',
  },
  light: {
    Run: '#2f6f8f',
    RunLong: '#0c4a6e',
    Walk: '#4d8a6d',
    Workout: '#64748b',
    Other: '#64748b',
  },
} as const;

function getTrackColors(dark: boolean) {
  return dark ? TRACK_COLORS.dark : TRACK_COLORS.light;
}

function getColor(a: Activity, dark: boolean): string {
  const colors = getTrackColors(dark);
  if (a.type === 'Run') {
    return a.distance >= 20000 ? colors.RunLong : colors.Run;
  }
  return (
    colors[a.type as keyof typeof colors] ??
    (a.type === 'Workout' ? colors.Workout : colors.Other)
  );
}

const clusterCache = new WeakMap<
  Activity[],
  { representative: Activity; count: number }[]
>();

export function TracksPage({
  activities,
  onBack,
  dark,
  onSelectActivity,
}: TracksPageProps) {
  const { locale } = useLocale();
  const isDark = dark !== false;
  const { ready: polylinesReady, error: routeError } = useActivityPolylines();
  const trackColors = getTrackColors(isDark);
  const actIndex = getActivityIndex(activities);
  const allYears = useMemo(() => getAvailableYears(activities), [activities]);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [sportFilter, setSportFilter] = useState<SportType | null>(null);
  const [selectedActivity, setSelectedActivity] = useState<Activity | null>(
    null
  );
  const [sortBy, setSortBy] = useState<'date' | 'distance'>('date');

  const captureRef = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
  const [exportUrl, setExportUrl] = useState('');
  const previewRef = useRef<HTMLDivElement>(null);

  const MAX_YEARS = 10;
  const [yearPage, setYearPage] = useState(0);
  const totalYearPages = Math.ceil(allYears.length / MAX_YEARS);
  const visibleYears = allYears.slice(
    yearPage * MAX_YEARS,
    yearPage * MAX_YEARS + MAX_YEARS
  );

  const hasSport = (t: SportType) => actIndex.availableTypes.has(t);

  const base = useMemo(
    () =>
      filterActivities(
        activities,
        (sportFilter ?? 'all') as 'all' | 'Run',
        selectedYear
      ),
    [activities, selectedYear, sportFilter]
  );

  const withPolyline = useMemo(() => {
    if (!polylinesReady) return [];
    const out: Activity[] = [];
    for (let i = 0; i < base.length; i++) {
      const a = base[i];
      if (a.summary_polyline && a.summary_polyline.length > 20) out.push(a);
    }
    return out;
  }, [base, polylinesReady]);

  const { totalDist, totalTime, avgPace } = useMemo(() => {
    let totalDist = 0;
    let totalTime = 0;
    let paceDist = 0;
    let paceTime = 0;
    for (let i = 0; i < base.length; i++) {
      const activity = base[i];
      const secs = getActivityMovingSeconds(activity);
      totalDist += activity.distance;
      totalTime += secs;
      if (sportFilter === null ? activity.type === 'Run' : true) {
        if (activity.distance > 0 && secs > 0) {
          paceDist += activity.distance;
          paceTime += secs;
        }
      }
    }
    return {
      totalDist,
      totalTime,
      avgPace: paceTime > 0 ? paceDist / paceTime : 0,
    };
  }, [base, sportFilter]);

  const clustering = !polylinesReady;
  const clusteredTracks = useMemo(() => {
    if (!polylinesReady) return [];
    const cached = clusterCache.get(withPolyline);
    if (cached) return cached;
    const rawClusters = clusterTracks(withPolyline);
    const resolved = rawClusters.map(({ index, count }) => ({
      representative: withPolyline[index],
      count,
    }));
    clusterCache.set(withPolyline, resolved);
    return resolved;
  }, [withPolyline, polylinesReady]);

  // clusterTracks returns groups sorted newest-first
  const sortedTracks = useMemo(() => {
    if (sortBy === 'date') return clusteredTracks;
    return [...clusteredTracks].sort(
      (a, b) =>
        b.representative.distance - a.representative.distance ||
        parseDateToSeconds(b.representative.start_date_local) -
          parseDateToSeconds(a.representative.start_date_local)
    );
  }, [clusteredTracks, sortBy]);

  const selectedIdRef = useRef<number | null>(null);
  useEffect(() => {
    selectedIdRef.current = selectedActivity?.run_id ?? null;
  }, [selectedActivity]);

  const handleSelectTrack = useCallback(
    (a: Activity) => {
      const next = selectedIdRef.current === a.run_id ? null : a;
      setSelectedActivity(next);
      onSelectActivity?.(next);
      if (next && window.matchMedia('(max-width: 1023px)').matches) {
        requestAnimationFrame(() =>
          previewRef.current?.scrollIntoView({
            block: 'start',
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)')
              .matches
              ? 'instant'
              : 'smooth',
          })
        );
      }
    },
    [onSelectActivity]
  );

  const selectedSeconds = selectedActivity
    ? getActivityMovingSeconds(selectedActivity)
    : 0;
  const selectedDurationLabel = `${Math.floor(selectedSeconds / 3600) ? Math.floor(selectedSeconds / 3600) + 'h ' : ''}${Math.floor((selectedSeconds % 3600) / 60)}m`;

  const allSportTabs: { label: string; value: SportType; color: string }[] = [
    {
      label: locale === 'zh' ? '跑步' : 'Run',
      value: 'Run',
      color: trackColors.Run,
    },
    {
      label: locale === 'zh' ? '步行' : 'Walk',
      value: 'Walk',
      color: trackColors.Walk,
    },
    {
      label: locale === 'zh' ? '训练' : 'Workout',
      value: 'Workout',
      color: trackColors.Workout,
    },
  ];

  const changeYearPage = (nextPage: number) => {
    const clamped = Math.max(0, Math.min(totalYearPages - 1, nextPage));
    const nextVisible = allYears.slice(
      clamped * MAX_YEARS,
      clamped * MAX_YEARS + MAX_YEARS
    );
    setYearPage(clamped);
    setExportUrl('');
    setExportMessage('');
    if (selectedYear !== null && !nextVisible.includes(selectedYear)) {
      setSelectedYear(null);
      setSelectedActivity(null);
      onSelectActivity?.(null);
    }
  };

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-5 sm:px-6 sm:py-6">
      {/* Top bar: back + title */}
      <div className="mb-5 flex items-center gap-4">
        <button
          type="button"
          onClick={onBack}
          className="flex shrink-0 items-center gap-1.5 text-sm text-[var(--color-muted)] transition-colors hover:text-[var(--color-text)]"
        >
          <svg
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M10 19l-7-7m0 0l7-7m-7 7h18"
            />
          </svg>
          {locale === 'zh' ? '返回' : 'Back'}
        </button>
        <h1 className="shrink-0 text-lg font-bold">
          {locale === 'zh' ? '轨迹墙' : 'Track Wall'}
        </h1>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[340px_1fr]">
        {/* Left: stats + map */}
        <div
          ref={previewRef}
          className="flex scroll-mt-28 flex-col gap-4 lg:sticky lg:top-24"
        >
          <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] p-4">
            <p className="mb-3 text-[10px] tracking-wider text-[var(--color-muted)] uppercase">
              {selectedYear ?? (locale === 'zh' ? '全部' : 'Total')}
            </p>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-1">
              <div>
                <p className="text-[10px] tracking-wider text-[var(--color-muted)] uppercase">
                  {locale === 'zh' ? '活动' : 'Activities'}
                </p>
                <p className="font-mono text-2xl font-bold text-[var(--color-accent)]">
                  {base.length}
                </p>
              </div>
              <div>
                <p className="text-[10px] tracking-wider text-[var(--color-muted)] uppercase">
                  {locale === 'zh' ? '距离' : 'Distance'}
                </p>
                <p className="font-mono text-2xl font-bold">
                  {formatDistance(totalDist)}{' '}
                  <span className="text-sm font-normal text-[var(--color-muted)]">
                    km
                  </span>
                </p>
              </div>
              <div>
                <p className="text-[10px] tracking-wider text-[var(--color-muted)] uppercase">
                  {locale === 'zh' ? '时间' : 'Time'}
                </p>
                <p className="font-mono text-lg font-bold">
                  {Math.floor(totalTime / 3600)}h{' '}
                  {Math.floor((totalTime % 3600) / 60)}m
                </p>
              </div>
              {avgPace > 0 && (
                <div>
                  <p className="text-[10px] tracking-wider text-[var(--color-muted)] uppercase">
                    {locale === 'zh' ? '均配速' : 'Avg Pace'}
                  </p>
                  <p className="font-mono text-lg font-bold">
                    {formatPace(avgPace)}
                  </p>
                </div>
              )}
            </div>
          </div>

          {selectedActivity && (
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] px-4 py-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-[10px] tracking-wider text-[var(--color-muted)] uppercase">
                  {locale === 'zh' ? '已选记录' : 'Selected'}
                </p>
                <button
                  type="button"
                  aria-label={
                    locale === 'zh' ? '清除选中轨迹' : 'Clear selected track'
                  }
                  onClick={() => {
                    setSelectedActivity(null);
                    onSelectActivity?.(null);
                  }}
                  className="text-[var(--color-muted)] transition-colors hover:text-[var(--color-text)]"
                >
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
                      d="M6 18L18 6M6 6l12 12"
                    />
                  </svg>
                </button>
              </div>
              <p className="mb-0.5 truncate text-xs font-semibold">
                {selectedActivity.name}
              </p>
              <p className="mb-2 text-[10px] text-[var(--color-muted)]">
                {selectedActivity.start_date_local
                  .slice(0, 16)
                  .replace('T', ' ')}
              </p>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <p className="text-[9px] tracking-wider text-[var(--color-muted)] uppercase">
                    {locale === 'zh' ? '距离' : 'Distance'}
                  </p>
                  <p className="font-mono text-base leading-tight font-bold">
                    {(selectedActivity.distance / 1000).toFixed(2)}{' '}
                    <span className="text-[10px] font-normal text-[var(--color-muted)]">
                      km
                    </span>
                  </p>
                </div>
                <div>
                  <p className="text-[9px] tracking-wider text-[var(--color-muted)] uppercase">
                    {locale === 'zh' ? '时间' : 'Time'}
                  </p>
                  <p className="font-mono text-base leading-tight font-bold">
                    {selectedDurationLabel}
                  </p>
                </div>
                {selectedActivity.average_speed > 0 && (
                  <div>
                    <p className="text-[9px] tracking-wider text-[var(--color-muted)] uppercase">
                      {locale === 'zh' ? '配速' : 'Pace'}
                    </p>
                    <p className="font-mono text-base leading-tight font-bold">
                      {formatPace(selectedActivity.average_speed)}{' '}
                      <span className="text-[10px] font-normal text-[var(--color-muted)]">
                        /km
                      </span>
                    </p>
                  </div>
                )}
                {selectedActivity.elevation_gain != null &&
                  selectedActivity.elevation_gain > 0 && (
                    <div>
                      <p className="text-[9px] tracking-wider text-[var(--color-muted)] uppercase">
                        {locale === 'zh' ? '爬升' : 'Elev'}
                      </p>
                      <p className="font-mono text-base leading-tight font-bold">
                        {Math.round(selectedActivity.elevation_gain)}{' '}
                        <span className="text-[10px] font-normal text-[var(--color-muted)]">
                          m
                        </span>
                      </p>
                    </div>
                  )}
                {selectedActivity.average_heartrate != null &&
                  selectedActivity.average_heartrate > 0 && (
                    <div>
                      <p className="text-[9px] tracking-wider text-[var(--color-muted)] uppercase">
                        {locale === 'zh' ? '心率' : 'HR'}
                      </p>
                      <p className="font-mono text-base leading-tight font-bold">
                        {Math.round(selectedActivity.average_heartrate)}{' '}
                        <span className="text-[10px] font-normal text-[var(--color-muted)]">
                          bpm
                        </span>
                      </p>
                    </div>
                  )}
              </div>
            </div>
          )}

          <RouteMap
            activities={withPolyline}
            allActivities={activities}
            selectedActivity={selectedActivity}
            dark={dark}
            onClearSelection={() => {
              setSelectedActivity(null);
              onSelectActivity?.(null);
            }}
          />
        </div>

        {/* Right: track grid with year filter inside */}
        <div className="min-w-0">
          <div
            ref={captureRef}
            className="rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] p-4"
          >
            <div className="mb-4 flex flex-wrap items-center gap-1.5 border-b border-[var(--color-border)] pb-3">
              {totalYearPages > 1 && (
                <button
                  type="button"
                  aria-label={locale === 'zh' ? '较新的年份' : 'Newer years'}
                  onClick={() => changeYearPage(yearPage - 1)}
                  disabled={yearPage === 0}
                  className="px-1 text-base leading-none text-[var(--color-muted)] transition-colors hover:text-[var(--color-text)] disabled:opacity-30"
                >
                  ‹
                </button>
              )}
              <button
                type="button"
                aria-pressed={selectedYear === null}
                onClick={() => {
                  setExportUrl('');
                  setExportMessage('');
                  setSelectedYear(null);
                  setSelectedActivity(null);
                  onSelectActivity?.(null);
                }}
                className={`rounded-full px-3 py-1 text-xs font-medium ${selectedYear === null ? 'bg-[var(--color-accent)] text-[var(--color-on-accent)]' : 'text-[var(--color-muted)] hover:text-[var(--color-text)]'}`}
              >
                {locale === 'zh' ? '全部' : 'All'}
              </button>
              {visibleYears.map((yr) => (
                <button
                  type="button"
                  key={yr}
                  aria-pressed={selectedYear === yr}
                  onClick={() => {
                    setExportUrl('');
                    setExportMessage('');
                    setSelectedYear(yr);
                    setSelectedActivity(null);
                    onSelectActivity?.(null);
                  }}
                  className={`rounded-full px-3 py-1 text-xs font-medium ${selectedYear === yr ? 'bg-[var(--color-accent)] text-[var(--color-on-accent)]' : 'text-[var(--color-muted)] hover:text-[var(--color-text)]'}`}
                >
                  {yr}
                </button>
              ))}
              {totalYearPages > 1 && (
                <button
                  type="button"
                  onClick={() => changeYearPage(yearPage + 1)}
                  aria-label={locale === 'zh' ? '较早的年份' : 'Older years'}
                  disabled={yearPage === totalYearPages - 1}
                  className="px-1 text-base leading-none text-[var(--color-muted)] transition-colors hover:text-[var(--color-text)] disabled:opacity-30"
                >
                  ›
                </button>
              )}
              <div className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  aria-pressed={sportFilter === null}
                  onClick={() => {
                    setExportUrl('');
                    setExportMessage('');
                    setSportFilter(null);
                    setSelectedActivity(null);
                    onSelectActivity?.(null);
                  }}
                  className={`rounded-full border px-3 py-1 text-xs font-medium ${sportFilter === null ? 'border-transparent bg-[var(--color-accent)] text-[var(--color-on-accent)]' : 'border-[var(--color-border)] text-[var(--color-muted)] hover:text-[var(--color-text)]'}`}
                >
                  {locale === 'zh' ? '全部' : 'All'}
                </button>
                {allSportTabs
                  .filter((t) => hasSport(t.value))
                  .map(({ label, value, color }) => (
                    <button
                      type="button"
                      key={value}
                      aria-pressed={sportFilter === value}
                      onClick={() => {
                        setExportUrl('');
                        setExportMessage('');
                        setSportFilter(value);
                        setSelectedActivity(null);
                        onSelectActivity?.(null);
                      }}
                      className={`rounded-full border px-3 py-1 text-xs font-medium ${sportFilter === value ? 'border-transparent text-white' : 'border-[var(--color-border)] text-[var(--color-muted)] hover:text-[var(--color-text)]'}`}
                      style={
                        sportFilter === value ? { backgroundColor: color } : {}
                      }
                    >
                      {label}
                    </button>
                  ))}
                <span className="mx-1 h-3 w-px bg-[var(--color-border)]" />
                <button
                  type="button"
                  onClick={async () => {
                    if (!captureRef.current || exporting) return;
                    setExporting(true);
                    setExportMessage('');
                    try {
                      setExportUrl(
                        await exportCard(
                          captureRef.current,
                          `tracks-${selectedYear ?? 'all'}.png`
                        )
                      );
                      setExportMessage(
                        locale === 'zh' ? '图片已生成' : 'Image ready'
                      );
                    } catch (err) {
                      console.error('Export failed:', err);
                      setExportMessage(
                        locale === 'zh'
                          ? '导出失败，请重试'
                          : 'Export failed. Please retry.'
                      );
                    } finally {
                      setExporting(false);
                    }
                  }}
                  data-export-hidden
                  disabled={exporting || clustering || !clusteredTracks.length}
                  className="flex h-6 w-6 items-center justify-center rounded text-[var(--color-muted)] transition-all hover:text-[var(--color-text)] disabled:opacity-50"
                  aria-label={locale === 'zh' ? '导出图片' : 'Export as image'}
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

            {exportMessage && (
              <p
                role="status"
                data-export-hidden
                className="mb-3 text-xs text-[var(--color-muted)]"
              >
                {exportMessage}
                {exportUrl && (
                  <a
                    href={exportUrl}
                    download={`tracks-${selectedYear ?? 'all'}.png`}
                    className="ml-3 underline"
                  >
                    {locale === 'zh' ? '下载图片' : 'Download image'}
                  </a>
                )}
              </p>
            )}
            {routeError ? (
              <RouteLoadError />
            ) : clustering ? (
              <div className="flex flex-wrap gap-1">
                {trackPlaceholders.map((placeholder) => (
                  <div
                    key={placeholder.id}
                    className="h-[80px] w-[80px] animate-pulse rounded bg-[var(--color-border)]"
                    style={{ animationDelay: `${placeholder.delay}ms` }}
                  />
                ))}
              </div>
            ) : clusteredTracks.length === 0 ? (
              <p className="py-8 text-center text-sm text-[var(--color-muted)]">
                {locale === 'zh' ? '暂无轨迹数据' : 'No tracks found'}
              </p>
            ) : (
              <div className="flex flex-wrap gap-1">
                {sortedTracks.map(({ representative: a, count }) => (
                  <div key={a.run_id} className="track-cell relative">
                    <TrackThumb
                      activity={a}
                      color={getColor(a, isDark)}
                      selected={selectedActivity?.run_id === a.run_id}
                      dark={isDark}
                      onClick={handleSelectTrack}
                    />
                    {count > 1 && (
                      <span className="pointer-events-none absolute right-1 bottom-1 rounded bg-[var(--color-bg)]/80 px-1 py-0.5 text-[9px] leading-none font-bold text-[var(--color-muted)]">
                        ×{count}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {!clustering && clusteredTracks.length > 0 && (
              <div className="mt-4 flex flex-wrap items-center gap-4 border-t border-[var(--color-border)] pt-3 text-xs text-[var(--color-muted)]">
                {sportFilter === null || sportFilter === 'Run' ? (
                  <>
                    <span className="flex items-center gap-1.5">
                      <span
                        className="inline-block h-0.5 w-3 rounded"
                        style={{ backgroundColor: trackColors.Run }}
                      />
                      {locale === 'zh' ? '跑步' : 'Run'}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span
                        className="inline-block h-0.5 w-3 rounded"
                        style={{ backgroundColor: trackColors.RunLong }}
                      />
                      {locale === 'zh' ? '跑步 ≥20km' : 'Run ≥20km'}
                    </span>
                  </>
                ) : null}
                {allSportTabs
                  .filter(
                    (tab) =>
                      tab.value !== 'Run' &&
                      hasSport(tab.value) &&
                      (sportFilter === null || sportFilter === tab.value)
                  )
                  .map((tab) => (
                    <span key={tab.value} className="flex items-center gap-1.5">
                      <span
                        className="inline-block h-0.5 w-3 rounded"
                        style={{ backgroundColor: tab.color }}
                      />
                      {tab.label}
                    </span>
                  ))}
                <div className="ml-auto flex items-center gap-1">
                  <span>
                    {clusteredTracks.length}{' '}
                    {locale === 'zh' ? '条路线' : 'routes'}
                  </span>
                  <span className="mx-1.5 text-[var(--color-border)]">·</span>
                  <button
                    type="button"
                    aria-pressed={sortBy === 'date'}
                    onClick={() => setSortBy('date')}
                    className={`transition-colors ${sortBy === 'date' ? 'font-medium text-[var(--color-text)]' : 'hover:text-[var(--color-text)]'}`}
                  >
                    {locale === 'zh' ? '时间' : 'Date'}
                  </button>
                  <span className="text-[var(--color-border)]">/</span>
                  <button
                    type="button"
                    aria-pressed={sortBy === 'distance'}
                    onClick={() => setSortBy('distance')}
                    className={`transition-colors ${sortBy === 'distance' ? 'font-medium text-[var(--color-text)]' : 'hover:text-[var(--color-text)]'}`}
                  >
                    {locale === 'zh' ? '距离' : 'Dist'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
