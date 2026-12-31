import type { PipelineVisionReport, CycleEventRecord } from './productionEvents';
import { percentile } from './productionEvents';
import type { SolveResponse, StationResult, StationConfig } from './types';
import type { TwinComparisonResult } from './digitalTwin';

export function activeTimes(cycles: CycleEventRecord[]) {
  return cycles.filter(c => c.complete && !c.hasRework && !c.overlapping && !c.abnormal)
    .map(c => c.processingTimeSec + c.handlingTimeSec + c.inspectionTimeSec)
    .filter(t => Number.isFinite(t) && t > 0);
}

// The assigned standard work is the reference. Customer demand is never a speed signal.
export function calibrateStations(stations: StationConfig[], baseline: StationResult[], report: PipelineVisionReport) {
  const issues: string[] = [];
  const cvByStation: Record<string, number> = {};
  const nextStations = stations.map(st => {
    const current = baseline.find(s => s.stationId === st.id);
    if (!st.active || !current?.used) return st;
    const matches = report.lines.filter(l => l.stationId === st.id);
    const line = matches[0];
    const times = line ? activeTimes(line.cycles) : [];
    if (matches.length !== 1 || times.length < 3 || !(line.avgConfidence >= 0.7) ||
        !(line.unknownPct <= 10) || ['inactive', 'starved', 'blocked'].includes(line.status)) {
      issues.push(st.id + ' needs one reliable zone and at least three complete normal cycles.');
      return st;
    }
    const standard = current.tasks.reduce((sum, task) => sum + task.standardTimeSec, 0);
    const measured = standard / percentile(times, 0.5);
    if (!Number.isFinite(measured) || measured <= 0) {
      issues.push(st.id + ' has invalid standard work.');
      return st;
    }
    cvByStation[st.id] = line.cvRatio;
    const efficiency = Math.max(st.efficiency * 0.8, Math.min(st.efficiency * 1.2, measured));
    return { ...st, efficiency: Math.round(efficiency * 1000) / 1000 };
  });
  if (!Object.keys(cvByStation).length) issues.push('No stations with validated measurements.');
  return { nextStations, cvByStation, issues };
}

export function approvalBlocker(
  report: PipelineVisionReport, expectedContext: string, issues: string[],
  proposed: Pick<SolveResponse, 'feasible'>, twin: TwinComparisonResult,
  entityCount: number, lastApplied: number | null, now: number
): string | null {
  if (report.sourceType === 'demo_simulation' || !expectedContext || report.captureContext !== expectedContext)
    return 'Use a camera or uploaded recording of the current assignment. Demo and outdated reports are preview only.';
  if (issues.length) return issues[0];
  if (!proposed.feasible) return 'No feasible assignment was found.';
  if (!twin.validatedImprovement || !(twin.throughputDeltaUnitsPerHr > 0) ||
      !(twin.leadTimeDeltaSec <= 5) || twin.proposed.completedUnits !== entityCount ||
      twin.current.completedUnits !== entityCount) return 'Require complete simulations, a throughput gain and at most 5 s extra lead time.';
  if (lastApplied !== null && now - lastApplied < 60_000) return 'Wait one minute between approved plans.';
  return null;
}
