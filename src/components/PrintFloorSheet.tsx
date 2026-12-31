import { Printer, X } from 'lucide-react';
import { formatInr, formatPct, formatSec, STATUS_META } from '../lib/format';
import type { ScenarioData, SolveResponse } from '../lib/types';

interface PrintFloorSheetProps {
  scenario: ScenarioData;
  result: SolveResponse;
  open: boolean;
  onClose: () => void;
}

export function PrintFloorSheet({
  scenario,
  result,
  open,
  onClose,
}: PrintFloorSheetProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print-bg"
      role="dialog"
      aria-modal="true"
      aria-label="Printable Floor Instruction Sheet"
    >
      <div className="bg-white rounded-lg border border-slate-200 max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4 no-print">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Floor-Ready Work Instruction Sheet
            </h2>
            <p className="text-xs text-slate-500">
              {scenario.name} · {result.mode === 'SALBP_1' ? 'SALBP-1 Min Stations' : 'SALBP-2 Max Throughput'} · Takt {formatSec(result.taktTimeSec)}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Printer className="w-3.5 h-3.5" aria-hidden="true" />
              Print / Save PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close floor sheet preview"
              className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="p-6 overflow-y-auto space-y-6">
          <div className="flex flex-wrap items-baseline justify-between gap-4 pb-4 border-b border-slate-200">
            <div>
              <h1 className="text-xl font-bold text-slate-900">
                FlowBalance — {scenario.name}
              </h1>
              <p className="text-xs text-slate-600 mt-1">
                {scenario.sector} · Mode: {result.mode} · Active Stations: {result.kpis.activeStationsUsed}/{result.kpis.totalActiveStations}
              </p>
            </div>
            <div className="flex flex-wrap gap-5 text-xs font-mono tabular-nums text-slate-700">
              <div>
                <div className="text-slate-400">Efficiency</div>
                <div className="font-semibold text-slate-900">{formatPct(result.kpis.lineEfficiencyPct)}</div>
              </div>
              <div>
                <div className="text-slate-400">Peak Cycle</div>
                <div className="font-semibold text-slate-900">{formatSec(result.kpis.cycleTimeMaxSec)}</div>
              </div>
              <div>
                <div className="text-slate-400">Output / Shift</div>
                <div className="font-semibold text-slate-900">{result.kpis.outputPerShift} units</div>
              </div>
              <div>
                <div className="text-slate-400">Est. Savings / Mo</div>
                <div className="font-semibold text-slate-900">{formatInr(result.savingsMonthlyInr)}</div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {result.stationResults.map((sr) => {
              const meta = STATUS_META[sr.status];
              return (
                <div
                  key={sr.stationId}
                  className="print-card border border-slate-200 rounded-md overflow-hidden flex flex-col"
                >
                  <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-slate-900">
                        {sr.stationName} ({sr.stationId})
                      </div>
                      <div className="text-xs text-slate-500">
                        {sr.operatorName} · {sr.efficiency.toFixed(2)}× speed
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <div className="text-xs font-semibold text-slate-900">
                        {sr.active ? formatSec(sr.loadSec) : 'OFF'}
                      </div>
                      <div className={`text-[10px] font-medium ${meta.text}`}>
                        {meta.longLabel}
                      </div>
                    </div>
                  </div>
                  <div className="p-3.5 space-y-2 flex-1">
                    {sr.tasks.length === 0 ? (
                      <div className="text-xs text-slate-400 italic">
                        {sr.active ? 'No tasks assigned (standby)' : 'Operator offline'}
                      </div>
                    ) : (
                      sr.tasks.map((t, i) => (
                        <div
                          key={t.taskId}
                          className="flex items-start justify-between gap-2 text-xs pb-2 border-b border-slate-100 last:border-b-0 last:pb-0"
                        >
                          <div>
                            <div className="font-medium text-slate-900">
                              <span className="font-mono text-slate-500 mr-1.5">
                                {i + 1}. {t.taskId}
                              </span>
                              {t.taskName}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {t.requiredSkill}
                              {t.predecessors.length > 0 ? ` · After ${t.predecessors.join(', ')}` : ''}
                            </div>
                          </div>
                          <div className="font-mono tabular-nums font-medium text-slate-900 shrink-0">
                            {formatSec(t.effectiveTimeSec)}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
