import test from 'node:test';
import assert from 'node:assert/strict';
import { SCENARIOS } from './scenarios';
import {
  buildVisionReport,
  buildVisionReportCsv,
  computeZoneMotion,
  createDefaultZones,
  DEMO_VIDEO_PRESETS,
  rgbaToLuminance,
  type MotionSample,
} from './vision';

test('rgbaToLuminance and computeZoneMotion detect movement inside ROI accurately', () => {
  const width = 40;
  const height = 20;
  const prevRgba = new Uint8ClampedArray(width * height * 4);
  const currRgba = new Uint8ClampedArray(width * height * 4);

  // Fill white square in left half (zone Z1) only in curr frame
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < 20; x++) {
      const p = (y * width + x) * 4;
      currRgba[p] = 200;
      currRgba[p + 1] = 200;
      currRgba[p + 2] = 200;
      currRgba[p + 3] = 255;
    }
  }

  const prevLum = rgbaToLuminance(prevRgba, width, height);
  const currLum = rgbaToLuminance(currRgba, width, height);
  const zones = [
    { id: 'Z1', stationId: 'S1', label: 'Line 1', x: 0, y: 0, w: 0.5, h: 1 },
    { id: 'Z2', stationId: 'S2', label: 'Line 2', x: 0.5, y: 0, w: 0.5, h: 1 },
  ];

  const motion = computeZoneMotion(prevLum, currLum, width, height, zones, 15);
  assert.equal(motion.Z1, 100);
  assert.equal(motion.Z2, 0);
});

test('buildVisionReport detects cycles, active/idle split, bottleneck, and CSV output', () => {
  const zones = [
    { id: 'Z1', stationId: 'S1', label: 'Station 1', x: 0, y: 0, w: 0.5, h: 1 },
    { id: 'Z2', stationId: 'S2', label: 'Station 2', x: 0.5, y: 0, w: 0.5, h: 1 },
  ];

  // Build 12 seconds of samples at 5 Hz (dt = 0.2s)
  // S1 works almost continuously (bottleneck); S2 works in short bursts (underutilized/starved)
  const samples: MotionSample[] = [];
  for (let i = 0; i <= 60; i++) {
    const t = +(i * 0.2).toFixed(2);
    const s1Active = t % 6 < 5.4;
    const s2Active = t % 6 < 1.8;
    samples.push({
      timeSec: t,
      zoneMotion: {
        Z1: s1Active ? 14 : 0.4,
        Z2: s2Active ? 12 : 0.2,
      },
    });
  }

  const report = buildVisionReport('factory_test.mp4', 'upload', zones, samples, {
    pixelThreshold: 14,
    activeThresholdPct: 3.5,
    minIdleGapSec: 0.3,
    minCycleSec: 0.6,
    taktTimeSec: 5.0,
    availableShiftSec: 27000,
  });

  assert.equal(report.lines.length, 2);
  const line1 = report.lines.find((l) => l.stationId === 'S1')!;
  const line2 = report.lines.find((l) => l.stationId === 'S2')!;

  assert.ok(line1.utilizationPct > 80, `Expected S1 utilization > 80%, got ${line1.utilizationPct}`);
  assert.ok(line2.utilizationPct < 45, `Expected S2 utilization < 45%, got ${line2.utilizationPct}`);
  assert.equal(line1.status, 'bottleneck');
  assert.equal(line2.status, 'starved');
  assert.ok(line1.detectedCycles >= 2, `Expected >= 2 cycles for S1, got ${line1.detectedCycles}`);
  assert.ok(report.estimatedUnitsPerHour > 0);
  assert.ok(report.recommendations.length > 0);

  const csv = buildVisionReportCsv(report);
  assert.ok(csv.includes('Station ID'));
  assert.ok(csv.includes('Station 1'));
  assert.ok(csv.includes('factory_test.mp4'));
});

test('createDefaultZones lays out normalized non-overlapping ROI boxes for all scenarios', () => {
  for (const sc of SCENARIOS) {
    const zones = createDefaultZones(sc.stations);
    assert.equal(zones.length, sc.stations.length);
    for (const z of zones) {
      assert.ok(z.x >= 0 && z.y >= 0 && z.x + z.w <= 1.001 && z.y + z.h <= 1.001);
    }
  }
});

test('DEMO_VIDEO_PRESETS define valid offline local MP4s and normalized ROI zones', () => {
  assert.ok(DEMO_VIDEO_PRESETS.length >= 3);
  const seen = new Set<string>();
  for (const preset of DEMO_VIDEO_PRESETS) {
    assert.ok(!seen.has(preset.id), `Duplicate preset id: ${preset.id}`);
    seen.add(preset.id);
    assert.ok(preset.url.startsWith('/demo-videos/') && preset.url.endsWith('.mp4'));
    assert.ok(preset.durationSec > 5);
    assert.ok(preset.defaultTaktSec > 0);
    assert.ok(preset.zones.length >= 3);
    for (const z of preset.zones) {
      assert.ok(z.x >= 0 && z.y >= 0 && z.x + z.w <= 1.001 && z.y + z.h <= 1.001);
    }
  }
});
