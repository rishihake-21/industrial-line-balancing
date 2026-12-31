import test from 'node:test';
import assert from 'node:assert/strict';
import { SCENARIOS, cloneScenario } from './scenarios';
import {
  buildAssignmentCsv,
  calcTaktTimeSec,
  evaluateAssignment,
  optimizeLine,
  parseTasksCsv,
  simulateDisruption,
  validateLineInput,
  validateManualAssignment,
} from './solver';

test('DAG validator detects circular dependencies and reports cycle chain', () => {
  const sc = cloneScenario(SCENARIOS[0]);
  sc.tasks[0].predecessors = ['T2']; // T1 -> T2 -> T1
  const res = validateLineInput(sc.tasks, sc.stations, sc.shift, 'SALBP_1');
  assert.equal(res.valid, false);
  const cycle = res.issues.find((i) => i.code === 'CYCLE_DETECTED');
  assert.ok(cycle, 'Expected CYCLE_DETECTED issue');
  assert.match(cycle.message, /T1|T2/);
});

test('DAG validator detects unknown predecessor references', () => {
  const sc = cloneScenario(SCENARIOS[0]);
  sc.tasks[1].predecessors = ['T99'];
  const res = validateLineInput(sc.tasks, sc.stations, sc.shift, 'SALBP_1');
  assert.equal(res.valid, false);
  assert.ok(res.issues.some((i) => i.code === 'UNKNOWN_PREDECESSOR'));
});

test('Validator flags missing critical skill when operator is offline', () => {
  const sc = cloneScenario(SCENARIOS[0]);
  // Only S4 and S5 have HV-Test in EV Charger scenario
  sc.stations = sc.stations.map((s) =>
    s.id === 'S4' || s.id === 'S5' ? { ...s, active: false } : s
  );
  const res = validateLineInput(sc.tasks, sc.stations, sc.shift, 'SALBP_2');
  assert.equal(res.valid, false);
  const skillIssue = res.issues.find((i) => i.code === 'MISSING_SKILL');
  assert.ok(skillIssue, 'Expected MISSING_SKILL issue');
  assert.match(skillIssue.message, /HV-Test/);
});

test('All 3 scenarios solve feasibly under SALBP-1 and SALBP-2 with zero constraint violations', () => {
  for (const raw of SCENARIOS) {
    const sc = cloneScenario(raw);

    const res1 = optimizeLine({
      tasks: sc.tasks,
      stations: sc.stations,
      shift: sc.shift,
      mode: 'SALBP_1',
      baselineAssignments: sc.baselineAssignments,
    });
    assert.equal(res1.feasible, true, `${sc.name} SALBP-1 should be feasible: ${res1.errorSummary}`);
    assert.ok(
      res1.kpis.cycleTimeMaxSec <= res1.taktTimeSec + 0.01,
      `${sc.name} SALBP-1 cycle (${res1.kpis.cycleTimeMaxSec}) must be <= takt (${res1.taktTimeSec})`
    );
    const v1 = validateManualAssignment(sc.tasks, sc.stations, sc.shift, res1.assignments);
    assert.equal(v1.length, 0, `${sc.name} SALBP-1 violations: ${JSON.stringify(v1)}`);

    const res2 = optimizeLine({
      tasks: sc.tasks,
      stations: sc.stations,
      shift: sc.shift,
      mode: 'SALBP_2',
      baselineAssignments: sc.baselineAssignments,
    });
    assert.equal(res2.feasible, true, `${sc.name} SALBP-2 should be feasible: ${res2.errorSummary}`);
    const baseEval = evaluateAssignment(sc.tasks, sc.stations, sc.shift, sc.baselineAssignments);
    assert.ok(
      res2.kpis.cycleTimeMaxSec <= baseEval.kpis.cycleTimeMaxSec + 0.01,
      `${sc.name} SALBP-2 (${res2.kpis.cycleTimeMaxSec}s) should improve or match baseline (${baseEval.kpis.cycleTimeMaxSec}s)`
    );
    const v2 = validateManualAssignment(sc.tasks, sc.stations, sc.shift, res2.assignments).filter(
      (v) => v.type !== 'TAKT'
    );
    assert.equal(v2.length, 0, `${sc.name} SALBP-2 hard violations: ${JSON.stringify(v2)}`);
  }
});

test('Worker efficiency factor adjusts effective task duration correctly', () => {
  const sc = cloneScenario(SCENARIOS[0]);
  sc.stations = sc.stations.map((s) => (s.id === 'S1' ? { ...s, efficiency: 0.5 } : s));
  const evalBase = evaluateAssignment(sc.tasks, sc.stations, sc.shift, { T1: 'S1' });
  const s1 = evalBase.stationResults.find((s) => s.stationId === 'S1')!;
  // T1 is 18s; at 0.5x speed effective duration is 36s
  assert.equal(s1.loadSec, 36);
});

test('Absenteeism simulation rebalances tasks away from offline station', () => {
  const sc = cloneScenario(SCENARIOS[0]);
  const initial = optimizeLine({
    tasks: sc.tasks,
    stations: sc.stations,
    shift: sc.shift,
    mode: 'SALBP_2',
    baselineAssignments: sc.baselineAssignments,
  });
  assert.equal(initial.feasible, true);

  sc.stations = sc.stations.map((s) => (s.id === 'S3' ? { ...s, active: false } : s));
  const sim = simulateDisruption({
    tasks: sc.tasks,
    stations: sc.stations,
    shift: sc.shift,
    mode: 'SALBP_2',
    previousAssignments: initial.assignments,
    previousKpis: initial.kpis,
    disruptionLabel: 'Station 3 offline',
  });
  assert.equal(sim.feasible, true);
  assert.ok(
    Object.values(sim.assignments).every((sid) => sid !== 'S3'),
    'No task should remain assigned to offline S3'
  );
  assert.ok(sim.changeLog.length > 0, 'Expected human-readable task move log');
});

test('Takt time, KPIs, and CSV parse/export round-trip cleanly', () => {
  const sc = cloneScenario(SCENARIOS[0]);
  assert.equal(calcTaktTimeSec(sc.shift), 60);

  const csvInput = [
    'id,name,standardTimeSec,predecessors,requiredSkill',
    'X1,"Inspect, Clean",12,,QA',
    'X2,"=FormulaTest",15,X1,QA',
  ].join('\n');
  const parsed = parseTasksCsv(csvInput);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.tasks.length, 2);
  assert.equal(parsed.tasks[0].name, 'Inspect, Clean');
  assert.deepEqual(parsed.tasks[1].predecessors, ['X1']);

  const res = optimizeLine({
    tasks: sc.tasks,
    stations: sc.stations,
    shift: sc.shift,
    mode: 'SALBP_2',
    baselineAssignments: sc.baselineAssignments,
  });
  const exported = buildAssignmentCsv(sc.name, res);
  assert.ok(exported.includes('Station ID'));
  assert.ok(exported.includes('T1'));
});
