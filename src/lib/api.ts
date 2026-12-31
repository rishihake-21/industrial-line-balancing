import { SCENARIOS } from './scenarios';
import {
  buildAssignmentCsv,
  optimizeLine,
  simulateDisruption,
  validateLineInput,
} from './solver';
import type {
  OptimizationMode,
  ScenarioData,
  ShiftConfig,
  SimulateRequest,
  SimulateResponse,
  SolveRequest,
  SolveResponse,
  StationConfig,
  TaskItem,
  ValidationResult,
} from './types';

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function apiGetScenarios(): Promise<ScenarioData[]> {
  try {
    const res = await fetch('/api/scenarios');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { scenarios: ScenarioData[] };
    if (Array.isArray(data.scenarios) && data.scenarios.length > 0) {
      return data.scenarios;
    }
    return SCENARIOS;
  } catch {
    return SCENARIOS;
  }
}

export async function apiValidate(
  tasks: TaskItem[],
  stations: StationConfig[],
  shift: ShiftConfig,
  mode: OptimizationMode
): Promise<ValidationResult> {
  try {
    return await postJson<ValidationResult>('/api/validate', {
      tasks,
      stations,
      shift,
      mode,
    });
  } catch {
    return validateLineInput(tasks, stations, shift, mode);
  }
}

export async function apiOptimize(req: SolveRequest): Promise<SolveResponse> {
  try {
    return await postJson<SolveResponse>('/api/optimize', req);
  } catch {
    return optimizeLine(req);
  }
}

export async function apiSimulate(req: SimulateRequest): Promise<SimulateResponse> {
  try {
    return await postJson<SimulateResponse>('/api/simulate', req);
  } catch {
    return simulateDisruption(req);
  }
}

export async function apiDownloadCsv(
  scenarioName: string,
  result: SolveResponse
): Promise<void> {
  let csvText: string;
  try {
    const res = await fetch('/api/export/csv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenarioName, result }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    csvText = await res.text();
  } catch {
    csvText = buildAssignmentCsv(scenarioName, result);
  }

  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName =
    scenarioName
      .toLowerCase()
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '_') || 'flowbalance_line';
  a.href = url;
  a.download = `${safeName}_balance_sheet.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
