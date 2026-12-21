import { memo, useMemo, useState } from 'react';
import type { Activity } from '../types';
import { formatDistance } from '../hooks/useActivities';
import {
  daysInMonth as getDaysInMonth,
  getActivityIndex,
  parseDay,
  parseMonth,
  parseYear,
} from '../core/activityIndex';
import { useLocale } from '../hooks/useLocale';

interface CalendarWidgetProps {
  activities: Activity[];
  selectedActivity?: Activity | null;
  onSelectActivity: (activity: Activity | null) => void;
}

const EMPTY_DAY_MAP = new Map<number, Activity[]>();
const ZH_WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const EN_WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const EN_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const CalendarWidget = memo(function CalendarWidget({
  activities,
  selectedActivity,
  onSelectActivity,
}: CalendarWidgetProps) {
  const { locale } = useLocale();
  const zh = locale === 'zh';
  const [today] = useState(() => new Date());

  const idx = getActivityIndex(activities);
  const latest = idx.latest?.start_date_local ?? '';
  const initial = selectedActivity?.start_date_local || latest;

  const [month, setMonth] = useState(() => {
    if (initial) {
      return new Date(parseYear(initial), parseMonth(initial), 1);
    }
    return new Date(today.getFullYear(), today.getMonth(), 1);
  });
  const [day, setDay] = useState<number | null>(() =>
    selectedActivity ? parseDay(selectedActivity.start_date_local) : null
  );
  const [previousSelection, setPreviousSelection] = useState(
    selectedActivity?.run_id
  );
  if (previousSelection !== selectedActivity?.run_id) {
    setPreviousSelection(selectedActivity?.run_id);
    if (selectedActivity) {
      const s = selectedActivity.start_date_local;
      setMonth(new Date(parseYear(s), parseMonth(s), 1));
      setDay(parseDay(s));
    }
  }

  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const monthKey = `${year}-${monthIndex + 1 < 10 ? '0' : ''}${monthIndex + 1}`;

  // Read directly from precomputed monthly index
  const byDay = idx.byMonth.get(monthKey) ?? EMPTY_DAY_MAP;

  const { monthCount, distance } = useMemo(() => {
    let count = 0;
    let dist = 0;
    for (const list of byDay.values()) {
      count += list.length;
      for (let i = 0; i < list.length; i++) dist += list[i].distance;
    }
    return { monthCount: count, distance: dist };
  }, [byDay]);

  const offset = (month.getDay() + 6) % 7;
  const daysInMonth = getDaysInMonth(year, monthIndex);
  const dayActivities = day === null ? [] : (byDay.get(day) ?? []);

  const moveMonth = (delta: number) => {
    setMonth(new Date(year, monthIndex + delta, 1));
    setDay(null);
  };
  const goToDate = (y: number, m0: number) => {
    setMonth(new Date(y, m0, 1));
    setDay(null);
  };

  const monthLabel = zh
    ? `${year}年${monthIndex + 1}月`
    : `${EN_MONTHS[monthIndex]} ${year}`;

  return (
    <section
      aria-label={zh ? '活动日历' : 'Activity calendar'}
      className="w-full min-w-0 rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] p-4"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{monthLabel}</h2>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="rounded px-2 text-sm"
            onClick={() => moveMonth(-1)}
            aria-label={zh ? '上个月' : 'Previous month'}
          >
            ←
          </button>
          <button
            type="button"
            className="rounded px-2 text-sm"
            onClick={() => moveMonth(1)}
            aria-label={zh ? '下个月' : 'Next month'}
          >
            →
          </button>
        </div>
      </div>
      <div className="mb-3 flex items-center gap-2 text-xs text-[var(--color-muted)]">
        <span className="mr-auto">
          {monthCount} {zh ? '次活动' : 'activities'} ·{' '}
          {formatDistance(distance)} km
        </span>
        <button
          type="button"
          className="rounded px-2 hover:bg-[var(--color-bg)]"
          onClick={() => goToDate(today.getFullYear(), today.getMonth())}
        >
          {zh ? '本月' : 'This month'}
        </button>
        {latest && (
          <button
            type="button"
            className="rounded px-2 hover:bg-[var(--color-bg)]"
            onClick={() => goToDate(parseYear(latest), parseMonth(latest))}
          >
            {zh ? '最近活动' : 'Latest'}
          </button>
        )}
      </div>
      <div className="mb-1 grid grid-cols-7 text-center text-xs text-[var(--color-muted)]">
        {(zh ? ZH_WEEKDAYS : EN_WEEKDAYS).map((label) => (
          <span key={label}>{label}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: 42 }, (_, i) => {
          const number = i - offset + 1;
          if (number < 1 || number > daysInMonth)
            return <span key={i} className="h-9" />;
          const list = byDay.get(number);
          const count = list?.length ?? 0;
          let km = 0;
          if (list) {
            for (let k = 0; k < list.length; k++) km += list[k].distance;
            km /= 1000;
          }
          return (
            <button
              key={i}
              type="button"
              disabled={count === 0}
              aria-pressed={day === number}
              aria-label={`${monthKey}-${number < 10 ? '0' : ''}${number} · ${count} ${zh ? '次活动' : 'activities'} · ${km.toFixed(1)} km`}
              className={`calendar-day relative flex h-9 flex-col items-center justify-center rounded-md text-xs ${count > 0 ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent)] hover:bg-[var(--color-accent)]/30' : 'text-[var(--color-muted)]'} ${day === number ? 'ring-2 ring-[var(--color-accent)]' : ''}`}
              onClick={() => {
                setDay(number);
                if (list && list.length === 1) onSelectActivity(list[0]);
              }}
            >
              <span>{number}</span>
              {count > 0 && (
                <span className="text-[9px] leading-tight">
                  {km.toFixed(1)}k
                </span>
              )}
            </button>
          );
        })}
      </div>
      {day !== null && dayActivities.length > 0 && (
        <div className="mt-3 space-y-1 border-t border-[var(--color-border)] pt-3">
          <p className="mb-2 text-xs text-[var(--color-muted)]">
            {monthIndex + 1}/{day} ·{' '}
            {zh ? '选择活动查看路线' : 'Select an activity to view its route'}
          </p>
          {dayActivities.map((activity) => (
            <button
              type="button"
              key={activity.run_id}
              aria-pressed={selectedActivity?.run_id === activity.run_id}
              className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-2 text-left text-xs hover:bg-[var(--color-bg)] aria-pressed:bg-[var(--color-accent)]/10"
              onClick={() => onSelectActivity(activity)}
            >
              <span className="min-w-0 truncate">
                {activity.start_date_local.slice(11, 16)} · {activity.name}
              </span>
              <span className="shrink-0 font-mono">
                {(activity.distance / 1000).toFixed(1)} km
              </span>
            </button>
          ))}
        </div>
      )}
      {monthCount === 0 && (
        <p className="mt-3 text-center text-xs text-[var(--color-muted)]">
          {zh ? '本月没有活动' : 'No activities this month'}
        </p>
      )}
    </section>
  );
});
