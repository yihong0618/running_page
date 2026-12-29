import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { totalStat } from '@assets/index';
import { loadSvgComponent } from '../../utils/svgUtils';
import {
  initSvgColorAdjustments,
  updateSvgSpecialColors,
} from '../../utils/colorUtils';
import { IS_CHINESE } from '../../utils/const';

const GithubSvg = lazy(() => loadSvgComponent(totalStat, './github.svg'));

const GridSvg = lazy(() => loadSvgComponent(totalStat, './grid.svg'));

const TABS = [
  { id: 'heatmap', label: IS_CHINESE ? '年度热力图' : 'Heatmap' },
  { id: 'grid', label: IS_CHINESE ? '轨迹网格' : 'Route Grid' },
] as const;

type TabId = (typeof TABS)[number]['id'];

interface SVGStatProps {
  onGridClick: (event: MouseEvent<HTMLDivElement>) => void;
}

const SVGStat = ({ onGridClick }: SVGStatProps) => {
  const [tab, setTab] = useState<TabId>('heatmap');
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    initSvgColorAdjustments();
    updateSvgSpecialColors();

    const node = containerRef.current;
    if (!node) return;
    const observer = new MutationObserver(() => updateSvgSpecialColors());
    observer.observe(node, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return (
    <div className="mt-4 w-full">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div
          role="tablist"
          aria-label="Poster view"
          className="inline-flex gap-1 rounded-md border border-[var(--color-primary)] p-1"
        >
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`cursor-pointer rounded px-3 py-1 text-sm transition-colors ${
                tab === item.id
                  ? 'bg-[var(--color-primary)] font-semibold text-[var(--color-background)]'
                  : 'bg-transparent text-[var(--color-primary)] hover:bg-[var(--color-run-row-hover-background)]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div
        id="svgStat"
        ref={containerRef}
        role="tabpanel"
        onClick={onGridClick}
        className="w-full"
      >
        <Suspense fallback={<div className="text-center">Loading...</div>}>
          {tab === 'heatmap' ? (
            <GithubSvg className="github-svg block h-auto w-full rounded-md" />
          ) : (
            <GridSvg className="grid-svg block h-auto w-full rounded-md" />
          )}
        </Suspense>
      </div>
    </div>
  );
};

export default SVGStat;
