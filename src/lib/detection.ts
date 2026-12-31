import { pointInPolygon, type PolygonZone } from './visionPipeline';

export const LABELS = (
  'person,bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic light,fire hydrant,stop sign,parking meter,bench,' +
  'bird,cat,dog,horse,sheep,cow,elephant,bear,zebra,giraffe,backpack,umbrella,handbag,tie,suitcase,frisbee,skis,' +
  'snowboard,sports ball,kite,baseball bat,baseball glove,skateboard,surfboard,tennis racket,bottle,wine glass,cup,' +
  'fork,knife,spoon,bowl,banana,apple,sandwich,orange,broccoli,carrot,hot dog,pizza,donut,cake,chair,couch,potted plant,' +
  'bed,dining table,toilet,tv,laptop,mouse,remote,keyboard,cell phone,microwave,oven,toaster,sink,refrigerator,book,' +
  'clock,vase,scissors,teddy bear,hair drier,toothbrush'
).split(',');

export interface Detection {
  label: string;
  score: number;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Track extends Detection {
  id: number;
  zoneId: string | null;
  hits: number;
  lastSeen: number;
}

function overlap(a: Detection, b: Detection) {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return w * h / (a.w * a.h + b.w * b.h - w * h);
}

export const SIDE = 416;
const clip = (x: number) => Math.max(0, Math.min(1, x));

// Raw YOLOX predictions use grid offsets, log dimensions and objectness × class probability.
export function decodeYolox(data: Float32Array, width: number, height: number): Detection[] {
  if (data.length !== 3549 * 85) throw new Error('Expected YOLOX-Tiny 416 COCO output');
  const boxes: Detection[] = [];
  let i = 0;
  for (const stride of [8, 16, 32]) {
    const size = SIDE / stride;
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++, i += 85) {
        if (data[i + 4] < 0.4) continue;
        let best = 0;
        for (let k = 1; k < LABELS.length; k++) {
          if (data[i + 5 + k] > data[i + 5 + best]) best = k;
        }
        const score = data[i + 4] * data[i + 5 + best];
        if (!(score >= 0.4)) continue;
        const cx = (data[i] + col) * stride / width;
        const cy = (data[i + 1] + row) * stride / height;
        const w = Math.exp(data[i + 2]) * stride / width;
        const h = Math.exp(data[i + 3]) * stride / height;
        const x = clip(cx - w / 2), y = clip(cy - h / 2);
        const right = clip(cx + w / 2), bottom = clip(cy + h / 2);
        if (right > x && bottom > y)
          boxes.push({ label: LABELS[best], score, x, y, w: right - x, h: bottom - y });
      }
    }
  }
  const kept: Detection[] = [];
  for (const box of boxes.sort((a, b) => b.score - a.score)) {
    if (!kept.some(a => a.label === box.label && overlap(a, box) > 0.45)) kept.push(box);
    if (kept.length === 64) break;
  }
  return kept;
}

export class ObjectTracker {
  private nextId = 1;
  private tracks: Track[] = [];

  update(boxes: Detection[], zones: PolygonZone[], timeSec: number): Track[] {
    const available = this.tracks.filter(t => timeSec >= t.lastSeen && timeSec - t.lastSeen <= 3);
    const visible = boxes.map(box => {
      let index = -1, best = 0.25;
      for (const [i, prev] of available.entries()) {
        if (box.label !== prev.label) continue;
        const score = overlap(prev, box);
        // Long intervals require stronger spatial agreement to avoid reusing a departed ID.
        if (timeSec - prev.lastSeen > 1 && score < 0.65) continue;
        if (score > best) { best = score; index = i; }
      }
      const prev = index < 0 ? null : available.splice(index, 1)[0];
      const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
      const zone = zones.find(z => pointInPolygon(cx, cy, z.points) &&
        !z.exclusions?.some(p => pointInPolygon(cx, cy, p)));
      return {
        ...box, id: prev?.id ?? this.nextId++, lastSeen: timeSec,
        hits: (prev?.hits ?? 0) + 1, zoneId: zone?.id ?? null,
      };
    });
    this.tracks = [...visible, ...available].slice(0, 128);
    return visible;
  }
}

export function zoneObservation(tracks: Track[], zoneId: string, product: string) {
  const confirmed = tracks.filter(t => t.zoneId === zoneId && t.hits >= 2);
  return {
    workerCount: confirmed.filter(t => t.label === 'person').length,
    wipCount: product !== 'person' && LABELS.includes(product)
      ? confirmed.filter(t => t.label === product).length : null,
  };
}
