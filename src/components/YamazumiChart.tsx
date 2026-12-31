import { useMemo, useState } from 'react';
import { STATUS_META, formatSec } from '../lib/format';
import type { StationResult, StationTaskAllocation } from '../lib/types';

interface YamazumiChartProps {
  optimizedStations: StationResult[];
  baselineStations?: StationResult[];
  taktTimeSec: number;
  selectedTaskId: string | null;
  onSelectTask?: (taskId: string) => void;
}

interface TooltipState {
  stationName: string;
  operatorName: string;
  allocation: StationTaskAllocation;
  xPct: number;
  yPx: number;
}

function getSegmentColor(status: StationResult['status'], index: number): string {
  if (status === 'bottleneck') {
    const shades = ['#b91c1c', '#dc2626', '#ef4444', '#991b1b'];
    return shades[index % shades.length];
  }
  if (status === 'near_limit') {
    const shades = ['#b45309', '#d97706', '#f59e0b', '#92400e'];
    return shades[index % shades.length];
  }
  const shades = ['#1d4ed8', '#0f766e', '#2563eb', '#0d9488', '#334155', '#0284c7'];
  return shades[index % shades.length];
}

export function YamazumiChart({
  optimizedStations,
  baselineStations,
  taktTimeSec,
  selectedTaskId,
  onSelectTask,
}: YamazumiChartProps) {
  const [viewMode, setViewMode] = useState<'compare' | 'after' | 'before'>('compare');
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  const hasBaseline = Boolean(baselineStations && baselineStations.length > 0);
  const showBaseline = hasBaseline && (viewMode === 'compare' || viewMode === 'before');
  const showOptimized = viewMode === 'compare' || viewMode === 'after' || !hasBaseline;

  const maxLoad = useMemo(() => {
    const vals = [taktTimeSec * 1.12];
    for (const s of optimizedStations) vals.push(s.loadSec);
    if (baselineStations) {
      for (const s of baselineStations) vals.push(s.loadSec);
    }
    const rawMax = Math.max(...vals, 30);
    return Math.ceil(rawMax / 10) * 10;
  }, [optimizedStations, baselineStations, taktTimeSec]);

  const chartHeight = 290;
  const padTop = 26;
  const padBottom = 56;
  const padLeft = 46;
  const padRight = 24;
  const innerHeight = chartHeight - padTop - padBottom;

  const ticks = useMemo(() => {
    const step = maxLoad <= 50 ? 10 : maxLoad <= 100 ? 20 : maxLoad <= 200 ? 40 : 50;
    const arr: number[] = [];
    for (let v = 0; v <= maxLoad; v += step) arr.push(v);
    if (arr[arr.length - 1] < maxLoad) arr.push(maxLoad);
    return arr;
  }, [maxLoad]);

  const renderPanel = (title: string, subtitle: string, stations: StationResult[], keyPrefix: string) => {
    const barSlotWidth = stations.length > 0 ? Math.max(76, Math.min(112, 680 / stations.length)) : 96;
    const svgWidth = Math.max(420, padLeft + padRight + stations.length * barSlotWidth);
    const barWidth = Math.min(60, barSlotWidth - 22);
    const taktY = padTop + innerHeight - Math.min(1, taktTimeSec / maxLoad) * innerHeight;

    return (
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2 mb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
            <p className="text-xs text-slate-500">{subtitle}</p>
          </div>
          <div className="text-xs font-mono tabular-nums text-slate-500">
            Peak:{' '}
            <span className="font-semibold text-slate-900">
              {formatSec(Math.max(0, ...stations.filter((s) => s.used).map((s) => s.loadSec)))}
            </span>
          </div>
        </div>

        <div className="overflow-x-auto pb-1">
          <svg
            viewBox={`0 0 ${svgWidth} ${chartHeight}`}
            className="w-full min-w-[380px] h-auto select-none"
            role="img"
            aria-label={`${title} Yamazumi stacked bar chart`}
            onMouseLeave={() => setTooltip(null)}
          >
            {/* Horizontal grid lines */}
            {ticks.map((tick) => {
              const y = padTop + innerHeight - (tick / maxLoad) * innerHeight;
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={svgWidth - padRight}
                    y2={y}
                    stroke="#e2e8f0"
                    strokeWidth={1}
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    className="fill-slate-400 text-[10px] font-mono tabular-nums"
                  >
                    {tick}s
                  </text>
                </g>
              );
            })}

            {/* Stacked station bars */}
            {stations.map((st, sIdx) => {
              const centerX = padLeft + sIdx * barSlotWidth + barSlotWidth / 2;
              const barX = centerX - barWidth / 2;
              const meta = STATUS_META[st.status];
              let currentTopY = padTop + innerHeight;

              return (
                <g key={`${keyPrefix}-${st.stationId}`}>
                  {/* Offline hatched backdrop */}
                  {!st.active && (
                    <rect
                      x={barX}
                      y={padTop}
                      width={barWidth}
                      height={innerHeight}
                      rx={3}
                      fill="#f1f5f9"
                      stroke="#cbd5e1"
                      strokeDasharray="4 3"
                    />
                  )}

                  {st.tasks.map((alloc, tIdx) => {
                    const segH = Math.max(0, (alloc.effectiveTimeSec / maxLoad) * innerHeight);
                    currentTopY -= segH;
                    const y = currentTopY;
                    const fill = getSegmentColor(st.status, tIdx);
                    const isSelected = selectedTaskId === alloc.taskId;
                    const showLabel = segH >= 15;

                    return (
                      <g
                        key={`${keyPrefix}-${st.stationId}-${alloc.taskId}`}
                        className="cursor-pointer transition-opacity duration-150"
                        opacity={selectedTaskId && !isSelected ? 0.52 : 1}
                        onClick={() => onSelectTask?.(alloc.taskId)}
                        onMouseMove={() =>
                          setTooltip({
                            stationName: st.stationName,
                            operatorName: st.operatorName,
                            allocation: alloc,
                            xPct: (centerX / svgWidth) * 100,
                            yPx: Math.max(8, y - 8),
                          })
                        }
                      >
                        <rect
                          x={barX}
                          y={y + 0.5}
                          width={barWidth}
                          height={Math.max(1, segH - 1)}
                          rx={2}
                          fill={fill}
                          stroke={isSelected ? '#0f172a' : '#ffffff'}
                          strokeWidth={isSelected ? 2 : 1}
                        />
                        {showLabel && (
                          <text
                            x={centerX}
                            y={y + segH / 2 + 3.5}
                            textAnchor="middle"
                            className="fill-white text-[9.5px] font-mono font-medium pointer-events-none"
                          >
                            {alloc.taskId}
                          </text>
                        )}
                      </g>
                    );
                  })}

                  {!st.active && st.tasks.length === 0 && (
                    <text
                      x={centerX}
                      y={padTop + innerHeight / 2 + 3}
                      textAnchor="middle"
                      className="fill-slate-500 text-[10px] font-medium"
                    >
                      Offline
                    </text>
                  )}

                  {/* Station X-axis label */}
                  <text
                    x={centerX}
                    y={padTop + innerHeight + 17}
                    textAnchor="middle"
                    className="fill-slate-800 text-[11px] font-semibold"
                  >
                    {st.stationId}
                  </text>
                  <text
                    x={centerX}
                    y={padTop + innerHeight + 30}
                    textAnchor="middle"
                    className="fill-slate-500 text-[9.5px]"
                  >
                    {st.operatorName.split(' ').slice(-1)[0]}
                  </text>
                  <text
                    x={centerX}
                    y={padTop + innerHeight + 42}
                    textAnchor="middle"
                    className="fill-slate-400 text-[9px] font-mono tabular-nums"
                  >
                    {st.active ? `${st.efficiency.toFixed(1)}×` : '—'}
                  </text>
                </g>
              );
            })}

            {/* Dashed Takt Time threshold line (drawn behind bar load labels) */}
            {taktTimeSec > 0 && (
              <g pointerEvents="none">
                <line
                  x1={padLeft}
                  y1={taktY}
                  x2={svgWidth - padRight}
                  y2={taktY}
                  stroke="#0f172a"
                  strokeWidth={1.5}
                  strokeDasharray="6 4"
                  opacity={0.85}
                />
                <rect
                  x={svgWidth - padRight - 68}
                  y={Math.max(2, taktY - 17)}
                  width={68}
                  height={15}
                  rx={3}
                  fill="#0f172a"
                />
                <text
                  x={svgWidth - padRight - 34}
                  y={Math.max(12.5, taktY - 6.5)}
                  textAnchor="middle"
                  className="fill-white text-[9.5px] font-mono font-semibold tabular-nums"
                >
                  Takt {formatSec(taktTimeSec)}
                </text>
              </g>
            )}

            {/* Total load + non-hue-only status labels with white halo above each bar */}
            {stations.map((st, sIdx) => {
              const centerX = padLeft + sIdx * barSlotWidth + barSlotWidth / 2;
              const meta = STATUS_META[st.status];
              const totalSec = st.tasks.reduce((sum, a) => sum + a.effectiveTimeSec, 0);
              const barTopY = padTop + innerHeight - (totalSec / maxLoad) * innerHeight;
              if (!st.active) return null;

              return (
                <g key={`${keyPrefix}-lbl-${st.stationId}`} pointerEvents="none">
                  <text
                    x={centerX}
                    y={Math.max(11, barTopY - 14)}
                    textAnchor="middle"
                    style={{
                      paintOrder: 'stroke',
                      stroke: '#ffffff',
                      strokeWidth: 4,
                      strokeLinejoin: 'round',
                    }}
                    className={`text-[10.5px] font-mono font-semibold tabular-nums ${
                      st.status === 'bottleneck'
                        ? 'fill-red-700'
                        : st.status === 'near_limit'
                        ? 'fill-amber-700'
                        : 'fill-slate-800'
                    }`}
                  >
                    {formatSec(st.loadSec)}
                  </text>
                  <text
                    x={centerX}
                    y={Math.max(21, barTopY - 4)}
                    textAnchor="middle"
                    style={{
                      paintOrder: 'stroke',
                      stroke: '#ffffff',
                      strokeWidth: 4,
                      strokeLinejoin: 'round',
                    }}
                    className={`text-[9px] font-semibold ${
                      st.status === 'bottleneck'
                        ? 'fill-red-700'
                        : st.status === 'near_limit'
                        ? 'fill-amber-700'
                        : st.status === 'idle'
                        ? 'fill-slate-400'
                        : 'fill-emerald-700'
                    }`}
                  >
                    {meta.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    );
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 relative">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5 pb-4 border-b border-slate-100">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Yamazumi Chart</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Station cycle workload segmented by task · Dashed line marks target Takt Time ({formatSec(taktTimeSec)})
          </p>
        </div>

        <div className="flex items-center gap-4">
          {/* Status key (unboxed) */}
          <div className="hidden lg:flex items-center gap-3 text-xs text-slate-600">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-blue-700 inline-block" aria-hidden="true" />
              OK (&lt;90%)
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-amber-600 inline-block" aria-hidden="true" />
              Near (90–100%)
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-red-700 inline-block" aria-hidden="true" />
              Over (&gt;Takt)
            </span>
          </div>

          {hasBaseline && (
            <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-md" role="group" aria-label="Chart comparison mode">
              {(['compare', 'before', 'after'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setViewMode(m)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    viewMode === m
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {m === 'compare' ? 'Before / After' : m === 'before' ? 'Before' : 'After'}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className={`grid gap-6 ${showBaseline && showOptimized ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'}`}>
        {showBaseline &&
          baselineStations &&
          renderPanel('Before — Baseline Floor', 'Current manual station assignment', baselineStations, 'base')}
        {showOptimized &&
          renderPanel('After — Optimized Balance', 'Constraint-aware balanced workload', optimizedStations, 'opt')}
      </div>

      {tooltip && (
        <div
          className="pointer-events-none absolute z-20 px-3 py-2 bg-slate-900 text-white text-xs rounded-md shadow-lg max-w-[230px]"
          style={{
            left: `${Math.min(72, Math.max(8, tooltip.xPct))}%`,
            bottom: 16,
          }}
        >
          <div className="font-semibold flex items-center justify-between gap-3">
            <span>
              {tooltip.allocation.taskId} · {tooltip.allocation.taskName}
            </span>
          </div>
          <div className="text-slate-300 mt-1 font-mono tabular-nums space-y-0.5">
            <div>
              {tooltip.stationName} ({tooltip.operatorName})
            </div>
            <div>
              Std: {formatSec(tooltip.allocation.standardTimeSec)} · Eff:{' '}
              {formatSec(tooltip.allocation.effectiveTimeSec)}
            </div>
            <div>Skill: {tooltip.allocation.requiredSkill}</div>
          </div>
        </div>
      )}
    </div>
  );
}
