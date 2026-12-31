import { estimateWorkload } from './workload';
import { round1 } from './solver';
import {
  ACTIVITY_CLASSES,
  type ActivityClass,
  type PolygonZone,
  type ZoneFrameFeatures,
} from './visionPipeline';

export interface ActivitySegmentV2 {
  id: string;
  stationId: string;
  zoneId: string;
  label: ActivityClass;
  startSec: number;
  endSec: number;
  durationSec: number;
  avgConfidence: number;
  isMicroStoppage: boolean;
  isIncomplete: boolean;
  /** Optional human-corrected ground truth label for active-learning feedback loop */
  groundTruthLabel?: ActivityClass;
}

export interface CycleEventRecord {
  cycleId: string;
  stationId: string;
  zoneId: string;
  startSec: number;
  endSec: number;
  totalDurationSec: number;
  processingTimeSec: number;
  handlingTimeSec: number;
  inspectionTimeSec: number;
  waitingTimeSec: number;
  triggerType: 'ENTRY_EXIT' | 'STATE_CYCLE';
  complete: boolean;
  abnormal: boolean;
  hasRework: boolean;
  overlapping: boolean;
}

export interface ProductionEvent {
  eventId: string;
  timeSec: number;
  stationId: string;
  zoneId: string;
  eventType:
    | 'MOTION_ENTRY'
    | 'MOTION_EXIT'
    | 'OP_START'
    | 'OP_COMPLETE'
    | 'MICRO_STOP'
    | 'STARVATION'
    | 'BLOCKAGE'
    | 'REWORK_DETECTED'
    | 'CHANGE_POINT'
    | 'BOTTLENECK_SHIFT';
  detail: string;
  value?: number;
}

export interface RollingBottleneckSlice {
  startSec: number;
  endSec: number;
  bottleneckStationId: string;
  bottleneckLabel: string;
  loadScore: number;
}

export interface ChangePointAlert {
  stationId: string;
  label: string;
  timeSec: number;
  direction: 'SLOWDOWN' | 'SPEEDUP';
  cusumScore: number;
  baselineMedianSec: number;
  recentMedianSec: number;
}

export interface StationAnalyticsV2 {
  zoneId: string;
  stationId: string;
  label: string;
  totalDurationSec: number;
  /** Per-class time & share (%) */
  classBreakdownSec: Record<ActivityClass, number>;
  classBreakdownPct: Record<ActivityClass, number>;
  productivePct: number; // Processing + Handling + Inspection
  wastePct: number; // Waiting + Starved + Blocked + Rework
  unknownPct: number;
  avgConfidence: number;
  lowConfidenceFramePct: number;
  /** Event-based cycle metrics */
  detectedCycles: number;
  completeCycles: number;
  incompleteCycles: number;
  abnormalCycles: number;
  microStoppageCount: number;
  entryCount: number;
  exitCount: number;
  reworkEventCount: number;
  medianCycleSec: number;
  p75CycleSec: number;
  p90CycleSec: number;
  meanCycleSec: number;
  stdDevCycleSec: number;
  cvRatio: number; // coefficient of variation
  processingTimeSharePct: number;
  avgWipCount: number | null;
  avgWorkers: number | null;
  detectorSamples: number;
  workload: ReturnType<typeof estimateWorkload>;
  avgQueueOccupancyPct: number;
  /** Bottleneck intelligence */
  status: 'balanced' | 'bottleneck' | 'starved' | 'blocked' | 'underutilized' | 'inactive';
  rootCause: string;
  congestionRiskPct: number;
  recommendation: string;
  segments: ActivitySegmentV2[];
  cycles: CycleEventRecord[];
}

export interface PipelineVisionReport {
  id: string;
  schemaVersion: '2.0';
  captureContext?: string;
  productLabel?: string;
  sourceName: string;
  sourceType: 'upload' | 'camera' | 'demo_simulation';
  analyzedAtIso: string;
  pipelineLabel: string;
  videoDurationSec: number;
  frameCount: number;
  sampleFps: number;
  taktTimeSec: number;
  /** Aggregate KPIs */
  overallLineEfficiencyPct: number;
  overallProductivePct: number;
  overallWastePct: number;
  balanceDelayPct: number;
  smoothnessIndexSec: number;
  bottleneckCycleSec: number;
  bottleneckStationId: string | null;
  bottleneckLabel: string | null;
  movingBottleneckCount: number;
  totalDetectedCycles: number;
  totalMicroStoppages: number;
  estimatedUnitsPerHour: number;
  estimatedUnitsPerShift: number;
  meanIlluminationGain: number;
  meanAdaptiveThreshold: number;
  /** Intelligence outputs */
  summaryText: string;
  recommendations: string[];
  movingBottlenecks: RollingBottleneckSlice[];
  changePoints: ChangePointAlert[];
  events: ProductionEvent[];
  zones: PolygonZone[];
  lines: StationAnalyticsV2[];
}

/**
 * Percentile helper on sorted numeric array (linear interpolation).
 */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return round1(sorted[0]);
  const pos = (sorted.length - 1) * Math.min(1, Math.max(0, p));
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[base + 1] ?? sorted[base];
  return round1(sorted[base] + rest * (next - sorted[base]));
}

/**
 * Statistical two-sided CUSUM change-point detector on sequential cycle durations.
 */
export function detectCycleChangePoints(
  stationId: string,
  label: string,
  cycles: CycleEventRecord[],
  thresholdK = 0.5,
  decisionH = 2.8
): ChangePointAlert[] {
  const valid = cycles.filter((c) => c.complete && c.totalDurationSec > 0);
  if (valid.length < 4) return [];

  const durations = valid.map((c) => c.totalDurationSec);
  const baselineSlice = durations.slice(0, Math.max(2, Math.floor(durations.length / 2)));
  const baselineMedian = percentile(baselineSlice, 0.5);
  const variance =
    baselineSlice.reduce((acc, v) => acc + (v - baselineMedian) ** 2, 0) / baselineSlice.length;
  const sigma = Math.max(0.5, Math.sqrt(variance));

  const alerts: ChangePointAlert[] = [];
  let sPos = 0;
  let sNeg = 0;

  for (let i = 2; i < valid.length; i++) {
    const z = (valid[i].totalDurationSec - baselineMedian) / sigma;
    sPos = Math.max(0, sPos + z - thresholdK);
    sNeg = Math.max(0, sNeg - z - thresholdK);

    if (sPos > decisionH || sNeg > decisionH) {
      const recentSlice = durations.slice(Math.max(0, i - 2), i + 1);
      alerts.push({
        stationId,
        label,
        timeSec: round1(valid[i].endSec),
        direction: sPos > decisionH ? 'SLOWDOWN' : 'SPEEDUP',
        cusumScore: round1(Math.max(sPos, sNeg)),
        baselineMedianSec: baselineMedian,
        recentMedianSec: percentile(recentSlice, 0.5),
      });
      sPos = 0;
      sNeg = 0;
    }
  }
  return alerts;
}

/**
 * Lightweight Viterbi HMM smoothing over 8 discrete activity states.
 * Strongly favors staying in the current state (eliminating single-frame chatter)
 * while respecting physical transition likelihoods.
 */
export function viterbiSmoothActivities(
  rawLabels: ActivityClass[],
  confidences: number[]
): ActivityClass[] {
  const T = rawLabels.length;
  if (T <= 2) return [...rawLabels];

  const S = ACTIVITY_CLASSES.length;
  const stayLogP = Math.log(0.76);
  const switchLogP = Math.log(0.24 / (S - 1));

  // Small extra penalty for implausible direct jumps (Starved <-> Blocked, etc.)
  const transLog = (from: ActivityClass, to: ActivityClass): number => {
    if (from === to) return stayLogP;
    if ((from === 'Starved' && to === 'Blocked') || (from === 'Blocked' && to === 'Starved')) {
      return switchLogP - 1.2;
    }
    return switchLogP;
  };

  const dp: number[][] = Array.from({ length: T }, () => new Array(S).fill(-Infinity));
  const back: number[][] = Array.from({ length: T }, () => new Array(S).fill(0));

  const emitLog = (t: number, sIdx: number): number => {
    const cls = ACTIVITY_CLASSES[sIdx];
    const conf = Math.min(0.95, Math.max(0.25, confidences[t] ?? 0.6));
    if (rawLabels[t] === cls) return Math.log(conf);
    return Math.log((1 - conf) / (S - 1));
  };

  for (let s = 0; s < S; s++) dp[0][s] = emitLog(0, s);

  for (let t = 1; t < T; t++) {
    for (let s = 0; s < S; s++) {
      let bestScore = -Infinity;
      let bestPrev = 0;
      const toCls = ACTIVITY_CLASSES[s];
      for (let p = 0; p < S; p++) {
        const score = dp[t - 1][p] + transLog(ACTIVITY_CLASSES[p], toCls);
        if (score > bestScore) {
          bestScore = score;
          bestPrev = p;
        }
      }
      dp[t][s] = bestScore + emitLog(t, s);
      back[t][s] = bestPrev;
    }
  }

  // Backtrack optimal sequence
  let bestLast = 0;
  for (let s = 1; s < S; s++) {
    if (dp[T - 1][s] > dp[T - 1][bestLast]) bestLast = s;
  }

  const out: ActivityClass[] = new Array(T);
  out[T - 1] = ACTIVITY_CLASSES[bestLast];
  let cur = bestLast;
  for (let t = T - 2; t >= 0; t--) {
    cur = back[t + 1][cur];
    out[t] = ACTIVITY_CLASSES[cur];
  }
  return out;
}

/**
 * Full Temporal Segmentation, Event-Based Cycle Recognition, Dynamic Bottleneck Intelligence,
 * and Production Event Engine (Layers 7, 8, 9, 10 feedback prep).
 */
export function buildPipelineVisionReport(params: {
  sourceName: string;
  sourceType: PipelineVisionReport['sourceType'];
  pipelineLabel: string;
  zones: PolygonZone[];
  frameFeatures: ZoneFrameFeatures[][]; // per frame -> array of ZoneFrameFeatures
  taktTimeSec: number;
  availableShiftSec: number;
  minSegmentSec?: number;
  microStopMaxSec?: number;
}): PipelineVisionReport {
  const {
    sourceName,
    sourceType,
    pipelineLabel,
    zones,
    frameFeatures,
    taktTimeSec,
    availableShiftSec,
    minSegmentSec = 0.25,
    microStopMaxSec = 2.5,
  } = params;

  const frameCount = frameFeatures.length;
  const times = frameFeatures.map((row, idx) => row[0]?.timeSec ?? idx * 0.1);
  const startSec = frameCount > 0 ? times[0] : 0;
  const endSec = frameCount > 0 ? times[frameCount - 1] : 0;
  const videoDurationSec = Math.max(0.1, round1(endSec - startSec));
  const sampleFps =
    frameCount > 1 ? round1((frameCount - 1) / Math.max(0.1, endSec - startSec)) : 0;

  let illumSum = 0;
  let threshSum = 0;
  let metaSamples = 0;
  for (const row of frameFeatures) {
    if (row[0]) {
      illumSum += row[0].illuminationGain;
      threshSum += row[0].effectiveThreshold;
      metaSamples++;
    }
  }

  const allEvents: ProductionEvent[] = [];
  const allChangePoints: ChangePointAlert[] = [];
  let eventSeq = 1;
  let segSeq = 1;
  let cycSeq = 1;

  const lines: StationAnalyticsV2[] = zones.map((zone, zIdx) => {
    const zFrames = frameFeatures.map((row) => row[zIdx]).filter(Boolean);
    const rawLabels = zFrames.map((f) => f.rawClass);
    const confs = zFrames.map((f) => f.confidence);

    // Viterbi HMM smoothing + minimum-duration hysteresis absorption
    const smoothed = viterbiSmoothActivities(rawLabels, confs);

    // Build contiguous segments
    const segments: ActivitySegmentV2[] = [];
    if (zFrames.length >= 2) {
      let sIdx = 0;
      for (let i = 1; i <= zFrames.length; i++) {
        const isEnd = i === zFrames.length;
        const changed = !isEnd && smoothed[i] !== smoothed[sIdx];
        if (isEnd || changed) {
          const t0 = zFrames[sIdx].timeSec;
          const t1 = isEnd ? zFrames[zFrames.length - 1].timeSec : zFrames[i].timeSec;
          const dur = Math.max(0, round1(t1 - t0));
          const label = smoothed[sIdx];
          const avgC =
            confs.slice(sIdx, i).reduce((a, b) => a + b, 0) / Math.max(1, i - sIdx);

          const isMicroStop =
            (label === 'Waiting' || label === 'Starved' || label === 'Blocked') &&
            dur > 0 &&
            dur <= microStopMaxSec &&
            sIdx > 0 &&
            !isEnd;

          // Merge tiny spurious segments (< minSegmentSec) into predecessor when valid
          if (dur < minSegmentSec && segments.length > 0 && !isEnd) {
            const prev = segments[segments.length - 1];
            prev.endSec = round1(t1);
            prev.durationSec = round1(prev.endSec - prev.startSec);
          } else {
            segments.push({
              id: `SEG_${segSeq++}`,
              stationId: zone.stationId,
              zoneId: zone.id,
              label,
              startSec: round1(t0),
              endSec: round1(t1),
              durationSec: dur,
              avgConfidence: Math.round(avgC * 100) / 100,
              isMicroStoppage: isMicroStop,
              isIncomplete: sIdx === 0 || isEnd,
            });
          }
          sIdx = i;
        }
      }
    }

    // Class duration breakdown
    const classBreakdownSec = ACTIVITY_CLASSES.reduce(
      (acc, c) => ({ ...acc, [c]: 0 }),
      {} as Record<ActivityClass, number>
    );
    for (const seg of segments) {
      classBreakdownSec[seg.label] = round1(classBreakdownSec[seg.label] + seg.durationSec);
    }

    const totalDur = Math.max(
      0.1,
      Object.values(classBreakdownSec).reduce((a, b) => a + b, 0)
    );
    const classBreakdownPct = ACTIVITY_CLASSES.reduce((acc, c) => {
      acc[c] = round1((classBreakdownSec[c] / totalDur) * 100);
      return acc;
    }, {} as Record<ActivityClass, number>);

    const productivePct = round1(
      classBreakdownPct.Processing + classBreakdownPct.Handling + classBreakdownPct.Inspection
    );
    const wastePct = round1(
      classBreakdownPct.Waiting +
        classBreakdownPct.Starved +
        classBreakdownPct.Blocked +
        classBreakdownPct.Rework
    );
    const unknownPct = classBreakdownPct.Unknown;

    const avgConfidence =
      zFrames.length > 0
        ? Math.round((confs.reduce((a, b) => a + b, 0) / zFrames.length) * 100) / 100
        : 0;
    const lowConfidenceFramePct =
      zFrames.length > 0
        ? round1((zFrames.filter((f) => f.rejectedLowConfidence).length / zFrames.length) * 100)
        : 0;

    // Emit raw production events from tracking crossings, rework, micro-stoppages, starvation/blockage
    let entryCount = 0;
    let exitCount = 0;
    let reworkEventCount = 0;
    const entryTimes: number[] = [];
    const exitTimes: number[] = [];

    for (const f of zFrames) {
      if (f.entriesThisFrame > 0) {
        entryCount += f.entriesThisFrame;
        for (let k = 0; k < f.entriesThisFrame; k++) entryTimes.push(f.timeSec);
        allEvents.push({
          eventId: `EVT_${eventSeq++}`,
          timeSec: f.timeSec,
          stationId: zone.stationId,
          zoneId: zone.id,
          eventType: 'MOTION_ENTRY',
          detail: `${zone.label}: motion entered processing zone (${f.entriesThisFrame})`,
          value: f.entriesThisFrame,
        });
      }
      if (f.exitsThisFrame > 0) {
        exitCount += f.exitsThisFrame;
        for (let k = 0; k < f.exitsThisFrame; k++) exitTimes.push(f.timeSec);
        allEvents.push({
          eventId: `EVT_${eventSeq++}`,
          timeSec: f.timeSec,
          stationId: zone.stationId,
          zoneId: zone.id,
          eventType: 'MOTION_EXIT',
          detail: `${zone.label}: motion track exited (${f.exitsThisFrame})`,
          value: f.exitsThisFrame,
        });
      }
      if (f.backflowEvents > 0) {
        reworkEventCount += f.backflowEvents;
        allEvents.push({
          eventId: `EVT_${eventSeq++}`,
          timeSec: f.timeSec,
          stationId: zone.stationId,
          zoneId: zone.id,
          eventType: 'REWORK_DETECTED',
          detail: `${zone.label}: backflow from output to processing zone`,
          value: f.backflowEvents,
        });
      }
    }

    for (const seg of segments) {
      if (seg.isMicroStoppage) {
        allEvents.push({
          eventId: `EVT_${eventSeq++}`,
          timeSec: seg.startSec,
          stationId: zone.stationId,
          zoneId: zone.id,
          eventType: 'MICRO_STOP',
          detail: `${zone.label}: micro-stoppage (${seg.durationSec}s ${seg.label})`,
          value: seg.durationSec,
        });
      } else if (seg.label === 'Starved' && seg.durationSec >= 1.5) {
        allEvents.push({
          eventId: `EVT_${eventSeq++}`,
          timeSec: seg.startSec,
          stationId: zone.stationId,
          zoneId: zone.id,
          eventType: 'STARVATION',
          detail: `${zone.label}: starved for ${seg.durationSec}s`,
          value: seg.durationSec,
        });
      } else if (seg.label === 'Blocked' && seg.durationSec >= 1.5) {
        allEvents.push({
          eventId: `EVT_${eventSeq++}`,
          timeSec: seg.startSec,
          stationId: zone.stationId,
          zoneId: zone.id,
          eventType: 'BLOCKAGE',
          detail: `${zone.label}: blocked downstream for ${seg.durationSec}s`,
          value: seg.durationSec,
        });
      }
    }

    // Event-based cycle recognition (primary: productive state cycle; enriched with entry/exit boundaries)
    const cycles: CycleEventRecord[] = [];
    let current: {
      startSec: number;
      processing: number;
      handling: number;
      inspection: number;
      waiting: number;
      hasRework: boolean;
      incomplete: boolean;
    } | null = null;

    const isProductive = (cls: ActivityClass) =>
      cls === 'Processing' || cls === 'Handling' || cls === 'Inspection' || cls === 'Rework';

    for (let s = 0; s < segments.length; s++) {
      const seg = segments[s];
      if (isProductive(seg.label)) {
        if (!current) {
          current = {
            startSec: seg.startSec,
            processing: 0,
            handling: 0,
            inspection: 0,
            waiting: 0,
            hasRework: false,
            incomplete: s === 0 || segments[s - 1].label === 'Unknown',
          };
          allEvents.push({
            eventId: `EVT_${eventSeq++}`,
            timeSec: seg.startSec,
            stationId: zone.stationId,
            zoneId: zone.id,
            eventType: 'OP_START',
            detail: `${zone.label}: operation started (${seg.label})`,
          });
        }
        if (seg.label === 'Processing') current.processing += seg.durationSec;
        if (seg.label === 'Handling') current.handling += seg.durationSec;
        if (seg.label === 'Inspection') current.inspection += seg.durationSec;
        if (seg.label === 'Rework') {
          current.processing += seg.durationSec;
          current.hasRework = true;
        }
      } else if (current) {
        // Micro-stoppage stays folded inside the active cycle as waitingTimeSec instead of fragmenting cycle count
        if (seg.isMicroStoppage) {
          current.waiting += seg.durationSec;
        } else {
          const endT = seg.startSec;
          const tot = round1(endT - current.startSec);
          if (tot >= 0.6) {
            cycles.push({
              cycleId: `CYC_${cycSeq++}`,
              stationId: zone.stationId,
              zoneId: zone.id,
              startSec: round1(current.startSec),
              endSec: round1(endT),
              totalDurationSec: tot,
              processingTimeSec: round1(current.processing),
              handlingTimeSec: round1(current.handling),
              inspectionTimeSec: round1(current.inspection),
              waitingTimeSec: round1(current.waiting),
              triggerType:
                entryTimes.some((t) => Math.abs(t - current!.startSec) < 2.0) ||
                exitTimes.some((t) => Math.abs(t - endT) < 2.0)
                  ? 'ENTRY_EXIT'
                  : 'STATE_CYCLE',
              complete: !current.incomplete && seg.label !== 'Unknown',
              abnormal: false,
              hasRework: current.hasRework,
              overlapping: false,
            });
            if (cycles[cycles.length - 1].complete) allEvents.push({
              eventId: `EVT_${eventSeq++}`,
              timeSec: round1(endT),
              stationId: zone.stationId,
              zoneId: zone.id,
              eventType: 'OP_COMPLETE',
              detail: `${zone.label}: cycle completed (${tot}s)`,
              value: tot,
            });
          }
          current = null;
        }
      }
    }

    // Flush open trailing cycle as incomplete if >= 0.6s
    if (current) {
      const endT = endSec;
      const tot = round1(endT - current.startSec);
      if (tot >= 0.6) {
        cycles.push({
          cycleId: `CYC_${cycSeq++}`,
          stationId: zone.stationId,
          zoneId: zone.id,
          startSec: round1(current.startSec),
          endSec: round1(endT),
          totalDurationSec: tot,
          processingTimeSec: round1(current.processing),
          handlingTimeSec: round1(current.handling),
          inspectionTimeSec: round1(current.inspection),
          waitingTimeSec: round1(current.waiting),
          triggerType: 'STATE_CYCLE',
          complete: false,
          abnormal: false,
          hasRework: current.hasRework,
          overlapping: false,
        });
      }
    }

    // Detect overlapping cycles using entry-exit timestamp pairs (when multiple parts are simultaneously active)
    for (let c = 1; c < cycles.length; c++) {
      if (cycles[c].startSec < cycles[c - 1].endSec) {
        cycles[c].overlapping = true;
      }
    }

    // Cycle statistics (robust median + P75 + P90)
    const completed = cycles.filter((c) => c.complete);
    const cycDurs = completed.map((c) => c.totalDurationSec);
    const medianCycleSec = percentile(cycDurs, 0.5);
    const p75CycleSec = percentile(cycDurs, 0.75);
    const p90CycleSec = percentile(cycDurs, 0.9);
    const meanCycleSec =
      cycDurs.length > 0 ? round1(cycDurs.reduce((a, b) => a + b, 0) / cycDurs.length) : 0;
    const variance =
      cycDurs.length > 1
        ? cycDurs.reduce((a, v) => a + (v - meanCycleSec) ** 2, 0) / cycDurs.length
        : 0;
    const stdDevCycleSec = round1(Math.sqrt(variance));
    const cvRatio = meanCycleSec > 0 ? round1(stdDevCycleSec / meanCycleSec) : 0;

    // Flag abnormal cycles (> median + 1.8*stdDev or rework)
    for (const c of completed) {
      if (c.hasRework || (cycDurs.length >= 3 && c.totalDurationSec > medianCycleSec + Math.max(2, stdDevCycleSec * 1.8))) {
        c.abnormal = true;
      }
    }

    const totalProc = completed.reduce((a, c) => a + c.processingTimeSec + c.inspectionTimeSec, 0);
    const totalCyc = completed.reduce((a, c) => a + c.totalDurationSec, 0);
    const processingTimeSharePct = totalCyc > 0 ? round1((totalProc / totalCyc) * 100) : 0;

    const people = zFrames.flatMap(f => f.workerCount == null ? [] : [f.workerCount]);
    const samples = zFrames.flatMap((f) => f.wipCount == null ? [] : [f.wipCount]);
    const avgWipCount = samples.length
      ? round1(samples.reduce((a, b) => a + b, 0) / samples.length)
      : null;
    const avgQueueOccupancyPct =
      zFrames.length > 0
        ? round1(
            zFrames.reduce((a, f) => a + f.inputOccupancyPct + f.outputOccupancyPct, 0) /
              (2 * zFrames.length)
          )
        : 0;

    const microStoppageCount = segments.filter((s) => s.isMicroStoppage).length;

    // Statistical change-point detection
    const cps = detectCycleChangePoints(zone.stationId, zone.label, completed);
    allChangePoints.push(...cps);
    for (const cp of cps) {
      allEvents.push({
        eventId: `EVT_${eventSeq++}`,
        timeSec: cp.timeSec,
        stationId: zone.stationId,
        zoneId: zone.id,
        eventType: 'CHANGE_POINT',
        detail: `${zone.label}: CUSUM ${cp.direction.toLowerCase()} detected (${cp.baselineMedianSec}s → ${cp.recentMedianSec}s)`,
        value: cp.cusumScore,
      });
    }

    // Dynamic status & root-cause classification
    let status: StationAnalyticsV2['status'] = 'balanced';
    let rootCause = 'Balanced steady flow within target cycle bounds.';
    let recommendation = 'Maintain standard work sequence and monitor variability.';

    if (productivePct < 5) {
      status = 'inactive';
      rootCause = 'Insufficient sustained visual activity inside station polygon.';
      recommendation = 'Adjust polygon ROI vertices or verify station is staffed and running.';
    } else if (classBreakdownPct.Blocked >= 20) {
      status = 'blocked';
      rootCause = `Downstream blockage (${classBreakdownPct.Blocked}% blocked time; output buffer avg ${avgQueueOccupancyPct}%).`;
      recommendation = 'Clear downstream bottleneck or increase inter-station buffer capacity.';
    } else if (classBreakdownPct.Starved >= 40) {
      status = 'starved';
      rootCause = `Upstream starvation (${classBreakdownPct.Starved}% starved waiting for input material).`;
      recommendation = 'Rebalance tasks from upstream bottleneck into this spare-capacity station.';
    } else if (medianCycleSec > taktTimeSec * 1.05 || (productivePct >= 82 && medianCycleSec >= taktTimeSec * 0.9)) {
      status = 'bottleneck';
      rootCause =
        cvRatio > 0.45
          ? `High cycle variability (CV ${cvRatio}, P90 ${p90CycleSec}s) pushing peak over ${taktTimeSec}s Takt.`
          : `Sustained overload (${productivePct}% productive, median ${medianCycleSec}s vs ${taktTimeSec}s Takt).`;
      recommendation = 'Offload 1 compatible subtask downstream or standardize high-variance step.';
    } else if (productivePct < 58) {
      status = 'underutilized';
      rootCause = `Excess idle/waiting share (${wastePct}%) below balanced utilization band.`;
      recommendation = 'Good candidate to absorb tasks during adaptive rebalancing.';
    }

    // Predictive congestion risk score (0..100%)
    const congestionRiskPct = Math.min(
      100,
      Math.round(
        (taktTimeSec > 0 ? Math.min(60, (p90CycleSec / taktTimeSec) * 40) : 25) +
          Math.min(25, microStoppageCount * 6) +
          Math.min(15, avgQueueOccupancyPct * 0.6)
      )
    );

    return {
      zoneId: zone.id,
      stationId: zone.stationId,
      label: zone.label,
      totalDurationSec: round1(totalDur),
      classBreakdownSec,
      classBreakdownPct,
      productivePct,
      wastePct,
      unknownPct,
      avgConfidence,
      lowConfidenceFramePct,
      detectedCycles: cycles.length,
      completeCycles: cycles.filter((c) => c.complete).length,
      incompleteCycles: cycles.filter((c) => !c.complete).length,
      abnormalCycles: cycles.filter((c) => c.abnormal).length,
      microStoppageCount,
      entryCount,
      exitCount,
      reworkEventCount,
      medianCycleSec,
      p75CycleSec,
      p90CycleSec,
      meanCycleSec,
      stdDevCycleSec,
      cvRatio,
      processingTimeSharePct,
      avgWipCount,
      avgWorkers: people.length ? round1(people.reduce((a, b) => a + b, 0) / people.length) : null,
      detectorSamples: people.length,
      workload: estimateWorkload(cycles, taktTimeSec),
      avgQueueOccupancyPct,
      status,
      rootCause,
      congestionRiskPct,
      recommendation,
      segments,
      cycles,
    };
  });

  // Moving bottleneck analysis across 4 rolling time windows
  const movingBottlenecks: RollingBottleneckSlice[] = [];
  const winCount = Math.min(5, Math.max(2, Math.floor(videoDurationSec / 5)));
  const winSpan = videoDurationSec / winCount;
  let lastBnId: string | null = null;
  let movingBottleneckCount = 0;

  for (let w = 0; w < winCount; w++) {
    const ws = startSec + w * winSpan;
    const we = w === winCount - 1 ? endSec : ws + winSpan;
    let bestId = '';
    let bestLabel = '';
    let bestScore = -1;

    for (const line of lines) {
      let score = 0;
      for (const seg of line.segments) {
        const ov = Math.max(0, Math.min(we, seg.endSec) - Math.max(ws, seg.startSec));
        if (
          seg.label === 'Processing' ||
          seg.label === 'Handling' ||
          seg.label === 'Blocked' ||
          seg.label === 'Rework'
        ) {
          score += ov;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestId = line.stationId;
        bestLabel = line.label;
      }
    }

    if (bestId && bestScore > 0) {
      if (lastBnId && lastBnId !== bestId) {
        movingBottleneckCount++;
        allEvents.push({
          eventId: `EVT_${eventSeq++}`,
          timeSec: round1(ws),
          stationId: bestId,
          zoneId: '',
          eventType: 'BOTTLENECK_SHIFT',
          detail: `Dynamic bottleneck shifted from ${lastBnId} → ${bestId} (${bestLabel})`,
        });
      }
      lastBnId = bestId;
      movingBottlenecks.push({
        startSec: round1(ws),
        endSec: round1(we),
        bottleneckStationId: bestId,
        bottleneckLabel: bestLabel,
        loadScore: round1((bestScore / Math.max(0.1, we - ws)) * 100),
      });
    }
  }

  // Overall line KPIs from robust median cycle times
  const activeLines = lines.filter((l) => l.status !== 'inactive' && l.medianCycleSec > 0);
  const bottleneckLine =
    activeLines.length > 0
      ? activeLines.reduce((max, c) => (c.medianCycleSec > max.medianCycleSec ? c : max))
      : null;

  const bottleneckCycleSec = bottleneckLine ? bottleneckLine.medianCycleSec : 0;
  const sumMed = activeLines.reduce((s, l) => s + l.medianCycleSec, 0);
  const overallLineEfficiencyPct =
    activeLines.length > 0 && bottleneckCycleSec > 0
      ? round1((sumMed / (activeLines.length * bottleneckCycleSec)) * 100)
      : 0;
  const balanceDelayPct = round1(Math.max(0, 100 - overallLineEfficiencyPct));
  const smoothnessIndexSec =
    activeLines.length > 0
      ? round1(
          Math.sqrt(
            activeLines.reduce((a, l) => a + (bottleneckCycleSec - l.medianCycleSec) ** 2, 0)
          )
        )
      : 0;

  const overallProductivePct =
    lines.length > 0
      ? round1(lines.reduce((s, l) => s + l.productivePct, 0) / lines.length)
      : 0;
  const overallWastePct =
    lines.length > 0
      ? round1(lines.reduce((s, l) => s + l.wastePct, 0) / lines.length)
      : 0;

  const totalDetectedCycles = lines.reduce((s, l) => s + l.detectedCycles, 0);
  const totalMicroStoppages = lines.reduce((s, l) => s + l.microStoppageCount, 0);

  const estimatedUnitsPerHour =
    bottleneckCycleSec > 0 ? Math.floor(3600 / bottleneckCycleSec) : 0;
  const estimatedUnitsPerShift =
    bottleneckCycleSec > 0 && availableShiftSec > 0
      ? Math.floor(availableShiftSec / bottleneckCycleSec)
      : 0;

  const recommendations: string[] = [];
  if (bottleneckLine) {
    recommendations.push(
      `Primary Bottleneck: ${bottleneckLine.label} (median ${bottleneckLine.medianCycleSec}s, P90 ${bottleneckLine.p90CycleSec}s, risk ${bottleneckLine.congestionRiskPct}%). ${bottleneckLine.rootCause}`
    );
  }
  if (movingBottleneckCount > 0) {
    recommendations.push(
      `Moving Bottleneck Alert: Constraint shifted ${movingBottleneckCount} time(s) across the video — check upstream feeder pacing and variability.`
    );
  }
  if (allChangePoints.length > 0) {
    const cp = allChangePoints[0];
    recommendations.push(
      `Change-Point Detected at ${cp.label} (${cp.timeSec}s): ${cp.direction} from ${cp.baselineMedianSec}s to ${cp.recentMedianSec}s (CUSUM ${cp.cusumScore}).`
    );
  }
  const spare = lines.find((l) => l.status === 'starved' || l.status === 'underutilized');
  if (spare) {
    recommendations.push(
      `Spare Capacity: ${spare.label} (${spare.wastePct}% waiting/starved) can absorb bottleneck subtasks during approved rebalancing.`
    );
  }
  if (recommendations.length === 0) {
    recommendations.push(
      'Run continuous capture over active production to surface bottlenecks, micro-stoppages, and cycle drift.'
    );
  }

  allEvents.sort((a, b) => a.timeSec - b.timeSec);

  const summaryText = `Analyzed ${frameCount} sequential frames (${videoDurationSec}s @ ${sampleFps} FPS) across ${lines.length} polygonal workstation(s) with ${totalDetectedCycles} event-based cycle(s) and ${totalMicroStoppages} micro-stoppage(s). Productive share: ${overallProductivePct}% · Waste: ${overallWastePct}% · Line Efficiency: ${overallLineEfficiencyPct}% (balance delay ${balanceDelayPct}%).${
    bottleneckLine
      ? ` Peak median cycle: ${bottleneckCycleSec}s at ${bottleneckLine.label}.`
      : ''
  }`;

  return {
    id: `cv2_${Date.now()}`,
    schemaVersion: '2.0',
    sourceName,
    sourceType,
    analyzedAtIso: new Date().toISOString(),
    pipelineLabel,
    videoDurationSec,
    frameCount,
    sampleFps,
    taktTimeSec,
    overallLineEfficiencyPct,
    overallProductivePct,
    overallWastePct,
    balanceDelayPct,
    smoothnessIndexSec,
    bottleneckCycleSec,
    bottleneckStationId: bottleneckLine?.stationId ?? null,
    bottleneckLabel: bottleneckLine?.label ?? null,
    movingBottleneckCount,
    totalDetectedCycles,
    totalMicroStoppages,
    estimatedUnitsPerHour,
    estimatedUnitsPerShift,
    meanIlluminationGain: metaSamples > 0 ? Math.round((illumSum / metaSamples) * 100) / 100 : 1,
    meanAdaptiveThreshold: metaSamples > 0 ? round1(threshSum / metaSamples) : 18,
    summaryText,
    recommendations,
    movingBottlenecks,
    changePoints: allChangePoints,
    events: allEvents.slice(0, 250),
    zones,
    lines,
  };
}

function safeCsv(val: string | number): string {
  const s = String(val ?? '');
  const clean = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(clean) ? `"${clean.replace(/"/g, '""')}"` : clean;
}

/**
 * Formula-safe CSV export for v2 multiclass + event-based CV report.
 */
export function buildPipelineReportCsv(report: PipelineVisionReport): string {
  const header = [
    'Source',
    'Station ID',
    'Workstation',
    'Status',
    'Productive (%)',
    'Processing (%)',
    'Handling (%)',
    'Inspection (%)',
    'Waiting (%)',
    'Starved (%)',
    'Blocked (%)',
    'Rework (%)',
    'Unknown (%)',
    'Product label',
    'Detector samples',
    'Avg people',
    'Avg WIP',
    'Active work (s)',
    'Load vs takt (%)',
    'Work samples',
    'Detected Cycles',
    'Complete Cycles',
    'Micro-Stops',
    'Median Cycle (s)',
    'P75 Cycle (s)',
    'P90 Cycle (s)',
    'CV',
    'Congestion Risk (%)',
    'Entries',
    'Exits',
    'Root Cause',
    'Recommendation',
  ]
    .map(safeCsv)
    .join(',');

  const rows = report.lines.map((l) =>
    [
      report.sourceName,
      l.stationId,
      l.label,
      l.status,
      l.productivePct,
      l.classBreakdownPct.Processing,
      l.classBreakdownPct.Handling,
      l.classBreakdownPct.Inspection,
      l.classBreakdownPct.Waiting,
      l.classBreakdownPct.Starved,
      l.classBreakdownPct.Blocked,
      l.classBreakdownPct.Rework,
      l.classBreakdownPct.Unknown,
      report.productLabel ?? '',
      l.detectorSamples,
      l.avgWorkers ?? '',
      l.avgWipCount ?? '',
      l.workload.activeSec ?? '',
      l.workload.loadPct ?? '',
      l.workload.samples,
      l.detectedCycles,
      l.completeCycles,
      l.microStoppageCount,
      l.medianCycleSec,
      l.p75CycleSec,
      l.p90CycleSec,
      l.cvRatio,
      l.congestionRiskPct,
      l.entryCount,
      l.exitCount,
      l.rootCause,
      l.recommendation,
    ]
      .map(safeCsv)
      .join(',')
  );

  return [header, ...rows].join('\n');
}

/**
 * Export structured Production Event Engine & ground-truth annotation bundle (JSON)
 * compatible with downstream Python / FastAPI / PostgreSQL / MS-TCN training pipelines.
 */
export function buildEventBundleJson(report: PipelineVisionReport): string {
  const annotations = report.lines.flatMap((line) =>
    line.segments
      .filter((s) => Boolean(s.groundTruthLabel))
      .map((s) => ({
        segmentId: s.id,
        stationId: s.stationId,
        startSec: s.startSec,
        endSec: s.endSec,
        predictedLabel: s.label,
        groundTruthLabel: s.groundTruthLabel,
        avgConfidence: s.avgConfidence,
      }))
  );

  return JSON.stringify(
    {
      schemaVersion: report.schemaVersion,
      sourceName: report.sourceName,
      pipelineLabel: report.pipelineLabel,
      analyzedAtIso: report.analyzedAtIso,
      sampleFps: report.sampleFps,
      videoDurationSec: report.videoDurationSec,
      zones: report.zones,
      productLabel: report.productLabel,
      stationMetrics: report.lines.map(({ stationId, avgWorkers, avgWipCount, detectorSamples, workload }) =>
        ({ stationId, avgWorkers, avgWipCount, detectorSamples, workload })),
      events: report.events,
      changePoints: report.changePoints,
      movingBottlenecks: report.movingBottlenecks,
      groundTruthAnnotations: annotations,
      // Intentionally excludes raw footage for privacy & edge-first storage
      rawVideoRetained: false,
    },
    null,
    2
  );
}

/**
 * Compute model agreement metrics whenever the engineer corrects activity labels (active learning feedback).
 */
export function computeAnnotationMetrics(report: PipelineVisionReport): {
  labeledCount: number;
  agreementCount: number;
  accuracyPct: number;
  driftWarning: boolean;
} {
  let labeledCount = 0;
  let agreementCount = 0;
  for (const line of report.lines) {
    for (const seg of line.segments) {
      if (seg.groundTruthLabel) {
        labeledCount++;
        if (seg.groundTruthLabel === seg.label) agreementCount++;
      }
    }
  }
  const accuracyPct = labeledCount > 0 ? round1((agreementCount / labeledCount) * 100) : 100;
  return {
    labeledCount,
    agreementCount,
    accuracyPct,
    driftWarning: labeledCount >= 4 && accuracyPct < 75,
  };
}
