import {
  StreamingVisionProcessor,
  type PolygonZone,
  type PreprocessingConfig,
  type TrackedObject,
  type ZoneFrameFeatures,
} from '../lib/visionPipeline';

export type VisionWorkerInbound =
  | {
      type: 'INIT';
      width: number;
      height: number;
      zones: PolygonZone[];
      config?: Partial<PreprocessingConfig>;
    }
  | {
      type: 'PROCESS_FRAME';
      requestId: number;
      timeSec: number;
      writeHeatmap: boolean;
      rgbaBuffer: ArrayBuffer;
    }
  | {
      type: 'UPDATE_ZONES';
      zones: PolygonZone[];
    }
  | {
      type: 'UPDATE_CONFIG';
      config: Partial<PreprocessingConfig>;
    }
  | {
      type: 'RESET';
    };

export type VisionWorkerOutbound =
  | {
      type: 'READY';
    }
  | {
      type: 'FRAME_RESULT';
      requestId: number;
      timeSec: number;
      features: ZoneFrameFeatures[];
      tracks: TrackedObject[];
      heatmapBuffer: ArrayBuffer | null;
      illuminationGain: number;
      effectiveThreshold: number;
    }
  | {
      type: 'ERROR';
      message: string;
    };

let processor: StreamingVisionProcessor | null = null;
let frameW = 320;
let frameH = 180;

self.onmessage = (event: MessageEvent<VisionWorkerInbound>) => {
  const msg = event.data;
  try {
    switch (msg.type) {
      case 'INIT':
        frameW = msg.width;
        frameH = msg.height;
        processor = new StreamingVisionProcessor(frameW, frameH, msg.zones, msg.config);
        (self as unknown as Worker).postMessage({ type: 'READY' } satisfies VisionWorkerOutbound);
        break;
      case 'UPDATE_ZONES':
        processor?.updateZones(msg.zones);
        break;
      case 'UPDATE_CONFIG':
        processor?.updateConfig(msg.config);
        break;
      case 'RESET':
        processor?.reset();
        break;
      case 'PROCESS_FRAME': {
        if (!processor) {
          (self as unknown as Worker).postMessage({
            type: 'ERROR',
            message: 'Vision worker not initialized.',
          } satisfies VisionWorkerOutbound);
          return;
        }
        const rgba = new Uint8ClampedArray(msg.rgbaBuffer);
        const result = processor.processFrame(rgba, msg.timeSec, msg.writeHeatmap);
        const heatmapBuffer = result.heatmapRgba
          ? result.heatmapRgba.buffer.slice(
              result.heatmapRgba.byteOffset,
              result.heatmapRgba.byteOffset + result.heatmapRgba.byteLength
            )
          : null;
        const outbound: VisionWorkerOutbound = {
          type: 'FRAME_RESULT',
          requestId: msg.requestId,
          timeSec: msg.timeSec,
          features: result.features,
          tracks: result.tracks,
          heatmapBuffer: heatmapBuffer as ArrayBuffer | null,
          illuminationGain: result.illuminationGain,
          effectiveThreshold: result.effectiveThreshold,
        };
        if (heatmapBuffer instanceof ArrayBuffer) {
          (self as unknown as Worker).postMessage(outbound, [heatmapBuffer]);
        } else {
          (self as unknown as Worker).postMessage(outbound);
        }
        break;
      }
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({
      type: 'ERROR',
      message: err instanceof Error ? err.message : 'Vision worker failed.',
    } satisfies VisionWorkerOutbound);
  }
};
