import type {
  LineKPIs,
  ManualOverrideViolation,
  OptimizationMode,
  ShiftConfig,
  SimulateRequest,
  SimulateResponse,
  SolveRequest,
  SolveResponse,
  StationConfig,
  StationResult,
  StationTaskAllocation,
  TaskItem,
  TaskMoveLog,
  ValidationIssue,
  ValidationResult,
} from './types';

/** Integer scaling factor so 14.5s -> 145 tenths (exact integer arithmetic) */
const SCALE = 10;

export function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

export function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

export function calcTaktTimeSec(shift: ShiftConfig): number {
  if (!shift || shift.targetOutputUnits <= 0 || shift.availableShiftSec <= 0) {
    return 0;
  }
  return round1(shift.availableShiftSec / shift.targetOutputUnits);
}

export function effectiveTimeTenths(task: TaskItem, station: StationConfig): number {
  const eff = station.efficiency > 0 ? station.efficiency : 1.0;
  return Math.max(1, Math.round((task.standardTimeSec * SCALE) / eff));
}

export function effectiveTimeSec(task: TaskItem, station: StationConfig): number {
  return effectiveTimeTenths(task, station) / SCALE;
}

/**
 * Validate tasks, stations, precedence DAG (including cycle chain extraction),
 * skill availability, and single-task Takt feasibility.
 */
export function validateLineInput(
  tasks: TaskItem[],
  stations: StationConfig[],
  shift: ShiftConfig,
  mode: OptimizationMode = 'SALBP_1'
): ValidationResult {
  const issues: ValidationIssue[] = [];
  const taktTimeSec = calcTaktTimeSec(shift);

  if (!tasks || tasks.length === 0) {
    issues.push({
      code: 'EMPTY_TASKS',
      message: 'Add at least one task before running optimization.',
    });
  }

  if (!stations || stations.length === 0) {
    issues.push({
      code: 'EMPTY_STATIONS',
      message: 'Configure at least one workstation/operator.',
    });
  }

  const activeStations = (stations || []).filter((s) => s.active);
  if (stations && stations.length > 0 && activeStations.length === 0) {
    issues.push({
      code: 'ALL_STATIONS_OFFLINE',
      message: 'All workstations are currently offline. Bring at least one operator online.',
    });
  }

  const taskMap = new Map<string, TaskItem>();
  const seenIds = new Set<string>();
  const duplicateIds = new Set<string>();

  for (const t of tasks || []) {
    const id = t.id.trim();
    if (seenIds.has(id)) {
      duplicateIds.add(id);
    } else {
      seenIds.add(id);
      taskMap.set(id, t);
    }

    if (!Number.isFinite(t.standardTimeSec) || t.standardTimeSec <= 0) {
      issues.push({
        code: 'INVALID_TIME',
        message: `Task ${id} (${t.name}) must have a standard time greater than 0 seconds.`,
        taskIds: [id],
      });
    } else if (t.standardTimeSec > 36000) {
      issues.push({
        code: 'INVALID_TIME',
        message: `Task ${id} (${t.name}) exceeds the 36,000s single-task limit.`,
        taskIds: [id],
      });
    }
  }

  if (duplicateIds.size > 0) {
    issues.push({
      code: 'DUPLICATE_TASK_ID',
      message: `Duplicate task IDs detected: ${Array.from(duplicateIds).join(', ')}. Each task ID must be unique.`,
      taskIds: Array.from(duplicateIds),
    });
  }

  // Check unknown predecessors & build adjacency
  const adj = new Map<string, string[]>();
  const indeg = new Map<string, number>();
  for (const t of taskMap.values()) {
    adj.set(t.id, []);
    indeg.set(t.id, 0);
  }

  for (const t of taskMap.values()) {
    const uniquePreds = new Set(t.predecessors.map((p) => p.trim()).filter(Boolean));
    for (const p of uniquePreds) {
      if (p === t.id) {
        issues.push({
          code: 'CYCLE_DETECTED',
          message: `Circular dependency detected: ${t.id} depends on itself (${t.id} → ${t.id}).`,
          taskIds: [t.id],
        });
        continue;
      }
      if (!taskMap.has(p)) {
        issues.push({
          code: 'UNKNOWN_PREDECESSOR',
          message: `Task ${t.id} (${t.name}) references unknown predecessor '${p}'.`,
          taskIds: [t.id],
        });
      } else {
        adj.get(p)!.push(t.id);
        indeg.set(t.id, (indeg.get(t.id) || 0) + 1);
      }
    }
  }

  // DFS 3-color cycle detection for human-readable cycle chain
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];
  let cycleChain: string[] | null = null;

  const dfs = (u: string): void => {
    if (cycleChain) return;
    color.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) || []) {
      if (cycleChain) return;
      const c = color.get(v) || 0;
      if (c === 1) {
        const idx = stack.indexOf(v);
        cycleChain = [...stack.slice(idx), v];
        return;
      }
      if (c === 0) {
        dfs(v);
      }
    }
    stack.pop();
    color.set(u, 2);
  };

  for (const id of taskMap.keys()) {
    if ((color.get(id) || 0) === 0) {
      dfs(id);
    }
  }

  if (cycleChain) {
    const chain = cycleChain as string[];
    const alreadySelf = issues.some(
      (i) => i.code === 'CYCLE_DETECTED' && chain.length === 2 && chain[0] === chain[1]
    );
    if (!alreadySelf) {
      issues.push({
        code: 'CYCLE_DETECTED',
        message: `Circular dependency detected: ${chain.join(' → ')}. Break one predecessor edge before optimizing.`,
        taskIds: Array.from(new Set(chain)),
      });
    }
  }

  // Kahn topological sort (deterministic order)
  const topologicalOrder: string[] = [];
  const tempIndeg = new Map(indeg);
  const queue = Array.from(tempIndeg.entries())
    .filter(([, d]) => d === 0)
    .map(([id]) => id)
    .sort();

  while (queue.length > 0) {
    const u = queue.shift()!;
    topologicalOrder.push(u);
    const neighbors = (adj.get(u) || []).slice().sort();
    for (const v of neighbors) {
      const next = (tempIndeg.get(v) || 0) - 1;
      tempIndeg.set(v, next);
      if (next === 0) {
        queue.push(v);
        queue.sort();
      }
    }
  }

  // Skill eligibility checks (only if we have active stations)
  if (activeStations.length > 0) {
    const allSkillsOnOffline = new Map<string, string[]>();
    for (const s of stations) {
      if (!s.active) {
        for (const sk of s.skills) {
          const list = allSkillsOnOffline.get(sk) || [];
          list.push(s.name);
          allSkillsOnOffline.set(sk, list);
        }
      }
    }

    for (const t of taskMap.values()) {
      const skill = t.requiredSkill.trim();
      if (!skill) continue;
      const eligible = activeStations.filter((s) => s.skills.includes(skill));
      if (eligible.length === 0) {
        const offlineWithSkill = allSkillsOnOffline.get(skill);
        const hint =
          offlineWithSkill && offlineWithSkill.length > 0
            ? ` (currently offline: ${offlineWithSkill.join(', ')})`
            : ' (no operator holds this certification)';
        issues.push({
          code: 'MISSING_SKILL',
          message: `Skill '${skill}' required by ${t.id} (${t.name}) has 0 active qualified operators${hint}.`,
          taskIds: [t.id],
          skill,
        });
      } else if (mode === 'SALBP_1' && taktTimeSec > 0 && t.standardTimeSec > 0) {
        const minEffSec = Math.min(...eligible.map((s) => effectiveTimeSec(t, s)));
        if (minEffSec > taktTimeSec + 1e-6) {
          issues.push({
            code: 'TASK_EXCEEDS_TAKT',
            message: `Task ${t.id} (${t.name}) requires at least ${round1(minEffSec)}s on qualified active stations, exceeding Takt Time of ${taktTimeSec}s. Reduce task time, increase operator efficiency, or lower target output.`,
            taskIds: [t.id],
          });
        }
      }
    }
  }

  const valid = issues.length === 0;
  return {
    valid,
    issues,
    topologicalOrder,
    taktTimeSec,
  };
}

/**
 * Compute topological depths & Ranked Positional Weight (RPW) for each task.
 */
export function computeTaskMetrics(tasks: TaskItem[]): {
  topoOrder: string[];
  rpw: Map<string, number>;
  depth: Map<string, number>;
  preds: Map<string, string[]>;
  succs: Map<string, string[]>;
} {
  const map = new Map(tasks.map((t) => [t.id, t]));
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  const indeg = new Map<string, number>();

  for (const t of tasks) {
    const cleanPreds = Array.from(new Set(t.predecessors)).filter((p) => map.has(p) && p !== t.id);
    preds.set(t.id, cleanPreds);
    succs.set(t.id, []);
    indeg.set(t.id, cleanPreds.length);
  }
  for (const t of tasks) {
    for (const p of preds.get(t.id)!) {
      succs.get(p)!.push(t.id);
    }
  }

  const queue = tasks
    .filter((t) => (indeg.get(t.id) || 0) === 0)
    .map((t) => t.id)
    .sort();
  const topoOrder: string[] = [];
  const depth = new Map<string, number>();

  while (queue.length > 0) {
    const u = queue.shift()!;
    topoOrder.push(u);
    const uDepth = Math.max(
      0,
      ...(preds.get(u) || []).map((p) => (depth.get(p) ?? 0) + 1)
    );
    depth.set(u, uDepth);
    for (const v of succs.get(u) || []) {
      const next = (indeg.get(v) || 0) - 1;
      indeg.set(v, next);
      if (next === 0) {
        queue.push(v);
        queue.sort();
      }
    }
  }

  // Transitive successors for RPW
  const transSuccs = new Map<string, Set<string>>();
  for (let i = topoOrder.length - 1; i >= 0; i--) {
    const u = topoOrder[i];
    const set = new Set<string>();
    for (const v of succs.get(u) || []) {
      set.add(v);
      for (const w of transSuccs.get(v) || []) {
        set.add(w);
      }
    }
    transSuccs.set(u, set);
  }

  const rpw = new Map<string, number>();
  for (const t of tasks) {
    let total = t.standardTimeSec;
    for (const v of transSuccs.get(t.id) || []) {
      total += map.get(v)!.standardTimeSec;
    }
    rpw.set(t.id, round1(total));
  }

  return { topoOrder, rpw, depth, preds, succs };
}

/**
 * Evaluate station results & KPIs for any given assignment map.
 */
export function evaluateAssignment(
  tasks: TaskItem[],
  stations: StationConfig[],
  shift: ShiftConfig,
  assignments: Record<string, string>
): { stationResults: StationResult[]; kpis: LineKPIs } {
  const taktTimeSec = calcTaktTimeSec(shift);
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const tasksByStation = new Map<string, StationTaskAllocation[]>();

  for (const s of stations) {
    tasksByStation.set(s.id, []);
  }

  for (const t of tasks) {
    const sId = assignments[t.id];
    const station = stations.find((s) => s.id === sId);
    if (!station) continue;
    const effSec = effectiveTimeSec(t, station);
    tasksByStation.get(sId)!.push({
      taskId: t.id,
      taskName: t.name,
      standardTimeSec: t.standardTimeSec,
      effectiveTimeSec: effSec,
      requiredSkill: t.requiredSkill,
      predecessors: t.predecessors,
    });
  }

  // Keep tasks within each station in topological order for clear floor instructions
  const { topoOrder } = computeTaskMetrics(tasks);
  const topoRank = new Map(topoOrder.map((id, i) => [id, i]));

  const stationResults: StationResult[] = stations.map((s) => {
    const list = (tasksByStation.get(s.id) || []).sort(
      (a, b) => (topoRank.get(a.taskId) ?? 0) - (topoRank.get(b.taskId) ?? 0)
    );
    const loadTenths = list.reduce((sum, item) => sum + Math.round(item.effectiveTimeSec * SCALE), 0);
    const loadSec = loadTenths / SCALE;
    const used = list.length > 0;
    const utilPct = taktTimeSec > 0 ? round1((loadSec / taktTimeSec) * 100) : 0;

    let status: StationResult['status'] = 'idle';
    if (!s.active) {
      status = 'offline';
    } else if (!used) {
      status = 'idle';
    } else if (taktTimeSec > 0 && loadSec > taktTimeSec + 1e-6) {
      status = 'bottleneck';
    } else if (taktTimeSec > 0 && loadSec >= taktTimeSec * 0.9 - 1e-6) {
      status = 'near_limit';
    } else {
      status = 'balanced';
    }

    return {
      stationId: s.id,
      stationName: s.name,
      operatorName: s.operatorName,
      active: s.active,
      efficiency: s.efficiency,
      skills: s.skills,
      used,
      tasks: list,
      loadSec,
      utilizationPct: utilPct,
      status,
    };
  });

  const usedStations = stationResults.filter((s) => s.used);
  const K = usedStations.length;
  const totalActiveStations = stationResults.filter((s) => s.active).length;

  let cycleTimeMaxTenths = 0;
  let totalWorkTenths = 0;
  let bottleneckStationId: string | null = null;
  let bottleneckStationName: string | null = null;

  for (const sr of usedStations) {
    const lt = Math.round(sr.loadSec * SCALE);
    totalWorkTenths += lt;
    if (lt > cycleTimeMaxTenths) {
      cycleTimeMaxTenths = lt;
      bottleneckStationId = sr.stationId;
      bottleneckStationName = sr.stationName;
    }
  }

  const cycleTimeMaxSec = cycleTimeMaxTenths / SCALE;
  const totalWorkContentSec = totalWorkTenths / SCALE;

  // Guard against unassigned tasks skewing efficiency
  const allAssigned = tasks.every((t) => Boolean(assignments[t.id] && taskMap.has(t.id)));
  const lineEfficiencyPct =
    K > 0 && cycleTimeMaxTenths > 0 && allAssigned
      ? round1((totalWorkTenths / (K * cycleTimeMaxTenths)) * 100)
      : K > 0 && cycleTimeMaxTenths > 0
      ? round1((totalWorkTenths / (K * cycleTimeMaxTenths)) * 100)
      : 0;

  const balanceDelayPct = round1(Math.max(0, 100 - lineEfficiencyPct));

  const sumSqDiff = usedStations.reduce((acc, sr) => {
    const diff = cycleTimeMaxSec - sr.loadSec;
    return acc + diff * diff;
  }, 0);
  const smoothnessIndexSec = round1(Math.sqrt(sumSqDiff));

  const outputPerShift =
    cycleTimeMaxSec > 0 && shift.availableShiftSec > 0
      ? Math.floor(shift.availableShiftSec / cycleTimeMaxSec)
      : 0;

  return {
    stationResults,
    kpis: {
      activeStationsUsed: K,
      totalActiveStations,
      taktTimeSec,
      cycleTimeMaxSec,
      totalWorkContentSec,
      lineEfficiencyPct,
      balanceDelayPct,
      smoothnessIndexSec,
      outputPerShift,
      bottleneckStationId,
      bottleneckStationName,
    },
  };
}

/**
 * Check a manual drag/override assignment against all hard & soft constraints.
 */
export function validateManualAssignment(
  tasks: TaskItem[],
  stations: StationConfig[],
  shift: ShiftConfig,
  assignments: Record<string, string>
): ManualOverrideViolation[] {
  const violations: ManualOverrideViolation[] = [];
  const stationIdx = new Map(stations.map((s, i) => [s.id, i]));
  const stationMap = new Map(stations.map((s) => [s.id, s]));
  const taktTimeSec = calcTaktTimeSec(shift);

  const loads = new Map<string, number>();

  for (const t of tasks) {
    const sId = assignments[t.id];
    const st = stationMap.get(sId);
    if (!st) continue;

    if (!st.active) {
      violations.push({
        type: 'OFFLINE',
        message: `${t.id} (${t.name}) is assigned to offline ${st.name}.`,
        taskId: t.id,
        stationId: sId,
      });
    }

    if (t.requiredSkill && !st.skills.includes(t.requiredSkill)) {
      violations.push({
        type: 'SKILL',
        message: `${st.name} (${st.operatorName}) lacks required '${t.requiredSkill}' skill for ${t.id}.`,
        taskId: t.id,
        stationId: sId,
      });
    }

    const effTenths = effectiveTimeTenths(t, st);
    loads.set(sId, (loads.get(sId) || 0) + effTenths);

    const curIdx = stationIdx.get(sId) ?? -1;
    for (const p of t.predecessors) {
      const pSid = assignments[p];
      if (!pSid) continue;
      const pIdx = stationIdx.get(pSid) ?? -1;
      if (pIdx > curIdx) {
        violations.push({
          type: 'PRECEDENCE',
          message: `Precedence violation: ${t.id} on ${st.name} must come at or after predecessor ${p} on ${stationMap.get(pSid)?.name || pSid}.`,
          taskId: t.id,
          stationId: sId,
        });
      }
    }
  }

  if (taktTimeSec > 0) {
    for (const [sId, loadTenths] of loads.entries()) {
      const loadSec = loadTenths / SCALE;
      if (loadSec > taktTimeSec + 1e-6) {
        const st = stationMap.get(sId);
        const offendingTask = tasks.find((t) => assignments[t.id] === sId);
        if (st && offendingTask) {
          violations.push({
            type: 'TAKT',
            message: `${st.name} load (${round1(loadSec)}s) exceeds Takt Time (${taktTimeSec}s).`,
            taskId: offendingTask.id,
            stationId: sId,
          });
        }
      }
    }
  }

  return violations;
}

/**
 * Generate human-readable changelog comparing previous/baseline vs new assignments.
 */
export function generateChangeLog(
  tasks: TaskItem[],
  stations: StationConfig[],
  beforeAssignments: Record<string, string> | undefined,
  afterAssignments: Record<string, string>,
  beforeKpis: LineKPIs | undefined,
  afterKpis: LineKPIs
): TaskMoveLog[] {
  if (!beforeAssignments) return [];
  const stationMap = new Map(stations.map((s) => [s.id, s]));
  const logs: TaskMoveLog[] = [];

  for (const t of tasks) {
    const fromId = beforeAssignments[t.id];
    const toId = afterAssignments[t.id];
    if (!fromId || !toId || fromId === toId) continue;

    const fromSt = stationMap.get(fromId);
    const toSt = stationMap.get(toId);
    let reason = 'Rebalanced load for smoother station utilization.';

    const anyOffline = stations.some((s) => !s.active);

    if (fromSt && !fromSt.active) {
      reason = `Reassigned because ${fromSt.name} (${fromSt.operatorName}) is offline.`;
    } else if (anyOffline) {
      reason = `Shifted to rebalance load across remaining active stations.`;
    } else if (beforeKpis && beforeKpis.bottleneckStationId === fromId && afterKpis.cycleTimeMaxSec < beforeKpis.cycleTimeMaxSec) {
      reason = `Relieved bottleneck ${fromSt?.name || fromId} (cut peak cycle from ${beforeKpis.cycleTimeMaxSec}s to ${afterKpis.cycleTimeMaxSec}s).`;
    } else if (beforeKpis && afterKpis.activeStationsUsed < beforeKpis.activeStationsUsed) {
      reason = `Consolidated work to free up ${beforeKpis.activeStationsUsed - afterKpis.activeStationsUsed} station(s).`;
    } else if (beforeKpis && afterKpis.smoothnessIndexSec < beforeKpis.smoothnessIndexSec) {
      reason = `Improved smoothness index from ${beforeKpis.smoothnessIndexSec}s to ${afterKpis.smoothnessIndexSec}s.`;
    }

    logs.push({
      taskId: t.id,
      taskName: t.name,
      timeSec: t.standardTimeSec,
      fromStationId: fromId,
      fromStationName: fromSt?.name || fromId,
      toStationId: toId,
      toStationName: toSt?.name || toId,
      reason,
    });
  }

  return logs;
}

/**
 * Internal helper structures for fast integer constraint solving.
 */
interface PreparedProblem {
  N: number;
  M: number; // active stations count
  tasks: TaskItem[];
  activeStations: StationConfig[];
  eff: Int32Array; // [i * M + s] integer tenths
  eligible: Uint8Array; // [i * M + s] 1 if skill ok
  eligibleCount: Int32Array; // [i]
  predsIdx: number[][];
  succsIdx: number[][];
  rpw: number[];
  topoOrderIdx: number[];
  depth: number[];
}

function prepareProblem(tasks: TaskItem[], stations: StationConfig[]): PreparedProblem {
  const activeStations = stations.filter((s) => s.active);
  const N = tasks.length;
  const M = activeStations.length;
  const idToIdx = new Map(tasks.map((t, i) => [t.id, i]));
  const { topoOrder, rpw, depth, preds, succs } = computeTaskMetrics(tasks);

  const eff = new Int32Array(N * M);
  const eligible = new Uint8Array(N * M);
  const eligibleCount = new Int32Array(N);

  for (let i = 0; i < N; i++) {
    const t = tasks[i];
    let count = 0;
    for (let s = 0; s < M; s++) {
      const st = activeStations[s];
      eff[i * M + s] = effectiveTimeTenths(t, st);
      const ok = !t.requiredSkill || st.skills.includes(t.requiredSkill);
      eligible[i * M + s] = ok ? 1 : 0;
      if (ok) count++;
    }
    eligibleCount[i] = count;
  }

  const predsIdx = tasks.map((t) => (preds.get(t.id) || []).map((p) => idToIdx.get(p)!).filter((x) => x !== undefined));
  const succsIdx = tasks.map((t) => (succs.get(t.id) || []).map((s) => idToIdx.get(s)!).filter((x) => x !== undefined));

  return {
    N,
    M,
    tasks,
    activeStations,
    eff,
    eligible,
    eligibleCount,
    predsIdx,
    succsIdx,
    rpw: tasks.map((t) => rpw.get(t.id) ?? t.standardTimeSec),
    topoOrderIdx: topoOrder.map((id) => idToIdx.get(id)!),
    depth: tasks.map((t) => depth.get(t.id) ?? 0),
  };
}

interface SolutionMetrics {
  assign: Int32Array;
  usedStations: number;
  cMax: number;
  sumSqDiff: number;
  totalLoad: number;
}

function scoreSolution(prob: PreparedProblem, assign: Int32Array): SolutionMetrics {
  const loads = new Int32Array(prob.M);
  const counts = new Int32Array(prob.M);
  let totalLoad = 0;

  for (let i = 0; i < prob.N; i++) {
    const s = assign[i];
    const d = prob.eff[i * prob.M + s];
    loads[s] += d;
    counts[s]++;
    totalLoad += d;
  }

  let usedStations = 0;
  let cMax = 0;
  for (let s = 0; s < prob.M; s++) {
    if (counts[s] > 0) {
      usedStations++;
      if (loads[s] > cMax) cMax = loads[s];
    }
  }

  let sumSqDiff = 0;
  for (let s = 0; s < prob.M; s++) {
    if (counts[s] > 0) {
      const diff = cMax - loads[s];
      sumSqDiff += diff * diff;
    }
  }

  return {
    assign: Int32Array.from(assign),
    usedStations,
    cMax,
    sumSqDiff,
    totalLoad,
  };
}

function isBetterSolution(
  mode: OptimizationMode,
  taktTenths: number,
  cand: SolutionMetrics,
  best: SolutionMetrics | null
): boolean {
  if (!best) return true;
  if (mode === 'SALBP_1') {
    const candFeas = cand.cMax <= taktTenths;
    const bestFeas = best.cMax <= taktTenths;
    if (candFeas !== bestFeas) return candFeas;
    if (candFeas) {
      if (cand.usedStations !== best.usedStations) return cand.usedStations < best.usedStations;
      if (cand.cMax !== best.cMax) return cand.cMax < best.cMax;
      if (cand.sumSqDiff !== best.sumSqDiff) return cand.sumSqDiff < best.sumSqDiff;
      return cand.totalLoad < best.totalLoad;
    }
  }
  // SALBP_2 (or infeasible fallback comparison)
  if (cand.cMax !== best.cMax) return cand.cMax < best.cMax;
  if (cand.sumSqDiff !== best.sumSqDiff) return cand.sumSqDiff < best.sumSqDiff;
  if (cand.usedStations !== best.usedStations) return cand.usedStations < best.usedStations;
  return cand.totalLoad < best.totalLoad;
}

/**
 * Deterministic priority constructive solver with configurable task priority & station selection.
 */
function runConstructive(
  prob: PreparedProblem,
  capTenths: number,
  priority: 'RPW' | 'LPT' | 'CONSTRAINED' | 'DEPTH',
  strategy: 'FIRST_FIT' | 'BEST_LOAD'
): Int32Array | null {
  const { N, M, eff, eligible, predsIdx, succsIdx, rpw, eligibleCount, depth } = prob;
  const assign = new Int32Array(N).fill(-1);
  const loads = new Int32Array(M);
  const remainingPreds = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    remainingPreds[i] = predsIdx[i].length;
  }

  const ready: number[] = [];
  for (let i = 0; i < N; i++) {
    if (remainingPreds[i] === 0) ready.push(i);
  }

  const sortReady = () => {
    ready.sort((a, b) => {
      if (priority === 'CONSTRAINED') {
        if (eligibleCount[a] !== eligibleCount[b]) return eligibleCount[a] - eligibleCount[b];
        if (rpw[a] !== rpw[b]) return rpw[b] - rpw[a];
      } else if (priority === 'LPT') {
        if (prob.tasks[a].standardTimeSec !== prob.tasks[b].standardTimeSec) {
          return prob.tasks[b].standardTimeSec - prob.tasks[a].standardTimeSec;
        }
        if (rpw[a] !== rpw[b]) return rpw[b] - rpw[a];
      } else if (priority === 'DEPTH') {
        if (depth[a] !== depth[b]) return depth[a] - depth[b];
        if (rpw[a] !== rpw[b]) return rpw[b] - rpw[a];
      } else {
        // RPW
        if (rpw[a] !== rpw[b]) return rpw[b] - rpw[a];
        if (prob.tasks[a].standardTimeSec !== prob.tasks[b].standardTimeSec) {
          return prob.tasks[b].standardTimeSec - prob.tasks[a].standardTimeSec;
        }
      }
      return prob.tasks[a].id.localeCompare(prob.tasks[b].id);
    });
  };

  let assignedCount = 0;
  while (ready.length > 0) {
    sortReady();
    const u = ready.shift()!;

    // Compute earliest allowed station index due to predecessors
    let minS = 0;
    for (const p of predsIdx[u]) {
      if (assign[p] > minS) minS = assign[p];
    }

    // Choose best eligible station >= minS
    let chosen = -1;
    let bestMetric = Infinity;

    for (let s = minS; s < M; s++) {
      if (!eligible[u * M + s]) continue;
      const d = eff[u * M + s];
      const nextLoad = loads[s] + d;
      if (nextLoad <= capTenths) {
        if (strategy === 'FIRST_FIT') {
          chosen = s;
          break;
        }
        if (nextLoad < bestMetric) {
          bestMetric = nextLoad;
          chosen = s;
        }
      }
    }

    if (chosen === -1) {
      return null;
    }

    assign[u] = chosen;
    loads[chosen] += eff[u * M + chosen];
    assignedCount++;

    for (const v of succsIdx[u]) {
      remainingPreds[v]--;
      if (remainingPreds[v] === 0) ready.push(v);
    }
  }

  return assignedCount === N ? assign : null;
}

/**
 * Exact time-bounded backtracking feasibility check for a given cycle time cap and max opened stations.
 */
function findFeasibleExact(
  prob: PreparedProblem,
  capTenths: number,
  deadlineMs: number,
  maxStationsAllowed: number
): Int32Array | null {
  const { N, M, eff, eligible, predsIdx, succsIdx, rpw, eligibleCount } = prob;
  const assign = new Int32Array(N).fill(-1);
  const loads = new Int32Array(M);
  const counts = new Int32Array(M);
  const remainingPreds = new Int32Array(N);
  for (let i = 0; i < N; i++) remainingPreds[i] = predsIdx[i].length;

  // Precompute static task ordering heuristic: most constrained skills + highest RPW
  const minTaskEff = new Int32Array(N);
  let remainingTotalMin = 0;
  for (let i = 0; i < N; i++) {
    let mn = Infinity;
    for (let s = 0; s < M; s++) {
      if (eligible[i * M + s] && eff[i * M + s] < mn) mn = eff[i * M + s];
    }
    minTaskEff[i] = mn === Infinity ? 0 : mn;
    remainingTotalMin += minTaskEff[i];
  }

  let nodes = 0;
  const MAX_NODES = 120000;

  const backtrack = (doneCount: number, remWorkMin: number, openStations: number): boolean => {
    if (doneCount === N) return true;
    nodes++;
    if (nodes > MAX_NODES || (nodes & 255) === 0 && Date.now() > deadlineMs) {
      return false;
    }

    // Remaining capacity prune across active stations
    let availCap = 0;
    let extraStationsLeft = maxStationsAllowed - openStations;
    for (let s = 0; s < M; s++) {
      if (counts[s] > 0) {
        availCap += capTenths - loads[s];
      } else if (extraStationsLeft > 0) {
        availCap += capTenths;
        extraStationsLeft--;
      }
    }
    if (remWorkMin > availCap) return false;

    // Collect ready tasks and compute minimum feasible station for each (MRV / fail-first)
    let bestTask = -1;
    let bestChoices: number[] = [];
    let bestScore = -Infinity;

    for (let i = 0; i < N; i++) {
      if (assign[i] !== -1 || remainingPreds[i] !== 0) continue;

      let minS = 0;
      for (const p of predsIdx[i]) {
        if (assign[p] > minS) minS = assign[p];
      }

      const choices: number[] = [];
      for (let s = minS; s < M; s++) {
        if (!eligible[i * M + s]) continue;
        if (counts[s] === 0 && openStations >= maxStationsAllowed) continue;
        if (loads[s] + eff[i * M + s] <= capTenths) {
          choices.push(s);
        }
      }

      if (choices.length === 0) return false; // Immediate dead end!

      // Prefer forced moves (choices.length === 1), then fewer eligible skills, then higher RPW
      const urgency =
        (choices.length === 1 ? 1_000_000 : 0) -
        choices.length * 5000 -
        eligibleCount[i] * 500 +
        rpw[i] * 10;

      if (urgency > bestScore) {
        bestScore = urgency;
        bestTask = i;
        bestChoices = choices;
      }
    }

    if (bestTask === -1) return false;

    // Order stations: prefer already-opened stations with tighter fit (or balanced)
    bestChoices.sort((a, b) => {
      const aOpen = counts[a] > 0 ? 0 : 1;
      const bOpen = counts[b] > 0 ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      return loads[a] - loads[b];
    });

    for (const s of bestChoices) {
      const d = eff[bestTask * M + s];
      const wasClosed = counts[s] === 0;
      assign[bestTask] = s;
      loads[s] += d;
      counts[s]++;
      for (const v of succsIdx[bestTask]) remainingPreds[v]--;

      if (backtrack(doneCount + 1, remWorkMin - minTaskEff[bestTask], openStations + (wasClosed ? 1 : 0))) {
        return true;
      }

      for (const v of succsIdx[bestTask]) remainingPreds[v]++;
      counts[s]--;
      loads[s] -= d;
      assign[bestTask] = -1;
    }

    return false;
  };

  const ok = backtrack(0, remainingTotalMin, 0);
  return ok ? Int32Array.from(assign) : null;
}

/**
 * Deterministic local search improving C_max, station count, and Smoothness Index
 * using single-task moves and pairwise swaps while strictly preserving all constraints.
 */
function refineLocalSearch(
  prob: PreparedProblem,
  initial: Int32Array,
  mode: OptimizationMode,
  taktTenths: number,
  deadlineMs: number
): SolutionMetrics {
  const { N, M, eligible, predsIdx, succsIdx } = prob;
  const assign = Int32Array.from(initial);
  let best = scoreSolution(prob, assign);

  const canMove = (taskIdx: number, targetS: number): boolean => {
    if (!eligible[taskIdx * M + targetS]) return false;
    for (const p of predsIdx[taskIdx]) {
      if (assign[p] > targetS) return false;
    }
    for (const v of succsIdx[taskIdx]) {
      if (assign[v] < targetS) return false;
    }
    return true;
  };

  let improved = true;
  let iterations = 0;

  while (improved && iterations < 80 && Date.now() < deadlineMs) {
    improved = false;
    iterations++;

    // 1. Single-task shifts
    for (let i = 0; i < N; i++) {
      const oldS = assign[i];
      for (let s = 0; s < M; s++) {
        if (s === oldS) continue;
        if (!canMove(i, s)) continue;
        assign[i] = s;
        const cand = scoreSolution(prob, assign);
        if (isBetterSolution(mode, taktTenths, cand, best)) {
          best = cand;
          improved = true;
          break;
        } else {
          assign[i] = oldS;
        }
      }
    }

    if (improved) continue;

    // 2. Pairwise task swaps
    for (let i = 0; i < N && Date.now() < deadlineMs; i++) {
      for (let j = i + 1; j < N; j++) {
        const si = assign[i];
        const sj = assign[j];
        if (si === sj) continue;
        if (!eligible[i * M + sj] || !eligible[j * M + si]) continue;

        assign[i] = sj;
        assign[j] = si;

        let valid = true;
        for (const p of predsIdx[i]) if (assign[p] > assign[i]) { valid = false; break; }
        if (valid) for (const v of succsIdx[i]) if (assign[v] < assign[i]) { valid = false; break; }
        if (valid) for (const p of predsIdx[j]) if (assign[p] > assign[j]) { valid = false; break; }
        if (valid) for (const v of succsIdx[j]) if (assign[v] < assign[j]) { valid = false; break; }

        if (valid) {
          const cand = scoreSolution(prob, assign);
          if (isBetterSolution(mode, taktTenths, cand, best)) {
            best = cand;
            improved = true;
            break;
          }
        }
        assign[i] = si;
        assign[j] = sj;
      }
      if (improved) break;
    }
  }

  return best;
}

/**
 * Main SALBP-1 & SALBP-2 optimization entry point.
 */
export function optimizeLine(req: SolveRequest): SolveResponse {
  const startMs = Date.now();
  const timeoutMs = Math.min(Math.max(req.timeoutMs ?? 2000, 200), 5000);
  const deadlineMs = startMs + timeoutMs;

  const { tasks, stations, shift, mode } = req;
  const validation = validateLineInput(tasks, stations, shift, mode);
  const taktTimeSec = validation.taktTimeSec;
  const taktTenths = Math.round(taktTimeSec * SCALE);

  const baselineEval =
    req.baselineAssignments && Object.keys(req.baselineAssignments).length > 0
      ? evaluateAssignment(tasks, stations, shift, req.baselineAssignments)
      : undefined;

  if (!validation.valid) {
    return {
      feasible: false,
      mode,
      method: 'RPW_HEURISTIC',
      solveTimeMs: Date.now() - startMs,
      errorSummary: validation.issues[0]?.message || 'Configuration is infeasible.',
      issues: validation.issues,
      taktTimeSec,
      assignments: req.baselineAssignments || {},
      stationResults: baselineEval?.stationResults || stations.map((s) => ({
        stationId: s.id,
        stationName: s.name,
        operatorName: s.operatorName,
        active: s.active,
        efficiency: s.efficiency,
        skills: s.skills,
        used: false,
        tasks: [],
        loadSec: 0,
        utilizationPct: 0,
        status: s.active ? 'idle' : 'offline',
      })),
      kpis: baselineEval?.kpis || {
        activeStationsUsed: 0,
        totalActiveStations: stations.filter((s) => s.active).length,
        taktTimeSec,
        cycleTimeMaxSec: 0,
        totalWorkContentSec: 0,
        lineEfficiencyPct: 0,
        balanceDelayPct: 100,
        smoothnessIndexSec: 0,
        outputPerShift: 0,
        bottleneckStationId: null,
        bottleneckStationName: null,
      },
      baselineStationResults: baselineEval?.stationResults,
      baselineKpis: baselineEval?.kpis,
      savingsMonthlyInr: 0,
      stationDelta: 0,
      extraUnitsPerShift: 0,
      changeLog: [],
      warnings: validation.issues.map((i) => i.message),
    };
  }

  const prob = prepareProblem(tasks, stations);
  const priorities: Array<'RPW' | 'LPT' | 'CONSTRAINED' | 'DEPTH'> = [
    'RPW',
    'CONSTRAINED',
    'LPT',
    'DEPTH',
  ];
  const strategies: Array<'FIRST_FIT' | 'BEST_LOAD'> = ['FIRST_FIT', 'BEST_LOAD'];

  let bestMetric: SolutionMetrics | null = null;
  let method: SolveResponse['method'] = 'HYBRID_LOCAL_SEARCH';

  if (mode === 'SALBP_1') {
    // 1. Try fast multi-heuristic constructions within Takt Time
    for (const p of priorities) {
      for (const st of strategies) {
        const res = runConstructive(prob, taktTenths, p, st);
        if (res) {
          const m = scoreSolution(prob, res);
          if (isBetterSolution('SALBP_1', taktTenths, m, bestMetric)) {
            bestMetric = m;
          }
        }
      }
    }

    // 2. Compute theoretical minimum stations bound
    let sumMinTenths = 0;
    for (let i = 0; i < prob.N; i++) {
      let mn = Infinity;
      for (let s = 0; s < prob.M; s++) {
        if (prob.eligible[i * prob.M + s] && prob.eff[i * prob.M + s] < mn) {
          mn = prob.eff[i * prob.M + s];
        }
      }
      sumMinTenths += mn === Infinity ? 0 : mn;
    }
    const lbStations = Math.max(1, Math.ceil(sumMinTenths / Math.max(1, taktTenths)));

    // 3. Exact backtracking to prove minimum feasible station count (or find feasible if heuristics missed)
    const upperK = bestMetric ? bestMetric.usedStations - 1 : prob.M;
    let exactProven = false;

    for (let k = lbStations; k <= upperK; k++) {
      if (Date.now() > deadlineMs) break;
      const found = findFeasibleExact(prob, taktTenths, deadlineMs, k);
      if (found) {
        const m = scoreSolution(prob, found);
        if (isBetterSolution('SALBP_1', taktTenths, m, bestMetric)) {
          bestMetric = m;
          exactProven = true;
        }
        break;
      }
    }

    if (exactProven) {
      method = 'EXACT_BNB';
    } else if (bestMetric) {
      method = 'HYBRID_LOCAL_SEARCH';
    }

    // 4. Refine best solution for Smoothness Index & possibly drop another station
    if (bestMetric) {
      bestMetric = refineLocalSearch(prob, bestMetric.assign, 'SALBP_1', taktTenths, deadlineMs);
    }

    if (!bestMetric) {
      // Truly infeasible under Takt Time given precedence & skills!
      const fallbackAssign = runConstructive(prob, 10_000_000, 'CONSTRAINED', 'BEST_LOAD');
      const fallbackEval = fallbackAssign
        ? evaluateAssignment(tasks, stations, shift, indexToIdMap(prob, fallbackAssign))
        : baselineEval;
      const msg = `Cannot balance all ${tasks.length} tasks within Takt Time (${taktTimeSec}s) using ${prob.M} active qualified station(s) due to precedence and skill constraints. Try switching to SALBP-2 (Maximize Throughput), lowering target output, or bringing additional operators online.`;
      return {
        feasible: false,
        mode,
        method: 'RPW_HEURISTIC',
        solveTimeMs: Date.now() - startMs,
        errorSummary: msg,
        issues: [{ code: 'TASK_EXCEEDS_TAKT', message: msg }],
        taktTimeSec,
        assignments: fallbackAssign ? indexToIdMap(prob, fallbackAssign) : req.baselineAssignments || {},
        stationResults: fallbackEval?.stationResults || [],
        kpis: fallbackEval?.kpis || {
          activeStationsUsed: 0,
          totalActiveStations: prob.M,
          taktTimeSec,
          cycleTimeMaxSec: 0,
          totalWorkContentSec: 0,
          lineEfficiencyPct: 0,
          balanceDelayPct: 100,
          smoothnessIndexSec: 0,
          outputPerShift: 0,
          bottleneckStationId: null,
          bottleneckStationName: null,
        },
        baselineStationResults: baselineEval?.stationResults,
        baselineKpis: baselineEval?.kpis,
        savingsMonthlyInr: 0,
        stationDelta: 0,
        extraUnitsPerShift: 0,
        changeLog: [],
        warnings: [msg],
      };
    }
  } else {
    // SALBP_2: Minimize C_max over all active stations M
    let sumMinTenths = 0;
    let maxMinTaskTenths = 0;
    let sumMaxTenths = 0;

    for (let i = 0; i < prob.N; i++) {
      let mn = Infinity;
      let mx = 0;
      for (let s = 0; s < prob.M; s++) {
        if (prob.eligible[i * prob.M + s]) {
          const d = prob.eff[i * prob.M + s];
          if (d < mn) mn = d;
          if (d > mx) mx = d;
        }
      }
      sumMinTenths += mn;
      sumMaxTenths += mx;
      if (mn > maxMinTaskTenths) maxMinTaskTenths = mn;
    }

    const lb = Math.max(maxMinTaskTenths, Math.ceil(sumMinTenths / Math.max(1, prob.M)));
    let ub = sumMaxTenths;

    // Warm start via multi-heuristic binary search
    const checkHeuristicCap = (cap: number): Int32Array | null => {
      for (const p of priorities) {
        for (const st of strategies) {
          const res = runConstructive(prob, cap, p, st);
          if (res) return res;
        }
      }
      return null;
    };

    // Initial feasible upper bound
    const seed = checkHeuristicCap(ub);
    if (seed) {
      bestMetric = scoreSolution(prob, seed);
      ub = bestMetric.cMax;
    }

    // Heuristic binary search to quickly tighten UB
    let hLo = lb;
    let hHi = ub;
    while (hLo <= hHi) {
      const mid = Math.floor((hLo + hHi) / 2);
      const res = checkHeuristicCap(mid);
      if (res) {
        const m = scoreSolution(prob, res);
        if (isBetterSolution('SALBP_2', taktTenths, m, bestMetric)) {
          bestMetric = m;
        }
        hHi = m.cMax - 1;
      } else {
        hLo = mid + 1;
      }
    }

    // Local search on heuristic best
    if (bestMetric) {
      bestMetric = refineLocalSearch(prob, bestMetric.assign, 'SALBP_2', taktTenths, startMs + Math.floor(timeoutMs * 0.4));
    }

    // Exact binary search refinement to push C_max down toward lb
    let lo = lb;
    let hi = bestMetric ? bestMetric.cMax - 1 : ub;
    let exactFound = false;

    while (lo <= hi && Date.now() < deadlineMs) {
      const mid = Math.floor((lo + hi) / 2);
      const found = findFeasibleExact(prob, mid, deadlineMs, prob.M);
      if (found) {
        const m = scoreSolution(prob, found);
        if (isBetterSolution('SALBP_2', taktTenths, m, bestMetric)) {
          bestMetric = m;
          exactFound = true;
        }
        hi = m.cMax - 1;
      } else {
        lo = mid + 1;
      }
    }

    if (bestMetric) {
      bestMetric = refineLocalSearch(prob, bestMetric.assign, 'SALBP_2', taktTenths, deadlineMs);
    }

    method = exactFound || (bestMetric && bestMetric.cMax === lb) ? 'EXACT_BNB' : 'HYBRID_LOCAL_SEARCH';
  }

  if (!bestMetric) {
    const msg = 'Unable to find a valid task assignment with the current operator skills and precedence graph.';
    return {
      feasible: false,
      mode,
      method: 'RPW_HEURISTIC',
      solveTimeMs: Date.now() - startMs,
      errorSummary: msg,
      issues: [{ code: 'MISSING_SKILL', message: msg }],
      taktTimeSec,
      assignments: req.baselineAssignments || {},
      stationResults: baselineEval?.stationResults || [],
      kpis: baselineEval?.kpis || {
        activeStationsUsed: 0,
        totalActiveStations: prob.M,
        taktTimeSec,
        cycleTimeMaxSec: 0,
        totalWorkContentSec: 0,
        lineEfficiencyPct: 0,
        balanceDelayPct: 100,
        smoothnessIndexSec: 0,
        outputPerShift: 0,
        bottleneckStationId: null,
        bottleneckStationName: null,
      },
      baselineStationResults: baselineEval?.stationResults,
      baselineKpis: baselineEval?.kpis,
      savingsMonthlyInr: 0,
      stationDelta: 0,
      extraUnitsPerShift: 0,
      changeLog: [],
      warnings: [msg],
    };
  }

  const assignments = indexToIdMap(prob, bestMetric.assign);
  const { stationResults, kpis } = evaluateAssignment(tasks, stations, shift, assignments);
  const changeLog = generateChangeLog(
    tasks,
    stations,
    req.baselineAssignments,
    assignments,
    baselineEval?.kpis,
    kpis
  );

  const stationDelta = baselineEval
    ? baselineEval.kpis.activeStationsUsed - kpis.activeStationsUsed
    : 0;
  const extraUnitsPerShift = baselineEval
    ? kpis.outputPerShift - baselineEval.kpis.outputPerShift
    : 0;

  const savingsMonthlyInr = baselineEval
    ? Math.round(
        stationDelta * shift.costPerWorkerPerMonthInr +
          extraUnitsPerShift * shift.contributionMarginPerUnitInr * shift.shiftsPerMonth
      )
    : 0;

  const warnings: string[] = [];
  if (mode === 'SALBP_2' && taktTimeSec > 0 && kpis.cycleTimeMaxSec > taktTimeSec + 1e-6) {
    warnings.push(
      `Peak station cycle time (${kpis.cycleTimeMaxSec}s) exceeds target Takt Time (${taktTimeSec}s) by ${round1(kpis.cycleTimeMaxSec - taktTimeSec)}s. Expected output is ${kpis.outputPerShift} units/shift vs ${shift.targetOutputUnits} target.`
    );
  }
  const traineeCount = stations.filter((s) => s.active && s.efficiency < 0.9).length;
  if (traineeCount > 0) {
    warnings.push(
      `${traineeCount} active operator(s) running below 0.9× speed; effective task durations adjusted automatically.`
    );
  }

  return {
    feasible: true,
    mode,
    method,
    solveTimeMs: Math.max(1, Date.now() - startMs),
    issues: [],
    taktTimeSec,
    assignments,
    stationResults,
    kpis,
    baselineStationResults: baselineEval?.stationResults,
    baselineKpis: baselineEval?.kpis,
    savingsMonthlyInr,
    stationDelta,
    extraUnitsPerShift,
    changeLog,
    warnings,
  };
}

function indexToIdMap(prob: PreparedProblem, assign: Int32Array): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < prob.N; i++) {
    out[prob.tasks[i].id] = prob.activeStations[assign[i]].id;
  }
  return out;
}

/**
 * Fast disruption simulation comparing the new solution against previous state.
 */
export function simulateDisruption(req: SimulateRequest): SimulateResponse {
  const result = optimizeLine({
    ...req,
    baselineAssignments: req.previousAssignments ?? req.baselineAssignments,
    timeoutMs: req.timeoutMs ?? 1500,
  });

  const deltaFromPrevious =
    req.previousKpis && result.feasible
      ? {
          cycleTimeDeltaSec: round1(result.kpis.cycleTimeMaxSec - req.previousKpis.cycleTimeMaxSec),
          efficiencyDeltaPct: round1(result.kpis.lineEfficiencyPct - req.previousKpis.lineEfficiencyPct),
          outputDeltaUnits: result.kpis.outputPerShift - req.previousKpis.outputPerShift,
          stationsDelta: result.kpis.activeStationsUsed - req.previousKpis.activeStationsUsed,
        }
      : null;

  return {
    ...result,
    disruptionLabel: req.disruptionLabel || 'Live Disruption Simulation',
    deltaFromPrevious,
  };
}

/**
 * Parse CSV rows into TaskItem[] (supports header row: id,name,standardTimeSec,predecessors,requiredSkill).
 */
export function parseTasksCsv(csvText: string): { tasks: TaskItem[]; errors: string[] } {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { tasks: [], errors: ['CSV file is empty.'] };
  }

  const splitCsvLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const firstCols = splitCsvLine(lines[0]).map((c) => c.toLowerCase());
  const hasHeader =
    firstCols.some((c) => c.includes('task') || c === 'id' || c.includes('time') || c.includes('skill'));

  const startIdx = hasHeader ? 1 : 0;
  const tasks: TaskItem[] = [];
  const errors: string[] = [];

  for (let i = startIdx; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    if (cols.length < 3) {
      errors.push(`Row ${i + 1}: expected at least 3 columns (ID, Name, Time in seconds).`);
      continue;
    }
    const id = cols[0].trim();
    const name = cols[1].trim() || id;
    const timeVal = Number(cols[2]);
    if (!id) {
      errors.push(`Row ${i + 1}: missing Task ID.`);
      continue;
    }
    if (!Number.isFinite(timeVal) || timeVal <= 0) {
      errors.push(`Row ${i + 1} (${id}): invalid standard time '${cols[2]}'.`);
      continue;
    }
    const predsRaw = cols[3] ? cols[3].trim() : '';
    const predecessors = predsRaw
      ? predsRaw
          .split(/[;| ]+/)
          .map((p) => p.trim())
          .filter(Boolean)
      : [];
    const requiredSkill = cols[4] ? cols[4].trim() : 'General';

    tasks.push({
      id,
      name,
      standardTimeSec: round1(timeVal),
      predecessors,
      requiredSkill,
    });
  }

  if (tasks.length === 0 && errors.length === 0) {
    errors.push('No valid task rows found in CSV.');
  }

  return { tasks, errors };
}

/**
 * Neutralize spreadsheet formula injection characters before CSV quoting.
 */
function safeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

/**
 * Export floor-ready workstation assignment sheet as CSV string.
 */
export function buildAssignmentCsv(
  scenarioName: string,
  result: SolveResponse
): string {
  const lines: string[] = [];
  lines.push(
    [
      'Line',
      'Mode',
      'Station ID',
      'Station Name',
      'Operator',
      'Efficiency',
      'Status',
      'Task ID',
      'Task Name',
      'Required Skill',
      'Predecessors',
      'Std Time (s)',
      'Eff Time (s)',
      'Station Load (s)',
      'Takt Time (s)',
      'Utilization (%)',
    ]
      .map(safeCsvCell)
      .join(',')
  );

  for (const sr of result.stationResults) {
    if (sr.tasks.length === 0) {
      lines.push(
        [
          scenarioName,
          result.mode,
          sr.stationId,
          sr.stationName,
          sr.operatorName,
          `${sr.efficiency}x`,
          sr.active ? 'Idle' : 'Offline',
          '-',
          'No tasks assigned',
          '-',
          '-',
          0,
          0,
          sr.loadSec,
          result.taktTimeSec,
          sr.utilizationPct,
        ]
          .map(safeCsvCell)
          .join(',')
      );
      continue;
    }

    for (const t of sr.tasks) {
      lines.push(
        [
          scenarioName,
          result.mode,
          sr.stationId,
          sr.stationName,
          sr.operatorName,
          `${sr.efficiency}x`,
          sr.status,
          t.taskId,
          t.taskName,
          t.requiredSkill,
          t.predecessors.join(';') || 'None',
          t.standardTimeSec,
          t.effectiveTimeSec,
          sr.loadSec,
          result.taktTimeSec,
          sr.utilizationPct,
        ]
          .map(safeCsvCell)
          .join(',')
      );
    }
  }

  return lines.join('\n');
}
