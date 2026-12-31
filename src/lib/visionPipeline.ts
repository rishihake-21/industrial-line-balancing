import { round1 } from './solver';

export interface Point2D {
  /** Normalized 0..1 frame coordinates */
  x: number;
  y: number;
}

export interface PolygonZone {
  id: string;
  stationId: string;
  label: string;
  /** Ordered polygon vertices (normalized 0..1, >= 3 points) */
  points: Point2D[];
  /** Optional exclusion polygons inside/overlapping the station (ignored during motion/blob analysis) */
  exclusions?: Point2D[][];
  /** Virtual entry/exit line fraction along workstation axis (0..1) */
  linePosition?: number;
}

export interface WorkstationSubMasks {
  zoneId: string;
  stationId: string;
  fullMask: Uint8Array;
  inputMask: Uint8Array;
  processingMask: Uint8Array;
  outputMask: Uint8Array;
  fullPixelCount: number;
  inputPixelCount: number;
  processingPixelCount: number;
  outputPixelCount: number;
  /** Bounding box in pixel coordinates for fast loops */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Entry line X (or Y) inside pixel bounds */
  entrySplitX: number;
  exitSplitX: number;
  centroidX: number;
  centroidY: number;
}

export type ActivityClass =
  | 'Processing'
  | 'Handling'
  | 'Inspection'
  | 'Waiting'
  | 'Starved'
  | 'Blocked'
  | 'Rework'
  | 'Unknown';

export const ACTIVITY_CLASSES: ActivityClass[] = [
  'Processing',
  'Handling',
  'Inspection',
  'Waiting',
  'Starved',
  'Blocked',
  'Rework',
  'Unknown',
];

export interface PreprocessingConfig {
  /** Learning rate (0.01..0.25) for exponential running background model */
  bgAlpha: number;
  /** Foreground delta threshold (normalized luminance 0..255) */
  fgThreshold: number;
  /** Suppress pure shadow pixels where luminance drops slightly with low chromatic change */
  shadowSuppression: boolean;
  /** Compensate global lighting/exposure shift across frames */
  illuminationNormalization: boolean;
  /** Apply 3x3 morphological opening (erode + dilate) to kill isolated speckle noise */
  morphOpening: boolean;
  /** Minimum blob pixel area for persistent object tracking */
  minBlobAreaPx: number;
  /** Auto-calibrate threshold from observed background noise sigma */
  autoThreshold: boolean;
}

export const DEFAULT_PREPROCESSING: PreprocessingConfig = {
  bgAlpha: 0.08,
  fgThreshold: 18,
  shadowSuppression: true,
  illuminationNormalization: true,
  morphOpening: true,
  minBlobAreaPx: 14,
  autoThreshold: true,
};

export interface TrackedObject {
  trackId: number;
  cx: number; // normalized 0..1
  cy: number;
  w: number;
  h: number;
  vx: number; // normalized units / sec
  vy: number;
  ax: number;
  ay: number;
  areaPx: number;
  ageFrames: number;
  missedFrames: number;
  zoneId: string | null;
  subZone: 'input' | 'processing' | 'output' | null;
  enteredProcessingAtSec: number | null;
  dwellSec: number;
  crossedEntry: boolean;
  crossedExit: boolean;
  history: Array<{ t: number; x: number; y: number }>;
}

export interface ZoneFrameFeatures {
  zoneId: string;
  stationId: string;
  timeSec: number;
  /** Foreground ratio (0..100%) inside full polygon after preprocessing */
  fgPct: number;
  /** Input / Processing / Output buffer occupancy ratios (0..100%) */
  inputOccupancyPct: number;
  processingOccupancyPct: number;
  outputOccupancyPct: number;
  /** Optical-flow-inspired block-matching motion magnitude (px/frame) & angle (deg) */
  flowMagnitude: number;
  flowAngleDeg: number;
  /** Tracked object/workpiece counts & kinematics */
  activeTrackCount: number;
  /** null until a product-aware detector supplies a measurement. */
  wipCount: number | null;
  workerCount?: number;
  meanVelocity: number;
  meanAcceleration: number;
  maxDwellSec: number;
  /** Virtual line-crossing event counters on this frame */
  entriesThisFrame: number;
  exitsThisFrame: number;
  /** Re-entry / backflow detected (output -> processing / input) */
  backflowEvents: number;
  /** Predicted occlusion / overlapping blobs indicator */
  occlusionDetected: boolean;
  /** Illumination gain factor applied for this frame */
  illuminationGain: number;
  /** Adaptive noise threshold used for this frame */
  effectiveThreshold: number;
  /** Activity classification + confidence */
  rawClass: ActivityClass;
  confidence: number;
  rejectedLowConfidence: boolean;
}

/**
 * Convert rectangular VisionZone {x,y,w,h} into a 4-vertex PolygonZone.
 */
export function rectToPolygon(
  id: string,
  stationId: string,
  label: string,
  x: number,
  y: number,
  w: number,
  h: number
): PolygonZone {
  return {
    id,
    stationId,
    label,
    points: [
      { x: +x.toFixed(4), y: +y.toFixed(4) },
      { x: +(x + w).toFixed(4), y: +y.toFixed(4) },
      { x: +(x + w).toFixed(4), y: +(y + h).toFixed(4) },
      { x: +x.toFixed(4), y: +(y + h).toFixed(4) },
    ],
    exclusions: [],
  };
}

/**
 * Ray-casting point-in-polygon check (normalized or pixel coordinates).
 */
export function pointInPolygon(px: number, py: number, polygon: Point2D[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Build rasterized boolean sub-zone masks (Input / Processing / Output) for every PolygonZone,
 * excluding any configured exclusion polygons.
 */
export function buildSubZoneMasks(
  zones: PolygonZone[],
  width: number,
  height: number
): WorkstationSubMasks[] {
  const total = width * height;
  return zones.map((zone) => {
    const fullMask = new Uint8Array(total);
    const inputMask = new Uint8Array(total);
    const processingMask = new Uint8Array(total);
    const outputMask = new Uint8Array(total);

    const xs = zone.points.map((p) => p.x * width);
    const ys = zone.points.map((p) => p.y * height);
    const x0 = Math.max(0, Math.floor(Math.min(...xs)));
    const y0 = Math.max(0, Math.floor(Math.min(...ys)));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(...xs)));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(...ys)));
    const spanW = Math.max(1, x1 - x0);
    const entrySplitX = x0 + spanW * 0.25;
    const exitSplitX = x0 + spanW * 0.75;

    const exclusions = zone.exclusions ?? [];

    let fullPixelCount = 0;
    let inputPixelCount = 0;
    let processingPixelCount = 0;
    let outputPixelCount = 0;
    let sumX = 0;
    let sumY = 0;

    for (let y = y0; y <= y1; y++) {
      const ny = (y + 0.5) / height;
      const row = y * width;
      for (let x = x0; x <= x1; x++) {
        const nx = (x + 0.5) / width;
        if (!pointInPolygon(nx, ny, zone.points)) continue;

        let excluded = false;
        for (const ex of exclusions) {
          if (pointInPolygon(nx, ny, ex)) {
            excluded = true;
            break;
          }
        }
        if (excluded) continue;

        const idx = row + x;
        fullMask[idx] = 1;
        fullPixelCount++;
        sumX += x;
        sumY += y;

        if (x < entrySplitX) {
          inputMask[idx] = 1;
          inputPixelCount++;
        } else if (x > exitSplitX) {
          outputMask[idx] = 1;
          outputPixelCount++;
        } else {
          processingMask[idx] = 1;
          processingPixelCount++;
        }
      }
    }

    return {
      zoneId: zone.id,
      stationId: zone.stationId,
      fullMask,
      inputMask,
      processingMask,
      outputMask,
      fullPixelCount,
      inputPixelCount,
      processingPixelCount,
      outputPixelCount,
      x0,
      y0,
      x1,
      y1,
      entrySplitX,
      exitSplitX,
      centroidX: fullPixelCount > 0 ? sumX / fullPixelCount / width : (x0 + x1) / (2 * width),
      centroidY: fullPixelCount > 0 ? sumY / fullPixelCount / height : (y0 + y1) / (2 * height),
    };
  });
}

/**
 * 3x3 binary morphological erosion.
 */
function erode3x3(src: Uint8Array, width: number, height: number): Uint8Array {
  const dst = new Uint8Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    const r = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = r + x;
      if (
        src[i] &&
        src[i - 1] &&
        src[i + 1] &&
        src[i - width] &&
        src[i + width] &&
        src[i - width - 1] &&
        src[i - width + 1] &&
        src[i + width - 1] &&
        src[i + width + 1]
      ) {
        dst[i] = 1;
      }
    }
  }
  return dst;
}

/**
 * 3x3 binary morphological dilation.
 */
function dilate3x3(src: Uint8Array, width: number, height: number): Uint8Array {
  const dst = new Uint8Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    const r = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = r + x;
      if (
        src[i] ||
        src[i - 1] ||
        src[i + 1] ||
        src[i - width] ||
        src[i + width] ||
        src[i - width - 1] ||
        src[i - width + 1] ||
        src[i + width - 1] ||
        src[i + width + 1]
      ) {
        dst[i] = 1;
      }
    }
  }
  return dst;
}

/**
 * Connected-component blob extraction inside binary mask (fast 4-connected BFS with cap).
 */
interface RawBlob {
  cx: number;
  cy: number;
  w: number;
  h: number;
  areaPx: number;
}

function extractBlobs(
  mask: Uint8Array,
  width: number,
  height: number,
  minAreaPx: number,
  maxBlobs = 24
): RawBlob[] {
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  const blobs: RawBlob[] = [];

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const start = y * width + x;
      if (!mask[start] || visited[start]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let sumX = 0;
      let sumY = 0;
      let count = 0;

      while (head < tail) {
        const idx = queue[head++];
        const py = Math.floor(idx / width);
        const px = idx - py * width;
        sumX += px;
        sumY += py;
        count++;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;

        const n1 = idx - 1;
        const n2 = idx + 1;
        const n3 = idx - width;
        const n4 = idx + width;
        if (px > 0 && mask[n1] && !visited[n1]) {
          visited[n1] = 1;
          queue[tail++] = n1;
        }
        if (px < width - 1 && mask[n2] && !visited[n2]) {
          visited[n2] = 1;
          queue[tail++] = n2;
        }
        if (py > 0 && mask[n3] && !visited[n3]) {
          visited[n3] = 1;
          queue[tail++] = n3;
        }
        if (py < height - 1 && mask[n4] && !visited[n4]) {
          visited[n4] = 1;
          queue[tail++] = n4;
        }
      }

      if (count >= minAreaPx) {
        blobs.push({
          cx: sumX / count / width,
          cy: sumY / count / height,
          w: (maxX - minX + 1) / width,
          h: (maxY - minY + 1) / height,
          areaPx: count,
        });
        if (blobs.length >= maxBlobs) return blobs;
      }
    }
  }

  return blobs;
}

/**
 * Estimate dominant dense optical flow (Lucas-Kanade gradient approximation) inside a zone mask.
 * Returns magnitude (px/frame) and dominant angle (degrees -180..180).
 */
function estimateZoneOpticalFlow(
  prevLum: Float32Array,
  currLum: Float32Array,
  width: number,
  height: number,
  mask: WorkstationSubMasks
): { magnitude: number; angleDeg: number } {
  let sumIx2 = 0;
  let sumIy2 = 0;
  let sumIxIy = 0;
  let sumIxIt = 0;
  let sumIyIt = 0;
  let samples = 0;

  // Stride 2 for super fast real-time processing inside Web Worker
  const xStart = Math.max(1, mask.x0);
  const yStart = Math.max(1, mask.y0);
  const xEnd = Math.min(width - 2, mask.x1);
  const yEnd = Math.min(height - 2, mask.y1);

  for (let y = yStart; y <= yEnd; y += 2) {
    const r = y * width;
    for (let x = xStart; x <= xEnd; x += 2) {
      const idx = r + x;
      if (!mask.fullMask[idx]) continue;

      const ix = (currLum[idx + 1] - currLum[idx - 1]) * 0.5;
      const iy = (currLum[idx + width] - currLum[idx - width]) * 0.5;
      const it = currLum[idx] - prevLum[idx];

      if (Math.abs(ix) + Math.abs(iy) < 4) continue;
      sumIx2 += ix * ix;
      sumIy2 += iy * iy;
      sumIxIy += ix * iy;
      sumIxIt += ix * it;
      sumIyIt += iy * it;
      samples++;
    }
  }

  if (samples < 8) return { magnitude: 0, angleDeg: 0 };

  const det = sumIx2 * sumIy2 - sumIxIy * sumIxIy;
  if (Math.abs(det) < 1e-3) return { magnitude: 0, angleDeg: 0 };

  const u = (-sumIy2 * sumIxIt + sumIxIy * sumIyIt) / det;
  const v = (sumIxIy * sumIxIt - sumIx2 * sumIyIt) / det;

  // Clamp outlier spikes from aperture problem
  const mag = Math.min(12, Math.sqrt(u * u + v * v));
  const angleDeg = (Math.atan2(v, u) * 180) / Math.PI;
  return { magnitude: round1(mag), angleDeg: round1(angleDeg) };
}

/**
 * Stateful Vision Processing Pipeline (Layers 2, 3, 4, 5, 6):
 *  - Adaptive background model with illumination normalization & shadow suppression
 *  - 3x3 morphological opening noise removal
 *  - Polygonal sub-zone masking (Input / Processing / Output) + exclusions
 *  - Lightweight persistent object tracking (centroid/IoU ByteTrack-style association)
 *  - Gradient optical flow + kinematics + virtual line crossings
 *  - Multiclass 8-state activity classifier with confidence & Unknown rejection
 */
export class StreamingVisionProcessor {
  private width: number;
  private height: number;
  private config: PreprocessingConfig;
  private zones: PolygonZone[];
  private masks: WorkstationSubMasks[];

  private bgLum: Float32Array | null = null;
  private bgR: Float32Array | null = null;
  private bgG: Float32Array | null = null;
  private bgB: Float32Array | null = null;
  private prevLum: Float32Array | null = null;
  private bgNoiseSigma = 4.0;
  private frameIndex = 0;

  private nextTrackId = 1;
  private tracks: TrackedObject[] = [];
  private lastTimeSec = 0;

  constructor(
    width: number,
    height: number,
    zones: PolygonZone[],
    config: Partial<PreprocessingConfig> = {}
  ) {
    this.width = width;
    this.height = height;
    this.zones = zones;
    this.config = { ...DEFAULT_PREPROCESSING, ...config };
    this.masks = buildSubZoneMasks(zones, width, height);
  }

  public updateZones(zones: PolygonZone[]): void {
    this.zones = zones;
    this.masks = buildSubZoneMasks(zones, this.width, this.height);
    this.tracks = [];
  }

  public updateConfig(config: Partial<PreprocessingConfig>): void {
    this.config = { ...this.config, ...config };
  }

  public reset(): void {
    this.bgLum = null;
    this.bgR = null;
    this.bgG = null;
    this.bgB = null;
    this.prevLum = null;
    this.bgNoiseSigma = 4.0;
    this.frameIndex = 0;
    this.tracks = [];
    this.nextTrackId = 1;
    this.lastTimeSec = 0;
  }

  /**
   * Process one sequential RGBA frame and return extracted features, active tracked objects,
   * and optional translucent RGBA heatmap buffer matching (width x height).
   */
  public processFrame(
    rgba: Uint8ClampedArray,
    timeSec: number,
    writeHeatmap = true
  ): {
    features: ZoneFrameFeatures[];
    tracks: TrackedObject[];
    heatmapRgba: Uint8ClampedArray | null;
    illuminationGain: number;
    effectiveThreshold: number;
  } {
    const { width, height, config } = this;
    const n = width * height;
    const currLum = new Float32Array(n);
    const currR = new Float32Array(n);
    const currG = new Float32Array(n);
    const currB = new Float32Array(n);

    let meanCurr = 0;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const y = r * 0.299 + g * 0.587 + b * 0.114;
      currR[i] = r;
      currG[i] = g;
      currB[i] = b;
      currLum[i] = y;
      meanCurr += y;
    }
    meanCurr /= Math.max(1, n);

    const dt =
      this.frameIndex > 0 ? Math.max(0.03, Math.min(2.0, timeSec - this.lastTimeSec)) : 0.1;
    this.lastTimeSec = timeSec;
    this.frameIndex++;

    // Initialize adaptive background model on frame 1
    if (!this.bgLum || !this.bgR || !this.bgG || !this.bgB) {
      this.bgLum = new Float32Array(currLum);
      this.bgR = new Float32Array(currR);
      this.bgG = new Float32Array(currG);
      this.bgB = new Float32Array(currB);
      this.prevLum = new Float32Array(currLum);

      const zeroFeatures: ZoneFrameFeatures[] = this.masks.map((m) => ({
        zoneId: m.zoneId,
        stationId: m.stationId,
        timeSec: round1(timeSec),
        fgPct: 0,
        inputOccupancyPct: 0,
        processingOccupancyPct: 0,
        outputOccupancyPct: 0,
        flowMagnitude: 0,
        flowAngleDeg: 0,
        activeTrackCount: 0,
        wipCount: null,
        meanVelocity: 0,
        meanAcceleration: 0,
        maxDwellSec: 0,
        entriesThisFrame: 0,
        exitsThisFrame: 0,
        backflowEvents: 0,
        occlusionDetected: false,
        illuminationGain: 1,
        effectiveThreshold: config.fgThreshold,
        rawClass: 'Unknown',
        confidence: 0,
        rejectedLowConfidence: true,
      }));

      return {
        features: zeroFeatures,
        tracks: [],
        heatmapRgba: writeHeatmap ? new Uint8ClampedArray(n * 4) : null,
        illuminationGain: 1,
        effectiveThreshold: config.fgThreshold,
      };
    }

    // Illumination normalization (ratio of background mean to current frame mean)
    let meanBg = 0;
    for (let i = 0; i < n; i++) meanBg += this.bgLum[i];
    meanBg /= Math.max(1, n);
    const illuminationGain =
      config.illuminationNormalization && meanCurr > 5
        ? Math.min(1.35, Math.max(0.75, meanBg / meanCurr))
        : 1.0;

    // Automatic noise-floor threshold calibration
    const effectiveThreshold = config.autoThreshold
      ? Math.max(config.fgThreshold, Math.min(48, Math.round(this.bgNoiseSigma * 3.0 + 6)))
      : config.fgThreshold;

    const rawMask = new Uint8Array(n);
    const shadowMask = new Uint8Array(n);
    let noiseSumSq = 0;
    let bgPixelSamples = 0;

    for (let i = 0; i < n; i++) {
      const yNorm = currLum[i] * illuminationGain;
      const bgY = this.bgLum[i];
      const delta = yNorm - bgY;
      const absDiff = Math.abs(delta);
      const chromaDist =
        Math.abs(currR[i] - this.bgR[i]) * 0.25 +
        Math.abs(currG[i] - this.bgG[i]) * 0.25 +
        Math.abs(currB[i] - this.bgB[i]) * 0.25;

      // Shadow suppression: mild darkening with minimal chromatic shift
      let isShadow = false;
      if (config.shadowSuppression && delta < -effectiveThreshold * 0.65 && delta > -48) {
        const bgC = this.bgR[i] + this.bgG[i] + this.bgB[i] + 1;
        const cuC = currR[i] + currG[i] + currB[i] + 1;
        const chromaDiff =
          Math.abs(currR[i] / cuC - this.bgR[i] / bgC) +
          Math.abs(currG[i] / cuC - this.bgG[i] / bgC) +
          Math.abs(currB[i] / cuC - this.bgB[i] / bgC);
        if (chromaDiff < 0.08) {
          isShadow = true;
          shadowMask[i] = 1;
        }
      }

      if (!isShadow && (absDiff >= effectiveThreshold || chromaDist >= effectiveThreshold * 1.15)) {
        rawMask[i] = 1;
      } else {
        noiseSumSq += absDiff * absDiff;
        bgPixelSamples++;
      }

      // Selective adaptive background update (slower on foreground pixels so stationary workpieces persist briefly)
      const alpha = rawMask[i] ? config.bgAlpha * 0.12 : config.bgAlpha;
      this.bgLum[i] = bgY * (1 - alpha) + yNorm * alpha;
      this.bgR[i] = this.bgR[i] * (1 - alpha) + currR[i] * alpha;
      this.bgG[i] = this.bgG[i] * (1 - alpha) + currG[i] * alpha;
      this.bgB[i] = this.bgB[i] * (1 - alpha) + currB[i] * alpha;
    }

    // Update running background noise sigma smoothly
    if (bgPixelSamples > 50) {
      const sampleSigma = Math.sqrt(noiseSumSq / bgPixelSamples);
      this.bgNoiseSigma = this.bgNoiseSigma * 0.85 + Math.min(14, sampleSigma) * 0.15;
    }

    // Morphological opening (erode + dilate) to kill isolated sensor noise
    const fgMask = config.morphOpening ? dilate3x3(erode3x3(rawMask, width, height), width, height) : rawMask;

    // Optional translucent RGBA heatmap buffer (cobalt = motion, crimson = strong core, faint amber = suppressed shadow)
    let heatmapRgba: Uint8ClampedArray | null = null;
    if (writeHeatmap) {
      heatmapRgba = new Uint8ClampedArray(n * 4);
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        if (fgMask[i]) {
          const diff = Math.abs(currLum[i] * illuminationGain - this.bgLum[i]);
          const strong = diff > effectiveThreshold * 1.8;
          heatmapRgba[p] = strong ? 220 : 37;
          heatmapRgba[p + 1] = strong ? 38 : 99;
          heatmapRgba[p + 2] = strong ? 38 : 235;
          heatmapRgba[p + 3] = strong ? 148 : 96;
        } else if (shadowMask[i]) {
          heatmapRgba[p] = 100;
          heatmapRgba[p + 1] = 116;
          heatmapRgba[p + 2] = 139;
          heatmapRgba[p + 3] = 28;
        } else {
          heatmapRgba[p + 3] = 0;
        }
      }
    }

    // Extract connected blobs inside active workstation masks (ignore outside background)
    const maskedFg = new Uint8Array(n);
    for (const m of this.masks) {
      for (let y = m.y0; y <= m.y1; y++) {
        const r = y * width;
        for (let x = m.x0; x <= m.x1; x++) {
          const idx = r + x;
          if (fgMask[idx] && m.fullMask[idx]) maskedFg[idx] = 1;
        }
      }
    }
    const blobs = extractBlobs(maskedFg, width, height, config.minBlobAreaPx);

    // Persistent centroid/IoU multi-object association (ByteTrack-lite)
    const zoneEntries = new Map<string, number>();
    const zoneExits = new Map<string, number>();
    const zoneBackflow = new Map<string, number>();

    this.associateTracks(blobs, timeSec, dt, zoneEntries, zoneExits, zoneBackflow);

    // Compute per-zone features & multiclass activity classification
    const prevLumRef = this.prevLum ?? currLum;
    const features: ZoneFrameFeatures[] = this.masks.map((m, zIdx) => {
      let fullFg = 0;
      let inputFg = 0;
      let procFg = 0;
      let outputFg = 0;

      for (let y = m.y0; y <= m.y1; y++) {
        const r = y * width;
        for (let x = m.x0; x <= m.x1; x++) {
          const idx = r + x;
          if (!fgMask[idx]) continue;
          if (m.fullMask[idx]) {
            fullFg++;
            if (m.inputMask[idx]) inputFg++;
            else if (m.outputMask[idx]) outputFg++;
            else if (m.processingMask[idx]) procFg++;
          }
        }
      }

      const fgPct = m.fullPixelCount > 0 ? round1((fullFg / m.fullPixelCount) * 100) : 0;
      const inputOccupancyPct =
        m.inputPixelCount > 0 ? round1((inputFg / m.inputPixelCount) * 100) : 0;
      const processingOccupancyPct =
        m.processingPixelCount > 0 ? round1((procFg / m.processingPixelCount) * 100) : 0;
      const outputOccupancyPct =
        m.outputPixelCount > 0 ? round1((outputFg / m.outputPixelCount) * 100) : 0;

      const flow = estimateZoneOpticalFlow(prevLumRef, currLum, width, height, m);

      const zoneTracks = this.tracks.filter(
        (t) => t.zoneId === m.zoneId && t.missedFrames <= 1
      );
      const meanVelocity =
        zoneTracks.length > 0
          ? round1(
              zoneTracks.reduce((s, t) => s + Math.hypot(t.vx, t.vy), 0) / zoneTracks.length
            )
          : 0;
      const meanAcceleration =
        zoneTracks.length > 0
          ? round1(
              zoneTracks.reduce((s, t) => s + Math.hypot(t.ax, t.ay), 0) / zoneTracks.length
            )
          : 0;
      const maxDwellSec =
        zoneTracks.length > 0 ? round1(Math.max(...zoneTracks.map((t) => t.dwellSec))) : 0;

      const occlusionDetected = zoneTracks.some((t) => t.areaPx > m.fullPixelCount * 0.28);

      const entriesThisFrame = zoneEntries.get(m.zoneId) ?? 0;
      const exitsThisFrame = zoneExits.get(m.zoneId) ?? 0;
      const backflowEvents = zoneBackflow.get(m.zoneId) ?? 0;

      // Neighbor downstream/upstream occupancy context for Starved/Blocked inference
      const prevMask = zIdx > 0 ? this.masks[zIdx - 1] : null;
      const nextMask = zIdx < this.masks.length - 1 ? this.masks[zIdx + 1] : null;
      const upstreamHasOutput = prevMask
        ? this.tracks.some((t) => t.zoneId === prevMask.zoneId && t.subZone === 'output')
        : false;
      const downstreamFull = nextMask
        ? this.tracks.filter((t) => t.zoneId === nextMask.zoneId && t.subZone === 'input').length >= 2
        : false;

      const classified = classifyZoneActivity({
        fgPct,
        inputOccupancyPct,
        processingOccupancyPct,
        outputOccupancyPct,
        flowMagnitude: flow.magnitude,
        meanVelocity,
        maxDwellSec,
        backflowEvents,
        activeTrackCount: zoneTracks.length,
        upstreamHasOutput,
        downstreamFull,
        occlusionDetected,
      });

      return {
        zoneId: m.zoneId,
        stationId: m.stationId,
        timeSec: round1(timeSec),
        fgPct,
        inputOccupancyPct,
        processingOccupancyPct,
        outputOccupancyPct,
        flowMagnitude: flow.magnitude,
        flowAngleDeg: flow.angleDeg,
        activeTrackCount: zoneTracks.length,
        wipCount: null,
        meanVelocity,
        meanAcceleration,
        maxDwellSec,
        entriesThisFrame,
        exitsThisFrame,
        backflowEvents,
        occlusionDetected,
        illuminationGain: round1(illuminationGain),
        effectiveThreshold,
        rawClass: classified.label,
        confidence: classified.confidence,
        rejectedLowConfidence: classified.rejected,
      };
    });

    this.prevLum = currLum;

    return {
      features,
      tracks: this.tracks.filter((t) => t.missedFrames <= 1).map((t) => ({ ...t })),
      heatmapRgba,
      illuminationGain: round1(illuminationGain),
      effectiveThreshold,
    };
  }

  private findZoneForPoint(nx: number, ny: number): {
    zoneId: string | null;
    subZone: 'input' | 'processing' | 'output' | null;
  } {
    for (let i = 0; i < this.zones.length; i++) {
      const z = this.zones[i];
      if (!pointInPolygon(nx, ny, z.points)) continue;
      const m = this.masks[i];
      const px = nx * this.width;
      const subZone: 'input' | 'processing' | 'output' =
        px < m.entrySplitX ? 'input' : px > m.exitSplitX ? 'output' : 'processing';
      return { zoneId: z.id, subZone };
    }
    return { zoneId: null, subZone: null };
  }

  private associateTracks(
    blobs: RawBlob[],
    timeSec: number,
    dt: number,
    zoneEntries: Map<string, number>,
    zoneExits: Map<string, number>,
    zoneBackflow: Map<string, number>
  ): void {
    const matchedTrackIds = new Set<number>();
    const matchedBlobIndices = new Set<number>();

    // Greedy nearest-neighbor matching (two-pass ByteTrack style: high-area first, then small)
    const sortedBlobs = blobs
      .map((b, i) => ({ b, i }))
      .sort((a, b) => b.b.areaPx - a.b.areaPx);

    const distGate = 0.16;
    for (const { b, i: blobIdx } of sortedBlobs) {
      let bestTrack: TrackedObject | null = null;
      let bestDist = distGate;

      for (const tr of this.tracks) {
        if (matchedTrackIds.has(tr.trackId)) continue;
        // Predict next position from velocity
        const predX = tr.cx + tr.vx * dt;
        const predY = tr.cy + tr.vy * dt;
        const dist = Math.hypot(b.cx - predX, b.cy - predY);
        if (dist < bestDist) {
          bestDist = dist;
          bestTrack = tr;
        }
      }

      const loc = this.findZoneForPoint(b.cx, b.cy);

      if (bestTrack) {
        const prevVx = bestTrack.vx;
        const prevVy = bestTrack.vy;
        const newVx = (b.cx - bestTrack.cx) / dt;
        const newVy = (b.cy - bestTrack.cy) / dt;
        const prevZone = bestTrack.zoneId;
        const prevSub = bestTrack.subZone;

        // Detect virtual line crossings: entering processing from input/outside, exiting to output/outside
        if (loc.zoneId && loc.zoneId !== prevZone) {
          zoneEntries.set(loc.zoneId, (zoneEntries.get(loc.zoneId) ?? 0) + 1);
          bestTrack.crossedEntry = true;
          bestTrack.enteredProcessingAtSec = timeSec;
          bestTrack.dwellSec = 0;
        } else if (loc.zoneId && prevZone === loc.zoneId) {
          if (prevSub === 'input' && loc.subZone === 'processing' && !bestTrack.crossedEntry) {
            zoneEntries.set(loc.zoneId, (zoneEntries.get(loc.zoneId) ?? 0) + 1);
            bestTrack.crossedEntry = true;
            bestTrack.enteredProcessingAtSec = timeSec;
          }
          if (prevSub === 'processing' && loc.subZone === 'output' && !bestTrack.crossedExit) {
            zoneExits.set(loc.zoneId, (zoneExits.get(loc.zoneId) ?? 0) + 1);
            bestTrack.crossedExit = true;
          }
          // Backflow detection (Rework cue)
          if (prevSub === 'output' && loc.subZone === 'processing') {
            zoneBackflow.set(loc.zoneId, (zoneBackflow.get(loc.zoneId) ?? 0) + 1);
          }
          bestTrack.dwellSec += dt;
        }
        if (prevZone && prevZone !== loc.zoneId) {
          zoneExits.set(prevZone, (zoneExits.get(prevZone) ?? 0) + 1);
        }

        bestTrack.cx = b.cx;
        bestTrack.cy = b.cy;
        bestTrack.w = b.w;
        bestTrack.h = b.h;
        bestTrack.vx = bestTrack.vx * 0.4 + newVx * 0.6;
        bestTrack.vy = bestTrack.vy * 0.4 + newVy * 0.6;
        bestTrack.ax = (bestTrack.vx - prevVx) / dt;
        bestTrack.ay = (bestTrack.vy - prevVy) / dt;
        bestTrack.areaPx = b.areaPx;
        bestTrack.ageFrames++;
        bestTrack.missedFrames = 0;
        bestTrack.zoneId = loc.zoneId;
        bestTrack.subZone = loc.subZone;
        bestTrack.history.push({ t: round1(timeSec), x: +b.cx.toFixed(3), y: +b.cy.toFixed(3) });
        if (bestTrack.history.length > 16) bestTrack.history.shift();

        matchedTrackIds.add(bestTrack.trackId);
        matchedBlobIndices.add(blobIdx);
      } else if (!matchedBlobIndices.has(blobIdx)) {
        if (loc.zoneId) {
          zoneEntries.set(loc.zoneId, (zoneEntries.get(loc.zoneId) ?? 0) + 1);
        }
        matchedTrackIds.add(this.nextTrackId);
        this.tracks.push({
          trackId: this.nextTrackId++,
          cx: b.cx,
          cy: b.cy,
          w: b.w,
          h: b.h,
          vx: 0,
          vy: 0,
          ax: 0,
          ay: 0,
          areaPx: b.areaPx,
          ageFrames: 1,
          missedFrames: 0,
          zoneId: loc.zoneId,
          subZone: loc.subZone,
          enteredProcessingAtSec: loc.zoneId ? timeSec : null,
          dwellSec: 0,
          crossedEntry: Boolean(loc.zoneId),
          crossedExit: false,
          history: [{ t: round1(timeSec), x: +b.cx.toFixed(3), y: +b.cy.toFixed(3) }],
        });
      }
    }

    // Age unmatched tracks and emit exit when expired
    const alive: TrackedObject[] = [];
    for (const tr of this.tracks) {
      if (!matchedTrackIds.has(tr.trackId)) {
        tr.missedFrames++;
        tr.cx += tr.vx * dt * 0.5;
        tr.cy += tr.vy * dt * 0.5;
        if (tr.missedFrames > 3) {
          if (tr.zoneId) {
            zoneExits.set(tr.zoneId, (zoneExits.get(tr.zoneId) ?? 0) + 1);
          }
          continue;
        }
      }
      alive.push(tr);
    }
    this.tracks = alive.slice(-48);
  }
}

/**
 * Interpretable multiclass 8-state industrial activity classifier with calibrated
 * confidence scoring and Unknown rejection (no fake neural network claims).
 */
export function classifyZoneActivity(feat: {
  fgPct: number;
  inputOccupancyPct: number;
  processingOccupancyPct: number;
  outputOccupancyPct: number;
  flowMagnitude: number;
  meanVelocity: number;
  maxDwellSec: number;
  backflowEvents: number;
  activeTrackCount: number;
  upstreamHasOutput: boolean;
  downstreamFull: boolean;
  occlusionDetected: boolean;
}): { label: ActivityClass; confidence: number; rejected: boolean } {
  // Reject heavily occluded / conflicting evidence
  if (feat.occlusionDetected && feat.flowMagnitude < 0.8 && feat.fgPct > 65) {
    return { label: 'Unknown', confidence: 0.35, rejected: true };
  }

  // Rework: backflow from output -> processing with active motion
  if (feat.backflowEvents > 0 && feat.fgPct >= 1.0) {
    return { label: 'Rework', confidence: 0.78, rejected: false };
  }

  // Very low foreground motion -> idle family (Starved / Blocked / Waiting)
  if (feat.fgPct < 0.7 && feat.flowMagnitude < 0.6) {
    if (feat.outputOccupancyPct >= 4.0 && feat.downstreamFull) {
      return { label: 'Blocked', confidence: 0.76, rejected: false };
    }
    if (feat.inputOccupancyPct < 1.0 && !feat.upstreamHasOutput && feat.activeTrackCount === 0) {
      return { label: 'Starved', confidence: 0.72, rejected: false };
    }
    return { label: 'Waiting', confidence: 0.82, rejected: false };
  }

  // Low-to-moderate sustained motion centered in processing with low transport velocity -> Inspection
  if (
    feat.fgPct >= 0.7 &&
    feat.fgPct < 3.0 &&
    feat.meanVelocity < 0.14 &&
    feat.maxDwellSec >= 1.2 &&
    feat.processingOccupancyPct >= feat.inputOccupancyPct
  ) {
    return { label: 'Inspection', confidence: 0.71, rejected: false };
  }

  // High transport velocity across input/output buffers -> Handling (picking / transferring)
  if (
    feat.meanVelocity >= 0.22 ||
    (feat.inputOccupancyPct + feat.outputOccupancyPct > feat.processingOccupancyPct * 1.4 &&
      feat.fgPct >= 1.2)
  ) {
    const conf = Math.min(0.94, 0.66 + Math.min(0.28, feat.meanVelocity * 0.4 + feat.fgPct * 0.02));
    return { label: 'Handling', confidence: Math.round(conf * 100) / 100, rejected: false };
  }

  // Active sustained processing inside center sub-zone
  if (feat.fgPct >= 1.0 || feat.flowMagnitude >= 0.8) {
    const conf = Math.min(
      0.95,
      0.68 + Math.min(0.27, feat.processingOccupancyPct * 0.015 + feat.flowMagnitude * 0.04)
    );
    return { label: 'Processing', confidence: Math.round(conf * 100) / 100, rejected: false };
  }

  // Ambiguous borderline motion -> Unknown rejection
  return { label: 'Unknown', confidence: 0.42, rejected: true };
}
