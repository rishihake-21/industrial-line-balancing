export type OptimizationMode = 'SALBP_1' | 'SALBP_2';

export interface TaskItem {
  id: string;
  name: string;
  standardTimeSec: number;
  predecessors: string[];
  requiredSkill: string;
  samples?: number[];
}

export interface StationConfig {
  id: string;
  name: string;
  operatorName: string;
  active: boolean;
  efficiency: number; // e.g., 1.0 standard, 0.7 trainee, 1.15 senior
  skills: string[];
}

export interface ShiftConfig {
  availableShiftSec: number; // e.g. 27000 sec (7.5 hrs net)
  targetOutputUnits: number; // e.g. 450 units
  shiftsPerMonth: number; // e.g. 26 shifts/mo
  costPerWorkerPerMonthInr: number; // e.g. 18000 ₹
  contributionMarginPerUnitInr: number; // e.g. 65 ₹
}

export interface ScenarioData {
  id: string;
  name: string;
  sector: string;
  description: string;
  tasks: TaskItem[];
  stations: StationConfig[];
  shift: ShiftConfig;
  /** Initial unbalanced floor assignment (taskId -> stationId) */
  baselineAssignments: Record<string, string>;
}

export interface StationTaskAllocation {
  taskId: string;
  taskName: string;
  standardTimeSec: number;
  effectiveTimeSec: number;
  requiredSkill: string;
  predecessors: string[];
}

export interface StationResult {
  stationId: string;
  stationName: string;
  operatorName: string;
  active: boolean;
  efficiency: number;
  skills: string[];
  used: boolean;
  tasks: StationTaskAllocation[];
  loadSec: number;
  utilizationPct: number; // vs Takt Time
  status: 'balanced' | 'near_limit' | 'bottleneck' | 'offline' | 'idle';
}

export interface LineKPIs {
  activeStationsUsed: number;
  totalActiveStations: number;
  taktTimeSec: number;
  cycleTimeMaxSec: number;
  totalWorkContentSec: number; // sum of effective times on assigned stations
  lineEfficiencyPct: number;
  balanceDelayPct: number;
  smoothnessIndexSec: number;
  outputPerShift: number;
  bottleneckStationId: string | null;
  bottleneckStationName: string | null;
}

export interface TaskMoveLog {
  taskId: string;
  taskName: string;
  timeSec: number;
  fromStationId: string;
  fromStationName: string;
  toStationId: string;
  toStationName: string;
  reason: string;
}

export interface ValidationIssue {
  code:
    | 'EMPTY_TASKS'
    | 'EMPTY_STATIONS'
    | 'DUPLICATE_TASK_ID'
    | 'INVALID_TIME'
    | 'UNKNOWN_PREDECESSOR'
    | 'CYCLE_DETECTED'
    | 'MISSING_SKILL'
    | 'TASK_EXCEEDS_TAKT'
    | 'ALL_STATIONS_OFFLINE';
  message: string;
  taskIds?: string[];
  skill?: string;
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  topologicalOrder: string[];
  taktTimeSec: number;
}

export interface ManualOverrideViolation {
  type: 'PRECEDENCE' | 'SKILL' | 'OFFLINE' | 'TAKT';
  message: string;
  taskId: string;
  stationId: string;
}

export interface SolveRequest {
  tasks: TaskItem[];
  stations: StationConfig[];
  shift: ShiftConfig;
  mode: OptimizationMode;
  baselineAssignments?: Record<string, string>;
  timeoutMs?: number;
}

export interface SolveResponse {
  feasible: boolean;
  mode: OptimizationMode;
  method: 'EXACT_BNB' | 'HYBRID_LOCAL_SEARCH' | 'RPW_HEURISTIC';
  solveTimeMs: number;
  errorSummary?: string;
  issues: ValidationIssue[];
  taktTimeSec: number;
  assignments: Record<string, string>; // taskId -> stationId
  stationResults: StationResult[];
  kpis: LineKPIs;
  baselineStationResults?: StationResult[];
  baselineKpis?: LineKPIs;
  savingsMonthlyInr: number;
  stationDelta: number;
  extraUnitsPerShift: number;
  changeLog: TaskMoveLog[];
  warnings: string[];
}

export interface SimulateRequest extends SolveRequest {
  previousAssignments?: Record<string, string>;
  previousKpis?: LineKPIs;
  disruptionLabel?: string;
}

export interface SimulateResponse extends SolveResponse {
  disruptionLabel: string;
  deltaFromPrevious: {
    cycleTimeDeltaSec: number;
    efficiencyDeltaPct: number;
    outputDeltaUnits: number;
    stationsDelta: number;
  } | null;
}

export type AppView = 'overview' | 'dag' | 'tasks' | 'simulator' | 'vision';
