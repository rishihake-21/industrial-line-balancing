import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import { decodeYolox, SIDE } from '../lib/detection';

const base = new URL('/vision-runtime/', self.location.origin).href;
env.wasm.wasmPaths = base;
env.wasm.numThreads = self.crossOriginIsolated ? Math.min(3, navigator.hardwareConcurrency || 1) : 1;
let model: InferenceSession;
const plane = SIDE * SIDE;
const data = new Float32Array(plane * 3);

self.onmessage = async ({ data: frame }) => {
  try {
    if (frame.type === 'init') {
      model = await InferenceSession.create(base + 'yolox_tiny.onnx', { executionProviders: ['wasm'] });
      self.postMessage({ type: 'ready' });
      return;
    }
    const rgba = new Uint8ClampedArray(frame.buffer);
    // YOLOX v0.1.1rc0 takes unnormalized BGR in channel-first order.
    for (let i = 0; i < plane; i++) {
      data[i] = rgba[4 * i + 2];
      data[plane + i] = rgba[4 * i + 1];
      data[2 * plane + i] = rgba[4 * i];
    }
    const input = new Tensor('float32', data, [1, 3, SIDE, SIDE]);
    const results = await model.run({ [model.inputNames[0]]: input });
    const output = results[model.outputNames[0]];
    const boxes = decodeYolox(output.data as Float32Array, frame.width, frame.height);
    input.dispose();
    output.dispose();
    self.postMessage({ type: 'result', timeSec: frame.timeSec, boxes });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err) });
  }
};
