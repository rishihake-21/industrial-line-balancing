import type { CycleEventRecord } from './productionEvents';

export function estimateWorkload(cycles: CycleEventRecord[], taktSec: number) {
  const times = cycles.filter(c => c.complete && !c.hasRework && !c.overlapping && !c.abnormal)
    .map(c => c.processingTimeSec + c.handlingTimeSec + c.inspectionTimeSec)
    .filter(t => Number.isFinite(t) && t > 0)
    .slice(-30);
  // Exponentially weighted active work per observed cycle. Waiting is not manual work.
  const activeSec = times.length
    ? Math.round(times.reduce((avg, t) => 0.75 * avg + 0.25 * t) * 10) / 10
    : null;
  const loadPct = activeSec !== null && taktSec > 0
    ? Math.round(activeSec / taktSec * 1000) / 10 : null;
  return { samples: times.length, activeSec, loadPct };
}
