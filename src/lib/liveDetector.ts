import { ObjectTracker, SIDE, zoneObservation, type Track } from './detection';
import type { PolygonZone, ZoneFrameFeatures } from './visionPipeline';

// Only one inference request may be in flight. Motion analysis can continue at its own rate.
export function openDetector(zones: PolygonZone[], product: string, status: (s: string) => void) {
  const tracker = new ObjectTracker();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIDE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  let worker: Worker | undefined;
  let tracks: Track[] = [];
  let ready = false, disposed = false, last = -Infinity, samples = 0;
  let firstSample = 0, sampledAt = -Infinity;
  let loaded!: () => void;
  const initialized = new Promise<void>(resolve => { loaded = resolve; });
  let pending: ZoneFrameFeatures[] | null = null;
  let timer: number;
  const finish = () => {
    loaded();
    window.clearTimeout(timer);
    ready = false;
    worker?.terminate();
    worker = undefined;
    pending = null;
  };
  const fail = (reason: string) => {
    finish();
    tracks = [];
    if (!disposed) status('Motion only · detector unavailable. ' + reason);
  };
  const timeout = () => fail('Inference timed out.');
  try {
    status('Loading YOLOX-Tiny…');
    worker = new Worker(new URL('../workers/detectionWorker.ts', import.meta.url), { type: 'module' });
    timer = window.setTimeout(timeout, 30000);
    worker.onerror = () => fail('Check local runtime files.');
    worker.onmessage = ({ data }) => {
      if (disposed || !worker) return;
      window.clearTimeout(timer);
      if (data.type === 'error') return fail(data.message);
      if (data.type === 'ready') {
        ready = true;
        loaded();
        status('YOLOX-Tiny ready');
        return;
      }
      if (!pending) return;
      sampledAt = data.timeSec;
      tracks = tracker.update(data.boxes, zones, sampledAt);
      // Update the sampled frame, never a later one or an unsampled copy.
      for (const f of pending) Object.assign(f, zoneObservation(tracks, f.zoneId, product));
      pending = null;
      if (!samples) firstSample = sampledAt;
      samples++;
      const fps = samples > 1 ? (samples - 1) / (sampledAt - firstSample) : null;
      const rate = fps == null ? '' : fps.toFixed(1) + ' FPS · ';
      const warning = fps != null && fps < 1 ? ' · Low sampling rate' : '';
      status('YOLOX-Tiny · ' + rate + samples + ' samples · ' + tracks.length + ' detections' + warning);
    };
    worker.postMessage({ type: 'init' });
  } catch {
    fail('Worker startup failed.');
  }

  return {
    initialized,
    sample(video: HTMLVideoElement, features: ZoneFrameFeatures[], timeSec: number) {
      if (!ready || !worker || pending || timeSec - last < 0.18 || !video.videoWidth) return;
      const ratio = SIDE / Math.max(video.videoWidth, video.videoHeight);
      const width = Math.round(video.videoWidth * ratio), height = Math.round(video.videoHeight * ratio);
      ctx.fillStyle = '#727272';
      ctx.fillRect(0, 0, SIDE, SIDE);
      ctx.drawImage(video, 0, 0, width, height);
      const buffer = ctx.getImageData(0, 0, SIDE, SIDE).data.buffer;
      last = timeSec;
      pending = features;
      timer = window.setTimeout(timeout, 8000);
      worker.postMessage({ type: 'frame', buffer, width, height, timeSec }, [buffer]);
    },
    visible(timeSec: number) {
      return timeSec - sampledAt <= 3 ? tracks : null;
    },
    get running() { return ready; },
    get samples() { return samples; },
    dispose() {
      disposed = true;
      finish();
    },
  };
}

export function drawDetections(ctx: CanvasRenderingContext2D, tracks: Track[], timeSec: number) {
  const { width, height } = ctx.canvas;
  ctx.save();
  ctx.lineWidth = 2;
  ctx.font = 'bold 13px sans-serif';
  for (const t of tracks) {
    const x = t.x * width, y = t.y * height;
    const delay = timeSec - t.lastSeen;
    const age = delay >= 0.5 ? ' · ' + delay.toFixed(1) + 's ago' : '';
    const label = (t.label === 'person' ? 'Person' : t.label) + ' #' + t.id + ' · ' + Math.round(t.score * 100) + '%' + age;
    ctx.strokeStyle = t.label === 'person' ? '#2dd4bf' : '#fbbf24';
    ctx.strokeRect(x, y, t.w * width, t.h * height);
    const w = ctx.measureText(label).width + 12;
    const left = Math.min(x, width - w), top = Math.max(0, y - 20);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(left, top, w, 20);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fillText(label, left + 6, top + 15);
  }
  ctx.restore();
}
