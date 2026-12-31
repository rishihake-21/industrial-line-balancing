import { drawDetections, openDetector } from '../lib/liveDetector';
import { LABELS, zoneObservation, type Track } from '../lib/detection';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Download,
  FileJson,
  Film,
  Play,
  Printer,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Upload,
  Video,
} from 'lucide-react';
import { DigitalTwinApprovalModal } from './DigitalTwinApprovalModal';
import { formatPct, formatSec, getStationColor } from '../lib/format';
import {
  buildEventBundleJson,
  buildPipelineReportCsv,
  buildPipelineVisionReport,
  computeAnnotationMetrics,
  type ActivitySegmentV2,
  type PipelineVisionReport,
  type StationAnalyticsV2,
} from '../lib/productionEvents';
import type {
  OptimizationMode,
  ShiftConfig,
  SolveResponse,
  StationConfig,
  TaskItem,
} from '../lib/types';
import {
  createDefaultZones,
  DEMO_VIDEO_PRESETS,
  drawSyntheticFactoryFrame,
  type DemoVideoPreset,
} from '../lib/vision';
import {
  ACTIVITY_CLASSES,
  DEFAULT_PREPROCESSING,
  pointInPolygon,
  rectToPolygon,
  StreamingVisionProcessor,
  type ActivityClass,
  type PolygonZone,
  type PreprocessingConfig,
  type TrackedObject,
  type ZoneFrameFeatures,
} from '../lib/visionPipeline';
import type { VisionWorkerInbound, VisionWorkerOutbound } from '../workers/visionWorker';

interface VisionAuditViewProps {
  tasks: TaskItem[];
  stations: StationConfig[];
  shift: ShiftConfig;
  mode: OptimizationMode;
  currentResult: SolveResponse;
  taktTimeSec: number;
  report: PipelineVisionReport | null;
  onReportChange: (report: PipelineVisionReport | null) => void;
  lastAppliedAtMs: number | null;
  onApproveRebalance: (nextStations: StationConfig[], reviewed: SolveResponse, note: string) => void;
}

const ANALYSIS_W = 320;
const ANALYSIS_H = 180;
const PREVIEW_W = 960;
const PREVIEW_H = 540;

const CLASS_STYLE: Record<ActivityClass, { color: string; bg: string; text: string }> = {
  Processing: { color: '#15803d', bg: 'bg-emerald-50', text: 'text-emerald-800' },
  Handling: { color: '#0284c7', bg: 'bg-sky-50', text: 'text-sky-800' },
  Inspection: { color: '#7c3aed', bg: 'bg-violet-50', text: 'text-violet-800' },
  Waiting: { color: '#cbd5e1', bg: 'bg-slate-100', text: 'text-slate-600' },
  Starved: { color: '#1d4ed8', bg: 'bg-blue-50', text: 'text-blue-800' },
  Blocked: { color: '#b91c1c', bg: 'bg-red-50', text: 'text-red-800' },
  Rework: { color: '#c2410c', bg: 'bg-orange-50', text: 'text-orange-800' },
  Unknown: { color: '#64748b', bg: 'bg-slate-100', text: 'text-slate-500' },
};

const STATUS_STYLE: Record<StationAnalyticsV2['status'], { label: string; text: string }> = {
  balanced: { label: 'Balanced', text: 'text-emerald-800' },
  bottleneck: { label: 'Bottleneck', text: 'text-red-800' },
  starved: { label: 'Starved', text: 'text-blue-800' },
  blocked: { label: 'Blocked', text: 'text-orange-800' },
  underutilized: { label: 'Underutilized', text: 'text-amber-800' },
  inactive: { label: 'No Activity', text: 'text-slate-500' },
};

function stationsToPolygons(stations: StationConfig[]): PolygonZone[] {
  return createDefaultZones(stations).map((z) =>
    rectToPolygon(z.id, z.stationId, z.label, z.x, z.y, z.w, z.h)
  );
}

function presetToPolygons(preset: DemoVideoPreset): PolygonZone[] {
  return preset.zones.map((z) => rectToPolygon(z.id, z.stationId, z.label, z.x, z.y, z.w, z.h));
}

export function VisionAuditView({
  tasks,
  stations,
  shift,
  mode,
  currentResult,
  taktTimeSec,
  report,
  onReportChange,
  lastAppliedAtMs,
  onApproveRebalance,
}: VisionAuditViewProps) {
  const captureContext = JSON.stringify([tasks, stations, shift, mode, currentResult.assignments]);
  const [zones, setZones] = useState<PolygonZone[]>(() => presetToPolygons(DEMO_VIDEO_PRESETS[0]));
  const [sourceType, setSourceType] = useState<'preset' | 'upload' | 'camera' | 'demo'>('preset');
  const [activePresetId, setActivePresetId] = useState<string | null>(DEMO_VIDEO_PRESETS[0].id);
  const [sourceName, setSourceName] = useState<string>(
    `${DEMO_VIDEO_PRESETS[0].title} · ${DEMO_VIDEO_PRESETS[0].sourceLabel} (${DEMO_VIDEO_PRESETS[0].license})`
  );
  const [videoUrl, setVideoUrl] = useState<string | null>(DEMO_VIDEO_PRESETS[0].url);

  // Preprocessing & acquisition controls
  const [targetFps, setTargetFps] = useState<number>(10);
  const [fgThreshold, setFgThreshold] = useState<number>(DEFAULT_PREPROCESSING.fgThreshold);
  const [shadowSuppression, setShadowSuppression] = useState<boolean>(
    DEFAULT_PREPROCESSING.shadowSuppression
  );
  const [illuminationNormalization, setIlluminationNormalization] = useState<boolean>(
    DEFAULT_PREPROCESSING.illuminationNormalization
  );
  const [morphOpening, setMorphOpening] = useState<boolean>(DEFAULT_PREPROCESSING.morphOpening);
  const [autoThreshold, setAutoThreshold] = useState<boolean>(DEFAULT_PREPROCESSING.autoThreshold);
  const [showHeatmap, setShowHeatmap] = useState<boolean>(true);
  const [showTracks, setShowTracks] = useState<boolean>(true);
  const [showSettings, setShowSettings] = useState<boolean>(false);

  // Runtime state
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isCameraLive, setIsCameraLive] = useState(false);
  const [workerMode, setWorkerMode] = useState<'worker' | 'main'>('worker');
  const [progressPct, setProgressPct] = useState(0);
  const [processedFramesCount, setProcessedFramesCount] = useState(0);
  const [droppedFramesCount, setDroppedFramesCount] = useState(0);
  const [liveIllumGain, setLiveIllumGain] = useState(1.0);
  const [liveThreshold, setLiveThreshold] = useState(DEFAULT_PREPROCESSING.fgThreshold);
  const [liveFeatures, setLiveFeatures] = useState<Record<string, ZoneFrameFeatures>>({});
  const [product, setProduct] = useState('');
  const [detectorStatus, setDetectorStatus] = useState('Ready for local detection');
  const [visible, setVisible] = useState<Track[] | null>(null);
  const [rolling, setRolling] = useState<StationAnalyticsV2[]>([]);
  const detectorRef = useRef<ReturnType<typeof openDetector> | null>(null);
  const cameraContext = useRef('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Ground-truth inline editing + Digital Twin approval modal
  const [editingSeg, setEditingSeg] = useState<{
    stationId: string;
    segment: ActivitySegmentV2;
  } | null>(null);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [detailTab, setDetailTab] = useState<'breakdown' | 'events'>('breakdown');

  // Polygon vertex / body drag state
  const [dragState, setDragState] = useState<
    | { kind: 'vertex'; zoneId: string; vertexIdx: number }
    | { kind: 'body'; zoneId: string; lastX: number; lastY: number }
    | null
  >(null);

  const cancelRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const analysisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const heatmapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const fallbackProcRef = useRef<StreamingVisionProcessor | null>(null);
  const cameraFeaturesRef = useRef<ZoneFrameFeatures[][]>([]);
  const cameraStartRef = useRef<number>(0);

  // Ensure offscreen canvases exist
  const getOffscreen = useCallback(() => {
    if (!analysisCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = ANALYSIS_W;
      c.height = ANALYSIS_H;
      analysisCanvasRef.current = c;
    }
    if (!heatmapCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = ANALYSIS_W;
      c.height = ANALYSIS_H;
      heatmapCanvasRef.current = c;
    }
    return {
      aCanvas: analysisCanvasRef.current,
      hCanvas: heatmapCanvasRef.current,
    };
  }, []);

  // Create Web Worker helper (bounded single-in-flight queue with graceful fallback)
  const createProcessorSession = useCallback(
    (zoneList: PolygonZone[], preConfig: Partial<PreprocessingConfig>) => {
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }

      let useWorker = false;
      try {
        const w = new Worker(new URL('../workers/visionWorker.ts', import.meta.url), {
          type: 'module',
        });
        workerRef.current = w;
        useWorker = true;
        setWorkerMode('worker');
        w.postMessage({
          type: 'INIT',
          width: ANALYSIS_W,
          height: ANALYSIS_H,
          zones: zoneList,
          config: preConfig,
        } satisfies VisionWorkerInbound);
      } catch {
        setWorkerMode('main');
      }

      if (!useWorker) {
        fallbackProcRef.current = new StreamingVisionProcessor(
          ANALYSIS_W,
          ANALYSIS_H,
          zoneList,
          preConfig
        );
      }

      const processRgba = (
        rgba: Uint8ClampedArray,
        timeSec: number,
        requestId: number,
        writeHeatmap: boolean
      ): Promise<{
        features: ZoneFrameFeatures[];
        tracks: TrackedObject[];
        heatmapRgba: Uint8ClampedArray | null;
        illuminationGain: number;
        effectiveThreshold: number;
      }> => {
        const activeWorker = workerRef.current;
        if (activeWorker) {
          return new Promise((resolve, reject) => {
            const onMsg = (ev: MessageEvent<VisionWorkerOutbound>) => {
              const d = ev.data;
              if (d.type === 'FRAME_RESULT' && d.requestId === requestId) {
                activeWorker.removeEventListener('message', onMsg);
                resolve({
                  features: d.features,
                  tracks: d.tracks,
                  heatmapRgba: d.heatmapBuffer ? new Uint8ClampedArray(d.heatmapBuffer) : null,
                  illuminationGain: d.illuminationGain,
                  effectiveThreshold: d.effectiveThreshold,
                });
              } else if (d.type === 'ERROR') {
                activeWorker.removeEventListener('message', onMsg);
                reject(new Error(d.message));
              }
            };
            activeWorker.addEventListener('message', onMsg);
            const copy = new Uint8ClampedArray(rgba).buffer;
            activeWorker.postMessage(
              {
                type: 'PROCESS_FRAME',
                requestId,
                timeSec,
                writeHeatmap,
                rgbaBuffer: copy,
              } satisfies VisionWorkerInbound,
              [copy]
            );
          });
        }
        const proc = fallbackProcRef.current!;
        return Promise.resolve(proc.processFrame(rgba, timeSec, writeHeatmap));
      };

      const dispose = () => {
        if (workerRef.current) {
          workerRef.current.terminate();
          workerRef.current = null;
        }
      };

      return { processRgba, dispose };
    },
    []
  );

  // Cleanup worker & camera on unmount only (never when switching videoUrl)
  useEffect(() => {
    return () => {
      cancelRef.current = true;
      detectorRef.current?.dispose();
      if (workerRef.current) workerRef.current.terminate();
      if (cameraStreamRef.current) {
        cameraStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // Revoke previous blob object URLs only when replaced or unmounted
  useEffect(() => {
    return () => {
      if (videoUrl && videoUrl.startsWith('blob:')) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  // Draw polygonal ROIs (with Input/Processing/Output sub-zones + vertex handles), heatmap & tracks
  const paintOverlay = useCallback(
    (
      pCtx: CanvasRenderingContext2D,
      featMap: Record<string, ZoneFrameFeatures>,
      tracks: TrackedObject[],
      useHeatmap: boolean,
      zoneList: PolygonZone[] = zones
    ) => {
      if (useHeatmap && heatmapCanvasRef.current) {
        pCtx.drawImage(heatmapCanvasRef.current, 0, 0, PREVIEW_W, PREVIEW_H);
      }

      // Tracked object boxes & short motion trajectories
      if (showTracks && tracks.length > 0) {
        pCtx.save();
        for (const tr of tracks) {
          if (tr.history.length > 1) {
            pCtx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
            pCtx.lineWidth = 2;
            pCtx.beginPath();
            tr.history.forEach((pt, idx) => {
              const hx = pt.x * PREVIEW_W;
              const hy = pt.y * PREVIEW_H;
              if (idx === 0) pCtx.moveTo(hx, hy);
              else pCtx.lineTo(hx, hy);
            });
            pCtx.stroke();
          }
          const bw = Math.max(16, tr.w * PREVIEW_W);
          const bh = Math.max(16, tr.h * PREVIEW_H);
          const bx = tr.cx * PREVIEW_W - bw / 2;
          const by = tr.cy * PREVIEW_H - bh / 2;
          pCtx.strokeStyle = '#facc15';
          pCtx.lineWidth = 1.5;
          pCtx.strokeRect(bx, by, bw, bh);
          pCtx.fillStyle = 'rgba(15, 23, 42, 0.82)';
          pCtx.fillRect(bx, Math.max(0, by - 14), 38, 14);
          pCtx.fillStyle = '#fef08a';
          pCtx.font = '600 9px "JetBrains Mono", monospace';
          pCtx.fillText(`ID:${tr.trackId}`, bx + 3, Math.max(10, by - 4));
        }
        pCtx.restore();
      }

      // Draw polygonal station zones + Input/Processing/Output sub-lines + draggable vertices
      zoneList.forEach((zone, idx) => {
        if (zone.points.length < 3) return;
        const f = featMap[zone.id];
        const cls = f?.rawClass ?? 'Unknown';
        const style = CLASS_STYLE[cls];
        const baseColor = f ? style.color : getStationColor(idx);

        pCtx.save();
        pCtx.beginPath();
        zone.points.forEach((pt, pIdx) => {
          const px = pt.x * PREVIEW_W;
          const py = pt.y * PREVIEW_H;
          if (pIdx === 0) pCtx.moveTo(px, py);
          else pCtx.lineTo(px, py);
        });
        pCtx.closePath();
        pCtx.strokeStyle = baseColor;
        pCtx.lineWidth = 2.5;
        pCtx.stroke();

        // Subtle Input / Processing / Output vertical dividers inside clipped polygon
        const xs = zone.points.map((p) => p.x * PREVIEW_W);
        const ys = zone.points.map((p) => p.y * PREVIEW_H);
        const x0 = Math.min(...xs);
        const x1 = Math.max(...xs);
        const y0 = Math.min(...ys);
        const y1 = Math.max(...ys);
        const split1 = x0 + (x1 - x0) * 0.25;
        const split2 = x0 + (x1 - x0) * 0.75;

        pCtx.save();
        pCtx.clip();
        pCtx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
        pCtx.lineWidth = 1;
        pCtx.setLineDash([4, 4]);
        pCtx.beginPath();
        pCtx.moveTo(split1, y0);
        pCtx.lineTo(split1, y1);
        pCtx.moveTo(split2, y0);
        pCtx.lineTo(split2, y1);
        pCtx.stroke();
        pCtx.setLineDash([]);
        pCtx.fillStyle = 'rgba(255,255,255,0.68)';
        pCtx.font = '600 9px "JetBrains Mono", monospace';
        if (x1 - x0 > 120) {
          pCtx.fillText('IN', x0 + 6, y1 - 6);
          pCtx.fillText('PROC', (split1 + split2) / 2 - 12, y1 - 6);
          pCtx.fillText('OUT', split2 + 6, y1 - 6);
        }
        pCtx.restore();

        // Station header badge
        const confStr = f ? ` ${Math.round(f.confidence * 100)}%` : '';
        const text = `${zone.stationId} · ${f ? `${cls.toUpperCase()}${confStr}` : 'READY'}`;
        pCtx.fillStyle = f ? baseColor : 'rgba(15, 23, 42, 0.85)';
        pCtx.fillRect(x0, Math.max(0, y0), Math.min(x1 - x0, 200), 22);
        pCtx.fillStyle = '#ffffff';
        pCtx.font = '600 11px "JetBrains Mono", monospace';
        pCtx.fillText(text, x0 + 6, Math.max(15, y0 + 15));

        // Draggable polygon corner handles
        for (const pt of zone.points) {
          pCtx.fillStyle = '#ffffff';
          pCtx.strokeStyle = baseColor;
          pCtx.lineWidth = 2;
          pCtx.beginPath();
          pCtx.arc(pt.x * PREVIEW_W, pt.y * PREVIEW_H, 5, 0, Math.PI * 2);
          pCtx.fill();
          pCtx.stroke();
        }
        pCtx.restore();
      });
    },
    [zones, showTracks]
  );

  // Paint first frame whenever loaded video finishes metadata or zones move while idle
  const repaintStaticPreview = useCallback(() => {
    const pCanvas = previewCanvasRef.current;
    if (!pCanvas || isAnalyzing) return;
    const pCtx = pCanvas.getContext('2d');
    if (!pCtx) return;

    const vid = videoRef.current;
    if ((sourceType === 'preset' || sourceType === 'upload') && vid && vid.readyState >= 2) {
      pCtx.drawImage(vid, 0, 0, PREVIEW_W, PREVIEW_H);
      paintOverlay(pCtx, liveFeatures, [], false, zones);
    } else if (sourceType === 'demo') {
      drawSyntheticFactoryFrame(pCtx, PREVIEW_W, PREVIEW_H, 0, createDefaultZones(stations));
      paintOverlay(pCtx, liveFeatures, [], false, zones);
    }
  }, [isAnalyzing, sourceType, paintOverlay, liveFeatures, zones, stations]);

  useEffect(() => {
    repaintStaticPreview();
  }, [zones, repaintStaticPreview]);

  const stopCamera = useCallback(() => {
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((t) => t.stop());
      cameraStreamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    setVisible(null);
    setRolling([]);
    setIsCameraLive(false);
    setIsAnalyzing(false);
  }, []);

  /**
   * Core continuous sequential 10–15 FPS video frame decoder (uses Web Worker + bounded queue).
   */
  const runContinuousVideoAnalysis = async (opts?: {
    zonesOverride?: PolygonZone[];
    taktTimeSecOverride?: number;
    sourceNameOverride?: string;
    fgThresholdOverride?: number;
    autoThresholdOverride?: boolean;
  }) => {
    const vid = videoRef.current;
    const pCanvas = previewCanvasRef.current;
    if (!vid || !pCanvas || !Number.isFinite(vid.duration) || vid.duration <= 0) {
      setErrorMsg('Video is still loading. Wait a moment and try again.');
      return;
    }

    const activeZones = opts?.zonesOverride ?? zones;
    const targetTakt = opts?.taktTimeSecOverride ?? taktTimeSec;
    const labelName = opts?.sourceNameOverride ?? sourceName;
    const preConfig: Partial<PreprocessingConfig> = {
      fgThreshold: opts?.fgThresholdOverride ?? fgThreshold,
      shadowSuppression,
      illuminationNormalization,
      morphOpening,
      autoThreshold: opts?.autoThresholdOverride ?? autoThreshold,
    };

    setErrorMsg(null);
    setIsAnalyzing(true);
    setProgressPct(0);
    setProcessedFramesCount(0);
    setDroppedFramesCount(0);
    cancelRef.current = false;

    const { aCanvas, hCanvas } = getOffscreen();
    const aCtx = aCanvas.getContext('2d', { willReadFrequently: true })!;
    const hCtx = hCanvas.getContext('2d')!;
    const pCtx = pCanvas.getContext('2d')!;
    const heatmapData = hCtx.createImageData(ANALYSIS_W, ANALYSIS_H);

    const session = createProcessorSession(activeZones, preConfig);
    const detector = openDetector(activeZones, product, setDetectorStatus);
    detectorRef.current = detector;
    setVisible(null);
    onReportChange(null);
    const frameFeatures: ZoneFrameFeatures[][] = [];

    const duration = vid.duration;
    // Continuous sequential 10–15 FPS capture via real playback when available, bounded queue drops if busy
    const useRvfc =
      typeof (vid as HTMLVideoElement & { requestVideoFrameCallback?: unknown })
        .requestVideoFrameCallback === 'function';

    let reqId = 1;
    let dropped = 0;
    let inFlight = false;
    let lastSampledTime = -1;
    const minIntervalSec = 1 / Math.max(6, Math.min(15, targetFps));

    try {
      vid.pause();
      await detector.initialized;
      if (cancelRef.current) return;
      vid.currentTime = 0;
      await new Promise<void>((res) => {
        const done = () => {
          vid.removeEventListener('seeked', done);
          res();
        };
        vid.addEventListener('seeked', done);
        window.setTimeout(done, 400);
      });

      vid.playbackRate = 1;

      const processCurrentFrame = async (tSec: number) => {
        if (inFlight) {
          dropped++;
          return;
        }
        inFlight = true;
        try {
          aCtx.drawImage(vid, 0, 0, ANALYSIS_W, ANALYSIS_H);
          const rgba = aCtx.getImageData(0, 0, ANALYSIS_W, ANALYSIS_H).data;
          const res = await session.processRgba(rgba, tSec, reqId++, showHeatmap);

          detector.sample(vid, res.features, tSec);
          const tracks = detector.visible(tSec);
          setVisible(tracks);
          frameFeatures.push(res.features);
          const featMap: Record<string, ZoneFrameFeatures> = {};
          res.features.forEach((f) => {
            featMap[f.zoneId] = f;
          });

          if (showHeatmap && res.heatmapRgba) {
            heatmapData.data.set(res.heatmapRgba);
            hCtx.putImageData(heatmapData, 0, 0);
          }

          pCtx.drawImage(vid, 0, 0, PREVIEW_W, PREVIEW_H);
          paintOverlay(pCtx, featMap, detector.running ? [] : res.tracks, showHeatmap, activeZones);
          if (showTracks && tracks) drawDetections(pCtx, tracks, tSec);

          setLiveFeatures(featMap);
          setLiveIllumGain(res.illuminationGain);
          setLiveThreshold(res.effectiveThreshold);
          setProcessedFramesCount(frameFeatures.length);
          setDroppedFramesCount(dropped);
          setProgressPct(Math.min(100, Math.round((tSec / duration) * 100)));
        } finally {
          inFlight = false;
        }
      };

      const playPromise = vid.play();
      if (playPromise) await playPromise.catch(() => {});

      await new Promise<void>((resolve) => {
        const rVid = vid as HTMLVideoElement & {
          requestVideoFrameCallback?: (cb: () => void) => number;
          cancelVideoFrameCallback?: (handle: number) => void;
        };

        let stopped = false;
        let rafHandle: number | null = null;
        let rvfcHandle: number | null = null;
        let safetyTimer: number | null = null;

        const finish = () => {
          if (stopped) return;
          stopped = true;
          vid.removeEventListener('ended', finish);
          if (safetyTimer !== null) window.clearTimeout(safetyTimer);
          if (rafHandle !== null) window.cancelAnimationFrame(rafHandle);
          if (rvfcHandle !== null && rVid.cancelVideoFrameCallback) {
            rVid.cancelVideoFrameCallback(rvfcHandle);
          }
          vid.pause();
          resolve();
        };

        const scheduleNext = () => {
          if (stopped) return;
          if (useRvfc && rVid.requestVideoFrameCallback) {
            rvfcHandle = rVid.requestVideoFrameCallback(tick);
          } else {
            rafHandle = window.requestAnimationFrame(tick);
          }
        };

        const tick = () => {
          if (stopped) return;
          if (cancelRef.current || vid.ended || vid.currentTime >= duration - 0.05) {
            finish();
            return;
          }
          const t = vid.currentTime;
          if (t - lastSampledTime >= minIntervalSec - 0.005) {
            lastSampledTime = t;
            void processCurrentFrame(t);
          }
          scheduleNext();
        };

        vid.addEventListener('ended', finish, { once: true });
        scheduleNext();
        // Hard safety timeout so headless/slow environments always finish cleanly
        safetyTimer = window.setTimeout(finish, Math.max(18000, duration * 1200 + 2000));
      });

      // Wait briefly for last worker frame
      const waitStart = Date.now();
      while (inFlight && Date.now() - waitStart < 1500) {
        await new Promise((r) => window.setTimeout(r, 40));
      }

      // Reset playback rate to 1x
      vid.playbackRate = 1.0;

      if (!cancelRef.current && frameFeatures.length >= 4) {
        setProcessedFramesCount(frameFeatures.length);
        setDroppedFramesCount(dropped);
        setProgressPct(100);
        const built = buildPipelineVisionReport({
          sourceName: labelName,
          sourceType: 'upload',
          pipelineLabel: `Sequential ${targetFps} FPS · ${workerMode === 'worker' ? 'Web Worker' : 'Main Thread'} · Adaptive BG + Optical Flow + Motion tracks + HMM`,
          zones: activeZones,
          frameFeatures,
          taktTimeSec: targetTakt,
          availableShiftSec: shift.availableShiftSec,
        });
        if (detector.samples) {
          built.productLabel = product || undefined;
          built.pipelineLabel += ' · YOLOX-Tiny';
        }
        if (!opts?.zonesOverride && sourceType === 'upload') built.captureContext = captureContext;
        onReportChange(built);
      } else if (!cancelRef.current && frameFeatures.length < 4) {
        setErrorMsg('Too few sequential frames decoded. Try lowering Target FPS or re-uploading an H.264 MP4.');
      }
    } catch {
      setErrorMsg('Video decoding failed. Ensure the clip is MP4 (H.264) or WebM.');
    } finally {
      detector.dispose();
      session.dispose();
      setIsAnalyzing(false);
    }
  };

  /**
   * 1-Click Real Bundled Offline Demo Video
   */
  const handleRunPresetVideo = async (preset: DemoVideoPreset) => {
    stopCamera();
    setErrorMsg(null);
    cancelRef.current = false;
    setIsAnalyzing(true);
    setProgressPct(0);
    setProcessedFramesCount(0);
    setDroppedFramesCount(0);

    const presetZones = presetToPolygons(preset);
    setActivePresetId(preset.id);
    setSourceType('preset');
    setSourceName(`${preset.title} · ${preset.sourceLabel} (${preset.license})`);
    setZones(presetZones);
    setFgThreshold(preset.defaultPixelThreshold);
    setAutoThreshold(preset.id !== 'top-view-binding');
    setVideoUrl(preset.url);
    setLiveFeatures({});
    onReportChange(null);

    const vid = videoRef.current;
    if (!vid) {
      setIsAnalyzing(false);
      return;
    }

    const currentSrcAttr = vid.getAttribute('src');
    const alreadyReady =
      currentSrcAttr === preset.url &&
      vid.readyState >= 2 &&
      Number.isFinite(vid.duration) &&
      vid.duration > 0;

    let ready = alreadyReady;
    if (!alreadyReady) {
      vid.src = preset.url;
      vid.load();
      ready = await new Promise<boolean>((resolve) => {
        const ok = () => {
          cleanup();
          resolve(true);
        };
        const bad = () => {
          cleanup();
          resolve(false);
        };
        const cleanup = () => {
          vid.removeEventListener('loadeddata', ok);
          vid.removeEventListener('error', bad);
          window.clearTimeout(timer);
        };
        const timer = window.setTimeout(bad, 8000);
        vid.addEventListener('loadeddata', ok);
        vid.addEventListener('error', bad);
      });
    }

    if (ready) {
      await runContinuousVideoAnalysis({
        zonesOverride: presetZones,
        taktTimeSecOverride: preset.defaultTaktSec,
        sourceNameOverride: `${preset.title} [${preset.sourceLabel}, ${preset.license}]`,
        fgThresholdOverride: preset.defaultPixelThreshold,
        autoThresholdOverride: preset.id !== 'top-view-binding',
      });
    } else {
      setErrorMsg(`Could not load bundled demo video (${preset.url}).`);
      setIsAnalyzing(false);
    }
  };

  /**
   * Upload local video (.mp4 / .webm / .mov)
   */
  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    stopCamera();
    setErrorMsg(null);
    cancelRef.current = false;
    if (videoUrl && videoUrl.startsWith('blob:')) URL.revokeObjectURL(videoUrl);

    const nextUrl = URL.createObjectURL(file);
    setActivePresetId(null);
    setSourceType('upload');
    setSourceName(file.name);
    setVideoUrl(nextUrl);
    setZones(stationsToPolygons(stations));
    setLiveFeatures({});
    onReportChange(null);
    e.target.value = '';
  };

  /**
   * Run 1-click Synthetic 6-Station Assembly Line Feed at continuous 10 FPS through the full v2 pipeline
   */
  const handleRunSyntheticFeed = async () => {
    stopCamera();
    setErrorMsg(null);
    cancelRef.current = false;
    const synthRects = createDefaultZones(stations);
    const synthPolys = stationsToPolygons(stations);
    setActivePresetId(null);
    setDetectorStatus('Synthetic frames · motion only');
    setSourceType('demo');
    setSourceName('Synthetic 6-Station Conveyor Feed (18.0s @ 10 FPS)');
    setZones(synthPolys);
    setIsAnalyzing(true);
    setProgressPct(0);
    setProcessedFramesCount(0);
    setDroppedFramesCount(0);

    const pCanvas = previewCanvasRef.current;
    if (!pCanvas) {
      setIsAnalyzing(false);
      return;
    }

    const { aCanvas, hCanvas } = getOffscreen();
    const aCtx = aCanvas.getContext('2d', { willReadFrequently: true })!;
    const hCtx = hCanvas.getContext('2d')!;
    const pCtx = pCanvas.getContext('2d')!;
    const heatmapData = hCtx.createImageData(ANALYSIS_W, ANALYSIS_H);

    const session = createProcessorSession(synthPolys, {
      fgThreshold: 14,
      shadowSuppression,
      illuminationNormalization,
      morphOpening,
      autoThreshold: false,
    });

    const durationSec = 18;
    const fps = 10;
    const totalFrames = durationSec * fps;
    const dt = 1 / fps;
    const frameFeatures: ZoneFrameFeatures[][] = [];

    try {
      for (let i = 0; i <= totalFrames; i++) {
        if (cancelRef.current) break;
        const t = i * dt;
        drawSyntheticFactoryFrame(pCtx, PREVIEW_W, PREVIEW_H, t, synthRects);
        aCtx.drawImage(pCanvas, 0, 0, ANALYSIS_W, ANALYSIS_H);
        const rgba = aCtx.getImageData(0, 0, ANALYSIS_W, ANALYSIS_H).data;
        const res = await session.processRgba(rgba, t, i + 1, showHeatmap);
        frameFeatures.push(res.features);

        if (i % 3 === 0 || i === totalFrames) {
          const featMap: Record<string, ZoneFrameFeatures> = {};
          res.features.forEach((f) => {
            featMap[f.zoneId] = f;
          });
          if (showHeatmap && res.heatmapRgba) {
            heatmapData.data.set(res.heatmapRgba);
            hCtx.putImageData(heatmapData, 0, 0);
          }
          paintOverlay(pCtx, featMap, res.tracks, showHeatmap, synthPolys);
          setLiveFeatures(featMap);
          setProcessedFramesCount(frameFeatures.length);
          setLiveIllumGain(res.illuminationGain);
          setLiveThreshold(res.effectiveThreshold);
          setProgressPct(Math.round((i / totalFrames) * 100));
          await new Promise((r) => window.requestAnimationFrame(() => r(null)));
        }
      }

      if (!cancelRef.current && frameFeatures.length >= 4) {
        const built = buildPipelineVisionReport({
          sourceName: 'Synthetic 6-Station Conveyor Feed',
          sourceType: 'demo_simulation',
          pipelineLabel: `Continuous ${fps} FPS · ${workerMode === 'worker' ? 'Web Worker' : 'Main Thread'} · Adaptive BG + Optical Flow + Motion tracks + HMM`,
          zones: synthPolys,
          frameFeatures,
          taktTimeSec: 5.0,
          availableShiftSec: shift.availableShiftSec,
        });
        onReportChange(built);
      }
    } finally {
      session.dispose();
      setIsAnalyzing(false);
    }
  };

  /**
   * Live Camera Stream CV Capture
   */
  const handleStartCamera = async () => {
    setErrorMsg(null);
    cancelRef.current = false;
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        setErrorMsg('Live camera access is unavailable in this context. Pick a bundled real video or upload an MP4.');
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 360 } },
        audio: false,
      });
      if (cancelRef.current) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      cameraStreamRef.current = stream;
      cameraContext.current = captureContext;
      onReportChange(null);
      setVisible(null);
      setRolling([]);
      setLiveFeatures({});
      setProcessedFramesCount(0);
      setDroppedFramesCount(0);
      setActivePresetId(null);
      if (sourceType !== 'camera') setZones(stationsToPolygons(stations));
      setSourceType('camera');
      setSourceName('Live Camera Stream (Real-time)');
      cameraFeaturesRef.current = [];
      cameraStartRef.current = Date.now();
      setIsCameraLive(true);
      setIsAnalyzing(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch {
      stopCamera();
      setErrorMsg('Camera permission denied or no camera detected.');
    }
  };

  useEffect(() => {
    if (!isCameraLive) return;
    const { aCanvas, hCanvas } = getOffscreen();
    const aCtx = aCanvas.getContext('2d', { willReadFrequently: true })!;
    const hCtx = hCanvas.getContext('2d')!;
    const heatmapData = hCtx.createImageData(ANALYSIS_W, ANALYSIS_H);
    const session = createProcessorSession(zones, {
      fgThreshold,
      shadowSuppression,
      illuminationNormalization,
      morphOpening,
      autoThreshold,
    });
    let reqId = 1;
    const detector = openDetector(zones, product, setDetectorStatus);
    detectorRef.current = detector;
    let lastReport = 0;
    let busy = false;
    let drops = 0;

    const timer = window.setInterval(() => {
      const vid = videoRef.current;
      const pCanvas = previewCanvasRef.current;
      if (!vid || !pCanvas || vid.readyState < 2) return;
      if (busy) {
        drops++;
        setDroppedFramesCount(drops);
        return;
      }
      busy = true;
      aCtx.drawImage(vid, 0, 0, ANALYSIS_W, ANALYSIS_H);
      const rgba = aCtx.getImageData(0, 0, ANALYSIS_W, ANALYSIS_H).data;
      const t = (Date.now() - cameraStartRef.current) / 1000;
      void session
        .processRgba(rgba, t, reqId++, showHeatmap)
        .then((res) => {
          if (!cameraStreamRef.current) return;
          detector.sample(vid, res.features, t);
          const tracks = detector.visible(t);
          setVisible(tracks);
          const history = cameraFeaturesRef.current;
          history.push(res.features);
          // Keep the latest ten minutes, with a hard memory limit at 12 fps.
          while (history.length > 7200 || history[0][0].timeSec < t - 600) history.shift();
          if (t - lastReport >= 5) {
            lastReport = t;
            const snapshot = buildPipelineVisionReport({
              sourceName: 'Rolling camera window', sourceType: 'camera', pipelineLabel: 'Live',
              zones, frameFeatures: history, taktTimeSec, availableShiftSec: shift.availableShiftSec,
            });
            setRolling(snapshot.lines);
          }
          const featMap: Record<string, ZoneFrameFeatures> = {};
          res.features.forEach((f) => {
            featMap[f.zoneId] = f;
          });
          if (showHeatmap && res.heatmapRgba) {
            heatmapData.data.set(res.heatmapRgba);
            hCtx.putImageData(heatmapData, 0, 0);
          }
          const pCtx = pCanvas.getContext('2d')!;
          pCtx.drawImage(vid, 0, 0, PREVIEW_W, PREVIEW_H);
          paintOverlay(pCtx, featMap, detector.running ? [] : res.tracks, showHeatmap, zones);
          if (showTracks && tracks) drawDetections(pCtx, tracks, t);
          setLiveFeatures(featMap);
          setProcessedFramesCount(reqId - 1);
          setLiveIllumGain(res.illuminationGain);
          setLiveThreshold(res.effectiveThreshold);
        })
        .catch(() => setErrorMsg('Camera frame processing failed.'))
        .finally(() => {
          busy = false;
        });
    }, Math.round(1000 / Math.max(6, Math.min(12, targetFps))));

    return () => {
      window.clearInterval(timer);
      detector.dispose();
      session.dispose();
    };
  }, [
    isCameraLive,
    product,
    showTracks,
    taktTimeSec,
    shift.availableShiftSec,
    zones,
    fgThreshold,
    shadowSuppression,
    illuminationNormalization,
    morphOpening,
    autoThreshold,
    showHeatmap,
    targetFps,
    getOffscreen,
    createProcessorSession,
    paintOverlay,
  ]);

  const handleStopCamera = () => {
    const feats = cameraFeaturesRef.current;
    stopCamera();
    if (feats.length >= 4) {
      const built = buildPipelineVisionReport({
        sourceName: 'Live Camera Stream',
        sourceType: 'camera',
        pipelineLabel: `Live Camera · Adaptive BG + Optical Flow + Motion tracks + HMM`,
        zones,
        frameFeatures: feats,
        taktTimeSec,
        availableShiftSec: shift.availableShiftSec,
      });
      built.captureContext = cameraContext.current;
      if (built.lines.some(l => l.detectorSamples > 0)) {
        built.productLabel = product || undefined;
        built.pipelineLabel += ' · YOLOX-Tiny';
      }
      onReportChange(built);
    } else {
      setErrorMsg('Capture at least 2 seconds of live footage before finishing.');
    }
  };

  // Drag individual polygon vertices or entire polygon body
  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isAnalyzing) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;

    // 1. Check vertex hit first
    for (let zi = zones.length - 1; zi >= 0; zi--) {
      const z = zones[zi];
      for (let vi = 0; vi < z.points.length; vi++) {
        if (Math.hypot(z.points[vi].x - nx, z.points[vi].y - ny) < 0.025) {
          setDragState({ kind: 'vertex', zoneId: z.id, vertexIdx: vi });
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
      }
    }

    // 2. Otherwise check polygon body hit
    for (let zi = zones.length - 1; zi >= 0; zi--) {
      if (pointInPolygon(nx, ny, zones[zi].points)) {
        setDragState({ kind: 'body', zoneId: zones[zi].id, lastX: nx, lastY: ny });
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragState) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.min(0.99, Math.max(0.01, (e.clientX - rect.left) / rect.width));
    const ny = Math.min(0.99, Math.max(0.01, (e.clientY - rect.top) / rect.height));

    if (dragState.kind === 'vertex') {
      setZones((prev) =>
        prev.map((z) => {
          if (z.id !== dragState.zoneId) return z;
          const pts = z.points.map((p, idx) =>
            idx === dragState.vertexIdx ? { x: +nx.toFixed(4), y: +ny.toFixed(4) } : p
          );
          return { ...z, points: pts };
        })
      );
    } else {
      const dx = nx - dragState.lastX;
      const dy = ny - dragState.lastY;
      setDragState({ ...dragState, lastX: nx, lastY: ny });
      setZones((prev) =>
        prev.map((z) => {
          if (z.id !== dragState.zoneId) return z;
          const canMove = z.points.every(
            (p) => p.x + dx >= 0.005 && p.x + dx <= 0.995 && p.y + dy >= 0.005 && p.y + dy <= 0.995
          );
          if (!canMove) return z;
          return {
            ...z,
            points: z.points.map((p) => ({ x: +(p.x + dx).toFixed(4), y: +(p.y + dy).toFixed(4) })),
          };
        })
      );
    }
  };

  const handleCanvasPointerUp = () => setDragState(null);

  // Human-in-the-loop Ground Truth label correction
  const handleSaveGroundTruth = (stationId: string, segId: string, label: ActivityClass) => {
    if (!report) return;
    const nextReport: PipelineVisionReport = {
      ...report,
      lines: report.lines.map((line) =>
        line.stationId !== stationId
          ? line
          : {
              ...line,
              segments: line.segments.map((seg) =>
                seg.id === segId ? { ...seg, groundTruthLabel: label } : seg
              ),
            }
      ),
    };
    onReportChange(nextReport);
    setEditingSeg(null);
  };

  const downloadBlob = (content: string, filename: string, type: string) => {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const annotationMetrics = useMemo(
    () => (report ? computeAnnotationMetrics(report) : null),
    [report]
  );

  const timelineMaxSec = useMemo(
    () => (report ? Math.max(1, report.videoDurationSec) : 1),
    [report]
  );

  return (
    <div className="space-y-5">
      <video
        ref={videoRef}
        src={(sourceType === 'preset' || sourceType === 'upload') && videoUrl ? videoUrl : undefined}
        muted
        playsInline
        preload="auto"
        onLoadedData={repaintStaticPreview}
        className="hidden"
      />

      {/* Capture & Preprocessing Pipeline Card */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900">
              Live detection and workstation analysis
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">
              Motion analysis targets {targetFps} FPS. Person and object detection runs separately on this device.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*"
              className="hidden"
              onChange={handleFileSelected}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isAnalyzing}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              Upload Video
            </button>

            {!isCameraLive ? (
              <button
                type="button"
                onClick={handleStartCamera}
                disabled={isAnalyzing}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Camera className="w-3.5 h-3.5" aria-hidden="true" />
                Live Camera
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStopCamera}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5" aria-hidden="true" />
                Stop &amp; Report
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowSettings((p) => !p)}
              aria-expanded={showSettings}
              className={`px-2.5 py-1.5 text-xs font-medium border rounded-md flex items-center gap-1 whitespace-nowrap shrink-0 ${
                showSettings
                  ? 'border-blue-700 bg-blue-50 text-blue-800'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              Pipeline Tuning
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-5 py-3 text-xs">
          <label className="flex items-center gap-2 font-semibold">
            Count as WIP
            <select className="rounded border border-slate-300 bg-white p-1.5" disabled={isAnalyzing}
              value={product} onChange={e => setProduct(e.target.value)}>
              <option value="">No product selected</option>
              {LABELS.slice(1).sort().map(label => <option key={label}>{label}</option>)}
            </select>
          </label>
          <span className="font-mono text-slate-700" role="status">{detectorStatus}</span>
          <span className="text-slate-500">COCO classes only · People are anonymous · WIP requires two sightings</span>
        </div>

        {/* Bundled Real Offline Demo Dataset Bar */}
        <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-slate-600 whitespace-nowrap">
            Real Offline Videos (local H.264 MP4s):
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {DEMO_VIDEO_PRESETS.map((preset) => {
              const selected = activePresetId === preset.id && sourceType === 'preset';
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={isAnalyzing}
                  onClick={() => void handleRunPresetVideo(preset)}
                  className={`px-2.5 py-1 rounded border text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                    selected
                      ? 'border-blue-700 bg-blue-50 text-blue-800'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {preset.shortLabel} · {Math.round(preset.durationSec)}s
                </button>
              );
            })}
            <button
              type="button"
              disabled={isAnalyzing}
              onClick={() => void handleRunSyntheticFeed()}
              className={`px-2.5 py-1 rounded border text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 disabled:opacity-50 ${
                sourceType === 'demo'
                  ? 'border-blue-700 bg-blue-50 text-blue-800'
                  : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Film className="w-3 h-3" aria-hidden="true" />
              Synthetic 6-Stn
            </button>
          </div>
        </div>

        {/* Preprocessing & Acquisition Tuning Strip */}
        {showSettings && (
          <fieldset disabled={isAnalyzing} className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 grid grid-cols-1 md:grid-cols-6 gap-4 text-xs">
            <div>
              <div className="flex justify-between mb-1">
                <label htmlFor="cv-fps" className="font-medium text-slate-700">Target FPS</label>
                <span className="font-mono tabular-nums">{targetFps}</span>
              </div>
              <input
                id="cv-fps"
                type="range"
                min="6"
                max="15"
                step="1"
                value={targetFps}
                onChange={(e) => setTargetFps(Number(e.target.value))}
                className="w-full"
              />
            </div>
            <div>
              <div className="flex justify-between mb-1">
                <label htmlFor="cv-fg-thresh" className="font-medium text-slate-700">Base Gate</label>
                <span className="font-mono tabular-nums">{fgThreshold}/255</span>
              </div>
              <input
                id="cv-fg-thresh"
                type="range"
                min="8"
                max="40"
                step="2"
                value={fgThreshold}
                onChange={(e) => setFgThreshold(Number(e.target.value))}
                className="w-full"
              />
            </div>
            <label className="flex items-center gap-1.5 text-slate-700 cursor-pointer">
              <input type="checkbox" checked={illuminationNormalization} onChange={(e) => setIlluminationNormalization(e.target.checked)} />
              Illum Norm
            </label>
            <label className="flex items-center gap-1.5 text-slate-700 cursor-pointer">
              <input type="checkbox" checked={shadowSuppression} onChange={(e) => setShadowSuppression(e.target.checked)} />
              Shadow Filter
            </label>
            <label className="flex items-center gap-1.5 text-slate-700 cursor-pointer">
              <input type="checkbox" checked={morphOpening} onChange={(e) => setMorphOpening(e.target.checked)} />
              Morph Opening
            </label>
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-slate-700 cursor-pointer">
                <input type="checkbox" checked={autoThreshold} onChange={(e) => setAutoThreshold(e.target.checked)} />
                Auto-Thresh
              </label>
              <button
                type="button"
                onClick={() => {
                  const p = DEMO_VIDEO_PRESETS.find((x) => x.id === activePresetId);
                  setZones(p ? presetToPolygons(p) : stationsToPolygons(stations));
                }}
                className="text-slate-600 hover:text-slate-900 flex items-center gap-1 whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" /> Reset
              </button>
            </div>
            <label className="flex items-center gap-1.5 text-slate-700 cursor-pointer">
              <input type="checkbox" checked={showHeatmap} onChange={(e) => setShowHeatmap(e.target.checked)} />
              Heatmap Layer
            </label>
            <label className="flex items-center gap-1.5 text-slate-700 cursor-pointer">
              <input type="checkbox" checked={showTracks} onChange={(e) => setShowTracks(e.target.checked)} />
              Object Tracks
            </label>
          </fieldset>
        )}

        {errorMsg && (
          <div role="alert" className="mx-5 mt-4 p-3 rounded-md bg-red-50 border border-red-200 text-red-800 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Video Frame Canvas + Live Sub-Zone Telemetry */}
        <div className="p-5 grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          <div className="xl:col-span-8 space-y-2.5">
            <div className="relative rounded-md overflow-hidden border border-slate-300 bg-slate-900">
              <canvas
                ref={previewCanvasRef}
                width={PREVIEW_W}
                height={PREVIEW_H}
                data-testid="cv-preview-canvas"
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={handleCanvasPointerUp}
                className="w-full h-auto block cursor-crosshair"
              />
            </div>

            <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 text-xs text-slate-600">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <Video className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span className="truncate" title={sourceName}>{sourceName}</span>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                {(isAnalyzing || processedFramesCount > 0) && (
                  <span className="font-mono tabular-nums text-[11px] text-slate-500">
                    {processedFramesCount} fr · {droppedFramesCount} drop · gain {liveIllumGain.toFixed(2)}× · τ {liveThreshold}
                  </span>
                )}

                {!isAnalyzing && (sourceType === 'preset' || sourceType === 'upload') && (
                  <button
                    type="button"
                    onClick={() => void runContinuousVideoAnalysis({
                      taktTimeSecOverride:
                        DEMO_VIDEO_PRESETS.find((p) => p.id === activePresetId)?.defaultTaktSec ??
                        taktTimeSec,
                    })}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Play className="w-3 h-3" />
                    Run {targetFps} FPS Analysis
                  </button>
                )}

                {isAnalyzing && !isCameraLive && (
                  <div className="flex items-center gap-2 font-mono tabular-nums text-blue-700 font-semibold">
                    <span>{progressPct}%</span>
                    <button
                      type="button"
                      onClick={() => {
                        cancelRef.current = true;
                      }}
                      className="text-red-700 hover:underline font-sans font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Live Feature & Sub-Zone Occupancy Telemetry */}
          <div className="xl:col-span-4 border border-slate-200 rounded-md overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-900">Polygonal ROIs ({zones.length})</span>
              <span className="text-[11px] font-mono text-slate-500">
                {workerMode === 'worker' ? 'Worker Thread' : 'Main Thread'}
              </span>
            </div>
            <div className="divide-y divide-slate-100">
              {zones.map((zone, idx) => {
                const feat = liveFeatures[zone.id];
                const repLine = report?.lines.find((l) => l.zoneId === zone.id);
                const counts = visible ? zoneObservation(visible, zone.id, product) : null;
                const cls = feat?.rawClass ?? 'Unknown';
                const clsStyle = CLASS_STYLE[cls];
                return (
                  <div key={zone.id} className="px-4 py-2.5 text-xs space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-sm shrink-0"
                          style={{ backgroundColor: getStationColor(idx) }}
                        />
                        <span className="font-medium text-slate-900 truncate">{zone.label}</span>
                      </div>
                      <span className={`font-semibold text-[11px] shrink-0 ${clsStyle.text}`}>
                        {feat ? cls : repLine ? STATUS_STYLE[repLine.status].label : 'Ready'}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono tabular-nums text-slate-500">
                      <span>IN {feat ? `${feat.inputOccupancyPct}%` : '—'}</span>
                      <span>PROC {feat ? `${feat.processingOccupancyPct}%` : '—'}</span>
                      <span>OUT {feat ? `${feat.outputOccupancyPct}%` : '—'}</span>
                    </div>
                    <div className="flex justify-between text-[10px] font-mono tabular-nums text-slate-500">
                      <span>Flow {feat ? `${feat.flowMagnitude}px` : '—'}</span>
                      <span>People {isAnalyzing ? (counts?.workerCount ?? '—') : repLine?.avgWorkers ?? '—'}</span>
                      <span>WIP {isAnalyzing ? counts?.wipCount ?? '—' : repLine?.avgWipCount ?? '—'}</span>
                      <span>
                        Conf {feat ? `${Math.round(feat.confidence * 100)}%` : repLine ? `${Math.round(repLine.avgConfidence * 100)}%` : '—'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="px-4 py-2 bg-slate-50 border-t border-slate-100 text-[11px] text-slate-500">
              Drag any corner vertex to reshape a polygon, or drag inside to move it.
            </div>
          </div>
        </div>
      </section>

      {(isCameraLive || report) && (
        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
          <h3 className="font-semibold text-sm">Adaptive workload · {isCameraLive ? 'Last 10 minutes' : 'Analyzed footage'}</h3>
          <p className="text-xs text-slate-600">
            Estimated from processing, handling and inspection over up to 30 recent normal cycles.
            Waiting and rework are excluded. These are station estimates, not individual performance scores.
            {isCameraLive ? ' Updated every 5 seconds.' : ' Product class · ' + (report?.productLabel ?? 'none')}
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {(isCameraLive ? rolling : report?.lines ?? []).map(line => {
              const { activeSec, loadPct, samples } = line.workload;
              return (
                <div key={line.zoneId} className="rounded-md border border-slate-200 p-3 text-xs space-y-2">
                  <div className="flex justify-between gap-2 font-semibold">
                    <span>{line.label}</span>
                    <span>{samples < 3 ? 'Collecting cycles' : loadPct == null ? '—' : formatPct(loadPct) + ' of takt'}</span>
                  </div>
                  <div className="h-1.5 rounded bg-slate-100 overflow-hidden">
                    <div className={loadPct != null && loadPct > 100 ? 'h-full bg-amber-500' : 'h-full bg-teal-600'}
                      style={{ width: Math.min(100, loadPct ?? 0) + '%' }} />
                  </div>
                  <div>{activeSec == null ? '—' : formatSec(activeSec)} active · {samples} cycles</div>
                  <div className="text-slate-500">Avg people {line.avgWorkers ?? '—'} · Avg WIP {line.avgWipCount ?? '—'} · {line.detectorSamples} samples</div>
                </div>
              );
            })}
          </div>
        </section>
      )}
      {/* Generated v2 Computer Vision Report */}
      {report && (
        <div className="space-y-5" data-testid="cv-report-section">
          {/* Executive Report Scorecard + Approval Gate */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
              <div className="min-w-0">
                <div className="text-[11px] font-mono text-slate-500">
                  {report.pipelineLabel} · {report.frameCount} frames ({formatSec(report.videoDurationSec)}) · Illum {report.meanIlluminationGain}× · Avg τ {report.meanAdaptiveThreshold}
                </div>
                <h2 className="text-lg font-bold text-slate-900 mt-0.5">
                  Multiclass Activity &amp; Event-Based Efficiency Report
                </h2>
                <p className="text-xs text-slate-600 mt-1 max-w-4xl leading-relaxed">
                  {report.summaryText}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 no-print shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    downloadBlob(
                      buildPipelineReportCsv(report),
                      'flowbalance_cv_v2_report.csv',
                      'text/csv;charset=utf-8;'
                    )
                  }
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadBlob(
                      buildEventBundleJson(report),
                      'flowbalance_events_annotations.json',
                      'application/json'
                    )
                  }
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md flex items-center gap-1.5 whitespace-nowrap"
                >
                  <FileJson className="w-3.5 h-3.5" />
                  Events JSON
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print
                </button>
                <button
                  type="button"
                  onClick={() => setApprovalOpen(true)}
                  className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md flex items-center gap-1.5 whitespace-nowrap"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Review &amp; Approve Rebalance
                </button>
              </div>
            </div>

            {/* 6-Metric Scorecard */}
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 border border-slate-200 rounded-md overflow-hidden divide-y md:divide-y-0 md:divide-x divide-slate-200">
              <div className="p-3.5">
                <div className="text-[11px] text-slate-500">Line Efficiency</div>
                <div className="text-xl font-mono font-semibold tabular-nums text-slate-900 mt-1">
                  {formatPct(report.overallLineEfficiencyPct)}
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] text-slate-500">Productive Share</div>
                <div className="text-xl font-mono font-semibold tabular-nums text-emerald-700 mt-1">
                  {formatPct(report.overallProductivePct)}
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] text-slate-500">Waste / Wait</div>
                <div className="text-xl font-mono font-semibold tabular-nums text-amber-700 mt-1">
                  {formatPct(report.overallWastePct)}
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] text-slate-500">Event Cycles</div>
                <div className="text-xl font-mono font-semibold tabular-nums text-slate-900 mt-1">
                  {report.totalDetectedCycles}
                </div>
              </div>
              <div className="p-3.5">
                <div className="text-[11px] text-slate-500">Peak Median Cycle</div>
                <div className="text-xl font-mono font-semibold tabular-nums text-red-700 mt-1">
                  {formatSec(report.bottleneckCycleSec)}
                </div>
              </div>
              <div className="p-3.5 bg-slate-50/70">
                <div className="text-[11px] text-slate-500">Micro-Stops / Shifts</div>
                <div className="text-xl font-mono font-semibold tabular-nums text-blue-700 mt-1">
                  {report.totalMicroStoppages} / {report.movingBottleneckCount}
                </div>
              </div>
            </div>

            {/* Intelligence Recommendations + Drift Notice */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {report.recommendations.map((rec, i) => (
                <div key={i} className="p-3 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed">
                  {rec}
                </div>
              ))}
            </div>
          </div>

          {/* 8-Class Multiclass Activity Timeline + Ground-Truth Annotation Feedback */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  8-Class HMM Activity Timeline (Click any bar to correct Ground Truth)
                </h3>
                <p className="text-xs text-slate-500">
                  Viterbi-smoothed multiclass segments across {formatSec(report.videoDurationSec)} ·{' '}
                  {annotationMetrics && annotationMetrics.labeledCount > 0 ? (
                    <span className={annotationMetrics.driftWarning ? 'text-red-700 font-medium' : 'text-emerald-700 font-medium'}>
                      Human-verified accuracy: {formatPct(annotationMetrics.accuracyPct)} ({annotationMetrics.agreementCount}/{annotationMetrics.labeledCount})
                      {annotationMetrics.driftWarning ? ' · Drift Warning' : ''}
                    </span>
                  ) : (
                    <span>No human corrections tagged yet</span>
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                {ACTIVITY_CLASSES.map((cls) => (
                  <span key={cls} className="flex items-center gap-1">
                    <span
                      className="w-2.5 h-2.5 rounded-sm inline-block"
                      style={{ backgroundColor: CLASS_STYLE[cls].color }}
                    />
                    {cls}
                  </span>
                ))}
              </div>
            </div>

            {/* Inline Ground-Truth Correction Bar */}
            {editingSeg && (
              <div className="p-3 rounded-md bg-blue-50 border border-blue-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <span className="font-semibold text-slate-900">
                    Relabel {editingSeg.stationId} ({editingSeg.segment.startSec}s → {editingSeg.segment.endSec}s)
                  </span>{' '}
                  <span className="text-slate-600">
                    Predicted: <strong>{editingSeg.segment.label}</strong> ({Math.round(editingSeg.segment.avgConfidence * 100)}%)
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {ACTIVITY_CLASSES.filter((c) => c !== 'Unknown').map((cls) => (
                    <button
                      key={cls}
                      type="button"
                      onClick={() => handleSaveGroundTruth(editingSeg.stationId, editingSeg.segment.id, cls)}
                      className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-900 hover:text-white text-[11px] font-medium"
                    >
                      {cls}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setEditingSeg(null)}
                    className="px-2 py-1 text-slate-500 hover:text-slate-900"
                  >
                    Close
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-3">
              {report.lines.map((line) => {
                const stStyle = STATUS_STYLE[line.status];
                return (
                  <div key={line.zoneId} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                    <div className="md:col-span-3 flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900 truncate">{line.label}</span>
                      <span className={`font-medium shrink-0 ${stStyle.text}`}>{stStyle.label}</span>
                    </div>
                    <div className="md:col-span-7 h-7 bg-slate-100 rounded border border-slate-200 overflow-hidden relative">
                      {line.segments.map((seg) => {
                        const leftPct = (seg.startSec / timelineMaxSec) * 100;
                        const widthPct = Math.max(0.5, (seg.durationSec / timelineMaxSec) * 100);
                        const displayClass = seg.groundTruthLabel ?? seg.label;
                        return (
                          <button
                            key={seg.id}
                            type="button"
                            onClick={() => setEditingSeg({ stationId: line.stationId, segment: seg })}
                            title={`${line.stationId} · ${displayClass}${seg.groundTruthLabel ? ' (human-verified)' : ''} · ${seg.startSec}s→${seg.endSec}s (${seg.durationSec}s, conf ${Math.round(seg.avgConfidence * 100)}%)${seg.isMicroStoppage ? ' · Micro-stoppage' : ''}`}
                            className={`absolute top-0 bottom-0 focus:outline-none hover:opacity-85 ${
                              seg.groundTruthLabel ? 'ring-1 ring-inset ring-white' : ''
                            }`}
                            style={{
                              left: `${leftPct}%`,
                              width: `${widthPct}%`,
                              backgroundColor: CLASS_STYLE[displayClass].color,
                            }}
                          />
                        );
                      })}
                    </div>
                    <div className="md:col-span-2 text-right text-xs font-mono tabular-nums text-slate-700">
                      <span className="font-semibold text-slate-900">{formatPct(line.productivePct)}</span>
                      <span className="text-slate-400"> · {line.detectedCycles} cyc</span>
                    </div>
                  </div>
                );
              })}

              {/* Moving Bottleneck Rolling Window Strip */}
              {report.movingBottlenecks.length > 0 && (
                <div className="pt-2 border-t border-slate-100 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                  <div className="md:col-span-3 text-xs font-medium text-slate-600">
                    Dynamic Bottleneck Shift
                  </div>
                  <div className="md:col-span-7 flex gap-1">
                    {report.movingBottlenecks.map((mb, i) => (
                      <div
                        key={i}
                        className="flex-1 px-2 py-1 rounded bg-red-50 border border-red-200 text-[10px] font-mono text-red-900 truncate text-center"
                        title={`${mb.startSec}s–${mb.endSec}s: ${mb.bottleneckLabel} (${mb.loadScore}% load)`}
                      >
                        {mb.bottleneckStationId} ({mb.loadScore}%)
                      </div>
                    ))}
                  </div>
                  <div className="md:col-span-2 text-right text-[11px] font-mono text-slate-500">
                    {report.movingBottleneckCount} shift(s)
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Toggleable Per-Station Breakdown Table & Production Event Log */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-4 text-sm">
                <button
                  type="button"
                  onClick={() => setDetailTab('breakdown')}
                  className={`font-semibold pb-0.5 border-b-2 ${
                    detailTab === 'breakdown'
                      ? 'border-blue-700 text-slate-900'
                      : 'border-transparent text-slate-500 hover:text-slate-900'
                  }`}
                >
                  Workstation Bottleneck Breakdown
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('events')}
                  className={`font-semibold pb-0.5 border-b-2 ${
                    detailTab === 'events'
                      ? 'border-blue-700 text-slate-900'
                      : 'border-transparent text-slate-500 hover:text-slate-900'
                  }`}
                >
                  Production Event Log ({report.events.length})
                </button>
              </div>
              {report.changePoints.length > 0 && (
                <span className="text-xs font-medium text-amber-800">
                  {report.changePoints.length} CUSUM change-point(s)
                </span>
              )}
            </div>

            {detailTab === 'breakdown' ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[900px]">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                      <th className="py-2.5 px-4">Workstation</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4 text-right">Productive</th>
                      <th className="py-2.5 px-4 text-right">Waste</th>
                      <th className="py-2.5 px-4 text-right">Cycles (In/Out)</th>
                      <th className="py-2.5 px-4 text-right">Med / P90</th>
                      <th className="py-2.5 px-4 text-right">CV · Stops</th>
                      <th className="py-2.5 px-4 text-right">Risk</th>
                      <th className="py-2.5 px-4">Root Cause &amp; Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {report.lines.map((line) => {
                      const stStyle = STATUS_STYLE[line.status];
                      return (
                        <tr key={line.zoneId} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4 align-top">
                            <div className="font-semibold text-slate-900">{line.label}</div>
                            <div className="text-[11px] font-mono text-slate-500">
                              Conf {Math.round(line.avgConfidence * 100)}% · Rework {line.reworkEventCount}
                            </div>
                          </td>
                          <td className="py-3 px-4 align-top">
                            <span className={`font-semibold ${stStyle.text}`}>{stStyle.label}</span>
                          </td>
                          <td className="py-3 px-4 text-right align-top font-mono tabular-nums font-semibold text-emerald-700">
                            {formatPct(line.productivePct)}
                          </td>
                          <td className="py-3 px-4 text-right align-top font-mono tabular-nums text-amber-700">
                            {formatPct(line.wastePct)}
                          </td>
                          <td className="py-3 px-4 text-right align-top font-mono tabular-nums text-slate-700">
                            {line.detectedCycles} ({line.entryCount}/{line.exitCount})
                          </td>
                          <td className="py-3 px-4 text-right align-top font-mono tabular-nums text-slate-900 whitespace-nowrap">
                            {formatSec(line.medianCycleSec)} / {formatSec(line.p90CycleSec)}
                          </td>
                          <td className="py-3 px-4 text-right align-top font-mono tabular-nums text-slate-600">
                            {line.cvRatio.toFixed(2)} · {line.microStoppageCount}
                          </td>
                          <td className="py-3 px-4 text-right align-top font-mono tabular-nums font-semibold text-slate-900">
                            {line.congestionRiskPct}%
                          </td>
                          <td className="py-3 px-4 align-top text-slate-600 max-w-[280px] leading-relaxed">
                            <div className="text-slate-800">{line.rootCause}</div>
                            <div className="text-[11px] text-slate-500 mt-0.5">{line.recommendation}</div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-100 text-xs">
                {report.events.length === 0 ? (
                  <div className="p-6 text-center text-slate-500">No production events recorded yet.</div>
                ) : (
                  report.events.map((evt) => (
                    <div key={evt.eventId} className="px-5 py-2.5 flex items-center justify-between gap-4">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="font-mono tabular-nums text-slate-400 w-12 shrink-0">
                          {evt.timeSec.toFixed(1)}s
                        </span>
                        <span className="font-mono text-[11px] font-semibold text-slate-800 w-28 shrink-0">
                          {evt.eventType}
                        </span>
                        <span className="text-slate-600 truncate">{evt.detail}</span>
                      </div>
                      {evt.value !== undefined && (
                        <span className="font-mono tabular-nums text-slate-500 shrink-0">
                          {evt.value}
                        </span>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Digital Twin DES + Human-in-the-Loop Approval Gate */}
      {report && approvalOpen && !isAnalyzing && (
        <DigitalTwinApprovalModal
          captureContext={captureContext}
          open={approvalOpen}
          onClose={() => setApprovalOpen(false)}
          report={report}
          tasks={tasks}
          stations={stations}
          shift={shift}
          mode={mode}
          currentResult={currentResult}
          lastAppliedAtMs={lastAppliedAtMs}
          onApproveAndApply={onApproveRebalance}
        />
      )}

      {/* Subtle empty hint */}
      {!report && !isAnalyzing && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 text-center space-y-2">
          <div className="text-sm font-semibold text-slate-900 flex items-center justify-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-blue-700" />
            Ready for Continuous Offline Video Analysis
          </div>
          <p className="text-xs text-slate-500 max-w-xl mx-auto">
            Click <strong>Run {targetFps} FPS Analysis</strong> to analyze the loaded real video frame-by-frame in the Web Worker, or choose another bundled clip above.
          </p>
        </div>
      )}
    </div>
  );
}
