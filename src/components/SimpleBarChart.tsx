import { memo, useEffect, useMemo, useRef, useState } from 'react';

export interface BarChartDatum {
  label: string | number;
  value: number;
}

interface SimpleBarChartProps {
  data: BarChartDatum[];
  unit?: string;
  barColor?: string;
  gridColor?: string;
  tickColor?: string;
  tooltipBg?: string;
  tooltipBorder?: string;
  tooltipText?: string;
  tooltipLabelColor?: string;
  yAxisMax?: number;
  yAxisTicks?: number[];
  height?: number;
}

function computeNiceTicks(maxVal: number): { max: number; ticks: number[] } {
  if (maxVal <= 0) return { max: 4, ticks: [0, 1, 2, 3, 4] };
  const rawStep = maxVal / 4;
  const pow10 = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / pow10;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  const step = niceNorm * pow10;
  const max = Math.ceil(maxVal / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= max + step * 1e-6; v += step) {
    ticks.push(Number(v.toFixed(2)));
  }
  return { max, ticks };
}

/**
 * Lightweight responsive SVG bar chart with interactive tooltips.
 */
export const SimpleBarChart = memo(function SimpleBarChart({
  data,
  unit = 'km',
  barColor = 'var(--color-accent)',
  gridColor = 'var(--color-border)',
  tickColor = 'var(--color-muted)',
  tooltipBg = 'var(--color-card)',
  tooltipBorder = 'var(--color-border)',
  tooltipText = 'var(--color-text)',
  tooltipLabelColor = 'var(--color-text)',
  yAxisMax,
  yAxisTicks,
  height = 160,
}: SimpleBarChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState(520);
  const [pointerIdx, setPointerIdx] = useState<number | null>(null);
  const [focusedIdx, setFocusedIdx] = useState<number | null>(null);
  const hoveredIdx = pointerIdx ?? focusedIdx;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const w = Math.round(el.clientWidth);
      if (w > 0) setMeasuredWidth((prev) => (prev === w ? prev : w));
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(update);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const { max, ticks } = useMemo(() => {
    if (yAxisMax !== undefined && yAxisTicks && yAxisTicks.length > 0) {
      return { max: yAxisMax || 1, ticks: yAxisTicks };
    }
    let m = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i].value > m) m = data[i].value;
    }
    return computeNiceTicks(m);
  }, [data, yAxisMax, yAxisTicks]);

  const VB_W = measuredWidth;
  const VB_H = height;
  const maxTickChars = Math.max(2, ...ticks.map((t) => String(t).length));
  const PAD_L = Math.max(32, maxTickChars * 7 + 12);
  const PAD_R = 10;
  const PAD_T = 10;
  const PAD_B = 22;
  const plotW = Math.max(40, VB_W - PAD_L - PAD_R);
  const plotH = VB_H - PAD_T - PAD_B;

  const count = data.length || 1;
  const slotW = plotW / count;
  const barW = Math.max(3, Math.min(36, slotW * 0.62));

  const maxLabelChars = Math.max(1, ...data.map((d) => String(d.label).length));
  const minLabelPx = maxLabelChars * 7 + 12;
  const maxLabelsThatFit = Math.max(2, Math.floor(plotW / minLabelPx));
  const labelStep = Math.max(1, Math.ceil(count / maxLabelsThatFit));

  const hovered = hoveredIdx !== null ? data[hoveredIdx] : null;
  const hoveredLeftPct =
    hoveredIdx !== null
      ? Math.min(
          88,
          Math.max(12, ((PAD_L + hoveredIdx * slotW + slotW / 2) / VB_W) * 100)
        )
      : 50;

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full select-none"
      onMouseLeave={() => setPointerIdx(null)}
    >
      <svg
        role="group"
        width={VB_W}
        height={VB_H}
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        className="block h-full w-full overflow-visible"
      >
        {/* Horizontal gridlines + Y ticks */}
        {ticks.map((tick) => {
          const y = PAD_T + plotH - (tick / max) * plotH;
          return (
            <g key={tick} aria-hidden="true">
              <line
                x1={PAD_L}
                x2={VB_W - PAD_R}
                y1={y}
                y2={y}
                stroke={gridColor}
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              <text
                x={PAD_L - 8}
                y={y + 3.5}
                textAnchor="end"
                fill={tickColor}
                fontSize="11"
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {tick}
              </text>
            </g>
          );
        })}

        {/* Hover highlight + Bars + X ticks */}
        {data.map((d, i) => {
          const cx = PAD_L + i * slotW + slotW / 2;
          const x = cx - barW / 2;
          const h = Math.max(0, (d.value / max) * plotH);
          const y = PAD_T + plotH - h;
          const isHovered = hoveredIdx === i;
          const showLabel =
            labelStep === 1 ||
            i % labelStep === 0 ||
            (i === count - 1 && (count - 1) % labelStep >= labelStep / 2);

          return (
            <g key={String(d.label)}>
              {isHovered && (
                <rect
                  x={PAD_L + i * slotW}
                  y={PAD_T}
                  width={slotW}
                  height={plotH}
                  fill={gridColor}
                  opacity="0.3"
                />
              )}
              {h > 0 && (
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={h}
                  rx={Math.min(4, barW / 2)}
                  fill={barColor}
                />
              )}
              {showLabel && (
                <text
                  aria-hidden="true"
                  x={cx}
                  y={VB_H - 5}
                  textAnchor="middle"
                  fill={tickColor}
                  fontSize="11"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {d.label}
                </text>
              )}
              {/* One tab stop per chart, including slots with zero distance. */}
              <rect
                role="img"
                aria-label={`${d.label}: ${d.value} ${unit}`}
                tabIndex={i === (focusedIdx ?? 0) ? 0 : -1}
                x={PAD_L + i * slotW}
                y={PAD_T}
                width={slotW}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setPointerIdx(i)}
                onFocus={() => {
                  setPointerIdx(null);
                  setFocusedIdx(i);
                }}
                onBlur={() => setFocusedIdx(null)}
                onKeyDown={(event) => {
                  const next = {
                    ArrowLeft: i - 1,
                    ArrowRight: i + 1,
                    Home: 0,
                    End: data.length - 1,
                  }[event.key];
                  if (next === undefined) return;
                  event.preventDefault();
                  const slots =
                    containerRef.current?.querySelectorAll<SVGRectElement>(
                      'rect[tabindex]'
                    );
                  slots?.[next]?.focus();
                }}
              />
            </g>
          );
        })}
      </svg>

      {hovered && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-1 z-10 -translate-x-1/2 rounded-lg border px-2.5 py-1.5 text-xs shadow-md"
          style={{
            left: `${hoveredLeftPct}%`,
            backgroundColor: tooltipBg,
            borderColor: tooltipBorder,
            color: tooltipText,
          }}
        >
          <div className="font-medium" style={{ color: tooltipLabelColor }}>
            {hovered.label}
          </div>
          <div className="tabular-nums">
            {hovered.value} {unit}
          </div>
        </div>
      )}
    </div>
  );
});
