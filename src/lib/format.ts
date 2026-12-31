export function formatInr(amount: number): string {
  const abs = Math.abs(Math.round(amount));
  const formatted = new Intl.NumberFormat('en-IN').format(abs);
  return amount < 0 ? `-₹${formatted}` : `₹${formatted}`;
}

export function formatSec(sec: number): string {
  return `${Number.isFinite(sec) ? sec.toFixed(1) : '0.0'}s`;
}

export function formatPct(pct: number): string {
  return `${Number.isFinite(pct) ? pct.toFixed(1) : '0.0'}%`;
}

export function formatClock(ms: number): string {
  const totalTenths = Math.floor(ms / 100);
  const tenths = totalTenths % 10;
  const totalSec = Math.floor(totalTenths / 10);
  const secs = totalSec % 60;
  const mins = Math.floor(totalSec / 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

/** Distinct, WCAG-friendly industrial palette for station badges & DAG nodes */
export const STATION_COLORS: string[] = [
  '#1d4ed8', // Cobalt Blue
  '#0f766e', // Deep Teal
  '#6d28d9', // Indigo Violet
  '#c2410c', // Burnt Orange
  '#0369a1', // Steel Cyan
  '#4d7c0f', // Olive Green
  '#a21caf', // Plum
  '#334155', // Slate
];

export function getStationColor(index: number): string {
  return STATION_COLORS[index % STATION_COLORS.length];
}

/** Distinct task segment tints inside Yamazumi bars (muted industrial tones) */
export const SEGMENT_FILLS: string[] = [
  '#1d4ed8',
  '#3b82f6',
  '#0f766e',
  '#14b8a6',
  '#475569',
  '#64748b',
];

export const STATUS_META = {
  balanced: {
    label: 'OK',
    longLabel: 'Balanced',
    text: 'text-emerald-800',
    bg: 'bg-emerald-50',
    border: 'border-emerald-200',
    bar: '#15803d',
  },
  near_limit: {
    label: 'Near',
    longLabel: 'Near Limit',
    text: 'text-amber-800',
    bg: 'bg-amber-50',
    border: 'border-amber-200',
    bar: '#b45309',
  },
  bottleneck: {
    label: 'Over',
    longLabel: 'Bottleneck',
    text: 'text-red-800',
    bg: 'bg-red-50',
    border: 'border-red-200',
    bar: '#b91c1c',
  },
  idle: {
    label: 'Idle',
    longLabel: 'Standby',
    text: 'text-slate-600',
    bg: 'bg-slate-100',
    border: 'border-slate-200',
    bar: '#94a3b8',
  },
  offline: {
    label: 'Off',
    longLabel: 'Offline',
    text: 'text-slate-500',
    bg: 'bg-slate-100',
    border: 'border-slate-300',
    bar: '#cbd5e1',
  },
} as const;
