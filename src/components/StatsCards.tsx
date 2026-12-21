import { memo, useMemo, useState } from 'react';
import type { Activity, SportFilter } from '../types';
import { formatDistance } from '../hooks/useActivities';
import {
  civilToEpochDay,
  dayOfYear as getDayOfYear,
  getActivityIndex,
  simpleWeekKeyFromYMD,
} from '../core/activityIndex';
import { useLocale } from '../hooks/useLocale';
import { useTheme } from '../hooks/useTheme';
import { GOALS, DEFAULT_GOAL } from '../config';

interface StatsCardsProps {
  activities: Activity[];
  allActivities: Activity[];
  year: number | null;
  filter: SportFilter;
  onSelectActivity: (a: Activity) => void;
}

function toLocalDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dayColor(acts: Activity[], dark: boolean): string {
  if (acts.length === 0) return '';
  let maxDist = -1;
  let domType = acts[0].type;
  for (let i = 0; i < acts.length; i++) {
    if (acts[i].distance > maxDist) {
      maxDist = acts[i].distance;
      domType = acts[i].type;
    }
  }
  if (!dark) return domType === 'Run' ? '#2f739b' : '#5c7c8d';
  if (domType === 'Run') return '#f97316';
  return 'var(--color-text)';
}

export const StatsCards = memo(function StatsCards({
  activities,
  allActivities,
  year,
  filter,
  onSelectActivity,
}: StatsCardsProps) {
  const { t, locale } = useLocale();
  const { dark } = useTheme();
  const goal = GOALS[filter] ?? DEFAULT_GOAL;
  const yearGoalMeters = goal.unit === 'time' ? 0 : goal.yearly * 1000;
  const monthGoalMeters = goal.unit === 'time' ? 0 : goal.monthly * 1000;
  const weekGoalMeters = goal.unit === 'time' ? 0 : goal.weekly * 1000;
  const yearGoalMins = goal.unit === 'time' ? goal.yearly : 0;
  const monthGoalMins = goal.unit === 'time' ? goal.monthly : 0;
  const weekGoalMins = goal.unit === 'time' ? goal.weekly : 0;

  const [now] = useState(() => new Date());

  // All heavy metrics memoized — dark mode / locale toggles do ZERO recomputation!
  const stats = useMemo(() => {
    const nowY = now.getFullYear();
    const nowM0 = now.getMonth();
    const nowD = now.getDate();
    const nowEpochDay = civilToEpochDay(nowY, nowM0, nowD);
    const nowDoy = getDayOfYear(nowY, nowM0, nowD);
    const currentYear = year ?? nowY;

    const lastMonthTargetM0 = nowM0 === 0 ? 11 : nowM0 - 1;
    const lastMonthTargetY = nowM0 === 0 ? nowY - 1 : nowY;

    const todayIdx = (now.getDay() + 6) % 7; // Mon=0 … Sun=6
    const weekStartEpochDay = nowEpochDay - todayIdx;
    const lastWeekStartEpochDay = weekStartEpochDay - 7;
    const lastWeekEndSec =
      (nowEpochDay - 7) * 86400 +
      now.getHours() * 3600 +
      now.getMinutes() * 60 +
      now.getSeconds();

    // 1. Single pass over `activities` for selected-year stats + visual week days
    const actIdx = getActivityIndex(activities);
    let yearDistance = 0;
    let yearCount = 0;
    let yearSeconds = 0;
    const visualWeekBuckets: Activity[][] = [[], [], [], [], [], [], []];

    for (let i = 0; i < actIdx.length; i++) {
      const a = activities[i];
      if (actIdx.years[i] === currentYear) {
        yearDistance += a.distance;
        yearCount++;
        yearSeconds += actIdx.movingSecs[i];
      }
      const ed = actIdx.epochDays[i];
      const rel = ed - weekStartEpochDay;
      if (rel >= 0 && rel < 7) {
        visualWeekBuckets[rel].push(a);
      }
    }

    // 2. Single pass over `allActivities` for last-year, current/last month, current/last week
    const allIdx = getActivityIndex(allActivities);
    let lastYearDistance = 0;
    let lastYearSeconds = 0;
    let monthDistance = 0;
    let monthCount = 0;
    let monthSeconds = 0;
    let lastMonthDistance = 0;
    let lastMonthSeconds = 0;
    let weekDistance = 0;
    let weekCount = 0;
    let weekSeconds = 0;
    let lastWeekDistance = 0;
    let lastWeekSeconds = 0;

    const checkFilter = filter !== 'all';
    for (let i = 0; i < allIdx.length; i++) {
      const a = allActivities[i];
      if (checkFilter && a.type !== filter) continue;

      const y = allIdx.years[i];
      const m0 = allIdx.months[i];
      const d = allIdx.days[i];
      const ed = allIdx.epochDays[i];
      const secs = allIdx.movingSecs[i];
      const dist = a.distance;

      if (y === currentYear - 1 && allIdx.dayOfYears[i] <= nowDoy) {
        lastYearDistance += dist;
        lastYearSeconds += secs;
      }

      if (y === nowY && m0 === nowM0) {
        monthDistance += dist;
        monthCount++;
        monthSeconds += secs;
      } else if (
        y === lastMonthTargetY &&
        m0 === lastMonthTargetM0 &&
        d <= nowD
      ) {
        lastMonthDistance += dist;
        lastMonthSeconds += secs;
      }

      if (ed >= weekStartEpochDay) {
        weekDistance += dist;
        weekCount++;
        weekSeconds += secs;
      } else if (
        ed >= lastWeekStartEpochDay &&
        allIdx.dateSecs[i] <= lastWeekEndSec
      ) {
        lastWeekDistance += dist;
        lastWeekSeconds += secs;
      }
    }

    // 3. O(streak) current day streak from pre-sorted unique epoch days
    const uniqueDays = actIdx.sortedUniqueEpochDaysDesc;
    let currentStreak = 0;
    if (
      uniqueDays.length > 0 &&
      (uniqueDays[0] === nowEpochDay || uniqueDays[0] === nowEpochDay - 1)
    ) {
      let expected = uniqueDays[0];
      for (let i = 0; i < uniqueDays.length; i++) {
        if (uniqueDays[i] === expected) {
          currentStreak++;
          expected--;
        } else {
          break;
        }
      }
    }

    // 4. O(streak) current week streak from pre-indexed weekKeySet
    const weekSet = actIdx.weekKeySet;
    let currentWeekStreak = 0;
    const countBackWeeks = (startDate: Date) => {
      const seen = new Set<string>();
      let d = startDate;
      while (true) {
        const key = simpleWeekKeyFromYMD(
          d.getFullYear(),
          d.getMonth(),
          d.getDate()
        );
        if (weekSet.has(key) && !seen.has(key)) {
          seen.add(key);
          currentWeekStreak++;
          d = new Date(d.getTime() - 7 * 86400000);
        } else {
          break;
        }
      }
    };
    const currWeekKey = simpleWeekKeyFromYMD(nowY, nowM0, nowD);
    if (weekSet.has(currWeekKey)) {
      countBackWeeks(now);
    } else {
      const prevWeek = new Date(now.getTime() - 7 * 86400000);
      if (
        weekSet.has(
          simpleWeekKeyFromYMD(
            prevWeek.getFullYear(),
            prevWeek.getMonth(),
            prevWeek.getDate()
          )
        )
      ) {
        countBackWeeks(prevWeek);
      }
    }

    const visualWeekStartMs = now.getTime() - todayIdx * 86400000;
    const weekDays = Array.from({ length: 7 }, (_, i) => {
      const date = new Date(visualWeekStartMs + i * 86400000);
      const dayActs = visualWeekBuckets[i];
      return {
        key: toLocalDateStr(date),
        day: date.getDate(),
        hasActivity: dayActs.length > 0,
        isToday: i === todayIdx,
        isPast: i <= todayIdx,
        acts: dayActs,
      };
    });

    return {
      yearDistance,
      yearCount,
      yearSeconds,
      yearDiff:
        goal.unit === 'time'
          ? yearSeconds - lastYearSeconds
          : yearDistance - lastYearDistance,
      monthDistance,
      monthCount,
      monthSeconds,
      monthDiff:
        goal.unit === 'time'
          ? monthSeconds - lastMonthSeconds
          : monthDistance - lastMonthDistance,
      weekDistance,
      weekCount,
      weekSeconds,
      weekDiff:
        goal.unit === 'time'
          ? weekSeconds - lastWeekSeconds
          : weekDistance - lastWeekDistance,
      currentStreak,
      currentWeekStreak,
      longestStreak: actIdx.longestDayStreak,
      longestWeekStreak: actIdx.longestWeekStreak,
      weekDays,
    };
  }, [activities, allActivities, year, filter, goal.unit, now]);

  const formatHours = (secs: number) => `${(secs / 3600).toFixed(1)}h`;
  const unit = filter === 'Run' ? t('runs') : t('activities');
  const weekLabels =
    locale === 'zh'
      ? ['一', '二', '三', '四', '五', '六', '日']
      : ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-[1fr_1fr_1fr_1.6fr]">
      {/* Yearly Goal */}
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] p-5 hover:border-[var(--color-accent)]/30 hover:bg-[var(--color-accent)]/5 hover:shadow-[var(--color-accent)]/5 hover:shadow-lg">
        <p className="mb-2 flex items-center gap-1.5 text-xs tracking-wider text-[var(--color-muted)] uppercase">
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
              d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"
            />
          </svg>
          {t('yearlyGoal')}
        </p>
        <p className="font-mono text-3xl font-bold whitespace-nowrap">
          {goal.unit === 'time'
            ? formatHours(stats.yearSeconds)
            : formatDistance(stats.yearDistance)}
          <span className="ml-1 text-base font-normal text-[var(--color-muted)]">
            /{' '}
            {goal.unit === 'time'
              ? `${Math.round(yearGoalMins / 60)}h`
              : `${goal.yearly} km`}
          </span>
        </p>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--color-border)]">
          <div
            className="h-full rounded-full bg-[var(--color-accent)] transition-all"
            style={{
              width: `${Math.min(goal.unit === 'time' ? (stats.yearSeconds / (yearGoalMins * 60)) * 100 : (stats.yearDistance / yearGoalMeters) * 100, 100)}%`,
            }}
          />
        </div>
        <div className="mt-3 flex items-center justify-between text-sm text-[var(--color-muted)]">
          <span className="flex items-center gap-1.5">
            <svg
              className="h-3.5 w-3.5 text-[var(--color-accent)]"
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
            {stats.yearCount} {unit}
          </span>
          <span>{formatHours(stats.yearSeconds)}</span>
        </div>
        <p
          className={`mt-1.5 text-xs ${stats.yearDiff >= 0 ? 'text-emerald-500' : 'text-red-400'}`}
        >
          {stats.yearDiff >= 0 ? '↗' : '↘'}{' '}
          {goal.unit === 'time'
            ? formatHours(Math.abs(stats.yearDiff))
            : `${formatDistance(Math.abs(stats.yearDiff))} km`}{' '}
          {t('vsLastYear')}
        </p>
      </div>

      {/* Monthly Goal */}
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] p-5 hover:border-[var(--color-accent)]/30 hover:bg-[var(--color-accent)]/5 hover:shadow-[var(--color-accent)]/5 hover:shadow-lg">
        <p className="mb-2 flex items-center gap-1.5 text-xs tracking-wider text-[var(--color-muted)] uppercase">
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
              d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
            />
          </svg>
          {t('monthlyGoal')}
        </p>
        <p className="font-mono text-3xl font-bold whitespace-nowrap">
          {goal.unit === 'time'
            ? formatHours(stats.monthSeconds)
            : formatDistance(stats.monthDistance)}
          <span className="ml-1 text-base font-normal text-[var(--color-muted)]">
            /{' '}
            {goal.unit === 'time'
              ? `${Math.round(monthGoalMins / 60)}h`
              : `${goal.monthly} km`}
          </span>
        </p>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--color-border)]">
          <div
            className="h-full rounded-full bg-[var(--color-accent)] transition-all"
            style={{
              width: `${Math.min(goal.unit === 'time' ? (stats.monthSeconds / (monthGoalMins * 60)) * 100 : (stats.monthDistance / monthGoalMeters) * 100, 100)}%`,
            }}
          />
        </div>
        <div className="mt-3 flex items-center justify-between text-sm text-[var(--color-muted)]">
          <span className="flex items-center gap-1.5">
            <svg
              className="h-3.5 w-3.5 text-[var(--color-accent)]"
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
            {stats.monthCount} {unit}
          </span>
          <span>{formatHours(stats.monthSeconds)}</span>
        </div>
        <p
          className={`mt-1.5 text-xs ${stats.monthDiff >= 0 ? 'text-emerald-500' : 'text-red-400'}`}
        >
          {stats.monthDiff >= 0 ? '↗' : '↘'}{' '}
          {goal.unit === 'time'
            ? formatHours(Math.abs(stats.monthDiff))
            : `${formatDistance(Math.abs(stats.monthDiff))} km`}{' '}
          {t('vsLastMonth')}
        </p>
      </div>

      {/* Weekly Goal */}
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] p-5 hover:border-[var(--color-accent)]/30 hover:bg-[var(--color-accent)]/5 hover:shadow-[var(--color-accent)]/5 hover:shadow-lg">
        <p className="mb-2 flex items-center gap-1.5 text-xs tracking-wider text-[var(--color-muted)] uppercase">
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
          {locale === 'zh' ? '周目标' : 'WEEKLY GOAL'}
        </p>
        <p className="font-mono text-3xl font-bold whitespace-nowrap">
          {goal.unit === 'time'
            ? formatHours(stats.weekSeconds)
            : formatDistance(stats.weekDistance)}
          <span className="ml-1 text-base font-normal text-[var(--color-muted)]">
            / {goal.unit === 'time' ? `${weekGoalMins}m` : `${goal.weekly} km`}
          </span>
        </p>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--color-border)]">
          <div
            className="h-full rounded-full bg-[var(--color-accent)] transition-all"
            style={{
              width: `${Math.min(goal.unit === 'time' ? (stats.weekSeconds / (weekGoalMins * 60)) * 100 : (stats.weekDistance / weekGoalMeters) * 100, 100)}%`,
            }}
          />
        </div>
        <div className="mt-3 flex items-center justify-between text-sm text-[var(--color-muted)]">
          <span className="flex items-center gap-1.5">
            <svg
              className="h-3.5 w-3.5 text-[var(--color-accent)]"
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
            {stats.weekCount} {unit}
          </span>
          <span>{formatHours(stats.weekSeconds)}</span>
        </div>
        <p
          className={`mt-1.5 text-xs ${stats.weekDiff >= 0 ? 'text-emerald-500' : 'text-red-400'}`}
        >
          {stats.weekDiff >= 0 ? '↗' : '↘'}{' '}
          {goal.unit === 'time'
            ? formatHours(Math.abs(stats.weekDiff))
            : `${formatDistance(Math.abs(stats.weekDiff))} km`}{' '}
          {locale === 'zh' ? 'vs 上周同期' : 'vs last week'}
        </p>
      </div>

      {/* Streak */}
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] p-5 hover:border-[var(--color-accent)]/30 hover:bg-[var(--color-accent)]/5 hover:shadow-[var(--color-accent)]/5 hover:shadow-lg">
        <p className="mb-2 flex items-center gap-1.5 text-xs tracking-wider text-[var(--color-muted)] uppercase">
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
              d="M17.657 18.657A8 8 0 016.343 7.343S7 9 9 10c0-2 .5-5 2.986-7C14 5 16.09 5.777 17.656 7.343A7.975 7.975 0 0120 13a7.975 7.975 0 01-2.343 5.657z"
            />
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M9.879 16.121A3 3 0 1012.015 11L11 14H9c0 .768.293 1.536.879 2.121z"
            />
          </svg>
          {t('streak')}
        </p>
        <div className="flex items-baseline gap-3">
          <p className="font-mono text-3xl font-bold">
            {stats.currentStreak}
            <span className="ml-1 text-base font-normal text-[var(--color-muted)]">
              {t('days')}
            </span>
          </p>
        </div>

        {/* Week days visual */}
        <div className="mt-3 flex items-center gap-2">
          <div className="flex shrink-0 flex-col items-center gap-0">
            <div className="relative h-9 w-9">
              <svg
                className={`h-9 w-9 ${dark ? 'text-[#f97316]' : 'text-[#0c4a6e]'}`}
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <path d="M12 23c-3.866 0-7-3.134-7-7 0-2.468 1.5-5.093 3.03-6.97.44-.54 1.47-.36 1.64.3.17.66.54 1.44 1.13 2.07.26-.94.76-2.06 1.57-3.04.81-.98 1.49-2.09 1.78-3.36.12-.53.71-.78 1.15-.46C17.09 6.46 19 9.58 19 13.5c0 5.247-3.134 9.5-7 9.5z" />
              </svg>
              <span className="absolute right-0 bottom-[18%] left-0 flex items-center justify-center text-[9px] leading-none font-bold text-white">
                {stats.currentWeekStreak}
              </span>
            </div>
            <span className="-mt-0.5 text-[11px] font-medium text-[var(--color-muted)]">
              {t('weeks')}
            </span>
          </div>
          <div className="flex flex-1 items-center gap-1.5">
            {stats.weekDays.map((wd, i) => {
              const color = dayColor(wd.acts, dark);
              return (
                <div
                  key={wd.key}
                  role={wd.hasActivity ? 'button' : undefined}
                  tabIndex={wd.hasActivity ? 0 : undefined}
                  aria-label={
                    wd.hasActivity
                      ? `${wd.key} · ${wd.acts.length} ${t('calendarActivities')}`
                      : undefined
                  }
                  onKeyDown={(event) => {
                    if (
                      wd.acts.length &&
                      (event.key === 'Enter' || event.key === ' ')
                    ) {
                      event.preventDefault();
                      onSelectActivity(wd.acts[0]);
                    }
                  }}
                  className={`flex flex-col items-center gap-0.5 ${wd.hasActivity ? 'cursor-pointer' : ''}`}
                  onClick={() => {
                    if (wd.acts.length > 0) onSelectActivity(wd.acts[0]);
                  }}
                >
                  <span className="text-[9px] text-[var(--color-muted)]">
                    {weekLabels[i]}
                  </span>
                  <div
                    className={`flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-medium transition-opacity ${
                      wd.hasActivity
                        ? 'text-white hover:opacity-70'
                        : wd.isToday
                          ? 'text-[var(--color-text)] ring-1 ring-[var(--color-text)]'
                          : wd.isPast
                            ? 'bg-[var(--color-border)] text-[var(--color-muted)]'
                            : 'text-[var(--color-muted)]'
                    }`}
                    style={wd.hasActivity ? { backgroundColor: color } : {}}
                  >
                    {wd.day}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="mt-3 flex items-center gap-2 text-sm text-[var(--color-muted)]">
          <svg
            className="h-3.5 w-3.5 text-[var(--color-accent)]"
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
          {t('longest')}: {stats.longestStreak} {t('days')} /{' '}
          {stats.longestWeekStreak} {t('weeks')}
        </div>
      </div>
    </div>
  );
});
