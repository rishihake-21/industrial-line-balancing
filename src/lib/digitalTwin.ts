import { round1 } from './solver';
import type { StationResult } from './types';

export interface TwinStationSpec {
  stationId: string;
  stationName: string;
  meanCycleSec: number;
  /** Standard deviation (seconds) — modeled deterministically via Box-Muller / seeded LCG */
  stdDevSec: number;
  active: boolean;
  bufferCapacityUnits: number;
}

export interface TwinSimConfig {
  entityCount: number; // e.g., 80 units simulated through virtual line
  warmupUnits: number; // discard warmup transient
  bufferCapacity: number; // default inter-station buffer size
  downtimeStationId?: string | null;
  downtimeDurationSec?: number; // simulated unplanned stoppage injected mid-run
  seed?: number;
}

export interface TwinStationMetrics {
  stationId: string;
  stationName: string;
  utilizationPct: number;
  starvationPct: number;
  blockagePct: number;
  avgQueueUnits: number;
  maxQueueUnits: number;
  downtimeSec: number;
}

export interface TwinSimResult {
  completedUnits: number;
  totalSimTimeSec: number;
  throughputUnitsPerHour: number;
  avgLeadTimeSec: number;
  avgWipUnits: number;
  bottleneckStationId: string | null;
  lineUtilizationPct: number;
  stations: TwinStationMetrics[];
}

export interface TwinComparisonResult {
  current: TwinSimResult;
  proposed: TwinSimResult;
  throughputDeltaUnitsPerHr: number;
  leadTimeDeltaSec: number;
  wipDeltaUnits: number;
  validatedImprovement: boolean;
  verdict: string;
}

/**
 * Deterministic seeded PRNG (Mulberry32) so Digital Twin comparisons are repeatable offline.
 */
function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleCycleTime(mean: number, stdDev: number, rng: () => number): number {
  if (stdDev <= 0.05) return Math.max(0.5, mean);
  // Bounded Box-Muller normal sample (clamped >= 50% mean to avoid negative/unphysical times)
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return Math.max(mean * 0.5, mean + z * stdDev);
}

/**
 * Discrete-Event Simulation (DES) of a serial production line with finite inter-station buffers,
 * stochastic cycle variability, starvation, blockage, and optional machine downtime injection.
 */
export function runDigitalTwinDes(
  stationSpecs: TwinStationSpec[],
  config: TwinSimConfig
): TwinSimResult {
  const activeSpecs = stationSpecs.filter((s) => s.active && s.meanCycleSec > 0);
  if (activeSpecs.length === 0) {
    return {
      completedUnits: 0,
      totalSimTimeSec: 0,
      throughputUnitsPerHour: 0,
      avgLeadTimeSec: 0,
      avgWipUnits: 0,
      bottleneckStationId: null,
      lineUtilizationPct: 0,
      stations: [],
    };
  }

  const m = activeSpecs.length;
  const rng = createSeededRng(config.seed ?? 42027);
  const totalEntities = Math.max(10, config.entityCount);
  const bufCap = Math.max(1, config.bufferCapacity);

  // Per-station DES state
  const busyUntil = new Array<number>(m).fill(0);
  const blockedSince = new Array<number | null>(m).fill(null);
  const currentUnitStart = new Array<number | null>(m).fill(null);
  const unitSystemEntry = new Array<number | null>(m).fill(null);
  const holdingCompleted = new Array<boolean>(m).fill(false);

  // Input buffer queues (queue[i] stores system-entry timestamps waiting BEFORE station i)
  const queues: number[][] = Array.from({ length: m }, () => []);

  // Metrics accumulators
  const busyTime = new Array<number>(m).fill(0);
  const starveTime = new Array<number>(m).fill(0);
  const blockTime = new Array<number>(m).fill(0);
  const maxQueue = new Array<number>(m).fill(0);
  const queueArea = new Array<number>(m).fill(0);
  const downTime = new Array<number>(m).fill(0);

  let downtimeInjected = false;
  let injectedStationIdx = -1;
  if (config.downtimeStationId && (config.downtimeDurationSec ?? 0) > 0) {
    injectedStationIdx = activeSpecs.findIndex((s) => s.stationId === config.downtimeStationId);
  }

  // Feed infinite raw material into station 0 input queue (bounded release pacing)
  let released = 0;
  let completed = 0;
  let simTime = 0;
  let lastSimTime = 0;
  let leadTimeSum = 0;
  let leadTimeCount = 0;
  let wipArea = 0;

  const dtStep = 0.5;
  const maxTime = Math.max(3600, totalEntities * Math.max(...activeSpecs.map((s) => s.meanCycleSec)) * 3.5);

  while (completed < totalEntities && simTime < maxTime) {
    const dt = simTime - lastSimTime;
    if (dt > 0) {
      let curWip = 0;
      for (let i = 0; i < m; i++) {
        queueArea[i] += queues[i].length * dt;
        if (queues[i].length > maxQueue[i]) maxQueue[i] = queues[i].length;
        curWip += queues[i].length + (currentUnitStart[i] !== null ? 1 : 0);
      }
      wipArea += curWip * dt;
    }
    lastSimTime = simTime;

    // Release raw material to station 0 whenever its input buffer has room
    while (released < totalEntities && queues[0].length < bufCap) {
      queues[0].push(simTime);
      released++;
    }

    // Optional unplanned machine downtime injection midway through the run
    if (
      !downtimeInjected &&
      injectedStationIdx >= 0 &&
      completed >= Math.floor(totalEntities * 0.35)
    ) {
      const dur = config.downtimeDurationSec ?? 0;
      busyUntil[injectedStationIdx] = Math.max(busyUntil[injectedStationIdx], simTime) + dur;
      downTime[injectedStationIdx] += dur;
      downtimeInjected = true;
    }

    // Step backward from last station to station 0 so finished items clear downstream first
    for (let i = m - 1; i >= 0; i--) {
      if (currentUnitStart[i] !== null && simTime >= busyUntil[i]) {
        holdingCompleted[i] = true;
      }

      if (holdingCompleted[i]) {
        if (i === m - 1) {
          // Exit line
          const entryT = unitSystemEntry[i] ?? simTime;
          if (completed >= config.warmupUnits) {
            leadTimeSum += simTime - entryT;
            leadTimeCount++;
          }
          completed++;
          holdingCompleted[i] = false;
          currentUnitStart[i] = null;
          unitSystemEntry[i] = null;
          blockedSince[i] = null;
        } else if (queues[i + 1].length < activeSpecs[i + 1].bufferCapacityUnits) {
          // Transfer to downstream buffer
          queues[i + 1].push(unitSystemEntry[i] ?? simTime);
          holdingCompleted[i] = false;
          currentUnitStart[i] = null;
          unitSystemEntry[i] = null;
          blockedSince[i] = null;
        } else {
          // Blocked by full downstream buffer
          if (blockedSince[i] === null) blockedSince[i] = simTime;
          blockTime[i] += dtStep;
        }
      }

      // Start next unit if idle and upstream queue has inventory
      if (currentUnitStart[i] === null && simTime >= busyUntil[i]) {
        if (queues[i].length > 0) {
          const entryT = queues[i].shift()!;
          const cyc = sampleCycleTime(activeSpecs[i].meanCycleSec, activeSpecs[i].stdDevSec, rng);
          currentUnitStart[i] = simTime;
          unitSystemEntry[i] = entryT;
          busyUntil[i] = simTime + cyc;
          busyTime[i] += cyc;
        } else {
          starveTime[i] += dtStep;
        }
      }
    }

    simTime += dtStep;
  }

  const totalSimTimeSec = Math.max(1, round1(simTime));
  const stationMetrics: TwinStationMetrics[] = activeSpecs.map((s, i) => ({
    stationId: s.stationId,
    stationName: s.stationName,
    utilizationPct: round1(Math.min(100, (busyTime[i] / totalSimTimeSec) * 100)),
    starvationPct: round1(Math.min(100, (starveTime[i] / totalSimTimeSec) * 100)),
    blockagePct: round1(Math.min(100, (blockTime[i] / totalSimTimeSec) * 100)),
    avgQueueUnits: round1(queueArea[i] / totalSimTimeSec),
    maxQueueUnits: maxQueue[i],
    downtimeSec: round1(downTime[i]),
  }));

  const bottleneck = stationMetrics.reduce((max, s) =>
    s.utilizationPct > max.utilizationPct ? s : max
  );

  return {
    completedUnits: completed,
    totalSimTimeSec,
    throughputUnitsPerHour: Math.round((completed / totalSimTimeSec) * 3600),
    avgLeadTimeSec: leadTimeCount > 0 ? round1(leadTimeSum / leadTimeCount) : 0,
    avgWipUnits: round1(wipArea / totalSimTimeSec),
    bottleneckStationId: bottleneck?.stationId ?? null,
    lineUtilizationPct: round1(
      stationMetrics.reduce((a, s) => a + s.utilizationPct, 0) / stationMetrics.length
    ),
    stations: stationMetrics,
  };
}

/**
 * Helper to convert FlowBalance StationResult[] into Digital Twin specs using measured CV variability
 * when available (falls back to 12% nominal cycle std dev).
 */
export function stationResultsToTwinSpecs(
  results: StationResult[],
  bufferCapacity: number,
  cvByStation?: Record<string, number>
): TwinStationSpec[] {
  return results.map((sr) => {
    const cv = cvByStation?.[sr.stationId];
    const stdDevRatio = typeof cv === 'number' && Number.isFinite(cv) ? Math.min(0.6, Math.max(0.05, cv)) : 0.12;
    return {
      stationId: sr.stationId,
      stationName: sr.stationName,
      meanCycleSec: sr.loadSec,
      stdDevSec: sr.loadSec > 0 ? round1(sr.loadSec * stdDevRatio) : 0,
      active: sr.active && sr.loadSec > 0,
      bufferCapacityUnits: bufferCapacity,
    };
  });
}

/**
 * Compare Current vs. Proposed rebalanced line in the Digital Twin DES before engineer approval.
 */
export function comparePlansInDigitalTwin(
  currentResults: StationResult[],
  proposedResults: StationResult[],
  config: TwinSimConfig,
  cvByStation?: Record<string, number>
): TwinComparisonResult {
  const current = runDigitalTwinDes(
    stationResultsToTwinSpecs(currentResults, config.bufferCapacity, cvByStation),
    config
  );
  const proposed = runDigitalTwinDes(
    stationResultsToTwinSpecs(proposedResults, config.bufferCapacity, cvByStation),
    config
  );

  const throughputDeltaUnitsPerHr = proposed.throughputUnitsPerHour - current.throughputUnitsPerHour;
  const leadTimeDeltaSec = round1(proposed.avgLeadTimeSec - current.avgLeadTimeSec);
  const wipDeltaUnits = round1(proposed.avgWipUnits - current.avgWipUnits);
  const validatedImprovement = throughputDeltaUnitsPerHr >= 0 && leadTimeDeltaSec <= 5;

  const verdict =
    throughputDeltaUnitsPerHr > 0
      ? `Validated: +${throughputDeltaUnitsPerHr} units/hr (${leadTimeDeltaSec <= 0 ? `${leadTimeDeltaSec}s` : `+${leadTimeDeltaSec}s`} avg lead time) under ${config.bufferCapacity}-unit buffer DES.`
      : throughputDeltaUnitsPerHr === 0
      ? `Neutral throughput change; avg lead time ${leadTimeDeltaSec <= 0 ? 'improved' : 'shifted'} by ${leadTimeDeltaSec}s.`
      : `Caution: Simulated throughput drops by ${Math.abs(throughputDeltaUnitsPerHr)} units/hr due to buffer blocking/variability.`;

  return {
    current,
    proposed,
    throughputDeltaUnitsPerHr,
    leadTimeDeltaSec,
    wipDeltaUnits,
    validatedImprovement,
    verdict,
  };
}
