import { useMemo } from 'react';
import { AlertTriangle, RotateCcw, ShieldAlert, UserCheck, UserX } from 'lucide-react';
import { formatInr, formatSec } from '../lib/format';
import { calcTaktTimeSec } from '../lib/solver';
import type { ShiftConfig, SimulateResponse, StationConfig, TaskItem } from '../lib/types';

interface SimulatorViewProps {
  tasks: TaskItem[];
  stations: StationConfig[];
  shift: ShiftConfig;
  lastSimulation: SimulateResponse | null;
  onToggleStationActive: (stationId: string) => void;
  onChangeStationEfficiency: (stationId: string, efficiency: number) => void;
  onChangeShift: (patch: Partial<ShiftConfig>, triggerLabel: string) => void;
  onResetDisruptions: () => void;
}

export function SimulatorView({
  tasks,
  stations,
  shift,
  lastSimulation,
  onToggleStationActive,
  onChangeStationEfficiency,
  onChangeShift,
  onResetDisruptions,
}: SimulatorViewProps) {
  const taktTimeSec = calcTaktTimeSec(shift);

  const skillCoverage = useMemo(() => {
    const required = Array.from(
      new Set(tasks.map((t) => t.requiredSkill.trim()).filter(Boolean))
    ).sort();

    return required.map((skill) => {
      const qualified = stations.filter((s) => s.skills.includes(skill));
      const activeQualified = qualified.filter((s) => s.active);
      return {
        skill,
        taskCount: tasks.filter((t) => t.requiredSkill === skill).length,
        activeCount: activeQualified.length,
        totalCount: qualified.length,
        activeNames: activeQualified.map((s) => s.id),
      };
    });
  }, [tasks, stations]);

  const shiftHours = +(shift.availableShiftSec / 3600).toFixed(2);
  const offlineCount = stations.filter((s) => !s.active).length;

  return (
    <div className="space-y-5">
      {/* Live Delta Banner */}
      {lastSimulation && (
        <div
          className={`p-4 rounded-lg border flex flex-wrap items-center justify-between gap-4 text-xs ${
            lastSimulation.feasible
              ? 'bg-blue-50/70 border-blue-200 text-slate-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {!lastSimulation.feasible ? (
              <ShieldAlert className="w-4 h-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <div>
              <div className="font-semibold">
                {lastSimulation.disruptionLabel}
                {!lastSimulation.feasible ? ' — Infeasible' : ' — Rebalanced'}
              </div>
              <div className="text-slate-600 mt-0.5">
                {lastSimulation.feasible
                  ? `${lastSimulation.changeLog.length} task move(s) applied in ${lastSimulation.solveTimeMs}ms · Peak cycle ${formatSec(lastSimulation.kpis.cycleTimeMaxSec)} vs Takt ${formatSec(lastSimulation.taktTimeSec)}`
                  : lastSimulation.errorSummary}
              </div>
            </div>
          </div>

          {lastSimulation.deltaFromPrevious && lastSimulation.feasible && (
            <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums text-xs">
              <span>
                Cycle:{' '}
                <strong
                  className={
                    lastSimulation.deltaFromPrevious.cycleTimeDeltaSec <= 0
                      ? 'text-emerald-700'
                      : 'text-red-700'
                  }
                >
                  {lastSimulation.deltaFromPrevious.cycleTimeDeltaSec > 0 ? '+' : ''}
                  {lastSimulation.deltaFromPrevious.cycleTimeDeltaSec}s
                </strong>
              </span>
              <span>
                Eff:{' '}
                <strong
                  className={
                    lastSimulation.deltaFromPrevious.efficiencyDeltaPct >= 0
                      ? 'text-emerald-700'
                      : 'text-red-700'
                  }
                >
                  {lastSimulation.deltaFromPrevious.efficiencyDeltaPct > 0 ? '+' : ''}
                  {lastSimulation.deltaFromPrevious.efficiencyDeltaPct} pts
                </strong>
              </span>
              <span>
                Output:{' '}
                <strong
                  className={
                    lastSimulation.deltaFromPrevious.outputDeltaUnits >= 0
                      ? 'text-emerald-700'
                      : 'text-red-700'
                  }
                >
                  {lastSimulation.deltaFromPrevious.outputDeltaUnits > 0 ? '+' : ''}
                  {lastSimulation.deltaFromPrevious.outputDeltaUnits}/shift
                </strong>
              </span>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Operator Absenteeism & Speed Factor Matrix */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="p-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Operator Absenteeism &amp; Speed Control
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Toggle any station offline or simulate a trainee speed factor (0.7× takes ~43% longer).
              </p>
            </div>
            <button
              type="button"
              onClick={onResetDisruptions}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Restore All ({offlineCount} off)
            </button>
          </div>

          <div className="divide-y divide-slate-100">
            {stations.map((st) => (
              <div
                key={st.id}
                className={`p-4 flex flex-wrap items-center justify-between gap-4 transition-colors ${
                  st.active ? 'bg-white' : 'bg-slate-50'
                }`}
              >
                <div className="min-w-[180px]">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-900">
                      {st.id}
                    </span>
                    <span className={`text-sm font-semibold ${st.active ? 'text-slate-900' : 'text-slate-500 line-through'}`}>
                      {st.operatorName}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Skills: {st.skills.join(' · ')}
                  </div>
                </div>

                <div className="flex items-center gap-3 flex-1 min-w-[200px] max-w-[260px]">
                  <label
                    htmlFor={`eff-slider-${st.id}`}
                    className="text-xs text-slate-500 shrink-0"
                  >
                    Speed
                  </label>
                  <input
                    id={`eff-slider-${st.id}`}
                    type="range"
                    min="0.5"
                    max="1.3"
                    step="0.05"
                    disabled={!st.active}
                    value={st.efficiency}
                    onChange={(e) =>
                      onChangeStationEfficiency(st.id, Number(e.target.value))
                    }
                    className="flex-1 disabled:opacity-40"
                  />
                  <span className="text-xs font-mono tabular-nums font-semibold text-slate-900 w-10 text-right">
                    {st.efficiency.toFixed(2)}×
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => onToggleStationActive(st.id)}
                  aria-label={`Set ${st.name} (${st.operatorName}) ${st.active ? 'offline' : 'online'}`}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md border flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 w-28 justify-center ${
                    st.active
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-red-50 hover:text-red-800 hover:border-red-200'
                      : 'bg-slate-900 text-white border-slate-900 hover:bg-slate-800'
                  }`}
                >
                  {st.active ? (
                    <>
                      <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      Online
                    </>
                  ) : (
                    <>
                      <UserX className="w-3.5 h-3.5" aria-hidden="true" />
                      Offline
                    </>
                  )}
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Demand Spike, Shift Parameters & ROI Assumptions */}
        <div className="lg:col-span-5 space-y-5">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Demand Spike &amp; Shift Target
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Adjust target output or shift duration to recalculate Takt Time live.
                </p>
              </div>
              <div className="text-right shrink-0">
                <div className="text-[11px] text-slate-500">Takt Time</div>
                <div className="text-lg font-mono font-semibold tabular-nums text-blue-700">
                  {formatSec(taktTimeSec)}
                </div>
              </div>
            </div>

            <div className="space-y-4 pt-1">
              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <label htmlFor="target-output-slider" className="font-medium text-slate-700">
                    Target Output / Shift
                  </label>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {shift.targetOutputUnits} units
                  </span>
                </div>
                <input
                  id="target-output-slider"
                  type="range"
                  min="200"
                  max="1200"
                  step="10"
                  value={shift.targetOutputUnits}
                  onChange={(e) =>
                    onChangeShift(
                      { targetOutputUnits: Number(e.target.value) },
                      `Demand target → ${e.target.value} units/shift`
                    )
                  }
                  className="w-full"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <label htmlFor="shift-hours-slider" className="font-medium text-slate-700">
                    Net Available Shift Duration
                  </label>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {shiftHours} hrs ({shift.availableShiftSec}s)
                  </span>
                </div>
                <input
                  id="shift-hours-slider"
                  type="range"
                  min="4"
                  max="10"
                  step="0.5"
                  value={shiftHours}
                  onChange={(e) => {
                    const sec = Math.round(Number(e.target.value) * 3600);
                    onChangeShift(
                      { availableShiftSec: sec },
                      `Shift duration → ${e.target.value} hrs`
                    );
                  }}
                  className="w-full"
                />
              </div>
            </div>

            <div className="pt-4 border-t border-slate-100 space-y-3">
              <div className="text-xs font-medium text-slate-500">
                ROI &amp; Cost Parameters (₹)
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label htmlFor="roi-worker-cost" className="block text-[11px] text-slate-600 mb-1">
                    Worker / Mo (₹)
                  </label>
                  <input
                    id="roi-worker-cost"
                    type="number"
                    min="0"
                    step="500"
                    value={shift.costPerWorkerPerMonthInr}
                    onChange={(e) =>
                      onChangeShift(
                        { costPerWorkerPerMonthInr: Math.max(0, Number(e.target.value) || 0) },
                        'Updated worker cost assumption'
                      )
                    }
                    className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="roi-margin" className="block text-[11px] text-slate-600 mb-1">
                    Margin / Unit (₹)
                  </label>
                  <input
                    id="roi-margin"
                    type="number"
                    min="0"
                    step="5"
                    value={shift.contributionMarginPerUnitInr}
                    onChange={(e) =>
                      onChangeShift(
                        { contributionMarginPerUnitInr: Math.max(0, Number(e.target.value) || 0) },
                        'Updated contribution margin'
                      )
                    }
                    className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="roi-shifts" className="block text-[11px] text-slate-600 mb-1">
                    Shifts / Mo
                  </label>
                  <input
                    id="roi-shifts"
                    type="number"
                    min="1"
                    max="90"
                    value={shift.shiftsPerMonth}
                    onChange={(e) =>
                      onChangeShift(
                        { shiftsPerMonth: Math.max(1, Number(e.target.value) || 26) },
                        'Updated monthly shifts'
                      )
                    }
                    className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-500">
                Formula: (Saved Stations × {formatInr(shift.costPerWorkerPerMonthInr)}) + (Extra Units × {formatInr(shift.contributionMarginPerUnitInr)} × {shift.shiftsPerMonth} shifts)
              </p>
            </div>
          </div>

          {/* Skill Backup Coverage Matrix */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">Critical Skill Backup Coverage</h3>
            </div>
            <div className="divide-y divide-slate-100 text-xs">
              {skillCoverage.map((row) => (
                <div key={row.skill} className="px-5 py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <span className="font-medium text-slate-900">{row.skill}</span>
                    <span className="text-slate-400"> · {row.taskCount} tasks</span>
                  </div>
                  <div className="font-mono tabular-nums flex items-center gap-2">
                    <span className="text-slate-500">
                      {row.activeNames.length > 0 ? row.activeNames.join(', ') : 'None'}
                    </span>
                    <span
                      className={`font-semibold ${
                        row.activeCount === 0
                          ? 'text-red-700'
                          : row.activeCount === 1
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {row.activeCount}/{row.totalCount}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
