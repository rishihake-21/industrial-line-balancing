import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Play,
  Plus,
  RotateCcw,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { formatClock, formatSec } from '../lib/format';
import { parseTasksCsv, round1 } from '../lib/solver';
import type { TaskItem, ValidationResult } from '../lib/types';

interface TasksTimerViewProps {
  tasks: TaskItem[];
  validation: ValidationResult;
  onUpdateTasks: (nextTasks: TaskItem[]) => void;
  onOptimizeNow: () => void;
}

export function TasksTimerView({
  tasks,
  validation,
  onUpdateTasks,
  onOptimizeNow,
}: TasksTimerViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [csvErrors, setCsvErrors] = useState<string[]>([]);
  const [csvSuccess, setCsvSuccess] = useState<string | null>(null);

  // Built-in digital stopwatch state
  const [timerTaskId, setTimerTaskId] = useState<string>(tasks[0]?.id ?? '');
  const [running, setRunning] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const startTimeRef = useRef<number | null>(null);

  useEffect(() => {
    if (!tasks.some((t) => t.id === timerTaskId) && tasks[0]) {
      setTimerTaskId(tasks[0].id);
    }
  }, [tasks, timerTaskId]);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      if (startTimeRef.current !== null) {
        setElapsedMs(Date.now() - startTimeRef.current);
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [running]);

  const activeTimerTask = tasks.find((t) => t.id === timerTaskId) ?? tasks[0];
  const samples = activeTimerTask?.samples ?? [];
  const sampleAvg =
    samples.length > 0
      ? round1(samples.reduce((a, b) => a + b, 0) / samples.length)
      : null;

  const handleToggleTimer = () => {
    if (!activeTimerTask) return;
    if (!running) {
      startTimeRef.current = Date.now();
      setElapsedMs(0);
      setRunning(true);
    } else {
      const measuredMs = startTimeRef.current !== null ? Date.now() - startTimeRef.current : elapsedMs;
      setRunning(false);
      startTimeRef.current = null;
      const measuredSec = Math.max(0.5, round1(measuredMs / 1000));
      setElapsedMs(measuredMs);
      const next = tasks.map((t) =>
        t.id === activeTimerTask.id
          ? { ...t, samples: [...(t.samples ?? []), measuredSec] }
          : t
      );
      onUpdateTasks(next);
    }
  };

  const handleResetTimer = () => {
    setRunning(false);
    startTimeRef.current = null;
    setElapsedMs(0);
  };

  const handleApplyAvgToTask = () => {
    if (!activeTimerTask || sampleAvg === null) return;
    const next = tasks.map((t) =>
      t.id === activeTimerTask.id ? { ...t, standardTimeSec: sampleAvg } : t
    );
    onUpdateTasks(next);
  };

  const handleClearSamples = () => {
    if (!activeTimerTask) return;
    const next = tasks.map((t) =>
      t.id === activeTimerTask.id ? { ...t, samples: [] } : t
    );
    onUpdateTasks(next);
  };

  const handleFieldChange = (
    idx: number,
    field: keyof TaskItem,
    raw: string
  ) => {
    const next = tasks.map((t, i) => {
      if (i !== idx) return t;
      if (field === 'standardTimeSec') {
        const val = Number(raw);
        return { ...t, standardTimeSec: Number.isFinite(val) ? val : 0 };
      }
      if (field === 'predecessors') {
        const preds = raw
          .split(/[,;\s]+/)
          .map((p) => p.trim())
          .filter(Boolean);
        return { ...t, predecessors: preds };
      }
      if (field === 'id') {
        return { ...t, id: raw.trim() };
      }
      return { ...t, [field]: raw };
    });
    onUpdateTasks(next);
  };

  const handleAddTask = () => {
    const nextNum = tasks.length + 1;
    let newId = `T${nextNum}`;
    const existing = new Set(tasks.map((t) => t.id));
    let bump = nextNum;
    while (existing.has(newId)) {
      bump++;
      newId = `T${bump}`;
    }
    const defaultSkill = tasks[0]?.requiredSkill || 'General';
    onUpdateTasks([
      ...tasks,
      {
        id: newId,
        name: `New Task ${newId}`,
        standardTimeSec: 15,
        predecessors: tasks.length > 0 ? [tasks[tasks.length - 1].id] : [],
        requiredSkill: defaultSkill,
      },
    ]);
  };

  const handleDeleteTask = (id: string) => {
    const next = tasks
      .filter((t) => t.id !== id)
      .map((t) => ({
        ...t,
        predecessors: t.predecessors.filter((p) => p !== id),
      }));
    onUpdateTasks(next);
  };

  const handleCsvUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvErrors([]);
    setCsvSuccess(null);

    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? '');
      const parsed = parseTasksCsv(text);
      if (parsed.errors.length > 0) {
        setCsvErrors(parsed.errors);
      }
      if (parsed.tasks.length > 0) {
        onUpdateTasks(parsed.tasks);
        setCsvSuccess(`Imported ${parsed.tasks.length} tasks from ${file.name}.`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleDownloadTemplate = () => {
    const lines = [
      'id,name,standardTimeSec,predecessors,requiredSkill',
      ...tasks.map(
        (t) =>
          `${t.id},"${t.name.replace(/"/g, '""')}",${t.standardTimeSec},"${t.predecessors.join(';')}",${t.requiredSkill}`
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'flowbalance_tasks_template.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      {/* Live DAG Validation Banner */}
      {!validation.valid ? (
        <div
          role="alert"
          className="p-4 rounded-lg bg-red-50 border border-red-200 text-red-900 space-y-1.5"
        >
          <div className="flex items-center gap-2 font-semibold text-sm">
            <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" aria-hidden="true" />
            <span>DAG / Constraint Validation Blocked ({validation.issues.length} issue{validation.issues.length > 1 ? 's' : ''})</span>
          </div>
          <ul className="list-disc pl-6 text-xs space-y-0.5 text-red-800">
            {validation.issues.map((issue, idx) => (
              <li key={`${issue.code}-${idx}`}>{issue.message}</li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="px-4 py-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
            <span>
              <strong>DAG valid:</strong> {tasks.length} tasks verified acyclic with active skill coverage · Takt {formatSec(validation.taktTimeSec)}
            </span>
          </div>
          <button
            type="button"
            onClick={onOptimizeNow}
            className="text-emerald-900 font-semibold underline underline-offset-2 hover:text-emerald-700 whitespace-nowrap shrink-0"
          >
            Re-run Optimizer
          </button>
        </div>
      )}

      {/* Built-in Digital Stopwatch Panel */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          <div className="lg:col-span-5 space-y-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Built-in Time Study Stopwatch</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Tap Start and Stop during a floor observation to record cycle time samples and push the average into the task table.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="stopwatch-task-select" className="text-xs font-medium text-slate-700 shrink-0">
                Task:
              </label>
              <select
                id="stopwatch-task-select"
                value={timerTaskId}
                onChange={(e) => {
                  handleResetTimer();
                  setTimerTaskId(e.target.value);
                }}
                className="flex-1 min-w-0 px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                {tasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.id} · {t.name} ({formatSec(t.standardTimeSec)})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="lg:col-span-4 flex items-center gap-4">
            <div
              className="px-4 py-3 rounded-lg bg-slate-900 text-white font-mono tabular-nums text-3xl font-semibold tracking-tight min-w-[152px] text-center"
              aria-live="off"
              data-testid="stopwatch-display"
            >
              {formatClock(elapsedMs)}
            </div>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={handleToggleTimer}
                className={`px-4 py-2 text-xs font-semibold rounded-md flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  running
                    ? 'bg-red-700 hover:bg-red-800 text-white'
                    : 'bg-blue-700 hover:bg-blue-800 text-white'
                }`}
              >
                {running ? (
                  <>
                    <Square className="w-3.5 h-3.5" aria-hidden="true" />
                    Stop &amp; Log
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" aria-hidden="true" />
                    Start Timer
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleResetTimer}
                className="px-3 py-1.5 text-xs font-medium text-slate-600 border border-slate-300 rounded-md hover:bg-slate-50 flex items-center justify-center gap-1 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                Reset
              </button>
            </div>
          </div>

          <div className="lg:col-span-3 space-y-2 border-t lg:border-t-0 lg:border-l border-slate-200 pt-4 lg:pt-0 lg:pl-5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-600">
                Samples ({samples.length})
              </span>
              {samples.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearSamples}
                  className="text-slate-400 hover:text-red-700 text-xs"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-700 min-h-[20px]">
              {samples.length > 0 ? samples.map((s) => `${s.toFixed(1)}s`).join(', ') : 'No observations yet'}
            </div>
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                Avg: <strong className="text-slate-900">{sampleAvg !== null ? formatSec(sampleAvg) : '—'}</strong>
              </span>
              <button
                type="button"
                disabled={sampleAvg === null}
                onClick={handleApplyAvgToTask}
                className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              >
                Apply Avg
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Task Editor Table + CSV Import */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Task Table &amp; CSV Import</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Edit standard times, predecessor IDs (comma-separated), or required machine/skill tags inline.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={handleCsvUpload}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              Import CSV
            </button>
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Export Tasks CSV
            </button>
            <button
              type="button"
              onClick={handleAddTask}
              className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Add Task
            </button>
          </div>
        </div>

        {csvErrors.length > 0 && (
          <div className="px-5 py-3 bg-red-50 border-b border-red-200 text-xs text-red-800">
            {csvErrors.map((err, i) => (
              <div key={i}>{err}</div>
            ))}
          </div>
        )}
        {csvSuccess && (
          <div className="px-5 py-2.5 bg-emerald-50 border-b border-emerald-200 text-xs text-emerald-800">
            {csvSuccess}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[760px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-4 w-24">Task ID</th>
                <th className="py-2.5 px-4">Task Name</th>
                <th className="py-2.5 px-4 w-32 text-right">Std Time (s)</th>
                <th className="py-2.5 px-4 w-44">Predecessors</th>
                <th className="py-2.5 px-4 w-40">Required Skill</th>
                <th className="py-2.5 px-4 w-24 text-right">Samples</th>
                <th className="py-2.5 px-3 w-12 text-right">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {tasks.map((task, idx) => (
                <tr key={`${idx}-${task.id}`} className="hover:bg-slate-50/70 transition-colors">
                  <td className="py-2 px-4">
                    <input
                      type="text"
                      aria-label={`Task ID row ${idx + 1}`}
                      value={task.id}
                      onChange={(e) => handleFieldChange(idx, 'id', e.target.value)}
                      className="w-full px-2 py-1 font-mono font-semibold text-slate-900 bg-transparent border border-transparent hover:border-slate-300 focus:border-blue-600 focus:bg-white rounded outline-none"
                    />
                  </td>
                  <td className="py-2 px-4">
                    <input
                      type="text"
                      aria-label={`Task name for ${task.id}`}
                      value={task.name}
                      onChange={(e) => handleFieldChange(idx, 'name', e.target.value)}
                      className="w-full px-2 py-1 text-slate-900 bg-transparent border border-transparent hover:border-slate-300 focus:border-blue-600 focus:bg-white rounded outline-none"
                    />
                  </td>
                  <td className="py-2 px-4 text-right">
                    <input
                      type="number"
                      min="0.5"
                      step="0.5"
                      aria-label={`Standard time in seconds for ${task.id}`}
                      value={task.standardTimeSec}
                      onChange={(e) =>
                        handleFieldChange(idx, 'standardTimeSec', e.target.value)
                      }
                      className="w-24 px-2 py-1 text-right font-mono tabular-nums text-slate-900 bg-transparent border border-transparent hover:border-slate-300 focus:border-blue-600 focus:bg-white rounded outline-none"
                    />
                  </td>
                  <td className="py-2 px-4">
                    <input
                      type="text"
                      aria-label={`Predecessors for ${task.id}`}
                      placeholder="None"
                      value={task.predecessors.join(', ')}
                      onChange={(e) =>
                        handleFieldChange(idx, 'predecessors', e.target.value)
                      }
                      className="w-full px-2 py-1 font-mono text-slate-700 bg-transparent border border-transparent hover:border-slate-300 focus:border-blue-600 focus:bg-white rounded outline-none"
                    />
                  </td>
                  <td className="py-2 px-4">
                    <input
                      type="text"
                      aria-label={`Required skill for ${task.id}`}
                      value={task.requiredSkill}
                      onChange={(e) =>
                        handleFieldChange(idx, 'requiredSkill', e.target.value)
                      }
                      className="w-full px-2 py-1 text-slate-700 bg-transparent border border-transparent hover:border-slate-300 focus:border-blue-600 focus:bg-white rounded outline-none"
                    />
                  </td>
                  <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-500">
                    {task.samples && task.samples.length > 0 ? task.samples.length : '—'}
                  </td>
                  <td className="py-2 px-3 text-right">
                    <button
                      type="button"
                      onClick={() => handleDeleteTask(task.id)}
                      aria-label={`Delete task ${task.id}`}
                      className="p-1.5 text-slate-400 hover:text-red-700 rounded transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
