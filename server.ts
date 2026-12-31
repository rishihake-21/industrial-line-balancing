import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SCENARIOS } from './src/lib/scenarios.ts';
import {
  buildAssignmentCsv,
  optimizeLine,
  simulateDisruption,
  validateLineInput,
} from './src/lib/solver.ts';
import type {
  OptimizationMode,
  ShiftConfig,
  SolveResponse,
  StationConfig,
  TaskItem,
} from './src/lib/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

function isValidMode(mode: unknown): mode is OptimizationMode {
  return mode === 'SALBP_1' || mode === 'SALBP_2';
}

function sanitizeTasks(raw: unknown): TaskItem[] | null {
  if (!Array.isArray(raw) || raw.length > 100) return null;
  const out: TaskItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    const obj = item as Record<string, unknown>;
    const id = String(obj.id ?? '').trim().slice(0, 32);
    const name = String(obj.name ?? '').trim().slice(0, 120);
    const standardTimeSec = Number(obj.standardTimeSec);
    const requiredSkill = String(obj.requiredSkill ?? '').trim().slice(0, 60);
    const predecessors = Array.isArray(obj.predecessors)
      ? obj.predecessors.map((p) => String(p ?? '').trim().slice(0, 32)).filter(Boolean)
      : [];
    const samples = Array.isArray(obj.samples)
      ? obj.samples.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0).slice(0, 50)
      : undefined;
    if (!id) return null;
    out.push({ id, name: name || id, standardTimeSec, predecessors, requiredSkill, samples });
  }
  return out;
}

function sanitizeStations(raw: unknown): StationConfig[] | null {
  if (!Array.isArray(raw) || raw.length > 50) return null;
  const out: StationConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    const obj = item as Record<string, unknown>;
    const id = String(obj.id ?? '').trim().slice(0, 32);
    const name = String(obj.name ?? id).trim().slice(0, 60);
    const operatorName = String(obj.operatorName ?? 'Operator').trim().slice(0, 80);
    const active = Boolean(obj.active);
    const efficiencyRaw = Number(obj.efficiency);
    const efficiency =
      Number.isFinite(efficiencyRaw) && efficiencyRaw > 0.1 && efficiencyRaw <= 3.0
        ? efficiencyRaw
        : 1.0;
    const skills = Array.isArray(obj.skills)
      ? obj.skills.map((s) => String(s ?? '').trim().slice(0, 60)).filter(Boolean)
      : [];
    if (!id) return null;
    out.push({ id, name, operatorName, active, efficiency, skills });
  }
  return out;
}

function sanitizeShift(raw: unknown): ShiftConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const availableShiftSec = Number(obj.availableShiftSec);
  const targetOutputUnits = Number(obj.targetOutputUnits);
  const shiftsPerMonth = Number(obj.shiftsPerMonth ?? 26);
  const costPerWorkerPerMonthInr = Number(obj.costPerWorkerPerMonthInr ?? 18000);
  const contributionMarginPerUnitInr = Number(obj.contributionMarginPerUnitInr ?? 50);

  if (
    !Number.isFinite(availableShiftSec) ||
    availableShiftSec <= 0 ||
    !Number.isFinite(targetOutputUnits) ||
    targetOutputUnits <= 0
  ) {
    return null;
  }

  return {
    availableShiftSec,
    targetOutputUnits,
    shiftsPerMonth: Number.isFinite(shiftsPerMonth) && shiftsPerMonth > 0 ? shiftsPerMonth : 26,
    costPerWorkerPerMonthInr:
      Number.isFinite(costPerWorkerPerMonthInr) && costPerWorkerPerMonthInr >= 0
        ? costPerWorkerPerMonthInr
        : 18000,
    contributionMarginPerUnitInr:
      Number.isFinite(contributionMarginPerUnitInr) && contributionMarginPerUnitInr >= 0
        ? contributionMarginPerUnitInr
        : 50,
  };
}

function sanitizeAssignments(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = String(k).trim().slice(0, 32);
    const val = String(v ?? '').trim().slice(0, 32);
    if (key && val) out[key] = val;
  }
  return out;
}

async function createServer() {
  const app = express();
  // Permit shared WASM memory for parallel local inference on secure origins.
  app.use((_req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    next();
  });
  app.use(express.json({ limit: '512kb' }));

  // GET /api/scenarios — List pre-loaded industrial MSME scenarios
  app.get('/api/scenarios', (_req: Request, res: Response) => {
    res.json({ scenarios: SCENARIOS });
  });

  // POST /api/validate — Validate tasks, detect precedence cycles & orphan skills
  app.post('/api/validate', (req: Request, res: Response) => {
    const tasks = sanitizeTasks(req.body?.tasks);
    const stations = sanitizeStations(req.body?.stations);
    const shift = sanitizeShift(req.body?.shift);
    const mode: OptimizationMode = isValidMode(req.body?.mode) ? req.body.mode : 'SALBP_1';

    if (!tasks || !stations || !shift) {
      res.status(400).json({ error: 'Invalid input payload for validation.' });
      return;
    }

    const result = validateLineInput(tasks, stations, shift, mode);
    res.json(result);
  });

  // POST /api/optimize — Run SALBP-1 or SALBP-2 optimization
  app.post('/api/optimize', (req: Request, res: Response) => {
    const tasks = sanitizeTasks(req.body?.tasks);
    const stations = sanitizeStations(req.body?.stations);
    const shift = sanitizeShift(req.body?.shift);
    const mode: OptimizationMode = isValidMode(req.body?.mode) ? req.body.mode : 'SALBP_2';
    const baselineAssignments = sanitizeAssignments(req.body?.baselineAssignments);

    if (!tasks || !stations || !shift) {
      res.status(400).json({ error: 'Invalid input payload for optimization.' });
      return;
    }

    const timeoutRaw = Number(req.body?.timeoutMs);
    const timeoutMs =
      Number.isFinite(timeoutRaw) && timeoutRaw >= 200 && timeoutRaw <= 5000 ? timeoutRaw : 2000;

    const result = optimizeLine({
      tasks,
      stations,
      shift,
      mode,
      baselineAssignments,
      timeoutMs,
    });
    res.json(result);
  });

  // POST /api/simulate — Fast delta-run for absenteeism, trainee speed, or demand spike
  app.post('/api/simulate', (req: Request, res: Response) => {
    const tasks = sanitizeTasks(req.body?.tasks);
    const stations = sanitizeStations(req.body?.stations);
    const shift = sanitizeShift(req.body?.shift);
    const mode: OptimizationMode = isValidMode(req.body?.mode) ? req.body.mode : 'SALBP_2';
    const baselineAssignments = sanitizeAssignments(req.body?.baselineAssignments);
    const previousAssignments = sanitizeAssignments(req.body?.previousAssignments);
    const disruptionLabel = String(req.body?.disruptionLabel ?? 'Live Disruption').slice(0, 120);

    if (!tasks || !stations || !shift) {
      res.status(400).json({ error: 'Invalid input payload for simulation.' });
      return;
    }

    const previousKpis =
      req.body?.previousKpis && typeof req.body.previousKpis === 'object'
        ? req.body.previousKpis
        : undefined;

    const result = simulateDisruption({
      tasks,
      stations,
      shift,
      mode,
      baselineAssignments,
      previousAssignments,
      previousKpis,
      disruptionLabel,
      timeoutMs: 1500,
    });
    res.json(result);
  });

  // POST /api/export/csv — Download floor-ready workstation assignment CSV
  app.post('/api/export/csv', (req: Request, res: Response) => {
    const scenarioName = String(req.body?.scenarioName ?? 'FlowBalance_Line')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .slice(0, 60) || 'FlowBalance_Line';
    const result = req.body?.result as SolveResponse | undefined;

    if (!result || !Array.isArray(result.stationResults)) {
      res.status(400).json({ error: 'Valid solve result is required to export CSV.' });
      return;
    }

    const csv = buildAssignmentCsv(scenarioName, result);
    const filename = `${scenarioName.toLowerCase().replace(/\s+/g, '_')}_balance_sheet.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  });

  // Mount Vite middleware in dev or serve static dist in production
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FlowBalance server running at http://localhost:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start FlowBalance server:', err);
  process.exit(1);
});
