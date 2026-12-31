import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeYolox, LABELS, ObjectTracker, zoneObservation } from './detection';
import { rectToPolygon } from './visionPipeline';
import { estimateWorkload } from './workload';
import type { CycleEventRecord } from './productionEvents';

test('YOLOX decodes the raw grid, filters weak boxes, handles padding and suppresses duplicates per class', () => {
  assert.equal(LABELS.length, 80);
  assert.equal(LABELS[39], 'bottle');
  const raw = new Float32Array(3549 * 85);
  for (const [col, label, score] of [[0, 0, 0.9], [1, 0, 0.8], [2, 39, 0.75], [3, 1, 0.2]]) {
    const offset = 85 * col;
    raw.set([10 - col, 5, Math.log(4), Math.log(4), score], offset);
    raw[offset + 5 + label] = 0.95;
  }
  const result = decodeYolox(raw, 416, 208);
  assert.deepEqual(result.map(t => t.label), ['person', 'bottle']);
  assert.ok(Math.abs(result[0].h - 32 / 208) < 0.0001);
  assert.throws(() => decodeYolox(new Float32Array(10), 416, 208));
});

test('only visible, confirmed, selected products in the zone count as WIP', () => {
  const tracker = new ObjectTracker();
  const zone = rectToPolygon('Z', 'S', 'Bench', 0, 0, 0.8, 1);
  const item = { x: 0.1, y: 0.2, w: 0.1, h: 0.1, label: 'bottle', score: 0.8 };
  const boxes = [item, { ...item, label: 'person' }, { ...item, label: 'scissors' }, { ...item, x: 0.88 }];
  const first = tracker.update(boxes, [zone], 0);
  assert.equal(zoneObservation(first, 'Z', 'bottle').wipCount, 0);
  const next = tracker.update([...boxes].reverse(), [zone], 0.2);
  assert.equal(next[3].id, first[0].id);
  assert.deepEqual(zoneObservation(next, 'Z', 'bottle'), { workerCount: 1, wipCount: 1 });
  for (const product of ['', 'person', 'unknown']) assert.equal(zoneObservation(next, 'Z', product).wipCount, null);
  zone.exclusions = [rectToPolygon('hole', 'S', 'Ignore', 0.05, 0.05, 0.3, 0.3).points];
  assert.equal(tracker.update([item], [zone], 0.4)[0].zoneId, null);
  assert.equal(tracker.update([], [zone], 0.6).length, 0);
  assert.notEqual(tracker.update([item], [zone], 3.5)[0].id, first[0].id);
});

test('work estimates react to recent active times independently of demand, waiting and rejected cycles', () => {
  const c: CycleEventRecord = {
    cycleId: '1', stationId: 'S', zoneId: 'Z', startSec: 0, endSec: 35,
    processingTimeSec: 15, handlingTimeSec: 3, inspectionTimeSec: 2, waitingTimeSec: 15,
    totalDurationSec: 35, triggerType: 'STATE_CYCLE', complete: true,
    hasRework: false, abnormal: false, overlapping: false,
  };
  const rejected = [{ ...c, complete: false }, { ...c, hasRework: true }, { ...c, abnormal: true }, { ...c, overlapping: true }];
  assert.deepEqual(estimateWorkload(rejected, 20), { samples: 0, activeSec: null, loadPct: null });
  const cycles = [c, c, { ...c, processingTimeSec: 23 }, ...rejected];
  assert.deepEqual(estimateWorkload(cycles, 20), { samples: 3, activeSec: 22, loadPct: 110 });
  assert.deepEqual(estimateWorkload(cycles, 40), { samples: 3, activeSec: 22, loadPct: 55 });
  assert.deepEqual(estimateWorkload(Array(50).fill(c), 0), { samples: 30, activeSec: 20, loadPct: null });
});
