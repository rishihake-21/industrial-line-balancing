import { approvalBlocker, calibrateStations } from '../lib/rebalance';
import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ShieldAlert, X, Activity } from 'lucide-react';
import { comparePlansInDigitalTwin } from '../lib/digitalTwin';
import { formatPct, formatSec } from '../lib/format';
import type { PipelineVisionReport } from '../lib/productionEvents';
import { evaluateAssignment, optimizeLine } from '../lib/solver';
import type { OptimizationMode, ShiftConfig, SolveResponse, StationConfig, TaskItem } from '../lib/types';

interface DigitalTwinApprovalModalProps {
  open: boolean;
  captureContext: string;
  onClose: () => void;
  report: PipelineVisionReport;
  tasks: TaskItem[];
  stations: StationConfig[];
  shift: ShiftConfig;
  mode: OptimizationMode;
  currentResult: SolveResponse;
  lastAppliedAtMs: number | null;
  onApproveAndApply: (nextStations: StationConfig[], reviewed: SolveResponse, note: string) => void;
}

const COOLDOWN_MS = 60_000;

export function DigitalTwinApprovalModal({
  open,
  captureContext,
  onClose,
  report,
  tasks,
  stations,
  shift,
  mode,
  currentResult,
  lastAppliedAtMs,
  onApproveAndApply,
}: DigitalTwinApprovalModalProps) {
  const [bufferCapacity, setBufferCapacity] = useState(3);
  const [entityCount, setEntityCount] = useState(60);
  const [downtimeStationId, setDowntimeStationId] = useState<string>('');
  const [downtimeDurationSec, setDowntimeDurationSec] = useState(60);
  const [approvedChecked, setApprovedChecked] = useState(false);

  const [now, setNow] = useState(Date.now);
  const cooldownRemainingSec = lastAppliedAtMs
    ? Math.max(0, Math.ceil((COOLDOWN_MS - (now - lastAppliedAtMs)) / 1000)) : 0;
  useEffect(() => {
    if (!cooldownRemainingSec) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [cooldownRemainingSec]);

  const proposal = useMemo(() => {
    const { nextStations, cvByStation, issues } = calibrateStations(stations, currentResult.stationResults, report);
    // Compare both plans under the same measured conditions.
    const baseline = evaluateAssignment(tasks, nextStations, shift, currentResult.assignments);
    const proposedResult = optimizeLine({
      tasks,
      stations: nextStations,
      shift,
      mode,
      baselineAssignments: currentResult.assignments,
    });

    const twin = comparePlansInDigitalTwin(
      baseline.stationResults,
      proposedResult.stationResults,
      {
        entityCount,
        warmupUnits: Math.min(8, Math.floor(entityCount * 0.1)),
        bufferCapacity,
        downtimeStationId: downtimeStationId || null,
        downtimeDurationSec: downtimeStationId ? downtimeDurationSec : 0,
        seed: 202701,
      },
      cvByStation
    );

    return { nextStations, proposedResult, twin, issues };
  }, [
    stations,
    report,
    tasks,
    shift,
    mode,
    currentResult,
    entityCount,
    bufferCapacity,
    downtimeStationId,
    downtimeDurationSec,
  ]);

  useEffect(() => setApprovedChecked(false), [proposal]);
  if (!open) return null;

  const { twin, nextStations, proposedResult, issues } = proposal;
  const blocker = approvalBlocker(report, captureContext, issues, proposedResult, twin, entityCount, lastAppliedAtMs, now);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dt-approval-title"
    >
      <div className="bg-white rounded-lg border border-slate-200 max-w-4xl w-full max-h-[90vh] overflow-y-auto">
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div>
            <div className="text-[11px] font-mono text-blue-700 font-semibold">
              Adaptive Optimization · Digital Twin Validation · Human Approval Gate
            </div>
            <h2 id="dt-approval-title" className="text-lg font-bold text-slate-900 mt-0.5">
              Validate &amp; Approve Measured Rebalance
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close approval modal"
            className="p-1.5 rounded hover:bg-slate-100 text-slate-500"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 text-xs">
          {/* Cooldown warning if applicable */}
          {cooldownRemainingSec > 0 && (
            <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-amber-900 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0 text-amber-700" />
              <span>
                Rebalancing cooldown active ({cooldownRemainingSec}s remaining). Review the simulation while waiting.
              </span>
            </div>
          )}

          {/* DES Parameters Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-md p-3.5">
            <div>
              <div className="flex justify-between mb-1">
                <label htmlFor="dt-buffer" className="font-medium text-slate-700">Buffer Size</label>
                <span className="font-mono tabular-nums font-semibold">{bufferCapacity} u</span>
              </div>
              <input
                id="dt-buffer"
                type="range"
                min="1"
                max="8"
                step="1"
                value={bufferCapacity}
                onChange={(e) => setBufferCapacity(Number(e.target.value))}
                className="w-full"
              />
            </div>

            <div>
              <div className="flex justify-between mb-1">
                <label htmlFor="dt-entities" className="font-medium text-slate-700">Sim Units</label>
                <span className="font-mono tabular-nums font-semibold">{entityCount}</span>
              </div>
              <input
                id="dt-entities"
                type="range"
                min="30"
                max="120"
                step="10"
                value={entityCount}
                onChange={(e) => setEntityCount(Number(e.target.value))}
                className="w-full"
              />
            </div>

            <div>
              <label htmlFor="dt-downtime-st" className="block font-medium text-slate-700 mb-1">
                Downtime Fault
              </label>
              <select
                id="dt-downtime-st"
                value={downtimeStationId}
                onChange={(e) => setDowntimeStationId(e.target.value)}
                className="w-full px-2 py-1 border border-slate-300 rounded bg-white text-xs"
              >
                <option value="">None (nominal run)</option>
                {stations.filter((s) => s.active).map((s) => (
                  <option key={s.id} value={s.id}>{s.id} · {s.name}</option>
                ))}
              </select>
            </div>

            <div>
              <div className="flex justify-between mb-1">
                <label htmlFor="dt-downtime-dur" className="font-medium text-slate-700">Stoppage</label>
                <span className="font-mono tabular-nums font-semibold">
                  {downtimeStationId ? `${downtimeDurationSec}s` : '—'}
                </span>
              </div>
              <input
                id="dt-downtime-dur"
                type="range"
                min="15"
                max="240"
                step="15"
                disabled={!downtimeStationId}
                value={downtimeDurationSec}
                onChange={(e) => setDowntimeDurationSec(Number(e.target.value))}
                className="w-full disabled:opacity-40"
              />
            </div>
          </div>

          {/* Verdict Banner */}
          <div
            className={`p-3 rounded-md border flex items-center gap-2 font-medium ${
              !blocker
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <Activity className="w-4 h-4 shrink-0" />
            <span>{blocker ?? twin.verdict}</span>
          </div>

          {/* Current vs Proposed DES KPI Comparison */}
          <div className="grid grid-cols-1 sm:grid-cols-4 border border-slate-200 rounded-md overflow-hidden divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
            <div className="p-3">
              <div className="text-[11px] text-slate-500">Throughput (units/hr)</div>
              <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
                <span className="text-slate-500">{twin.current.throughputUnitsPerHour}</span>
                <span className="text-slate-400">→</span>
                <span className="text-lg font-bold text-slate-900">{twin.proposed.throughputUnitsPerHour}</span>
              </div>
            </div>
            <div className="p-3">
              <div className="text-[11px] text-slate-500">Avg Lead Time</div>
              <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
                <span className="text-slate-500">{formatSec(twin.current.avgLeadTimeSec)}</span>
                <span className="text-slate-400">→</span>
                <span className="text-lg font-bold text-slate-900">{formatSec(twin.proposed.avgLeadTimeSec)}</span>
              </div>
            </div>
            <div className="p-3">
              <div className="text-[11px] text-slate-500">Average WIP</div>
              <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
                <span className="text-slate-500">{twin.current.avgWipUnits}</span>
                <span className="text-slate-400">→</span>
                <span className="text-lg font-bold text-slate-900">{twin.proposed.avgWipUnits}</span>
              </div>
            </div>
            <div className="p-3 bg-slate-50">
              <div className="text-[11px] text-slate-500">Avg Utilization</div>
              <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
                <span className="text-slate-500">{formatPct(twin.current.lineUtilizationPct)}</span>
                <span className="text-slate-400">→</span>
                <span className="text-lg font-bold text-blue-700">{formatPct(twin.proposed.lineUtilizationPct)}</span>
              </div>
            </div>
          </div>

          {/* Measured Station Updates Table */}
          <div className="border border-slate-200 rounded-md overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                  <th className="py-2 px-3">Station</th>
                  <th className="py-2 px-3 text-right">Observed Median</th>
                  <th className="py-2 px-3 text-right">P90 Cycle</th>
                  <th className="py-2 px-3 text-right">CV</th>
                  <th className="py-2 px-3 text-right">Proposed Factor</th>
                  <th className="py-2 px-3 text-right">DES Starve / Block</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {stations.map((st) => {
                  const line = report.lines.find((l) => l.stationId === st.id);
                  const nextSt = nextStations.find((n) => n.id === st.id);
                  const twinSt = twin.proposed.stations.find((s) => s.stationId === st.id);
                  return (
                    <tr key={st.id}>
                      <td className="py-2 px-3 font-medium text-slate-900">
                        {st.id} · {st.name}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">
                        {line ? formatSec(line.medianCycleSec) : '—'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                        {line ? formatSec(line.p90CycleSec) : '—'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                        {line ? line.cvRatio.toFixed(2) : '—'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-blue-700">
                        {st.efficiency.toFixed(2)}× → {(nextSt?.efficiency ?? st.efficiency).toFixed(2)}×
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                        {twinSt
                          ? `${formatPct(twinSt.starvationPct)} / ${formatPct(twinSt.blockagePct)}`
                          : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="space-y-1">
            <strong>Proposed task moves</strong>
            {tasks.filter(t => currentResult.assignments[t.id] !== proposedResult.assignments[t.id]).map(t =>
              <div key={t.id}>{t.name} · {currentResult.assignments[t.id]} → {proposedResult.assignments[t.id] ?? 'Unassigned'}</div>
            )}
          </div>
          <label className="flex items-start gap-2.5 p-3 rounded-md bg-slate-50 border border-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={!!blocker}
              checked={approvedChecked}
              onChange={(e) => setApprovedChecked(e.target.checked)}
              className="mt-0.5 rounded border-slate-300"
            />
            <span className="text-slate-700 leading-relaxed">
              I have reviewed the measured median/P90 cycle evidence and discrete-event Digital Twin simulation above, and approve applying these constraint-aware updates to the production line optimizer.
            </span>
          </label>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-100 rounded-md"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!approvedChecked || !!blocker}
            onClick={() => {
              if (blocker || !approvedChecked) return;
              onApproveAndApply(
                nextStations,
                proposedResult,
                `Approved DES-validated rebalance (${twin.proposed.throughputUnitsPerHour} u/hr projected).`
              );
              setApprovedChecked(false);
              onClose();
            }}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-md flex items-center gap-1.5"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            Approve &amp; Apply Rebalance
          </button>
        </div>
      </div>
    </div>
  );
}
