import { round1 } from './solver';
import type { StationConfig } from './types';

export interface VisionZone {
  id: string;
  stationId: string;
  label: string;
  /** Normalized 0..1 coordinates on the video frame */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MotionSample {
  timeSec: number;
  /** Zone ID -> motion ratio percentage (0..100) */
  zoneMotion: Record<string, number>;
}

export interface VisionAnalysisConfig {
  /** Pixel luminance delta (0..255) to count a pixel as moving */
  pixelThreshold: number;
  /** Smoothed zone motion % threshold above which a station is classified active */
  activeThresholdPct: number;
  /** Minimum idle gap (sec) to separate discrete work cycles */
  minIdleGapSec: number;
  /** Minimum active burst (sec) to count as a real work cycle */
  minCycleSec: number;
  /** Target Takt Time in seconds for status & delta evaluation */
  taktTimeSec: number;
  /** Shift net duration in seconds for throughput projection */
  availableShiftSec: number;
}

export interface ActivitySegment {
  state: 'active' | 'idle';
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface LineVisionReport {
  zoneId: string;
  stationId: string;
  label: string;
  totalDurationSec: number;
  activeTimeSec: number;
  idleTimeSec: number;
  utilizationPct: number;
  idlePct: number;
  avgMotionPct: number;
  peakMotionPct: number;
  detectedCycles: number;
  avgCycleTimeSec: number;
  minCycleTimeSec: number;
  maxCycleTimeSec: number;
  cycleStdDevSec: number;
  taktDeltaSec: number;
  observedEfficiencyPct: number;
  status: 'balanced' | 'bottleneck' | 'underutilized' | 'starved' | 'inactive';
  recommendation: string;
  segments: ActivitySegment[];
  cycleTimesSec: number[];
  /** Compact downsampled sparkline (<= 60 points) */
  motionSeries: Array<{ t: number; v: number; active: boolean }>;
}

export interface VisionReport {
  id: string;
  sourceName: string;
  sourceType: 'upload' | 'camera' | 'demo_simulation';
  analyzedAtIso: string;
  videoDurationSec: number;
  frameCount: number;
  sampleFps: number;
  taktTimeSec: number;
  overallActiveUtilizationPct: number;
  overallIdlePct: number;
  overallLineEfficiencyPct: number;
  balanceDelayPct: number;
  smoothnessIndexSec: number;
  bottleneckCycleSec: number;
  bottleneckLineId: string | null;
  bottleneckLineLabel: string | null;
  underutilizedLineId: string | null;
  underutilizedLineLabel: string | null;
  estimatedUnitsPerHour: number;
  estimatedUnitsPerShift: number;
  totalDetectedCycles: number;
  summaryText: string;
  recommendations: string[];
  zones: VisionZone[];
  lines: LineVisionReport[];
}

export const DEFAULT_VISION_CONFIG: Omit<
  VisionAnalysisConfig,
  'taktTimeSec' | 'availableShiftSec'
> = {
  pixelThreshold: 14,
  activeThresholdPct: 1.2,
  minIdleGapSec: 0.45,
  minCycleSec: 0.6,
};

export interface DemoVideoPreset {
  id: string;
  title: string;
  shortLabel: string;
  url: string;
  durationSec: number;
  license: string;
  sourceLabel: string;
  defaultTaktSec: number;
  defaultPixelThreshold: number;
  defaultActiveThresholdPct: number;
  zones: VisionZone[];
}

export const DEMO_VIDEO_PRESETS: DemoVideoPreset[] = [
  {
    id: 'worker-zones',
    title: 'Factory Floor — Worker Zone Monitoring (76s)',
    shortLabel: 'Factory Floor (Real)',
    url: '/demo-videos/worker-zones.mp4',
    durationSec: 76.0,
    license: 'CC BY 4.0',
    sourceLabel: 'Intel IoT DevKit',
    defaultTaktSec: 12.0,
    defaultPixelThreshold: 14,
    defaultActiveThresholdPct: 0.8,
    zones: [
      { id: 'Z1', stationId: 'S1', label: 'West Bay (Zone 1)', x: 0.03, y: 0.24, w: 0.28, h: 0.64 },
      { id: 'Z2', stationId: 'S2', label: 'Center Aisle (Zone 2)', x: 0.33, y: 0.20, w: 0.25, h: 0.68 },
      { id: 'Z3', stationId: 'S3', label: 'East Bay (Zone 3)', x: 0.60, y: 0.22, w: 0.22, h: 0.64 },
      { id: 'Z4', stationId: 'S4', label: 'Entry Gate (Zone 4)', x: 0.83, y: 0.14, w: 0.15, h: 0.56 },
    ],
  },
  {
    id: 'top-view-binding',
    title: 'Binding Machine — Top-View Line (27s)',
    shortLabel: 'Top-View Line (Real)',
    url: '/demo-videos/top-view-binding.mp4',
    durationSec: 27.2,
    license: 'CC BY-SA 4.0',
    sourceLabel: 'Wikimedia Commons',
    defaultTaktSec: 8.0,
    defaultPixelThreshold: 28,
    defaultActiveThresholdPct: 14.0,
    zones: [
      { id: 'Z1', stationId: 'S1', label: 'Cover Feeder', x: 0.22, y: 0.02, w: 0.66, h: 0.15 },
      { id: 'Z2', stationId: 'S2', label: 'Glue Roller Station', x: 0.02, y: 0.22, w: 0.37, h: 0.60 },
      { id: 'Z3', stationId: 'S3', label: 'Feed Carriage', x: 0.41, y: 0.20, w: 0.34, h: 0.72 },
      { id: 'Z4', stationId: 'S4', label: 'Clamp & Guide', x: 0.76, y: 0.20, w: 0.22, h: 0.68 },
    ],
  },
  {
    id: 'bottle-pick-place',
    title: 'Bottle Pick & Place — 3-Station Bench (40s)',
    shortLabel: 'Pick & Place (Real)',
    url: '/demo-videos/bottle-pick-place.mp4',
    durationSec: 39.9,
    license: 'CC BY 4.0',
    sourceLabel: 'Intel IoT DevKit',
    defaultTaktSec: 10.0,
    defaultPixelThreshold: 14,
    defaultActiveThresholdPct: 1.0,
    zones: [
      { id: 'Z1', stationId: 'S1', label: 'Station 1 (Left Pick)', x: 0.05, y: 0.18, w: 0.20, h: 0.72 },
      { id: 'Z2', stationId: 'S2', label: 'Station 2 (Center Pick)', x: 0.40, y: 0.18, w: 0.20, h: 0.72 },
      { id: 'Z3', stationId: 'S3', label: 'Station 3 (Right Pick)', x: 0.75, y: 0.18, w: 0.20, h: 0.72 },
    ],
  },
];

/**
 * Auto-generate clean horizontal ROI zones matching the active scenario's stations.
 */
export function createDefaultZones(stations: StationConfig[]): VisionZone[] {
  const count = Math.max(1, stations.length);
  const cols = count <= 4 ? count : Math.ceil(count / 2);
  const rows = count <= 4 ? 1 : 2;
  const padX = 0.03;
  const padY = rows === 1 ? 0.14 : 0.07;
  const gapX = 0.02;
  const gapY = 0.05;

  const cellW = (1 - padX * 2 - gapX * (cols - 1)) / cols;
  const cellH = (1 - padY * 2 - gapY * (rows - 1)) / rows;

  return stations.map((st, idx) => {
    const row = Math.floor(idx / cols);
    const col = idx % cols;
    return {
      id: `Z${idx + 1}`,
      stationId: st.id,
      label: `${st.name} (${st.operatorName.split(' ').slice(-1)[0]})`,
      x: +(padX + col * (cellW + gapX)).toFixed(4),
      y: +(padY + row * (cellH + gapY)).toFixed(4),
      w: +cellW.toFixed(4),
      h: +cellH.toFixed(4),
    };
  });
}

/**
 * Convert RGBA ImageData to single-channel grayscale luminance array (Float32 or Uint8).
 */
export function rgbaToLuminance(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const lum = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
    // Rec. 601 perceived luminance
    lum[i] = Math.round(rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114);
  }
  return lum;
}

/**
 * Compute pixel-level motion ratio (0..100%) per ROI zone using frame differencing
 * and optionally populate a translucent motion heatmap RGBA buffer.
 */
export function computeZoneMotion(
  prevLum: Uint8Array,
  currLum: Uint8Array,
  width: number,
  height: number,
  zones: VisionZone[],
  pixelThreshold: number,
  heatmapOut?: Uint8ClampedArray
): Record<string, number> {
  const len = width * height;
  const movingMask = new Uint8Array(len);

  for (let i = 0; i < len; i++) {
    const diff = Math.abs(currLum[i] - prevLum[i]);
    if (diff >= pixelThreshold) {
      movingMask[i] = 1;
      if (heatmapOut) {
        const p = i * 4;
        const intensity = Math.min(255, diff * 4);
        heatmapOut[p] = intensity > 170 ? 239 : 29; // crimson peaks, cobalt motion
        heatmapOut[p + 1] = intensity > 170 ? 68 : 130;
        heatmapOut[p + 2] = intensity > 170 ? 68 : 246;
        heatmapOut[p + 3] = Math.min(185, 55 + intensity * 0.5);
      }
    } else if (heatmapOut) {
      const p = i * 4;
      heatmapOut[p + 3] = 0;
    }
  }

  const result: Record<string, number> = {};
  for (const zone of zones) {
    const x0 = Math.max(0, Math.floor(zone.x * width));
    const y0 = Math.max(0, Math.floor(zone.y * height));
    const x1 = Math.min(width, Math.ceil((zone.x + zone.w) * width));
    const y1 = Math.min(height, Math.ceil((zone.y + zone.h) * height));

    let totalPixels = 0;
    let movingPixels = 0;

    for (let y = y0; y < y1; y++) {
      const rowOffset = y * width;
      for (let x = x0; x < x1; x++) {
        totalPixels++;
        if (movingMask[rowOffset + x] === 1) movingPixels++;
      }
    }

    result[zone.id] = totalPixels > 0 ? round1((movingPixels / totalPixels) * 100) : 0;
  }

  return result;
}

/**
 * Simple symmetric moving average smoothing.
 */
function smoothSeries(values: number[], windowSize = 3): number[] {
  if (values.length <= 2 || windowSize <= 1) return values;
  const half = Math.floor(windowSize / 2);
  return values.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(values.length - 1, i + half); j++) {
      sum += values[j];
      count++;
    }
    return sum / count;
  });
}

/**
 * Analyze a full motion timeline across all workstation zones and build a rich
 * industrial engineering efficiency report.
 */
export function buildVisionReport(
  sourceName: string,
  sourceType: VisionReport['sourceType'],
  zones: VisionZone[],
  samples: MotionSample[],
  config: VisionAnalysisConfig
): VisionReport {
  const sorted = [...samples].sort((a, b) => a.timeSec - b.timeSec);
  const startSec = sorted.length > 0 ? sorted[0].timeSec : 0;
  const endSec = sorted.length > 0 ? sorted[sorted.length - 1].timeSec : 0;
  const videoDurationSec = Math.max(0, round1(endSec - startSec));
  const avgStepSec =
    sorted.length > 1 ? Math.max(0.05, (endSec - startSec) / (sorted.length - 1)) : 0.2;
  const sampleFps = sorted.length > 1 ? round1(1 / avgStepSec) : 0;

  const lines: LineVisionReport[] = zones.map((zone) => {
    const rawValues = sorted.map((s) => s.zoneMotion[zone.id] ?? 0);
    const smoothed = smoothSeries(rawValues, 3);
    // Edge-preserving threshold: reject isolated single-frame spikes without blurring true idle gaps
    const rawFlags = rawValues.map((v) => v >= config.activeThresholdPct);
    const flags = rawFlags.map((flag, idx) => {
      if (idx === 0 || idx === rawFlags.length - 1) return flag;
      const votes =
        (rawFlags[idx - 1] ? 1 : 0) + (flag ? 1 : 0) + (rawFlags[idx + 1] ? 1 : 0);
      return votes >= 2;
    });

    // Bridge very brief idle blips (< minIdleGapSec) inside active work bursts
    const bridged = [...flags];
    let i = 0;
    while (i < bridged.length) {
      if (!bridged[i]) {
        let j = i;
        while (j < bridged.length && !bridged[j]) j++;
        const gapDur =
          j < sorted.length && i > 0 ? sorted[j].timeSec - sorted[i].timeSec : Infinity;
        if (i > 0 && j < bridged.length && gapDur < config.minIdleGapSec) {
          for (let k = i; k < j; k++) bridged[k] = true;
        }
        i = j;
      } else {
        i++;
      }
    }

    // Build contiguous active / idle segments
    const segments: ActivitySegment[] = [];
    let activeTimeSec = 0;
    let idleTimeSec = 0;

    if (sorted.length >= 2) {
      let segStartIdx = 0;
      let segState: 'active' | 'idle' = bridged[0] ? 'active' : 'idle';

      for (let idx = 1; idx < sorted.length; idx++) {
        const dt = Math.max(0, sorted[idx].timeSec - sorted[idx - 1].timeSec);
        if (bridged[idx - 1]) activeTimeSec += dt;
        else idleTimeSec += dt;

        const curState: 'active' | 'idle' = bridged[idx] ? 'active' : 'idle';
        if (curState !== segState) {
          const sTime = sorted[segStartIdx].timeSec;
          const eTime = sorted[idx].timeSec;
          segments.push({
            state: segState,
            startSec: round1(sTime),
            endSec: round1(eTime),
            durationSec: round1(eTime - sTime),
          });
          segStartIdx = idx;
          segState = curState;
        }
      }

      const lastStart = sorted[segStartIdx].timeSec;
      const lastEnd = sorted[sorted.length - 1].timeSec;
      if (lastEnd > lastStart) {
        segments.push({
          state: segState,
          startSec: round1(lastStart),
          endSec: round1(lastEnd),
          durationSec: round1(lastEnd - lastStart),
        });
      }
    }

    const totalDur = Math.max(0.1, activeTimeSec + idleTimeSec);
    const utilizationPct =
      sorted.length >= 2 ? round1((activeTimeSec / totalDur) * 100) : 0;
    const idlePct = sorted.length >= 2 ? round1(Math.max(0, 100 - utilizationPct)) : 0;

    const avgMotionPct =
      rawValues.length > 0
        ? round1(rawValues.reduce((a, b) => a + b, 0) / rawValues.length)
        : 0;
    const peakMotionPct = rawValues.length > 0 ? round1(Math.max(...rawValues)) : 0;

    // Detect work cycles from active segments >= minCycleSec
    const activeBurstDurs = segments
      .filter((s) => s.state === 'active' && s.durationSec >= config.minCycleSec)
      .map((s) => s.durationSec);

    // Measure full start-to-start cycle pitch when >= 2 active bursts occur
    const activeStarts = segments
      .filter((s) => s.state === 'active' && s.durationSec >= config.minCycleSec)
      .map((s) => s.startSec);

    let cycleTimesSec: number[] = [];
    if (activeStarts.length >= 2) {
      for (let k = 1; k < activeStarts.length; k++) {
        cycleTimesSec.push(round1(activeStarts[k] - activeStarts[k - 1]));
      }
    } else if (activeBurstDurs.length >= 1) {
      cycleTimesSec = [...activeBurstDurs];
    }

    const detectedCycles = activeBurstDurs.length;
    const avgCycleTimeSec =
      cycleTimesSec.length > 0
        ? round1(cycleTimesSec.reduce((a, b) => a + b, 0) / cycleTimesSec.length)
        : activeTimeSec > 0
        ? round1(activeTimeSec)
        : 0;
    const minCycleTimeSec = cycleTimesSec.length > 0 ? round1(Math.min(...cycleTimesSec)) : 0;
    const maxCycleTimeSec = cycleTimesSec.length > 0 ? round1(Math.max(...cycleTimesSec)) : 0;

    const variance =
      cycleTimesSec.length > 1
        ? cycleTimesSec.reduce((acc, c) => acc + (c - avgCycleTimeSec) ** 2, 0) /
          cycleTimesSec.length
        : 0;
    const cycleStdDevSec = round1(Math.sqrt(variance));

    const taktDeltaSec =
      avgCycleTimeSec > 0 && config.taktTimeSec > 0
        ? round1(avgCycleTimeSec - config.taktTimeSec)
        : 0;

    // Efficiency relative to active utilization & cycle stability (capped 0..100%)
    const observedEfficiencyPct =
      avgCycleTimeSec > 0 && config.taktTimeSec > 0
        ? round1(Math.min(100, (Math.min(avgCycleTimeSec, config.taktTimeSec) / avgCycleTimeSec) * (utilizationPct / 100) * 100 + Math.min(20, (1 - Math.min(1, cycleStdDevSec / Math.max(1, avgCycleTimeSec))) * 20) * (utilizationPct > 15 ? 0.2 : 0)))
        : utilizationPct;

    let status: LineVisionReport['status'] = 'balanced';
    let recommendation = 'Operating smoothly within expected motion and cycle bounds.';

    if (peakMotionPct < config.activeThresholdPct || utilizationPct < 5) {
      status = 'inactive';
      recommendation =
        'No sustained operator motion detected. Verify camera framing or check if line is stopped.';
    } else if (utilizationPct < 45) {
      status = 'starved';
      recommendation = `Low active ratio (${utilizationPct}%). Likely starved/waiting on upstream line — merge tasks from overloaded station.`;
    } else if (utilizationPct >= 88 && (avgCycleTimeSec > config.taktTimeSec * 1.02 || config.taktTimeSec === 0)) {
      status = 'bottleneck';
      recommendation = `Overloaded bottleneck (${utilizationPct}% active, avg cycle ${avgCycleTimeSec}s vs ${config.taktTimeSec}s Takt). Offload 1 subtask downstream.`;
    } else if (config.taktTimeSec > 0 && avgCycleTimeSec > config.taktTimeSec * 1.05) {
      status = 'bottleneck';
      recommendation = `Cycle pitch (${avgCycleTimeSec}s) exceeds Takt (${config.taktTimeSec}s) by ${taktDeltaSec}s. Audit method waste or add relief support.`;
    } else if (utilizationPct < 65) {
      status = 'underutilized';
      recommendation = `Moderate idle time (${idlePct}%). Spare capacity available to absorb tasks from bottleneck stations.`;
    } else {
      status = 'balanced';
      recommendation = `Balanced working line (${utilizationPct}% active, ${detectedCycles} cycle(s) captured). Maintain standard work pace.`;
    }

    // Compact sparkline <= 60 points for crisp SVG rendering
    const maxPts = 60;
    const stride = Math.max(1, Math.ceil(sorted.length / maxPts));
    const motionSeries: LineVisionReport['motionSeries'] = [];
    for (let idx = 0; idx < sorted.length; idx += stride) {
      motionSeries.push({
        t: round1(sorted[idx].timeSec),
        v: round1(smoothed[idx]),
        active: bridged[idx],
      });
    }

    return {
      zoneId: zone.id,
      stationId: zone.stationId,
      label: zone.label,
      totalDurationSec: round1(totalDur),
      activeTimeSec: round1(activeTimeSec),
      idleTimeSec: round1(idleTimeSec),
      utilizationPct,
      idlePct,
      avgMotionPct,
      peakMotionPct,
      detectedCycles,
      avgCycleTimeSec,
      minCycleTimeSec,
      maxCycleTimeSec,
      cycleStdDevSec,
      taktDeltaSec,
      observedEfficiencyPct,
      status,
      recommendation,
      segments,
      cycleTimesSec,
      motionSeries,
    };
  });

  const activeLines = lines.filter((l) => l.status !== 'inactive');
  const overallActiveUtilizationPct =
    lines.length > 0
      ? round1(lines.reduce((s, l) => s + l.utilizationPct, 0) / lines.length)
      : 0;
  const overallIdlePct = round1(Math.max(0, 100 - overallActiveUtilizationPct));

  // Classic Yamazumi line balance efficiency using observed cycle times
  const validCycles = activeLines.filter((l) => l.avgCycleTimeSec > 0);
  const bottleneckLine =
    validCycles.length > 0
      ? validCycles.reduce((max, cur) =>
          cur.avgCycleTimeSec > max.avgCycleTimeSec ? cur : max
        )
      : null;

  const bottleneckActiveLine =
    activeLines.length > 0
      ? activeLines.reduce((max, cur) =>
          cur.utilizationPct > max.utilizationPct ? cur : max
        )
      : null;

  const underutilizedLine =
    activeLines.length > 1
      ? activeLines.reduce((min, cur) =>
          cur.utilizationPct < min.utilizationPct ? cur : min
        )
      : null;

  const bottleneckCycleSec = bottleneckLine ? bottleneckLine.avgCycleTimeSec : 0;
  const sumActiveCycle = validCycles.reduce((s, l) => s + l.avgCycleTimeSec, 0);
  const overallLineEfficiencyPct =
    validCycles.length > 0 && bottleneckCycleSec > 0
      ? round1((sumActiveCycle / (validCycles.length * bottleneckCycleSec)) * 100)
      : overallActiveUtilizationPct;
  const balanceDelayPct = round1(Math.max(0, 100 - overallLineEfficiencyPct));

  const smoothnessIndexSec =
    validCycles.length > 0
      ? round1(
          Math.sqrt(
            validCycles.reduce(
              (acc, l) => acc + (bottleneckCycleSec - l.avgCycleTimeSec) ** 2,
              0
            )
          )
        )
      : 0;

  const estimatedUnitsPerHour =
    bottleneckCycleSec > 0 ? Math.floor(3600 / bottleneckCycleSec) : 0;
  const estimatedUnitsPerShift =
    bottleneckCycleSec > 0 && config.availableShiftSec > 0
      ? Math.floor(config.availableShiftSec / bottleneckCycleSec)
      : 0;

  const totalDetectedCycles = lines.reduce((s, l) => s + l.detectedCycles, 0);

  const recommendations: string[] = [];
  if (bottleneckLine && bottleneckLine.status === 'bottleneck') {
    recommendations.push(
      `Primary Bottleneck: ${bottleneckLine.label} (${bottleneckLine.utilizationPct}% active, avg cycle ${bottleneckLine.avgCycleTimeSec}s). Shift 1 subtask downstream.`
    );
  }
  if (underutilizedLine && (underutilizedLine.status === 'starved' || underutilizedLine.status === 'underutilized')) {
    recommendations.push(
      `Spare Capacity: ${underutilizedLine.label} sits idle ${underutilizedLine.idlePct}% of the video — strong candidate to absorb bottleneck work.`
    );
  }
  if (balanceDelayPct > 20) {
    recommendations.push(
      `High Balance Delay (${balanceDelayPct}%): Run SALBP rebalancing using these observed cycle times to recover idle capacity.`
    );
  } else if (activeLines.length > 0) {
    recommendations.push(
      `Line balance delay is ${balanceDelayPct}% across ${activeLines.length} active working line(s). Monitor consistency during peak shift hours.`
    );
  }
  if (activeLines.length === 0) {
    recommendations.push(
      'No active operator motion was detected across the configured ROI zones. Adjust pixel threshold or reposition boxes over workstations.'
    );
  }

  const summaryText =
    activeLines.length === 0
      ? `Analyzed ${sorted.length} frames (${videoDurationSec}s) with no sustained motion detected. Lower the pixel threshold or adjust ROI zones over active operators.`
      : `Computer vision scanned ${sorted.length} frames (${videoDurationSec}s) across ${lines.length} working lines, detecting ${totalDetectedCycles} work cycle(s). Overall active utilization is ${overallActiveUtilizationPct}% with ${overallLineEfficiencyPct}% line efficiency (${balanceDelayPct}% balance delay).${
          bottleneckLine ? ` Peak cycle is ${bottleneckCycleSec}s at ${bottleneckLine.label}.` : ''
        }`;

  return {
    id: `cv_${Date.now()}`,
    sourceName,
    sourceType,
    analyzedAtIso: new Date().toISOString(),
    videoDurationSec,
    frameCount: sorted.length,
    sampleFps,
    taktTimeSec: config.taktTimeSec,
    overallActiveUtilizationPct,
    overallIdlePct,
    overallLineEfficiencyPct,
    balanceDelayPct,
    smoothnessIndexSec,
    bottleneckCycleSec,
    bottleneckLineId: (bottleneckLine ?? bottleneckActiveLine)?.stationId ?? null,
    bottleneckLineLabel: (bottleneckLine ?? bottleneckActiveLine)?.label ?? null,
    underutilizedLineId: underutilizedLine?.stationId ?? null,
    underutilizedLineLabel: underutilizedLine?.label ?? null,
    estimatedUnitsPerHour,
    estimatedUnitsPerShift,
    totalDetectedCycles,
    summaryText,
    recommendations,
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
 * Generate formula-safe downloadable CSV from a Computer Vision Efficiency Report.
 */
export function buildVisionReportCsv(report: VisionReport): string {
  const rows: string[] = [];
  rows.push(
    [
      'Source',
      'Analyzed At',
      'Video Duration (s)',
      'Station ID',
      'Working Line',
      'Status',
      'Active Time (s)',
      'Idle Time (s)',
      'Utilization (%)',
      'Idle (%)',
      'Detected Cycles',
      'Avg Cycle (s)',
      'Min Cycle (s)',
      'Max Cycle (s)',
      'Std Dev (s)',
      'Takt Time (s)',
      'Takt Delta (s)',
      'Avg Motion (%)',
      'Peak Motion (%)',
      'Recommendation',
    ]
      .map(safeCsv)
      .join(',')
  );

  for (const line of report.lines) {
    rows.push(
      [
        report.sourceName,
        report.analyzedAtIso,
        report.videoDurationSec,
        line.stationId,
        line.label,
        line.status,
        line.activeTimeSec,
        line.idleTimeSec,
        line.utilizationPct,
        line.idlePct,
        line.detectedCycles,
        line.avgCycleTimeSec,
        line.minCycleTimeSec,
        line.maxCycleTimeSec,
        line.cycleStdDevSec,
        report.taktTimeSec,
        line.taktDeltaSec,
        line.avgMotionPct,
        line.peakMotionPct,
        line.recommendation,
      ]
        .map(safeCsv)
        .join(',')
    );
  }

  return rows.join('\n');
}

/**
 * Render one frame of a realistic synthetic multi-station factory floor video
 * onto a canvas so users/judges can test the real pixel-level CV pipeline in 1 click.
 */
export function drawSyntheticFactoryFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  timeSec: number,
  zones: VisionZone[]
): void {
  // Subtle industrial concrete floor backdrop
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, width, height);

  // Subtle floor grid markings
  ctx.strokeStyle = '#293548';
  ctx.lineWidth = 1;
  for (let gx = 0; gx < width; gx += 40) {
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, height);
    ctx.stroke();
  }
  for (let gy = 0; gy < height; gy += 40) {
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(width, gy);
    ctx.stroke();
  }

  // Conveyor belt rails across rows
  const rowYs = Array.from(new Set(zones.map((z) => +(z.y + z.h * 0.5).toFixed(2))));
  for (const ry of rowYs) {
    const cy = ry * height;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, cy - 14, width, 28);
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, cy - 14);
    ctx.lineTo(width, cy - 14);
    ctx.moveTo(0, cy + 14);
    ctx.lineTo(width, cy + 14);
    ctx.stroke();

    // Moving belt cleats
    const beltOffset = (timeSec * 36) % 28;
    ctx.strokeStyle = '#334155';
    for (let bx = beltOffset; bx < width; bx += 28) {
      ctx.beginPath();
      ctx.moveTo(bx, cy - 12);
      ctx.lineTo(bx, cy + 12);
      ctx.stroke();
    }
  }

  // Distinct station motion profiles (realistic bottleneck + starved station!)
  zones.forEach((zone, idx) => {
    const zx = zone.x * width;
    const zy = zone.y * height;
    const zw = zone.w * width;
    const zh = zone.h * height;
    const cx = zx + zw / 2;
    const cy = zy + zh / 2;

    // Workbench mat
    ctx.fillStyle = '#334155';
    ctx.fillRect(zx + 6, zy + 6, zw - 12, zh - 12);
    ctx.strokeStyle = '#475569';
    ctx.strokeRect(zx + 6, zy + 6, zw - 12, zh - 12);

    // Cycle period (sec) and active duty fraction per station index
    const profiles = [
      { period: 4.5, duty: 0.72 }, // S1: balanced
      { period: 5.5, duty: 0.94 }, // S2: overloaded bottleneck
      { period: 4.2, duty: 0.75 }, // S3: balanced
      { period: 4.8, duty: 0.68 }, // S4: balanced
      { period: 5.0, duty: 0.56 }, // S5: slightly underutilized
      { period: 5.8, duty: 0.34 }, // S6: starved / high idle
    ];
    const prof = profiles[idx % profiles.length];
    const phase = ((timeSec + idx * 0.6) % prof.period) / prof.period;
    const isWorking = phase < prof.duty;

    // Product workpiece tray on belt
    const trayX = cx + (isWorking ? Math.sin(phase * Math.PI * 10) * 14 : 0);
    const trayY = cy;
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(trayX - 24, trayY - 16, 48, 32);
    ctx.fillStyle = isWorking ? '#3b82f6' : '#64748b';
    ctx.fillRect(trayX - 15, trayY - 10, 30, 20);

    // Operator hands / robotic arms sweeping inside the station zone during active phase
    const handSweep = isWorking ? Math.sin(timeSec * (8.5 + idx * 0.7)) : 0;
    const armReach = isWorking ? Math.cos(timeSec * (6.2 + idx * 0.5)) : 0;
    const baseR = Math.min(zw, zh) * 0.3;

    // Arm linkages
    ctx.strokeStyle = isWorking ? '#f8fafc' : '#64748b';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    const lx = cx - 20 + handSweep * baseR * 0.85;
    const ly = cy + armReach * baseR * 0.55;
    const rx = cx + 20 - handSweep * baseR * 0.85;
    const ry = cy - armReach * baseR * 0.55;

    ctx.beginPath();
    ctx.moveTo(cx - 24, zy + zh - 16);
    ctx.lineTo(lx, ly);
    ctx.moveTo(cx + 24, zy + zh - 16);
    ctx.lineTo(rx, ry);
    ctx.stroke();

    // Left effector/hand
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.arc(lx, ly, 10, 0, Math.PI * 2);
    ctx.fill();

    // Right effector/hand
    ctx.fillStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.arc(rx, ry, 10, 0, Math.PI * 2);
    ctx.fill();

    // Operator silhouette shoulders at bottom of cell
    ctx.fillStyle = isWorking ? '#0ea5e9' : '#475569';
    ctx.beginPath();
    ctx.ellipse(cx + (isWorking ? handSweep * 5 : 0), zy + zh - 16, Math.min(34, zw * 0.28), 11, 0, 0, Math.PI * 2);
    ctx.fill();

    // Head
    ctx.fillStyle = '#fde68a';
    ctx.beginPath();
    ctx.arc(cx + (isWorking ? handSweep * 3 : 0), zy + zh - 16, 8, 0, Math.PI * 2);
    ctx.fill();
  });
}
