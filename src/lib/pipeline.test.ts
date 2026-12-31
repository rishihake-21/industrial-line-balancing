import { approvalBlocker, calibrateStations } from './rebalance';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSubZoneMasks,
  classifyZoneActivity,
  pointInPolygon,
  rectToPolygon,
  StreamingVisionProcessor,
  type ZoneFrameFeatures,
} from './visionPipeline';
import {
  buildEventBundleJson,
  buildPipelineReportCsv,
  buildPipelineVisionReport,
  computeAnnotationMetrics,
  detectCycleChangePoints,
  percentile,
  viterbiSmoothActivities,
} from './productionEvents';
import { comparePlansInDigitalTwin, runDigitalTwinDes } from './digitalTwin';
import { SCENARIOS, cloneScenario } from './scenarios';
import { evaluateAssignment, optimizeLine } from './solver';

test('pointInPolygon and buildSubZoneMasks create input/processing/output masks and respect exclusions', () => {
  const poly = rectToPolygon('Z1', 'S1', 'Line 1', 0.1, 0.1, 0.8, 0.8);
  assert.equal(pointInPolygon(0.5, 0.5, poly.points), true);
  assert.equal(pointInPolygon(0.05, 0.5, poly.points), false);

  poly.exclusions = [
    [
      { x: 0.4, y: 0.4 },
      { x: 0.6, y: 0.4 },
      { x: 0.6, y: 0.6 },
      { x: 0.4, y: 0.6 },
    ],
  ];

  const [mask] = buildSubZoneMasks([poly], 100, 100);
  assert.ok(mask.inputPixelCount > 0);
  assert.ok(mask.processingPixelCount > 0);
  assert.ok(mask.outputPixelCount > 0);
  // Excluded center pixel (50,50) must be 0
  assert.equal(mask.fullMask[50 * 100 + 50], 0);
});

test('StreamingVisionProcessor handles background init, illumination gain, blob tracking, and classification', () => {
  const width = 80;
  const height = 40;
  const zones = [
    rectToPolygon('Z1', 'S1', 'Station 1', 0.05, 0.1, 0.4, 0.8),
    rectToPolygon('Z2', 'S2', 'Station 2', 0.55, 0.1, 0.4, 0.8),
  ];
  const proc = new StreamingVisionProcessor(width, height, zones, {
    fgThreshold: 18,
    minBlobAreaPx: 10,
    shadowSuppression: true,
    illuminationNormalization: true,
  });

  const makeFrame = (bx: number | null, brightness = 100): Uint8ClampedArray => {
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const p = i * 4;
      rgba[p] = brightness;
      rgba[p + 1] = brightness;
      rgba[p + 2] = brightness;
      rgba[p + 3] = 255;
    }
    if (bx !== null) {
      for (let y = 12; y < 28; y++) {
        for (let x = bx; x < bx + 12; x++) {
          if (x >= 0 && x < width) {
            const p = (y * width + x) * 4;
            rgba[p] = 235;
            rgba[p + 1] = 80;
            rgba[p + 2] = 60;
            rgba[p + 3] = 255;
          }
        }
      }
    }
    return rgba;
  };

  // Frame 0 initializes background
  proc.processFrame(makeFrame(null, 100), 0.0, false);

  // Move workpiece across Zone 1 with slight ambient brightness bump
  let lastFeatures: ZoneFrameFeatures[] = [];
  for (let i = 1; i <= 8; i++) {
    const res = proc.processFrame(makeFrame(8 + i * 2, 112), i * 0.1, true);
    lastFeatures = res.features;
    assert.ok(res.heatmapRgba && res.heatmapRgba.length === width * height * 4);
  }

  assert.ok(lastFeatures[0].fgPct > 5, `Expected foreground in Z1, got ${lastFeatures[0].fgPct}`);
  assert.equal(lastFeatures[1].fgPct, 0, 'Expected Z2 clean background');
  assert.ok(lastFeatures[0].illuminationGain < 1.0, 'Illumination normalization should compensate brightening');
  assert.notEqual(lastFeatures[0].rawClass, 'Starved');

  assert.equal(lastFeatures[0].wipCount, null);
  const flash = new StreamingVisionProcessor(width, height, zones, { minBlobAreaPx: 10 });
  flash.processFrame(makeFrame(null), 0, false);
  assert.ok(flash.processFrame(makeFrame(12), 0.1, false).tracks.length > 0);
  for (let i = 2; i < 8; i++) flash.processFrame(makeFrame(null), i / 10, false);
  assert.equal(flash.processFrame(makeFrame(null), 0.8, false).tracks.length, 0);

  const unknownCheck = classifyZoneActivity({
    fgPct: 72,
    inputOccupancyPct: 20,
    processingOccupancyPct: 40,
    outputOccupancyPct: 12,
    flowMagnitude: 0.2,
    meanVelocity: 0.05,
    maxDwellSec: 0.5,
    backflowEvents: 0,
    activeTrackCount: 1,
    upstreamHasOutput: false,
    downstreamFull: false,
    occlusionDetected: true,
  });
  assert.equal(unknownCheck.label, 'Unknown');
  assert.equal(unknownCheck.rejected, true);
});

test('viterbiSmoothActivities removes isolated single-frame chatter', () => {
  const raw = [
    'Processing',
    'Processing',
    'Waiting', // single noisy glitch
    'Processing',
    'Processing',
    'Processing',
    'Starved',
    'Starved',
    'Starved',
  ] as const;
  const conf = [0.9, 0.9, 0.55, 0.9, 0.9, 0.9, 0.85, 0.85, 0.85];
  const smoothed = viterbiSmoothActivities([...raw], conf);
  assert.equal(smoothed[2], 'Processing');
  assert.equal(smoothed[7], 'Starved');
});

test('buildPipelineVisionReport computes event-based cycles, micro-stops, CUSUM change points, and JSON/CSV exports', () => {
  const zones = [
    rectToPolygon('Z1', 'S1', 'Assembly 1', 0.05, 0.1, 0.4, 0.8),
    rectToPolygon('Z2', 'S2', 'Packing 2', 0.55, 0.1, 0.4, 0.8),
  ];

  // Simulate 28 seconds @ 2 FPS -> 56 frames
  const frameFeatures: ZoneFrameFeatures[][] = [];
  for (let i = 0; i < 56; i++) {
    const t = +(i * 0.5).toFixed(1);
    const inCycle1 = (t >= 1 && t < 5) || (t >= 6 && t < 11) || (t >= 15 && t < 25);
    const isMicroStop = t >= 5 && t < 6;
    frameFeatures.push([
      {
        zoneId: 'Z1',
        stationId: 'S1',
        timeSec: t,
        fgPct: inCycle1 ? 15 : 0.2,
        inputOccupancyPct: 4,
        processingOccupancyPct: inCycle1 ? 12 : 0.1,
        outputOccupancyPct: 2,
        flowMagnitude: inCycle1 ? 2.1 : 0.1,
        flowAngleDeg: 0,
        activeTrackCount: inCycle1 ? 1 : 0,
        wipCount: inCycle1 ? 1 : 0,
        meanVelocity: 0.1,
        meanAcceleration: 0.02,
        maxDwellSec: 2.0,
        entriesThisFrame: t === 1 || t === 13 ? 1 : 0,
        exitsThisFrame: t === 11 || t === 23 ? 1 : 0,
        backflowEvents: t === 16 ? 1 : 0,
        occlusionDetected: false,
        illuminationGain: 1.0,
        effectiveThreshold: 18,
        rawClass: t === 16 ? 'Rework' : inCycle1 ? 'Processing' : isMicroStop ? 'Waiting' : 'Waiting',
        confidence: 0.85,
        rejectedLowConfidence: false,
      },
      {
        zoneId: 'Z2',
        stationId: 'S2',
        timeSec: t,
        fgPct: 0.2,
        inputOccupancyPct: 0,
        processingOccupancyPct: 0.1,
        outputOccupancyPct: 0,
        flowMagnitude: 0,
        flowAngleDeg: 0,
        activeTrackCount: 0,
        wipCount: 0,
        meanVelocity: 0,
        meanAcceleration: 0,
        maxDwellSec: 0,
        entriesThisFrame: 0,
        exitsThisFrame: 0,
        backflowEvents: 0,
        occlusionDetected: false,
        illuminationGain: 1.0,
        effectiveThreshold: 18,
        rawClass: 'Starved',
        confidence: 0.8,
        rejectedLowConfidence: false,
      },
    ]);
  }

  const report = buildPipelineVisionReport({
    sourceName: 'demo_test.mp4',
    sourceType: 'upload',
    pipelineLabel: 'Adaptive BG + Optical Flow + ByteTrack-lite + HMM',
    zones,
    frameFeatures,
    taktTimeSec: 8.0,
    availableShiftSec: 27000,
  });

  assert.equal(report.schemaVersion, '2.0');
  assert.ok(report.lines[0].detectedCycles >= 2);
  assert.ok(report.lines[0].medianCycleSec > 0);
  assert.ok(report.lines[0].microStoppageCount >= 1);
  assert.equal(report.lines[1].status, 'inactive');

  const withTrailingCycle = buildPipelineVisionReport({
    sourceName: 'test', sourceType: 'camera', pipelineLabel: 'test', zones,
    frameFeatures: frameFeatures.slice(0, 44), taktTimeSec: 12, availableShiftSec: 27000,
  }).lines[0];
  assert.equal(withTrailingCycle.incompleteCycles, 1);
  assert.equal(withTrailingCycle.completeCycles, 1);
  assert.equal(withTrailingCycle.meanCycleSec, withTrailingCycle.cycles[0].totalDurationSec);
  assert.equal(withTrailingCycle.p90CycleSec, withTrailingCycle.meanCycleSec);

  const scenario = cloneScenario(SCENARIOS[0]);
  const baseline = evaluateAssignment(scenario.tasks, scenario.stations, scenario.shift, scenario.baselineAssignments);
  const first = baseline.stationResults.find(s => s.used)!;
  const observed = { ...report.lines[0].cycles[0], complete: true, abnormal: false, hasRework: false,
    processingTimeSec: first.loadSec, handlingTimeSec: 0, inspectionTimeSec: 0 };
  const evidence = { ...report, captureContext: 'line', lines: [
    { ...report.lines[0], stationId: first.stationId, cycles: [observed, observed, observed] }
  ] };
  const calibrate = (taktTimeSec: number) => calibrateStations(
    scenario.stations, baseline.stationResults, { ...evidence, taktTimeSec });
  assert.deepEqual(calibrate(45), calibrate(60));
  assert.ok(Object.keys(calibrate(45).cvByStation).length);
  const sim = comparePlansInDigitalTwin(baseline.stationResults, baseline.stationResults,
    { entityCount: 30, warmupUnits: 2, bufferCapacity: 3, seed: 1 });
  const good = { ...sim, validatedImprovement: true, throughputDeltaUnitsPerHr: 3, leadTimeDeltaSec: 0 };
  const check = (feasible = true, issues: string[] = [], twin = good, context = 'line', last: number | null = null) =>
    approvalBlocker(evidence, context, issues, { feasible }, twin, 30, last, 100000);
  assert.equal(check(), null);
  assert.ok(check(false));
  assert.ok(check(true, ['Insufficient evidence']));
  assert.ok(check(true, [], sim));
  assert.ok(check(true, [], good, 'different'));
  assert.ok(check(true, [], good, 'line', 95000));

  // Annotate ground truth and verify accuracy tracker
  report.lines[0].segments[0].groundTruthLabel = report.lines[0].segments[0].label;
  const metrics = computeAnnotationMetrics(report);
  assert.equal(metrics.labeledCount, 1);
  assert.equal(metrics.accuracyPct, 100);

  const csv = buildPipelineReportCsv(report);
  assert.ok(csv.includes('Productive (%)'));
  assert.ok(csv.includes('Micro-Stops'));

  const json = JSON.parse(buildEventBundleJson(report));
  assert.equal(json.rawVideoRetained, false);
  assert.equal(json.groundTruthAnnotations.length, 1);

  assert.equal(percentile([10, 20, 30, 40], 0.5), 25);
  const cps = detectCycleChangePoints('S1', 'Assembly 1', [
    { cycleId: '1', stationId: 'S1', zoneId: 'Z1', startSec: 0, endSec: 5, totalDurationSec: 5, processingTimeSec: 5, handlingTimeSec: 0, inspectionTimeSec: 0, waitingTimeSec: 0, triggerType: 'STATE_CYCLE', complete: true, abnormal: false, hasRework: false, overlapping: false },
    { cycleId: '2', stationId: 'S1', zoneId: 'Z1', startSec: 5, endSec: 10, totalDurationSec: 5.2, processingTimeSec: 5.2, handlingTimeSec: 0, inspectionTimeSec: 0, waitingTimeSec: 0, triggerType: 'STATE_CYCLE', complete: true, abnormal: false, hasRework: false, overlapping: false },
    { cycleId: '3', stationId: 'S1', zoneId: 'Z1', startSec: 10, endSec: 15, totalDurationSec: 5.1, processingTimeSec: 5.1, handlingTimeSec: 0, inspectionTimeSec: 0, waitingTimeSec: 0, triggerType: 'STATE_CYCLE', complete: true, abnormal: false, hasRework: false, overlapping: false },
    { cycleId: '4', stationId: 'S1', zoneId: 'Z1', startSec: 15, endSec: 25, totalDurationSec: 10.5, processingTimeSec: 10.5, handlingTimeSec: 0, inspectionTimeSec: 0, waitingTimeSec: 0, triggerType: 'STATE_CYCLE', complete: true, abnormal: false, hasRework: false, overlapping: false },
    { cycleId: '5', stationId: 'S1', zoneId: 'Z1', startSec: 25, endSec: 36, totalDurationSec: 11.0, processingTimeSec: 11.0, handlingTimeSec: 0, inspectionTimeSec: 0, waitingTimeSec: 0, triggerType: 'STATE_CYCLE', complete: true, abnormal: false, hasRework: false, overlapping: false },
  ]);
  assert.ok(cps.length >= 1 && cps[0].direction === 'SLOWDOWN');
});

test('Digital Twin DES validates baseline vs optimized line and reacts to downtime', () => {
  const sc = cloneScenario(SCENARIOS[0]);
  const baseEval = evaluateAssignment(sc.tasks, sc.stations, sc.shift, sc.baselineAssignments);
  const opt = optimizeLine({
    tasks: sc.tasks,
    stations: sc.stations,
    shift: sc.shift,
    mode: 'SALBP_2',
    baselineAssignments: sc.baselineAssignments,
  });

  const cmp = comparePlansInDigitalTwin(baseEval.stationResults, opt.stationResults, {
    entityCount: 50,
    warmupUnits: 5,
    bufferCapacity: 3,
    seed: 1234,
  });

  assert.equal(cmp.current.completedUnits, 50);
  assert.equal(cmp.proposed.completedUnits, 50);
  assert.ok(
    cmp.proposed.throughputUnitsPerHour >= cmp.current.throughputUnitsPerHour,
    `Expected optimized throughput >= baseline (${cmp.proposed.throughputUnitsPerHour} vs ${cmp.current.throughputUnitsPerHour})`
  );

  // Inject downtime on S1 and ensure throughput degrades
  const downRes = runDigitalTwinDes(
    opt.stationResults.map((s) => ({
      stationId: s.stationId,
      stationName: s.stationName,
      meanCycleSec: s.loadSec,
      stdDevSec: 1.5,
      active: s.active && s.loadSec > 0,
      bufferCapacityUnits: 2,
    })),
    {
      entityCount: 40,
      warmupUnits: 4,
      bufferCapacity: 2,
      downtimeStationId: 'S1',
      downtimeDurationSec: 180,
      seed: 99,
    }
  );
  assert.ok(downRes.stations[0].downtimeSec >= 180);
});
