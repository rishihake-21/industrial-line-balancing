import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, RotateCcw } from 'lucide-react';
import { formatSec, getStationColor } from '../lib/format';
import {
  computeTaskMetrics,
  evaluateAssignment,
  validateManualAssignment,
} from '../lib/solver';
import type { ShiftConfig, StationConfig, TaskItem } from '../lib/types';

interface PrecedenceDagProps {
  tasks: TaskItem[];
  stations: StationConfig[];
  shift: ShiftConfig;
  assignments: Record<string, string>;
  onApplyManualAssignment: (nextAssignments: Record<string, string>) => void;
}

interface LayoutNode {
  task: TaskItem;
  col: number;
  row: number;
  x: number;
  y: number;
}

const NODE_W = 148;
const NODE_H = 70;
const COL_GAP = 40;
const ROW_GAP = 22;
const PAD_X = 24;
const PAD_Y = 24;

export function PrecedenceDag({
  tasks,
  stations,
  shift,
  assignments,
  onApplyManualAssignment,
}: PrecedenceDagProps) {
  const [selectedTaskId, setSelectedTaskId] = useState<string>(tasks[0]?.id ?? '');
  const [draftAssignments, setDraftAssignments] = useState<Record<string, string> | null>(null);
  const [dagScale, setDagScale] = useState<'actual' | 'fit'>('actual');

  const activeAssignments = draftAssignments ?? assignments;
  const stationIdxMap = useMemo(
    () => new Map(stations.map((s, i) => [s.id, i])),
    [stations]
  );
  const stationMap = useMemo(
    () => new Map(stations.map((s) => [s.id, s])),
    [stations]
  );

  const layout = useMemo(() => {
    const { depth } = computeTaskMetrics(tasks);
    const cols = new Map<number, TaskItem[]>();
    let maxCol = 0;
    for (const t of tasks) {
      const c = depth.get(t.id) ?? 0;
      if (c > maxCol) maxCol = c;
      const list = cols.get(c) || [];
      list.push(t);
      cols.set(c, list);
    }

    const maxRows = Math.max(1, ...Array.from(cols.values()).map((arr) => arr.length));
    const totalHeight = Math.max(
      260,
      PAD_Y * 2 + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP
    );
    const totalWidth = Math.max(
      760,
      PAD_X * 2 + (maxCol + 1) * NODE_W + maxCol * COL_GAP
    );

    const nodes: LayoutNode[] = [];
    const nodeMap = new Map<string, LayoutNode>();

    for (let c = 0; c <= maxCol; c++) {
      const colTasks = (cols.get(c) || []).sort((a, b) => a.id.localeCompare(b.id));
      const colHeight =
        colTasks.length * NODE_H + Math.max(0, colTasks.length - 1) * ROW_GAP;
      const startY = (totalHeight - colHeight) / 2;

      colTasks.forEach((task, r) => {
        const node: LayoutNode = {
          task,
          col: c,
          row: r,
          x: PAD_X + c * (NODE_W + COL_GAP),
          y: startY + r * (NODE_H + ROW_GAP),
        };
        nodes.push(node);
        nodeMap.set(task.id, node);
      });
    }

    const edges: Array<{ from: LayoutNode; to: LayoutNode; id: string }> = [];
    for (const t of tasks) {
      const toNode = nodeMap.get(t.id);
      if (!toNode) continue;
      for (const p of t.predecessors) {
        const fromNode = nodeMap.get(p);
        if (!fromNode) continue;
        edges.push({ from: fromNode, to: toNode, id: `${p}->${t.id}` });
      }
    }

    return { nodes, nodeMap, edges, totalWidth, totalHeight };
  }, [tasks]);

  const violations = useMemo(
    () => validateManualAssignment(tasks, stations, shift, activeAssignments),
    [tasks, stations, shift, activeAssignments]
  );

  const previewEval = useMemo(
    () => evaluateAssignment(tasks, stations, shift, activeAssignments),
    [tasks, stations, shift, activeAssignments]
  );

  const violatingTaskIds = useMemo(
    () => new Set(violations.map((v) => v.taskId)),
    [violations]
  );

  const selectedTask = tasks.find((t) => t.id === selectedTaskId) ?? tasks[0];
  const selectedStationId = selectedTask ? activeAssignments[selectedTask.id] : '';

  const handleOverrideStation = (taskId: string, newStationId: string) => {
    const next = { ...activeAssignments, [taskId]: newStationId };
    setDraftAssignments(next);
  };

  const handleCommitOverride = () => {
    if (!draftAssignments) return;
    onApplyManualAssignment(draftAssignments);
    setDraftAssignments(null);
  };

  const handleResetOverride = () => {
    setDraftAssignments(null);
  };

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-4 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Precedence Graph (DAG)</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Click any task node to inspect predecessors, station assignment, and test manual overrides live.
              {dagScale === 'actual' ? ' Scroll horizontally to inspect full sequence.' : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              {stations.map((st, idx) => (
                <span key={st.id} className="flex items-center gap-1.5 text-slate-700">
                  <span
                    className="w-2.5 h-2.5 rounded-sm inline-block"
                    style={{ backgroundColor: st.active ? getStationColor(idx) : '#94a3b8' }}
                    aria-hidden="true"
                  />
                  <span className="font-mono font-medium">{st.id}</span>
                  {!st.active && <span className="text-slate-400">(off)</span>}
                </span>
              ))}
            </div>
            <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-md" role="group" aria-label="DAG zoom level">
              <button
                type="button"
                onClick={() => setDagScale('actual')}
                className={`px-2 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 ${
                  dagScale === 'actual' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                100%
              </button>
              <button
                type="button"
                onClick={() => setDagScale('fit')}
                className={`px-2 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 ${
                  dagScale === 'fit' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Fit All
              </button>
            </div>
          </div>
        </div>

        <div className="overflow-x-auto border border-slate-100 rounded-md bg-slate-50/60">
          <svg
            viewBox={`0 0 ${layout.totalWidth} ${layout.totalHeight}`}
            width={dagScale === 'actual' ? layout.totalWidth : undefined}
            height={dagScale === 'actual' ? layout.totalHeight : undefined}
            className={dagScale === 'actual' ? 'block h-auto' : 'w-full min-w-[780px] h-auto'}
            role="img"
            aria-label="Precedence Directed Acyclic Graph"
          >
            <defs>
              <marker
                id="dag-arrow"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#94a3b8" />
              </marker>
              <marker
                id="dag-arrow-active"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#1d4ed8" />
              </marker>
              <marker
                id="dag-arrow-error"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#b91c1c" />
              </marker>
            </defs>

            {/* Precedence Edges */}
            {layout.edges.map(({ from, to, id }) => {
              const x1 = from.x + NODE_W;
              const y1 = from.y + NODE_H / 2;
              const x2 = to.x;
              const y2 = to.y + NODE_H / 2;
              const dx = Math.max(24, (x2 - x1) * 0.5);

              const fromIdx = stationIdxMap.get(activeAssignments[from.task.id]) ?? -1;
              const toIdx = stationIdxMap.get(activeAssignments[to.task.id]) ?? -1;
              const isViolatingEdge = fromIdx !== -1 && toIdx !== -1 && fromIdx > toIdx;
              const isRelated =
                selectedTask &&
                (from.task.id === selectedTask.id || to.task.id === selectedTask.id);

              const stroke = isViolatingEdge
                ? '#b91c1c'
                : isRelated
                ? '#1d4ed8'
                : '#cbd5e1';
              const markerEnd = isViolatingEdge
                ? 'url(#dag-arrow-error)'
                : isRelated
                ? 'url(#dag-arrow-active)'
                : 'url(#dag-arrow)';

              return (
                <path
                  key={id}
                  d={`M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isViolatingEdge || isRelated ? 2.2 : 1.4}
                  strokeDasharray={isViolatingEdge ? '5 3' : undefined}
                  markerEnd={markerEnd}
                />
              );
            })}

            {/* Task Nodes */}
            {layout.nodes.map(({ task, x, y }) => {
              const sId = activeAssignments[task.id];
              const sIdx = stationIdxMap.get(sId) ?? -1;
              const st = stationMap.get(sId);
              const badgeColor =
                sIdx >= 0 && st?.active ? getStationColor(sIdx) : '#94a3b8';
              const isSelected = selectedTask?.id === task.id;
              const hasViolation = violatingTaskIds.has(task.id);

              return (
                <g
                  key={task.id}
                  transform={`translate(${x}, ${y})`}
                  className="cursor-pointer"
                  onClick={() => setSelectedTaskId(task.id)}
                >
                  <rect
                    width={NODE_W}
                    height={NODE_H}
                    rx={6}
                    fill="#ffffff"
                    stroke={
                      hasViolation
                        ? '#b91c1c'
                        : isSelected
                        ? '#1d4ed8'
                        : '#cbd5e1'
                    }
                    strokeWidth={isSelected || hasViolation ? 2 : 1}
                  />
                  {/* Top metadata row: task ID + assigned station tag */}
                  <text
                    x={10}
                    y={19}
                    className="fill-slate-900 text-[11px] font-mono font-semibold"
                  >
                    {task.id}
                  </text>
                  <rect
                    x={NODE_W - 40}
                    y={8}
                    width={31}
                    height={16}
                    rx={3}
                    fill={badgeColor}
                  />
                  <text
                    x={NODE_W - 24.5}
                    y={19}
                    textAnchor="middle"
                    className="fill-white text-[9.5px] font-mono font-semibold"
                  >
                    {sId || '—'}
                  </text>

                  {/* Task name */}
                  <text
                    x={10}
                    y={38}
                    className="fill-slate-700 text-[10.5px] font-medium"
                  >
                    {task.name.length > 20 ? `${task.name.slice(0, 19)}…` : task.name}
                  </text>

                  {/* Bottom unboxed metadata: time + skill */}
                  <text
                    x={10}
                    y={56}
                    className="fill-slate-500 text-[9.5px] font-mono tabular-nums"
                  >
                    {formatSec(task.standardTimeSec)} · {task.requiredSkill}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Manual Override Inspector */}
      {selectedTask && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5 space-y-2">
            <div className="text-xs font-medium text-slate-500">Selected Task Inspector</div>
            <h3 className="text-base font-semibold text-slate-900">
              {selectedTask.id} · {selectedTask.name}
            </h3>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 font-mono tabular-nums">
              <span>Std Time: {formatSec(selectedTask.standardTimeSec)}</span>
              <span aria-hidden="true">·</span>
              <span>Skill: {selectedTask.requiredSkill}</span>
              <span aria-hidden="true">·</span>
              <span>
                Predecessors:{' '}
                {selectedTask.predecessors.length > 0
                  ? selectedTask.predecessors.join(', ')
                  : 'None'}
              </span>
            </div>

            <div className="pt-3 flex flex-wrap items-center gap-3">
              <label
                htmlFor="manual-station-select"
                className="text-xs font-medium text-slate-700"
              >
                Test Move to Station:
              </label>
              <select
                id="manual-station-select"
                value={selectedStationId}
                onChange={(e) => handleOverrideStation(selectedTask.id, e.target.value)}
                className="px-3 py-1.5 text-xs font-medium border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                {stations.map((s) => {
                  const hasSkill = !selectedTask.requiredSkill || s.skills.includes(selectedTask.requiredSkill);
                  return (
                    <option key={s.id} value={s.id}>
                      {s.name} — {s.operatorName}
                      {!s.active ? ' (Offline)' : ''}
                      {!hasSkill ? ' (Missing skill)' : ''}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          <div className="lg:col-span-7 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="text-xs font-medium text-slate-500">
                Constraint Verification
                {draftAssignments ? ' (Draft Override Preview)' : ' (Active Plan)'}
              </div>
              <div className="text-xs font-mono tabular-nums text-slate-600">
                Peak: <span className="font-semibold text-slate-900">{formatSec(previewEval.kpis.cycleTimeMaxSec)}</span> · Eff:{' '}
                <span className="font-semibold text-slate-900">{previewEval.kpis.lineEfficiencyPct.toFixed(1)}%</span>
              </div>
            </div>

            {violations.length === 0 ? (
              <div className="flex items-start gap-2.5 p-3 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" aria-hidden="true" />
                <div>
                  <span className="font-semibold">All constraints satisfied.</span> No precedence, skill, offline, or Takt Time violations detected for this assignment.
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                {violations.slice(0, 5).map((v, i) => (
                  <div
                    key={`${v.type}-${v.taskId}-${i}`}
                    className="flex items-start gap-2.5 p-2.5 rounded-md bg-red-50 border border-red-200 text-red-900 text-xs"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
                    <span>
                      <strong className="font-semibold">{v.type}:</strong> {v.message}
                    </span>
                  </div>
                ))}
                {violations.length > 5 && (
                  <p className="text-xs text-red-700">
                    + {violations.length - 5} more violation(s) detected.
                  </p>
                )}
              </div>
            )}

            {draftAssignments && (
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleCommitOverride}
                  className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  Apply Manual Override
                </button>
                <button
                  type="button"
                  onClick={handleResetOverride}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  Discard Draft
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
