// Land Management: shared pieces — formats, status pills, clickable stat
// cards, small SVG charts (thin bars, hover tooltips, legends) and the
// land context every page reads (data, plants, settings, permissions).
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { LucideIcon } from 'lucide-react';
import { AlertTriangle, CheckCircle2, CircleDot, Clock, Info } from 'lucide-react';
import { cn } from '@/lib/utils';
import { fmtINR, todayIST } from '@/lib/format';
import { useCan } from '@/auth/AccessProvider';
import { useSites, usePeople } from '@/features/admin/api';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/misc';
import {
  M, useLandData, useLandSettings, DEFAULT_SETTINGS, parcelName,
  type InstStatus, type Installment, type Lease, type LandData, type LandSettings, type Owner, type Parcel,
} from '@/features/land/api';

/** DD-MM-YYYY. */
export function fmtDMY(d: string | null | undefined, fallback = '—') {
  if (!d) return fallback;
  const [y, m, day] = d.slice(0, 10).split('-');
  return y && m && day ? `${day}-${m}-${y}` : fallback;
}
export const inr = (n: unknown) => fmtINR(n);

// ---------------------------------------------------------------- status
export const INST_STATUS: Record<InstStatus, { label: string; cls: string; icon: LucideIcon }> = {
  paid: { label: 'Paid', cls: 'bg-green-50 text-green-700 ring-green-200', icon: CheckCircle2 },
  upcoming: { label: 'Upcoming', cls: 'bg-sky-50 text-sky-700 ring-sky-200', icon: Clock },
  due_soon: { label: 'Due soon', cls: 'bg-yellow-50 text-yellow-800 ring-yellow-300', icon: Clock },
  due_today: { label: 'Due today', cls: 'bg-orange-50 text-orange-700 ring-orange-300', icon: AlertTriangle },
  overdue: { label: 'Overdue', cls: 'bg-red-50 text-red-700 ring-red-200', icon: AlertTriangle },
  partially_paid: { label: 'Partially paid', cls: 'bg-violet-50 text-violet-700 ring-violet-200', icon: CircleDot },
  cancelled: { label: 'Cancelled', cls: 'bg-slate-100 text-slate-600 ring-slate-200', icon: Info },
};

function Pill({ cls, icon: Icon, children, title }: { cls: string; icon?: LucideIcon; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', cls)}>
      {Icon && <Icon className="h-3 w-3" />}{children}
    </span>
  );
}

/** An installment's status; a partly paid installment past its date also shows Overdue. */
export function StatusPill({ inst }: { inst: Pick<Installment, 'land_inst_state'> }) {
  const s = inst.land_inst_state;
  const meta = INST_STATUS[s.status];
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Pill cls={meta.cls} icon={meta.icon}>{meta.label}</Pill>
      {s.status === 'partially_paid' && s.overdue && <Pill cls={INST_STATUS.overdue.cls} icon={AlertTriangle}>Overdue</Pill>}
    </span>
  );
}
export function StatusKeyPill({ status }: { status: InstStatus }) {
  const meta = INST_STATUS[status];
  return <Pill cls={meta.cls} icon={meta.icon}>{meta.label}</Pill>;
}

const LEASE_CLS: Record<string, string> = {
  active: 'bg-green-50 text-green-700 ring-green-200', expired: 'bg-red-50 text-red-700 ring-red-200',
  renewed: 'bg-slate-100 text-slate-600 ring-slate-200', terminated: 'bg-slate-100 text-slate-600 ring-slate-200',
};
export function LeasePill({ lease }: { lease: Pick<Lease, 'status' | 'end_date'> }) {
  const d = lease.end_date ? Math.round((Date.parse(lease.end_date) - Date.parse(todayIST())) / 86_400_000) : null;
  if (lease.status === 'active' && d != null && d <= 90) {
    return <Pill cls="bg-orange-50 text-orange-700 ring-orange-300" icon={AlertTriangle}>Expires in {d} d</Pill>;
  }
  return <Pill cls={LEASE_CLS[lease.status] ?? LEASE_CLS.renewed}>{lease.status[0].toUpperCase() + lease.status.slice(1)}</Pill>;
}

export const PRIORITY: Record<string, { label: string; cls: string }> = {
  normal: { label: 'Normal', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
  medium: { label: 'Medium', cls: 'bg-yellow-50 text-yellow-800 ring-yellow-300' },
  high: { label: 'High', cls: 'bg-orange-50 text-orange-700 ring-orange-300' },
  critical: { label: 'Critical', cls: 'bg-red-50 text-red-700 ring-red-200' },
};
export function PriorityPill({ p }: { p: string }) {
  const m = PRIORITY[p] ?? PRIORITY.normal;
  return <Pill cls={m.cls}>{m.label}</Pill>;
}
export function BankPill({ status }: { status: string }) {
  return status === 'verified' ? <Pill cls="bg-green-50 text-green-700 ring-green-200" icon={CheckCircle2}>Verified</Pill>
    : status === 'rejected' ? <Pill cls="bg-red-50 text-red-700 ring-red-200" icon={AlertTriangle}>Rejected</Pill>
    : <Pill cls="bg-slate-100 text-slate-600 ring-slate-200">Not verified</Pill>;
}
export function MissingPill({ n }: { n: number }) {
  return n === 0 ? <Pill cls="bg-green-50 text-green-700 ring-green-200" icon={CheckCircle2}>Complete</Pill>
    : <Pill cls="bg-red-50 text-red-700 ring-red-200" icon={AlertTriangle}>{n} missing</Pill>;
}

// ---------------------------------------------------------------- stat card
const TONES: Record<string, string> = {
  orange: 'bg-orange-50 text-orange-600', blue: 'bg-sky-50 text-sky-600', green: 'bg-green-50 text-green-600',
  violet: 'bg-violet-50 text-violet-600', slate: 'bg-slate-100 text-slate-600', amber: 'bg-amber-50 text-amber-600', red: 'bg-red-50 text-red-600',
};
/** A dashboard number that opens the matching filtered list. */
export function LinkStat({ to, label, value, hint, icon: Icon, tone = 'orange', loading }: {
  to: string; label: string; value: ReactNode; hint?: ReactNode; icon?: LucideIcon; tone?: keyof typeof TONES; loading?: boolean;
}) {
  return (
    <Link to={to} className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Card className="h-full px-4 py-3 transition-shadow group-hover:shadow-md group-hover:ring-1 group-hover:ring-primary/30">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-muted-foreground sm:text-sm">{label}</p>
            {loading ? <Skeleton className="mt-1.5 h-7 w-20" />
              : <p className="tabular mt-0.5 text-xl font-bold tracking-tight text-foreground">{value}</p>}
            {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
          </div>
          {Icon && <div className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', TONES[tone])}><Icon className="h-[18px] w-[18px]" /></div>}
        </div>
      </Card>
    </Link>
  );
}

export function Panel({ title, action, children, className }: { title: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={cn('p-4', className)}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </Card>
  );
}

// ---------------------------------------------------------------- charts
// Series colours: slot 1 blue (paid / single series), slot 2 orange (outstanding).
const FILL = ['fill-[#257de0] dark:fill-[#338ced]', 'fill-[#f47230] dark:fill-[#e76624]'];
const SWATCH = ['bg-[#257de0] dark:bg-[#338ced]', 'bg-[#f47230] dark:bg-[#e76624]'];

export interface BarDatum { label: string; values: number[]; sub?: string; id?: string }

function Legend({ names }: { names: string[] }) {
  if (names.length < 2) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-3 text-xs text-muted-foreground">
      {names.map((n, i) => <span key={n} className="inline-flex items-center gap-1.5"><span className={cn('h-2.5 w-2.5 rounded-sm', SWATCH[i])} />{n}</span>)}
    </div>
  );
}

/** Vertical bars (one or two stacked series), thin, rounded tops, hover tooltip. */
export function BarChart({ data, series, height = 180, format = inr }: {
  data: BarDatum[]; series: string[]; height?: number; format?: (n: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.values.reduce((a, b) => a + b, 0)));
  const W = 100 / Math.max(data.length, 1);
  if (!data.length) return <p className="py-8 text-center text-sm text-muted-foreground">No data for this period.</p>;
  return (
    <div>
      <Legend names={series} />
      <div className="relative">
        <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="w-full" style={{ height }} role="img"
             aria-label={`${series.join(' and ')} by ${data.length} periods`} onMouseLeave={() => setHover(null)}>
          {[0.25, 0.5, 0.75, 1].map((g) => (
            <line key={g} x1="0" x2="100" y1={height - g * (height - 4)} y2={height - g * (height - 4)} className="stroke-border" strokeWidth="0.5" vectorEffect="non-scaling-stroke" />
          ))}
          {data.map((d, i) => {
            const bw = Math.min(W * 0.6, 6);
            const x = i * W + (W - bw) / 2;
            let y = height;
            return (
              <g key={d.label} onMouseEnter={() => setHover(i)}>
                <rect x={i * W} y={0} width={W} height={height} fill="transparent" />
                {d.values.map((v, s) => {
                  const h = (v / max) * (height - 4);
                  y -= h;
                  const top = s === d.values.length - 1 || d.values.slice(s + 1).every((x2) => !x2);
                  return h > 0 ? <rect key={s} x={x} y={y + (s > 0 ? 0 : 0)} width={bw} height={Math.max(h - (s > 0 ? 1 : 0), 0.5)}
                    rx={top ? 1 : 0} className={cn(FILL[s], hover != null && hover !== i && 'opacity-50')} /> : null;
                })}
              </g>
            );
          })}
        </svg>
        {hover != null && (
          <div className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-md"
               style={{ left: `${(hover + 0.5) * W}%` }}>
            <div className="font-medium">{data[hover].label}</div>
            {data[hover].values.map((v, s) => (
              <div key={s} className="flex items-center gap-1.5 tabular"><span className={cn('h-2 w-2 rounded-sm', SWATCH[s])} />{series[s]}: {format(v)}</div>
            ))}
            {data[hover].sub && <div className="text-muted-foreground">{data[hover].sub}</div>}
          </div>
        )}
      </div>
      <div className="mt-1 flex text-[10px] text-muted-foreground">
        {data.map((d, i) => <span key={d.label} className="truncate text-center" style={{ width: `${W}%` }}>{data.length > 12 && i % 2 ? '' : d.label}</span>)}
      </div>
    </div>
  );
}

/** Horizontal bars, one row per item (e.g. plants), one or two stacked series. */
export function HBarChart({ data, series, format = inr, onClick }: {
  data: BarDatum[]; series: string[]; format?: (n: number) => string; onClick?: (idOrLabel: string) => void;
}) {
  const max = Math.max(1, ...data.map((d) => d.values.reduce((a, b) => a + b, 0)));
  if (!data.length) return <p className="py-8 text-center text-sm text-muted-foreground">Nothing to show yet.</p>;
  return (
    <div>
      <Legend names={series} />
      <div className="space-y-2">
        {data.map((d) => (
          <button type="button" key={d.id ?? d.label} onClick={() => onClick?.(d.id ?? d.label)} disabled={!onClick}
                  className="group block w-full text-left disabled:cursor-default"
                  title={`${d.label}: ${d.values.map((v, i) => `${series[i]} ${format(v)}`).join(', ')}`}>
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="truncate font-medium group-enabled:group-hover:underline">{d.label}</span>
              <span className="tabular shrink-0 text-muted-foreground">{d.values.map((v) => format(v)).join(' / ')}</span>
            </div>
            <div className="mt-1 flex h-2 gap-[2px] overflow-hidden rounded bg-muted">
              {d.values.map((v, i) => v > 0 && <div key={i} className={cn('h-full first:rounded-l last:rounded-r', SWATCH[i])} style={{ width: `${(v / max) * 100}%` }} />)}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- context
export function useLand() {
  const can = {
    dashboard: useCan(M.dashboard), records: useCan(M.records), owners: useCan(M.owners), leases: useCan(M.leases),
    documents: useCan(M.documents), rent: useCan(M.rent), calendar: useCan(M.calendar), reminders: useCan(M.reminders),
    reports: useCan(M.reports), settings: useCan(M.settings), sensitive: useCan(M.sensitive),
  };
  const data = useLandData(can.rent.view);
  const sites = useSites();
  const people = usePeople();
  const settingsQ = useLandSettings();
  const settings: LandSettings = settingsQ.data ?? DEFAULT_SETTINGS;
  const d: LandData = data.data ?? { parcels: [], owners: [], leases: [], installments: [], payments: [], presence: [], missing: [] };
  const maps = useMemo(() => {
    const parcel = new Map(d.parcels.map((p) => [p.id, p]));
    const owner = new Map(d.owners.map((o) => [o.id, o]));
    const lease = new Map(d.leases.map((l) => [l.id, l]));
    const site = new Map((sites.data ?? []).map((s) => [s.id, s]));
    const person = new Map((people.data ?? []).map((p) => [p.id, p]));
    const instsByLease = new Map<string, Installment[]>();
    for (const i of d.installments) {
      if (!instsByLease.has(i.lease_id)) instsByLease.set(i.lease_id, []);
      instsByLease.get(i.lease_id)!.push(i);
    }
    return { parcel, owner, lease, site, person, instsByLease };
  }, [d, sites.data, people.data]);
  const siteName = (id: string | null | undefined) => (id && maps.site.get(id)?.name) || '—';
  const leaseTitle = (l: Lease | undefined) => {
    if (!l) return '—';
    const o: Owner | undefined = maps.owner.get(l.owner_id);
    const p: Parcel | undefined = maps.parcel.get(l.parcel_id);
    return `${o?.name ?? 'Landowner'} · ${parcelName(p)}${l.agreement_no ? ` · ${l.agreement_no}` : ''}`;
  };
  /** Plants that have land, or all plants for people who may add land. */
  const plants = useMemo(() => {
    const withLand = new Set([...d.parcels.map((p) => p.site_id), ...d.owners.map((o) => o.site_id)]);
    return (sites.data ?? []).filter((s) => withLand.has(s.id) || can.records.create).sort((a, b) => a.name.localeCompare(b.name));
  }, [sites.data, d, can.records.create]);
  return {
    can, q: data, d, settings, maps, siteName, leaseTitle, plants, people: people.data ?? [],
    loading: data.isLoading || sites.isLoading,
  };
}
export type LandCtx = ReturnType<typeof useLand>;

export const ALL = 'all';
export function plantOptions(ctx: LandCtx, all = 'All plants'): [string, string][] {
  return [[ALL, all], ...ctx.plants.map((s) => [s.id, s.code ? `${s.name} (${s.code})` : s.name] as [string, string])];
}
