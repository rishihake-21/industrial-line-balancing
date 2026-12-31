import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Download,
  FileText,
  Play,
  RotateCcw,
  UserCheck,
  UserX,
} from 'lucide-react';
import { KpiScorecard } from './components/KpiScorecard';
import { PrecedenceDag } from './components/PrecedenceDag';
import { PrintFloorSheet } from './components/PrintFloorSheet';
import { SimulatorView } from './components/SimulatorView';
import { TasksTimerView } from './components/TasksTimerView';
import { VisionAuditView } from './components/VisionAuditView';
import { YamazumiChart } from './components/YamazumiChart';
import {
  apiDownloadCsv,
  apiGetScenarios,
  apiOptimize,
  apiSimulate,
} from './lib/api';
import { formatPct, formatSec, STATUS_META } from './lib/format';
import { SCENARIOS, cloneScenario } from './lib/scenarios';
import {
  evaluateAssignment,
  generateChangeLog,
  optimizeLine,
  validateLineInput,
} from './lib/solver';
import type {
  AppView,
  OptimizationMode,
  ScenarioData,
  ShiftConfig,
  SimulateResponse,
  SolveResponse,
  StationConfig,
  TaskItem,
} from './lib/types';
import type { PipelineVisionReport } from './lib/productionEvents';

const STORAGE_KEY = 'flowbalance_workspace_v1';
const CV_REPORT_STORAGE_KEY = 'flowbalance_cv_report_v3';

function loadInitialVisionReport(): PipelineVisionReport | null {
  try {
    const raw = window.localStorage.getItem(CV_REPORT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PipelineVisionReport;
    if (
      parsed &&
      parsed.schemaVersion === '2.0' &&
      Array.isArray(parsed.lines) &&
      parsed.lines.length > 0
    ) {
      return parsed;
    }
  } catch {
    // Ignore invalid storage
  }
  return null;
}

interface PersistedWorkspace {
  scenarioId: string;
  mode: OptimizationMode;
  tasks: TaskItem[];
  stations: StationConfig[];
  shift: ShiftConfig;
  baselineAssignments: Record<string, string>;
}

function loadInitialWorkspace(): PersistedWorkspace {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as PersistedWorkspace;
      if (
        parsed &&
        typeof parsed.scenarioId === 'string' &&
        Array.isArray(parsed.tasks) &&
        parsed.tasks.length > 0 &&
        Array.isArray(parsed.stations) &&
        parsed.stations.length > 0 &&
        parsed.shift
      ) {
        return parsed;
      }
    }
  } catch {
    // Ignore invalid storage
  }
  const initial = cloneScenario(SCENARIOS[0]);
  return {
    scenarioId: initial.id,
    mode: 'SALBP_2',
    tasks: initial.tasks,
    stations: initial.stations,
    shift: initial.shift,
    baselineAssignments: initial.baselineAssignments,
  };
}

export default function App() {
  const initialWs = useMemo(() => loadInitialWorkspace(), []);

  const [scenarios, setScenarios] = useState<ScenarioData[]>(SCENARIOS);
  const [activeScenarioId, setActiveScenarioId] = useState<string>(initialWs.scenarioId);
  const [view, setView] = useState<AppView>('overview');
  const [mode, setMode] = useState<OptimizationMode>(initialWs.mode);
  const [tasks, setTasks] = useState<TaskItem[]>(initialWs.tasks);
  const [stations, setStations] = useState<StationConfig[]>(initialWs.stations);
  const [shift, setShift] = useState<ShiftConfig>(initialWs.shift);
  const [baselineAssignments, setBaselineAssignments] = useState<Record<string, string>>(
    initialWs.baselineAssignments
  );

  // Compute an instant synchronous first paint result so zero loading flash occurs
  const [result, setResult] = useState<SolveResponse>(() =>
    optimizeLine({
      tasks: initialWs.tasks,
      stations: initialWs.stations,
      shift: initialWs.shift,
      mode: initialWs.mode,
      baselineAssignments: initialWs.baselineAssignments,
    })
  );
  const [lastSimulation, setLastSimulation] = useState<SimulateResponse | null>(null);
  const [visionReport, setVisionReport] = useState<PipelineVisionReport | null>(() => loadInitialVisionReport());
  const [lastRebalanceAppliedAtMs, setLastRebalanceAppliedAtMs] = useState<number | null>(null);
  const [isSolving, setIsSolving] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    try {
      if (visionReport) {
        window.localStorage.setItem(CV_REPORT_STORAGE_KEY, JSON.stringify(visionReport));
      } else {
        window.localStorage.removeItem(CV_REPORT_STORAGE_KEY);
      }
    } catch {
      // Ignore quota errors
    }
  }, [visionReport]);

  const showNotice = useCallback((msg: string) => {
    setStatusNotice(msg);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setStatusNotice(null), 3200);
  }, []);

  // Load canonical scenarios list from REST API (falls back seamlessly offline)
  useEffect(() => {
    let active = true;
    apiGetScenarios().then((list) => {
      if (active && list.length > 0) setScenarios(list);
    });
    return () => {
      active = false;
    };
  }, []);

  // Persist workspace locally for offline reliability
  useEffect(() => {
    try {
      const payload: PersistedWorkspace = {
        scenarioId: activeScenarioId,
        mode,
        tasks,
        stations,
        shift,
        baselineAssignments,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore quota errors
    }
  }, [activeScenarioId, mode, tasks, stations, shift, baselineAssignments]);

  const activeScenario = useMemo(
    () => scenarios.find((s) => s.id === activeScenarioId) ?? scenarios[0],
    [scenarios, activeScenarioId]
  );

  const validation = useMemo(
    () => validateLineInput(tasks, stations, shift, mode),
    [tasks, stations, shift, mode]
  );

  const runOptimize = useCallback(
    async (opts?: {
      nextTasks?: TaskItem[];
      nextStations?: StationConfig[];
      nextShift?: ShiftConfig;
      nextMode?: OptimizationMode;
      nextBaseline?: Record<string, string>;
      toast?: string;
    }) => {
      const useTasks = opts?.nextTasks ?? tasks;
      const useStations = opts?.nextStations ?? stations;
      const useShift = opts?.nextShift ?? shift;
      const useMode = opts?.nextMode ?? mode;
      const useBaseline = opts?.nextBaseline ?? baselineAssignments;

      setIsSolving(true);
      try {
        const res = await apiOptimize({
          tasks: useTasks,
          stations: useStations,
          shift: useShift,
          mode: useMode,
          baselineAssignments: useBaseline,
        });
        setResult(res);
        setLastSimulation(null);
        if (opts?.toast) showNotice(opts.toast);
      } finally {
        setIsSolving(false);
      }
    },
    [tasks, stations, shift, mode, baselineAssignments, showNotice]
  );

  const runSimulation = useCallback(
    async (
      nextStations: StationConfig[],
      nextShift: ShiftConfig,
      disruptionLabel: string
    ) => {
      setIsSolving(true);
      try {
        const sim = await apiSimulate({
          tasks,
          stations: nextStations,
          shift: nextShift,
          mode,
          baselineAssignments,
          previousAssignments: result.assignments,
          previousKpis: result.kpis,
          disruptionLabel,
        });
        setResult(sim);
        setLastSimulation(sim);
        showNotice(
          sim.feasible
            ? `${disruptionLabel}: rebalanced in ${sim.solveTimeMs}ms.`
            : `${disruptionLabel}: infeasible configuration.`
        );
      } finally {
        setIsSolving(false);
      }
    },
    [tasks, mode, baselineAssignments, result, showNotice]
  );

  const handleSelectScenario = (scenarioId: string) => {
    const found = scenarios.find((s) => s.id === scenarioId);
    if (!found) return;
    const copy = cloneScenario(found);
    setActiveScenarioId(copy.id);
    setTasks(copy.tasks);
    setStations(copy.stations);
    setShift(copy.shift);
    setBaselineAssignments(copy.baselineAssignments);
    setSelectedTaskId(null);
    runOptimize({
      nextTasks: copy.tasks,
      nextStations: copy.stations,
      nextShift: copy.shift,
      nextMode: mode,
      nextBaseline: copy.baselineAssignments,
      toast: `Loaded ${copy.name}.`,
    });
  };

  const handleChangeMode = (nextMode: OptimizationMode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
    runOptimize({
      nextMode,
      toast:
        nextMode === 'SALBP_1'
          ? 'Solved SALBP-1 (Minimize Stations).'
          : 'Solved SALBP-2 (Maximize Throughput).',
    });
  };

  const handleToggleStationActive = (stationId: string) => {
    const target = stations.find((s) => s.id === stationId);
    if (!target) return;
    const nextStations = stations.map((s) =>
      s.id === stationId ? { ...s, active: !s.active } : s
    );
    setStations(nextStations);
    runSimulation(
      nextStations,
      shift,
      `${target.name} (${target.operatorName}) set ${target.active ? 'Offline' : 'Online'}`
    );
  };

  const handleChangeStationEfficiency = (stationId: string, efficiency: number) => {
    const target = stations.find((s) => s.id === stationId);
    const nextStations = stations.map((s) =>
      s.id === stationId ? { ...s, efficiency } : s
    );
    setStations(nextStations);
    runSimulation(
      nextStations,
      shift,
      `${target?.name || stationId} speed → ${efficiency.toFixed(2)}×`
    );
  };

  const handleChangeShift = (patch: Partial<ShiftConfig>, triggerLabel: string) => {
    const nextShift = { ...shift, ...patch };
    setShift(nextShift);
    runSimulation(stations, nextShift, triggerLabel);
  };

  const handleResetDisruptions = () => {
    const template = scenarios.find((s) => s.id === activeScenarioId) ?? scenarios[0];
    const restoredStations = template.stations.map((s) => ({ ...s, skills: [...s.skills] }));
    const restoredShift = { ...template.shift };
    setStations(restoredStations);
    setShift(restoredShift);
    runOptimize({
      nextStations: restoredStations,
      nextShift: restoredShift,
      toast: 'All operators and shift parameters restored.',
    });
  };

  const handleResetScenario = () => {
    handleSelectScenario(activeScenarioId);
  };

  const handleApplyManualAssignment = (nextAssignments: Record<string, string>) => {
    const evalNext = evaluateAssignment(tasks, stations, shift, nextAssignments);
    const evalBase = evaluateAssignment(tasks, stations, shift, baselineAssignments);
    const changeLog = generateChangeLog(
      tasks,
      stations,
      baselineAssignments,
      nextAssignments,
      evalBase.kpis,
      evalNext.kpis
    );
    const stationDelta = evalBase.kpis.activeStationsUsed - evalNext.kpis.activeStationsUsed;
    const extraUnitsPerShift = evalNext.kpis.outputPerShift - evalBase.kpis.outputPerShift;
    const savingsMonthlyInr = Math.round(
      stationDelta * shift.costPerWorkerPerMonthInr +
        extraUnitsPerShift * shift.contributionMarginPerUnitInr * shift.shiftsPerMonth
    );

    setResult({
      ...result,
      feasible: true,
      assignments: nextAssignments,
      stationResults: evalNext.stationResults,
      kpis: evalNext.kpis,
      baselineStationResults: evalBase.stationResults,
      baselineKpis: evalBase.kpis,
      savingsMonthlyInr,
      stationDelta,
      extraUnitsPerShift,
      changeLog,
    });
    showNotice('Manual override applied.');
  };

  const handleApproveRebalance = (nextStations: StationConfig[], reviewed: SolveResponse, note: string) => {
    setStations(nextStations);
    setResult(reviewed);
    setLastSimulation(null);
    setLastRebalanceAppliedAtMs(Date.now());
    setView('overview');
    showNotice(note);
  };

  const handleExportCsv = async () => {
    await apiDownloadCsv(activeScenario.name, result);
    showNotice('Workstation assignment CSV downloaded.');
  };

  const navItems: Array<{ id: AppView; label: string }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'dag', label: 'DAG Graph' },
    { id: 'tasks', label: 'Tasks & Timer' },
    { id: 'simulator', label: 'Simulator' },
    { id: 'vision', label: 'Vision Audit' },
  ];

  const offlineCount = stations.filter((s) => !s.active).length;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Main app chrome hidden during print */}
      <div className={printOpen ? 'no-print flex-1 flex flex-col' : 'flex-1 flex flex-col'}>
        {/* Strict 3-Zone Top Bar Contract */}
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200">
          <div className="max-w-[1400px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4 md:gap-8">
            {/* Zone 1: Single text element wordmark */}
            <button
              type="button"
              onClick={() => setView('overview')}
              className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
            >
              FlowBalance
            </button>

            {/* Zone 2: Concise single-line navigation links */}
            <nav
              aria-label="Primary navigation"
              className="hidden md:flex items-center gap-6 text-sm font-medium"
            >
              {navItems.map((item) => {
                const active = view === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setView(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'border-blue-700 text-slate-900 font-semibold'
                        : 'border-transparent text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </nav>

            {/* Zone 3: 1 primary action */}
            <button
              type="button"
              onClick={() => runOptimize({ toast: 'Optimization completed.' })}
              disabled={isSolving}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              {isSolving ? 'Solving…' : 'Run Optimize'}
            </button>
          </div>

          {/* Mobile compact nav row */}
          <nav
            aria-label="Mobile navigation"
            className="md:hidden flex items-center gap-1 px-3 pb-2 overflow-x-auto border-t border-slate-100 pt-1.5"
          >
            {navItems.map((item) => {
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>
        </header>

        {/* Contextual Workspace Toolbar */}
        <div className="bg-white border-b border-slate-200">
          <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <label
                  htmlFor="scenario-select"
                  className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0"
                >
                  Line
                </label>
                <select
                  id="scenario-select"
                  value={activeScenarioId}
                  onChange={(e) => handleSelectScenario(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-semibold text-slate-900 bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 max-w-[240px]"
                >
                  {scenarios.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div
                className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-md"
                role="group"
                aria-label="Optimization mode"
              >
                <button
                  type="button"
                  onClick={() => handleChangeMode('SALBP_1')}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'SALBP_1'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  SALBP-1 · Min Stations
                </button>
                <button
                  type="button"
                  onClick={() => handleChangeMode('SALBP_2')}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    mode === 'SALBP_2'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  SALBP-2 · Max Throughput
                </button>
              </div>

              <div className="hidden xl:flex items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
                <span>{tasks.length} tasks</span>
                <span aria-hidden="true">·</span>
                <span>
                  {stations.length - offlineCount}/{stations.length} online
                </span>
                <span aria-hidden="true">·</span>
                <span>Takt {formatSec(result.taktTimeSec)}</span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {statusNotice && (
                <span
                  role="status"
                  className="hidden sm:inline text-xs font-medium text-blue-700 mr-2"
                >
                  {statusNotice}
                </span>
              )}
              <button
                type="button"
                onClick={handleResetScenario}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Reset
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Export CSV
              </button>
              <button
                type="button"
                onClick={() => setPrintOpen(true)}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                Floor Sheet
              </button>
            </div>
          </div>
        </div>

        {/* Main Workspace Viewport */}
        <main className="flex-1 max-w-[1400px] w-full mx-auto px-4 sm:px-6 py-6 space-y-5">
          {/* Scenario Intro Line */}
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                {activeScenario.name}
              </h1>
              <p className="text-xs text-slate-500 mt-0.5 max-w-4xl">
                {activeScenario.description}
              </p>
            </div>
            <div className="text-xs text-slate-500 font-mono tabular-nums">
              {activeScenario.sector}
              <span aria-hidden="true"> · </span>
              Solved in {result.solveTimeMs}ms
              <span aria-hidden="true"> · </span>
              {result.method === 'EXACT_BNB'
                ? 'Exact Branch-and-Bound'
                : result.method === 'HYBRID_LOCAL_SEARCH'
                ? 'Hybrid Local Search'
                : 'RPW Heuristic'}
            </div>
          </div>

          {/* Global Infeasibility / Warning Callout */}
          {!result.feasible && result.errorSummary && (
            <div
              role="alert"
              className="p-4 rounded-lg bg-red-50 border border-red-200 text-red-900 flex flex-wrap items-start justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 text-xs">
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="font-semibold text-sm">Optimization Infeasible</div>
                  <p className="mt-0.5 text-red-800">{result.errorSummary}</p>
                </div>
              </div>
              {offlineCount > 0 ? (
                <button
                  type="button"
                  onClick={handleResetDisruptions}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md whitespace-nowrap shrink-0"
                >
                  Restore Offline Operators
                </button>
              ) : mode === 'SALBP_1' ? (
                <button
                  type="button"
                  onClick={() => handleChangeMode('SALBP_2')}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md whitespace-nowrap shrink-0"
                >
                  Switch to SALBP-2
                </button>
              ) : null}
            </div>
          )}

          {result.feasible && result.warnings.length > 0 && (
            <div className="px-4 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-0.5">
              {result.warnings.map((w, i) => (
                <div key={i} className="flex items-center gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-hidden="true" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Active View Content */}
          {view === 'overview' && (
            <div className="space-y-5">
              {/* Executive KPI Scorecard */}
              <KpiScorecard
                result={result}
                targetOutputUnits={shift.targetOutputUnits}
              />

              {/* Yamazumi Before / After Stacked Bar Chart */}
              <YamazumiChart
                optimizedStations={result.stationResults}
                baselineStations={result.baselineStationResults}
                taktTimeSec={result.taktTimeSec}
                selectedTaskId={selectedTaskId}
                onSelectTask={(id) =>
                  setSelectedTaskId((prev) => (prev === id ? null : id))
                }
              />

              {/* Bottom 2-Column Split: Station Roster (with 1-click Absenteeism) & Change Log */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                {/* Left: Station Workload & Quick Absenteeism Roster */}
                <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">
                        Workstation Assignment
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Toggle any operator offline to simulate absenteeism and rebalance immediately.
                      </p>
                    </div>
                    {offlineCount > 0 && (
                      <button
                        type="button"
                        onClick={handleResetDisruptions}
                        className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
                      >
                        Restore all ({offlineCount} off)
                      </button>
                    )}
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse min-w-[560px]">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                          <th className="py-2.5 px-4">Station</th>
                          <th className="py-2.5 px-4">Assigned Tasks</th>
                          <th className="py-2.5 px-4 text-right">Load</th>
                          <th className="py-2.5 px-4 text-right">Util</th>
                          <th className="py-2.5 px-4">Status</th>
                          <th className="py-2.5 px-4 text-right">Operator</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {result.stationResults.map((sr) => {
                          const meta = STATUS_META[sr.status];
                          return (
                            <tr
                              key={sr.stationId}
                              className={`transition-colors ${
                                sr.active ? 'hover:bg-slate-50/70' : 'bg-slate-50/70 text-slate-400'
                              }`}
                            >
                              <td className="py-3 px-4 align-top">
                                <div className="font-mono font-semibold text-slate-900">
                                  {sr.stationId}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {sr.operatorName}
                                  {sr.efficiency !== 1.0 && ` · ${sr.efficiency.toFixed(1)}×`}
                                </div>
                              </td>
                              <td className="py-3 px-4 align-top">
                                {sr.tasks.length === 0 ? (
                                  <span className="text-slate-400 italic">
                                    {sr.active ? 'No tasks assigned' : 'Offline'}
                                  </span>
                                ) : (
                                  <div className="flex flex-wrap gap-x-2 gap-y-1">
                                    {sr.tasks.map((alloc) => (
                                      <button
                                        key={alloc.taskId}
                                        type="button"
                                        onClick={() =>
                                          setSelectedTaskId((prev) =>
                                            prev === alloc.taskId ? null : alloc.taskId
                                          )
                                        }
                                        className={`font-mono text-[11px] transition-colors underline-offset-2 ${
                                          selectedTaskId === alloc.taskId
                                            ? 'text-blue-700 font-semibold underline'
                                            : 'text-slate-700 hover:text-blue-700 hover:underline'
                                        }`}
                                        title={`${alloc.taskName} (${formatSec(alloc.effectiveTimeSec)}, ${alloc.requiredSkill})`}
                                      >
                                        {alloc.taskId}({alloc.effectiveTimeSec.toFixed(0)}s)
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right align-top font-mono tabular-nums font-semibold text-slate-900">
                                {sr.active ? formatSec(sr.loadSec) : '—'}
                              </td>
                              <td className="py-3 px-4 text-right align-top font-mono tabular-nums text-slate-600">
                                {sr.active ? formatPct(sr.utilizationPct) : '—'}
                              </td>
                              <td className="py-3 px-4 align-top">
                                <span className={`font-medium ${meta.text}`}>
                                  {meta.longLabel}
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right align-top">
                                <button
                                  type="button"
                                  onClick={() => handleToggleStationActive(sr.stationId)}
                                  aria-label={`Toggle ${sr.stationName} (${sr.operatorName}) ${sr.active ? 'offline' : 'online'}`}
                                  className={`px-2.5 py-1 text-[11px] font-medium rounded border inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
                                    sr.active
                                      ? 'border-slate-300 bg-white text-slate-700 hover:bg-red-50 hover:text-red-800 hover:border-red-200'
                                      : 'border-slate-900 bg-slate-900 text-white hover:bg-slate-800'
                                  }`}
                                >
                                  {sr.active ? (
                                    <>
                                      <UserX className="w-3 h-3" aria-hidden="true" />
                                      Set Off
                                    </>
                                  ) : (
                                    <>
                                      <UserCheck className="w-3 h-3" aria-hidden="true" />
                                      Restore
                                    </>
                                  )}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>

                {/* Right: Human-Readable Change Log */}
                <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">
                        Rebalance Change Log
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Plain-English summary of task moves from baseline
                      </p>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-slate-500">
                      {result.changeLog.length} moves
                    </span>
                  </div>

                  <div className="divide-y divide-slate-100 max-h-[380px] overflow-y-auto">
                    {result.changeLog.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500">
                        No task moves needed — current plan already matches optimal assignment.
                      </div>
                    ) : (
                      result.changeLog.map((entry) => (
                        <div key={`${entry.taskId}-${entry.fromStationId}-${entry.toStationId}`} className="px-5 py-3 text-xs space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5 font-medium text-slate-900">
                            <span className="font-mono font-semibold text-blue-700">
                              {entry.taskId}
                            </span>
                            <span>{entry.taskName}</span>
                            <span className="font-mono tabular-nums text-slate-500">
                              ({formatSec(entry.timeSec)})
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-600">
                            <span>{entry.fromStationName}</span>
                            <ArrowRight className="w-3 h-3 text-slate-400" aria-hidden="true" />
                            <span className="font-semibold text-slate-900">{entry.toStationName}</span>
                          </div>
                          <p className="text-[11px] text-slate-500 leading-relaxed">
                            {entry.reason}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </section>
              </div>
            </div>
          )}

          {view === 'dag' && (
            <PrecedenceDag
              tasks={tasks}
              stations={stations}
              shift={shift}
              assignments={result.assignments}
              onApplyManualAssignment={handleApplyManualAssignment}
            />
          )}

          {view === 'tasks' && (
            <TasksTimerView
              tasks={tasks}
              validation={validation}
              onUpdateTasks={(nextTasks) => {
                setTasks(nextTasks);
              }}
              onOptimizeNow={() => runOptimize({ toast: 'Re-optimized with updated tasks.' })}
            />
          )}

          {view === 'simulator' && (
            <SimulatorView
              tasks={tasks}
              stations={stations}
              shift={shift}
              lastSimulation={lastSimulation}
              onToggleStationActive={handleToggleStationActive}
              onChangeStationEfficiency={handleChangeStationEfficiency}
              onChangeShift={handleChangeShift}
              onResetDisruptions={handleResetDisruptions}
            />
          )}

          {view === 'vision' && (
            <VisionAuditView
              tasks={tasks}
              stations={stations}
              shift={shift}
              mode={mode}
              currentResult={result}
              taktTimeSec={result.taktTimeSec}
              report={visionReport}
              onReportChange={setVisionReport}
              lastAppliedAtMs={lastRebalanceAppliedAtMs}
              onApproveRebalance={handleApproveRebalance}
            />
          )}
        </main>
      </div>

      {/* Printable Floor Sheet Modal */}
      <PrintFloorSheet
        scenario={activeScenario}
        result={result}
        open={printOpen}
        onClose={() => setPrintOpen(false)}
      />
    </div>
  );
}
