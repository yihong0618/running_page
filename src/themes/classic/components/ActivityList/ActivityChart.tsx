import { memo, useMemo } from 'react';
import { SimpleBarChart } from '@/components/SimpleBarChart';
import { DIST_UNIT } from '../../utils/utils';

interface ChartData {
  day: number;
  distance: string;
}

interface ActivityChartProps {
  data: ChartData[];
  yAxisMax: number;
  yAxisTicks: number[];
}

const ActivityChart = memo(function ActivityChart({
  data,
  yAxisMax,
  yAxisTicks,
}: ActivityChartProps) {
  const chartData = useMemo(
    () =>
      data.map((d) => ({
        label: String(d.day),
        value: Number.parseFloat(d.distance) || 0,
      })),
    [data]
  );

  return (
    <SimpleBarChart
      data={chartData}
      unit={DIST_UNIT}
      height={200}
      yAxisMax={yAxisMax}
      yAxisTicks={yAxisTicks}
      barColor="var(--color-primary)"
      tickColor="var(--color-run-table-thead)"
      gridColor="var(--color-run-row-hover-background)"
      tooltipBg="var(--color-run-row-hover-background)"
      tooltipBorder="var(--color-run-row-hover-background)"
      tooltipText="var(--color-run-table-thead)"
      tooltipLabelColor="var(--color-primary)"
    />
  );
});

export default ActivityChart;
