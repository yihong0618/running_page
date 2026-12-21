import { memo, useCallback, useEffect, useState } from 'react';
import type { Activity, SportFilter } from '../types';
import { useLocale } from '../hooks/useLocale';
import { getActivityIndex } from '../core/activityIndex';
import type { SimplifiedProvincePath } from 'virtual:china-provinces-paths';

interface ChinaMapProps {
  activities: Activity[];
  filter: SportFilter;
  onSelectProvince?: (province: string | null) => void;
  selectedProvince?: string | null;
}

const SVG_W = 260;
const SVG_H = 190;

let cachedPaths: SimplifiedProvincePath[] | null = null;

interface ChinaMapSvgProps {
  paths: SimplifiedProvincePath[];
  filter: SportFilter;
  provinceCount: Map<string, number>;
  selectedProvince?: string | null;
  locale: 'zh' | 'en';
  onSelectProvince?: (province: string | null) => void;
  onHoverProvince: (name: string | null) => void;
}

// Isolated SVG layer: hovering a province does NOT re-render any <path> elements.
const ChinaMapSvg = memo(function ChinaMapSvg({
  paths,
  filter,
  provinceCount,
  selectedProvince,
  locale,
  onSelectProvince,
  onHoverProvince,
}: ChinaMapSvgProps) {
  return (
    <svg
      key={filter}
      role="group"
      aria-label={
        locale === 'zh' ? '按省份筛选路线' : 'Filter routes by province'
      }
      viewBox={`0 0 ${SVG_W} ${SVG_H}`}
      preserveAspectRatio="xMidYMid meet"
      width="100%"
      height="100%"
      style={{ display: 'block', position: 'absolute', inset: 0 }}
      onMouseLeave={() => onHoverProvince(null)}
    >
      {paths.map((feature) => {
        const name = feature.name;
        const count = provinceCount.get(name) ?? 0;
        const visited = count > 0;
        const isSelected = selectedProvince === name;

        let fill: string;
        if (visited) {
          if (isSelected) {
            fill = 'var(--color-accent)';
          } else if (selectedProvince) {
            fill = 'color-mix(in srgb, var(--color-accent) 25%, transparent)';
          } else {
            fill = 'color-mix(in srgb, var(--color-accent) 55%, transparent)';
          }
        } else {
          fill = 'var(--color-border)';
        }

        return (
          <path
            key={feature.adcode}
            d={feature.path}
            fill={fill}
            data-visited={visited ? 'true' : undefined}
            data-selected={isSelected ? 'true' : undefined}
            stroke={feature.tiny ? fill : 'var(--color-bg)'}
            strokeWidth={feature.tiny && visited ? 2 : 0.5}
            strokeLinejoin={feature.tiny ? 'round' : undefined}
            className={`province-path transition-[fill] duration-150 ${visited ? 'cursor-pointer' : 'cursor-default'}`}
            onMouseEnter={() => onHoverProvince(name)}
            role={visited && onSelectProvince ? 'button' : undefined}
            tabIndex={visited && onSelectProvince ? 0 : undefined}
            aria-label={`${name} · ${count} ${locale === 'zh' ? '次活动' : 'activities'}`}
            aria-pressed={visited && onSelectProvince ? isSelected : undefined}
            onFocus={() => onHoverProvince(name)}
            onBlur={() => onHoverProvince(null)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                if (visited && onSelectProvince) {
                  onSelectProvince(selectedProvince === name ? null : name);
                }
              }
            }}
            onClick={() => {
              if (visited && onSelectProvince) {
                onSelectProvince(selectedProvince === name ? null : name);
              }
            }}
          />
        );
      })}
    </svg>
  );
});

export const ChinaMap = memo(function ChinaMap({
  activities,
  filter,
  onSelectProvince,
  selectedProvince,
}: ChinaMapProps) {
  const { locale } = useLocale();
  const [hoveredProvince, setHoveredProvince] = useState<string | null>(null);
  const [paths, setPaths] = useState<SimplifiedProvincePath[]>(
    () => cachedPaths ?? []
  );

  // Lazy-load pre-projected & Douglas-Peucker simplified paths (~20KB vs 576KB raw GeoJSON)
  useEffect(() => {
    if (cachedPaths) return;
    let active = true;
    import('virtual:china-provinces-paths').then((mod) => {
      cachedPaths = mod.default;
      if (active) setPaths(mod.default);
    });
    return () => {
      active = false;
    };
  }, []);

  const provinceCount = getActivityIndex(activities).provinceCounts;
  const visitedCount = provinceCount.size;
  const displayProvince = hoveredProvince ?? selectedProvince;
  const displayCount = displayProvince
    ? (provinceCount.get(displayProvince) ?? 0)
    : 0;

  const handleHover = useCallback((name: string | null) => {
    setHoveredProvince(name);
  }, []);

  return (
    <div
      role="region"
      aria-label={locale === 'zh' ? '足迹地图' : 'Footprint map'}
      className="rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] p-5"
    >
      {/* Header */}
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-semibold">
          {locale === 'zh' ? '足迹地图' : 'Footprint Map'}
        </h2>
        <div className="flex items-center gap-2 text-xs text-[var(--color-muted)]">
          {selectedProvince ? (
            <button
              type="button"
              onClick={() => onSelectProvince?.(null)}
              className="flex items-center gap-1 text-[var(--color-accent)] transition-opacity hover:opacity-70"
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
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
              {locale === 'zh' ? '清除筛选' : 'Clear'}
            </button>
          ) : (
            <>
              <span className="font-mono font-bold text-[var(--color-accent)]">
                {visitedCount}
              </span>
              <span>
                / {paths.length || 34} {locale === 'zh' ? '省份' : 'provinces'}
              </span>
            </>
          )}
        </div>
      </div>

      {/* SVG Map — aspect-ratio wrapper prevents stretching */}
      <div className="relative" style={{ aspectRatio: `${SVG_W} / ${SVG_H}` }}>
        <ChinaMapSvg
          paths={paths}
          filter={filter}
          provinceCount={provinceCount}
          selectedProvince={selectedProvince}
          locale={locale}
          onSelectProvince={onSelectProvince}
          onHoverProvince={handleHover}
        />
      </div>

      {/* Tooltip */}
      <div className="mt-1.5 h-4 text-xs text-[var(--color-muted)]">
        {displayProvince && (
          <>
            <span className="font-medium text-[var(--color-text)]">
              {displayProvince}
            </span>
            {displayCount > 0 && (
              <span className="ml-1.5">
                {displayCount} {locale === 'zh' ? '次' : 'activities'}
              </span>
            )}
            {selectedProvince === displayProvince && !hoveredProvince && (
              <span className="ml-1.5 text-[var(--color-accent)]">
                {locale === 'zh' ? '（已筛选）' : '(filtered)'}
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
});
