import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

const dir = new URL('../public/vision-runtime/', import.meta.url);
const target = new URL('yolox_tiny.onnx', dir);
const url = 'https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_tiny.onnx';
const hash = '427cc366d34e27ff7a03e2899b5e3671425c262ea2291f88bb942bc1cc70b0f7';
const valid = data => data && createHash('sha256').update(data).digest('hex') === hash;

await mkdir(dir, { recursive: true });
for (const ext of ['wasm', 'mjs']) {
  const file = 'ort-wasm-simd-threaded.' + ext;
  await copyFile(new URL('../node_modules/onnxruntime-web/dist/' + file, import.meta.url), new URL(file, dir));
}
if (!valid(await readFile(target).catch(() => null))) {
  console.log('Installing YOLOX-Tiny for local inference (20 MB)…');
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error('Model download failed: ' + response.status);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!valid(bytes)) throw new Error('Unexpected YOLOX model digest');
  await writeFile(target, bytes);
}
