import type { HistoryPoint } from '../types';

interface TrendChartProps {
  title: string;
  unit: string;
  points: HistoryPoint[];
}

export function TrendChart({ title, unit, points }: TrendChartProps) {
  const values = points.map((point) => point.value ?? point.average ?? 0);
  const observedMinimum = values.length ? Math.min(...values) : 0;
  const observedMaximum = values.length ? Math.max(...values) : 1;
  const padding = Math.max(1, (observedMaximum - observedMinimum) * 0.12);
  const minimum = observedMinimum - padding;
  const maximum = observedMaximum + padding;
  const spread = Math.max(1, maximum - minimum);
  const line = points.map((point, index) => {
    const x = points.length <= 1 ? 0 : (index / (points.length - 1)) * 100;
    const y = 100 - (((point.value ?? point.average ?? 0) - minimum) / spread) * 88 - 6;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');

  return (
    <article className="trend-card">
      <div className="trend-header"><span>{title}</span><span>{points.length ? `${observedMinimum.toFixed(0)}–${observedMaximum.toFixed(0)} ${unit}` : 'Awaiting history'}</span></div>
      <svg className="trend" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={`${title} trend`}>
        <line x1="0" x2="100" y1="25" y2="25" /><line x1="0" x2="100" y1="50" y2="50" /><line x1="0" x2="100" y1="75" y2="75" />
        {line && <polyline points={line} />}
      </svg>
      <small>last 30 minutes</small>
    </article>
  );
}
