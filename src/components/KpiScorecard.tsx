import { formatInr, formatPct, formatSec } from '../lib/format';
import type { SolveResponse } from '../lib/types';

interface KpiScorecardProps {
  result: SolveResponse;
  targetOutputUnits: number;
}

export function KpiScorecard({ result, targetOutputUnits }: KpiScorecardProps) {
  const { kpis, baselineKpis, savingsMonthlyInr, stationDelta, extraUnitsPerShift } = result;

  const effDelta = baselineKpis ? +(kpis.lineEfficiencyPct - baselineKpis.lineEfficiencyPct).toFixed(1) : 0;
  const bdDelta = baselineKpis ? +(kpis.balanceDelayPct - baselineKpis.balanceDelayPct).toFixed(1) : 0;
  const siDelta = baselineKpis ? +(kpis.smoothnessIndexSec - baselineKpis.smoothnessIndexSec).toFixed(1) : 0;
  const cMaxDelta = baselineKpis ? +(kpis.cycleTimeMaxSec - baselineKpis.cycleTimeMaxSec).toFixed(1) : 0;

  const meetsTakt = kpis.cycleTimeMaxSec > 0 && kpis.cycleTimeMaxSec <= kpis.taktTimeSec + 1e-6;

  return (
    <section
      aria-label="Key Performance Indicators"
      className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 border border-slate-200 bg-white rounded-lg overflow-hidden divide-y md:divide-y-0 md:divide-x divide-slate-200"
    >
      {/* 1. Line Efficiency */}
      <div className="p-4 flex flex-col justify-between gap-2">
        <div className="text-xs font-medium text-slate-500">Line Efficiency</div>
        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {formatPct(kpis.lineEfficiencyPct)}
          </span>
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums">
          {baselineKpis ? (
            <>
              <span>{formatPct(baselineKpis.lineEfficiencyPct)}</span>
              <span aria-hidden="true"> → </span>
              <span className={effDelta >= 0 ? 'text-emerald-700 font-medium' : 'text-red-700 font-medium'}>
                {effDelta >= 0 ? `+${effDelta}` : effDelta} pts
              </span>
            </>
          ) : (
            <span>{kpis.activeStationsUsed} active st.</span>
          )}
        </div>
      </div>

      {/* 2. Balance Delay */}
      <div className="p-4 flex flex-col justify-between gap-2">
        <div className="text-xs font-medium text-slate-500">Balance Delay</div>
        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {formatPct(kpis.balanceDelayPct)}
          </span>
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums">
          {baselineKpis ? (
            <>
              <span>{formatPct(baselineKpis.balanceDelayPct)}</span>
              <span aria-hidden="true"> → </span>
              <span className={bdDelta <= 0 ? 'text-emerald-700 font-medium' : 'text-red-700 font-medium'}>
                {bdDelta <= 0 ? `${bdDelta}` : `+${bdDelta}`} pts
              </span>
            </>
          ) : (
            <span>Idle waste share</span>
          )}
        </div>
      </div>

      {/* 3. Peak Cycle vs Takt */}
      <div className="p-4 flex flex-col justify-between gap-2">
        <div className="text-xs font-medium text-slate-500">Peak Cycle (Cmax)</div>
        <div className="flex items-baseline gap-2">
          <span
            className={`text-2xl font-semibold font-mono tabular-nums ${
              meetsTakt ? 'text-slate-900' : 'text-red-700'
            }`}
          >
            {formatSec(kpis.cycleTimeMaxSec)}
          </span>
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums">
          <span>Takt {formatSec(kpis.taktTimeSec)}</span>
          <span aria-hidden="true"> · </span>
          <span className={meetsTakt ? 'text-emerald-700 font-medium' : 'text-red-700 font-medium'}>
            {meetsTakt ? 'Meets' : 'Over'}
          </span>
          {baselineKpis && cMaxDelta !== 0 ? (
            <>
              <span aria-hidden="true"> ({cMaxDelta > 0 ? `+${cMaxDelta}s` : `${cMaxDelta}s`})</span>
            </>
          ) : null}
        </div>
      </div>

      {/* 4. Smoothness Index */}
      <div className="p-4 flex flex-col justify-between gap-2">
        <div className="text-xs font-medium text-slate-500">Smoothness Index</div>
        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {formatSec(kpis.smoothnessIndexSec)}
          </span>
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums">
          {baselineKpis ? (
            <>
              <span>{formatSec(baselineKpis.smoothnessIndexSec)}</span>
              <span aria-hidden="true"> → </span>
              <span className={siDelta <= 0 ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                {siDelta <= 0 ? `${siDelta}s` : `+${siDelta}s`}
              </span>
            </>
          ) : (
            <span>Lower is fairer</span>
          )}
        </div>
      </div>

      {/* 5. Shift Output */}
      <div className="p-4 flex flex-col justify-between gap-2">
        <div className="text-xs font-medium text-slate-500">Output / Shift</div>
        <div className="flex items-baseline gap-1.5">
          <span className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {kpis.outputPerShift}
          </span>
          <span className="text-xs text-slate-500">units</span>
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums">
          <span>Target {targetOutputUnits}</span>
          {baselineKpis && extraUnitsPerShift !== 0 ? (
            <>
              <span aria-hidden="true"> · </span>
              <span className={extraUnitsPerShift > 0 ? 'text-emerald-700 font-medium' : 'text-red-700 font-medium'}>
                {extraUnitsPerShift > 0 ? `+${extraUnitsPerShift}` : extraUnitsPerShift}
              </span>
            </>
          ) : null}
        </div>
      </div>

      {/* 6. Monthly Savings (₹) */}
      <div className="p-4 flex flex-col justify-between gap-2 bg-slate-50/70">
        <div className="text-xs font-medium text-slate-500">Est. Savings / Mo</div>
        <div className="flex items-baseline gap-2">
          <span
            className={`text-2xl font-semibold font-mono tabular-nums ${
              savingsMonthlyInr >= 0 ? 'text-blue-700' : 'text-red-700'
            }`}
          >
            {formatInr(savingsMonthlyInr)}
          </span>
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
          {stationDelta > 0
            ? `${stationDelta} st. saved`
            : `${kpis.activeStationsUsed}/${kpis.totalActiveStations} st.`}
          <span aria-hidden="true"> · </span>
          <span>
            {extraUnitsPerShift >= 0 ? `+${extraUnitsPerShift}` : extraUnitsPerShift}/shift
          </span>
        </div>
      </div>
    </section>
  );
}
