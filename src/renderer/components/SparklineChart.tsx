import React from 'react';
import type { HistoryPoint } from '../../shared/types';

interface SparklineChartProps {
  points: HistoryPoint[];
  strokeColor: string;
  height?: number;
}

export const SparklineChart: React.FC<SparklineChartProps> = ({
  points,
  strokeColor,
  height = 108
}) => {
  if (points.length < 2) {
    return (
      <div
        className="flex items-center justify-center text-xs text-slate-400 rounded-lg bg-slate-900/50 border border-slate-800/70"
        style={{ height }}
      >
        正在累积趋势采样数据…
      </div>
    );
  }

  const width = 320;
  const padX = 28;
  const padY = 10;
  const plotW = width - padX - 8;
  const plotH = height - padY * 2;

  const coords = points.map((pt, idx) => {
    const x = padX + (idx / Math.max(1, points.length - 1)) * plotW;
    const clamped = Math.max(0, Math.min(100, pt.impactScore));
    const y = padY + plotH - (clamped / 100) * plotH;
    return { x, y };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');

  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padY + plotH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padY + plotH).toFixed(1)} Z`;

  const gridTicks = [0, 25, 50, 75, 100];
  const gradientId = `grad-${strokeColor.replace(/[^a-zA-Z0-9]/g, '')}`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full overflow-visible select-none"
      style={{ height }}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={strokeColor} stopOpacity="0.34" />
          <stop offset="100%" stopColor={strokeColor} stopOpacity="0.02" />
        </linearGradient>
      </defs>

      {gridTicks.map((tick) => {
        const y = padY + plotH - (tick / 100) * plotH;
        return (
          <g key={tick}>
            <line
              x1={padX}
              x2={width - 8}
              y1={y}
              y2={y}
              stroke="rgba(148,163,184,0.14)"
              strokeDasharray="2 3"
            />
            <text
              x={padX - 5}
              y={y + 3}
              textAnchor="end"
              fontSize="9"
              fill="rgba(148,163,184,0.65)"
              className="tabular-nums"
            >
              {tick}
            </text>
          </g>
        );
      })}

      <path d={areaPath} fill={`url(#${gradientId})`} />
      <path
        d={linePath}
        fill="none"
        stroke={strokeColor}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx={coords[coords.length - 1].x}
        cy={coords[coords.length - 1].y}
        r="3"
        fill={strokeColor}
      />
    </svg>
  );
};
