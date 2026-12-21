import { memo } from 'react';
import type { Activity, SportFilter } from '../types';
import { useLocale } from '../hooks/useLocale';
import { formatDistance } from '../hooks/useActivities';
import {
  getActivityIndex,
  parseDay,
  parseMonth,
  parseYear,
} from '../core/activityIndex';
import { AVATAR } from '../config';

interface ProfileCardProps {
  activities: Activity[];
  filter?: SportFilter;
}

const EN_MONTHS = [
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

export const ProfileCard = memo(function ProfileCard({
  activities,
  filter = 'all',
}: ProfileCardProps) {
  const { t, locale } = useLocale();
  const idx = getActivityIndex(activities);
  const stats = idx.profileByFilter.get(filter) ?? {
    totalDistance: 0,
    totalCount: 0,
    totalSeconds: 0,
    yearsActive: idx.yearsActive,
    countryCount: idx.countryCount,
    provinceCount: idx.provinceCount,
    latest: idx.latest,
  };

  const formatHours = (secs: number) => `${(secs / 3600).toFixed(1)}h`;

  const formatDate = (dateStr: string) => {
    const y = parseYear(dateStr);
    const m0 = parseMonth(dateStr);
    const d = parseDay(dateStr);
    if (locale === 'zh') {
      return `${y}年${m0 + 1}月${d}日`;
    }
    return `${EN_MONTHS[m0]} ${d}, ${y}`;
  };

  const latest = stats.latest;

  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] p-5 hover:border-[var(--color-accent)]/30 hover:bg-[var(--color-accent)]/5 hover:shadow-[var(--color-accent)]/5 hover:shadow-lg">
      {/* Avatar top-left + Distance */}
      <div className="flex items-center gap-4">
        <div className="h-14 w-14 shrink-0 overflow-hidden rounded-full border-2 border-[var(--color-border)]">
          {AVATAR ? (
            <img
              src={AVATAR}
              alt="avatar"
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-[var(--color-accent)]/20">
              <svg
                className="h-7 w-7 text-[var(--color-accent)]"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={1.5}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z"
                />
              </svg>
            </div>
          )}
        </div>
        <div className="flex-1 text-center">
          <p className="font-mono text-3xl font-bold">
            {formatDistance(stats.totalDistance)}
            <span className="ml-1 text-base font-normal text-[var(--color-muted)]">
              km
            </span>
          </p>
          <p className="mt-0.5 flex items-center justify-center gap-1 text-sm text-[var(--color-muted)]">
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
                d="M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012 2v2.945M8 3.935V5.5A2.5 2.5 0 0010.5 8h.5a2 2 0 012 2 2 2 0 104 0 2 2 0 012-2h1.064M15 20.488V18a2 2 0 012-2h3.064M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
            {stats.countryCount} {t('countries')} ·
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
                d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"
              />
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"
              />
            </svg>
            {stats.provinceCount} {t('provinces')}
          </p>
        </div>
      </div>

      {/* Stats row - Strava style */}
      <div className="mt-4 grid grid-cols-3 gap-2 border-t border-[var(--color-border)] pt-4 text-center">
        <div>
          <p className="flex items-center justify-center gap-1 text-xs text-[var(--color-muted)]">
            <svg
              className="h-3 w-3"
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
            {t('activities')}
          </p>
          <p className="text-lg font-bold">
            {stats.totalCount.toLocaleString()}
          </p>
        </div>
        <div className="border-x border-[var(--color-border)]">
          <p className="flex items-center justify-center gap-1 text-xs text-[var(--color-muted)]">
            <svg
              className="h-3 w-3"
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
            {t('years')}
          </p>
          <p className="text-lg font-bold">{stats.yearsActive}</p>
        </div>
        <div>
          <p className="flex items-center justify-center gap-1 text-xs text-[var(--color-muted)]">
            <svg
              className="h-3 w-3"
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
            {locale === 'zh' ? '时间' : 'Time'}
          </p>
          <p className="text-lg font-bold">{formatHours(stats.totalSeconds)}</p>
        </div>
      </div>

      {/* Latest Activity */}
      {latest && (
        <div className="mt-4 border-t border-[var(--color-border)] pt-4">
          <p className="mb-1 text-xs text-[var(--color-muted)]">
            {locale === 'zh' ? '最近活动' : 'Latest Activity'}
          </p>
          <p className="text-sm font-medium">
            {latest.type === 'Run' ? '🏃 ' : '🚴 '}
            {latest.name || (latest.type === 'Run' ? 'Run' : 'Ride')}
            <span className="font-normal text-[var(--color-muted)]">
              {' '}
              · {formatDistance(latest.distance)} km ·{' '}
              {formatDate(latest.start_date_local)}
            </span>
          </p>
        </div>
      )}
    </div>
  );
});
