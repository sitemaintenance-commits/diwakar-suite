// Land Management: the pages. Every page reads the land context (data the
// person may see, settings, permissions) and shows one view of it; the
// numbers on the dashboard open the matching filtered list.
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import {
  AlertTriangle, BellRing, CalendarDays, ChevronLeft, ChevronRight, Contact, FileWarning, FolderOpen, IndianRupee,
  LandPlot, LayoutDashboard, Loader2, Mail, Plus, Ruler, ScrollText, Settings, Timer, Wallet, X,
} from 'lucide-react';
import { errorMessage } from '@/lib/errors';
import { fmtNumber, todayIST } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorState, Field, PageHeader } from '@/components/common';
import { FilterSelect } from '@/features/admin/users/UsersPage';
import { useRoles } from '@/features/admin/api';
import {
  AREA_UNIT, OWNERSHIP, acres, addDays, annualRent, categoryLabel, daysUntil, docCategories, finYear, parcelName,
  saveSettings, sendQueuedEmails, useLandRefresh, type LandSettings,
} from '@/features/land/api';
import {
  ActivityPanel, DocumentsPanel, LeasesPanel, OwnersPanel, ParcelsPanel, RemindersPanel, RentPanel,
} from '@/features/land/panels';
import { ParcelDialog } from '@/features/land/forms';
import {
  ALL, BarChart, HBarChart, LeasePill, LinkStat, Panel, StatusKeyPill, fmtDMY, inr, plantOptions, useLand, type LandCtx,
} from '@/features/land/ui';

function Shell({ ctx, children }: { ctx: LandCtx; children: React.ReactNode }) {
  if (ctx.q.error) return <ErrorState message={errorMessage(ctx.q.error)} onRetry={() => void ctx.q.refetch()} />;
  return <>{children}</>;
}

// ---------------------------------------------------------------- figures
function useFigures(ctx: LandCtx, siteId: string | null) {
  return useMemo(() => {
    const today = todayIST();
    const fy = finYear(today);
    const inSite = <T extends { site_id: string }>(x: T) => !siteId || x.site_id === siteId;
    const parcels = ctx.d.parcels.filter(inSite);
    const owners = ctx.d.owners.filter(inSite);
    const leases = ctx.d.leases.filter(inSite);
    const active = leases.filter((l) => l.status === 'active');
    const insts = ctx.d.installments.filter(inSite);
    const pays = ctx.d.payments.filter((p) => inSite(p) && !p.deleted_at && p.approval_status !== 'rejected');
    const soon = ctx.settings.due_soon_days;
    const overdue = insts.filter((i) => i.land_inst_state.balance > 0 && i.land_inst_state.days < 0);
    const dueSoon = insts.filter((i) => i.land_inst_state.balance > 0 && i.land_inst_state.days >= 0 && i.land_inst_state.days <= soon);
    const expiring = active.filter((l) => { const d = daysUntil(l.end_date); return d != null && d >= 0 && d <= 180; });
    const missing = ctx.d.missing.filter(inSite);
    return {
      today, fy, parcels, owners, leases, active, insts, pays, overdue, dueSoon, expiring, missing,
      area: parcels.reduce((s, p) => s + acres(p), 0),
      annual: active.reduce((s, l) => s + annualRent(l), 0),
      paidFy: pays.filter((p) => finYear(p.paid_on) === fy).reduce((s, p) => s + Number(p.amount), 0),
      outstanding: insts.filter((i) => i.due_date <= today).reduce((s, i) => s + Number(i.land_inst_state.balance), 0),
      overdueAmt: overdue.reduce((s, i) => s + Number(i.land_inst_state.balance), 0),
      soonAmt: dueSoon.reduce((s, i) => s + Number(i.land_inst_state.balance), 0),
    };
  }, [ctx.d, ctx.settings.due_soon_days, siteId]);
}

function StatGrid({ ctx, f, siteId }: { ctx: LandCtx; f: ReturnType<typeof useFigures>; siteId: string | null }) {
  const base = siteId ? `/land/plant/${siteId}?tab=` : null;
  const to = (page: string, tab: string, q = '') => (base ? `${base}${tab}${q ? `&${q}` : ''}` : `/land/${page}${q ? `?${q}` : ''}`);
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
      <LinkStat to={to('records', 'land')} label="Land parcels" value={fmtNumber(f.parcels.length)} icon={LandPlot} tone="orange" loading={ctx.loading} />
      <LinkStat to={to('records', 'land')} label="Total land area" value={`${fmtNumber(f.area, 2)} acres`} hint="bigha at 0.625 acre" icon={Ruler} tone="slate" loading={ctx.loading} />
      <LinkStat to={to('owners', 'owners')} label="Landowners" value={fmtNumber(f.owners.length)} icon={Contact} tone="blue" loading={ctx.loading} />
      <LinkStat to={to('leases', 'leases', 'status=active')} label="Active leases" value={fmtNumber(f.active.length)} icon={ScrollText} tone="green" loading={ctx.loading} />
      {ctx.can.rent.view && <>
        <LinkStat to={to('leases', 'leases', 'status=active')} label="Annual rent payable" value={inr(f.annual)} hint="at today’s escalated rates" icon={Wallet} tone="violet" loading={ctx.loading} />
        <LinkStat to={to('rent', 'rent', 'view=history')} label={`Rent paid FY ${f.fy}`} value={inr(f.paidFy)} icon={IndianRupee} tone="green" loading={ctx.loading} />
        <LinkStat to={to('rent', 'rent', 'view=outstanding')} label="Outstanding" value={inr(f.outstanding)} hint="due and not paid" icon={AlertTriangle} tone="amber" loading={ctx.loading} />
        <LinkStat to={to('rent', 'rent', 'view=due_soon')} label={`Due in ${ctx.settings.due_soon_days} days`} value={inr(f.soonAmt)} hint={`${f.dueSoon.length} installment(s)`} icon={Timer} tone="amber" loading={ctx.loading} />
        <LinkStat to={to('rent', 'rent', 'view=overdue')} label="Overdue" value={inr(f.overdueAmt)} hint={`${f.overdue.length} installment(s)`} icon={AlertTriangle} tone="red" loading={ctx.loading} />
      </>}
      <LinkStat to={to('leases', 'leases', 'status=expiring')} label="Leases expiring" value={fmtNumber(f.expiring.length)} hint="in the next 180 days" icon={CalendarDays} tone="orange" loading={ctx.loading} />
      <LinkStat to={to('documents', 'documents', 'view=missing')} label="Missing documents" value={fmtNumber(f.missing.length)} hint="on active leases" icon={FileWarning} tone={f.missing.length ? 'red' : 'green'} loading={ctx.loading} />
    </div>
  );
}

function monthKey(d: string) { return d.slice(0, 7); }
function monthLabel(k: string) { const [y, m] = k.split('-'); return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]} ${y.slice(2)}`; }
function lastMonths(n: number) {
  const t = todayIST();
  const [y, m] = t.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => { const d = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1)); return d.toISOString().slice(0, 7); });
}

function Charts({ ctx, f, siteId }: { ctx: LandCtx; f: ReturnType<typeof useFigures>; siteId: string | null }) {
  const navigate = useNavigate();
  const months = lastMonths(12);
  const trend = months.map((k) => ({ label: monthLabel(k), values: [f.pays.filter((p) => monthKey(p.paid_on) === k).reduce((s, p) => s + Number(p.amount), 0)] }));
  const byPlant = useMemo(() => {
    const ids = [...new Set(f.leases.map((l) => l.site_id))];
    return ids.map((id) => ({
      id, label: ctx.siteName(id),
      values: [f.pays.filter((p) => p.site_id === id && finYear(p.paid_on) === f.fy).reduce((s, p) => s + Number(p.amount), 0),
               f.insts.filter((i) => i.site_id === id && i.due_date <= f.today).reduce((s, i) => s + Number(i.land_inst_state.balance), 0)],
    })).sort((a, b) => b.values[0] + b.values[1] - a.values[0] - a.values[1]);
  }, [f, ctx]); // eslint-disable-line react-hooks/exhaustive-deps
  const upcoming = f.insts.filter((i) => i.land_inst_state.balance > 0 && i.due_date <= addDays(f.today, 60)).slice(0, 12);
  const expiries = f.leases.filter((l) => l.status === 'active' && l.end_date).sort((a, b) => a.end_date!.localeCompare(b.end_date!)).slice(0, 8);
  const required = ctx.settings.required_docs;
  const docRows = required.map((cat) => {
    const missing = new Set(f.missing.filter((m) => m.category === cat).map((m) => m.lease_id));
    const n = f.active.length;
    return { label: categoryLabel(cat, ctx.settings), values: [n ? ((n - missing.size) / n) * 100 : 0] };
  });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {ctx.can.rent.view && <>
        <Panel title="Rent paid, last 12 months"><BarChart data={trend} series={['Paid']} /></Panel>
        <Panel title={siteId ? `Paid in FY ${f.fy} vs outstanding` : `Plants: paid in FY ${f.fy} vs outstanding`}>
          <HBarChart data={byPlant} series={['Paid', 'Outstanding']} onClick={siteId ? undefined : (id) => navigate(`/land/plant/${id}?tab=rent`)} />
        </Panel>
        <Panel title="Upcoming dues (60 days)" action={<Link to={siteId ? `/land/plant/${siteId}?tab=rent` : '/land/calendar'} className="text-xs text-primary hover:underline">Calendar</Link>}>
          {!upcoming.length ? <p className="py-6 text-center text-sm text-muted-foreground">Nothing due in the next 60 days.</p> : (
            <ul className="divide-y text-sm">
              {upcoming.map((i) => { const l = ctx.maps.lease.get(i.lease_id); return (
                <li key={i.id} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="min-w-0"><span className="tabular mr-2 text-muted-foreground">{fmtDMY(i.due_date)}</span>{ctx.maps.owner.get(l?.owner_id ?? '')?.name}{!siteId && <span className="text-xs text-muted-foreground"> · {ctx.siteName(i.site_id)}</span>}</span>
                  <span className="flex shrink-0 items-center gap-2"><span className="tabular font-medium">{inr(i.land_inst_state.balance)}</span><StatusKeyPill status={i.land_inst_state.status} /></span>
                </li>); })}
            </ul>
          )}
        </Panel>
      </>}
      <Panel title="Lease expiry timeline">
        {!expiries.length ? <p className="py-6 text-center text-sm text-muted-foreground">No active lease has an expiry date.</p> : (
          <ul className="space-y-2 text-sm">
            {expiries.map((l) => { const d = daysUntil(l.end_date)!; const pct = Math.max(2, Math.min(100, 100 - (d / 1825) * 100)); return (
              <li key={l.id}>
                <div className="flex items-center justify-between gap-2"><span className="truncate">{ctx.leaseTitle(l)}{!siteId && <span className="text-xs text-muted-foreground"> · {ctx.siteName(l.site_id)}</span>}</span><span className="flex shrink-0 items-center gap-2"><span className="tabular text-xs text-muted-foreground">{fmtDMY(l.end_date)}</span><LeasePill lease={l} /></span></div>
                <div className="mt-1 h-1.5 rounded bg-muted" title={`${d} days left`}><div className={cn('h-full rounded', d <= 90 ? 'bg-orange-500' : 'bg-[#257de0]')} style={{ width: `${pct}%` }} /></div>
              </li>); })}
          </ul>
        )}
        <p className="mt-2 text-xs text-muted-foreground">Bar fills as the expiry approaches (full = today; empty = 5+ years).</p>
      </Panel>
      <Panel title="Document completion (active leases)" action={<Link to={siteId ? `/land/plant/${siteId}?tab=documents&view=missing` : '/land/documents?view=missing'} className="text-xs text-primary hover:underline">Missing list</Link>}>
        <HBarChart data={docRows} series={['Complete']} format={(n) => `${Math.round(n)}%`} />
      </Panel>
    </div>
  );
}

export function LandDashboardPage() {
  const ctx = useLand();
  const f = useFigures(ctx, null);
  return (
    <Shell ctx={ctx}>
      <PageHeader icon={LayoutDashboard} title="Land Management" description="Land under every plant: leases, landowners, papers and rent." />
      <StatGrid ctx={ctx} f={f} siteId={null} />
      <div className="mt-4"><Charts ctx={ctx} f={f} siteId={null} /></div>
      <PlantCards ctx={ctx} />
    </Shell>
  );
}

function PlantCards({ ctx }: { ctx: LandCtx }) {
  const plants = ctx.plants.filter((s) => ctx.d.parcels.some((p) => p.site_id === s.id) || ctx.d.owners.some((o) => o.site_id === s.id));
  if (!plants.length) return null;
  return (
    <div className="mt-6">
      <h2 className="mb-2 text-sm font-semibold">Plants</h2>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {plants.map((s) => {
          const insts = ctx.d.installments.filter((i) => i.site_id === s.id);
          const od = insts.filter((i) => i.land_inst_state.balance > 0 && i.land_inst_state.days < 0).reduce((t, i) => t + Number(i.land_inst_state.balance), 0);
          const miss = ctx.d.missing.filter((m) => m.site_id === s.id).length;
          return (
            <Link key={s.id} to={`/land/plant/${s.id}`} className="block">
              <Card className="h-full p-4 transition-shadow hover:shadow-md">
                <div className="flex items-center justify-between"><b>{s.name}</b><span className="text-xs text-muted-foreground">{s.code}</span></div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-xs text-muted-foreground">
                  <span><b className="block text-base text-foreground">{ctx.d.parcels.filter((p) => p.site_id === s.id).length}</b>parcels</span>
                  <span><b className="block text-base text-foreground">{ctx.d.owners.filter((o) => o.site_id === s.id).length}</b>landowners</span>
                  <span><b className="block text-base text-foreground">{ctx.d.leases.filter((l) => l.site_id === s.id && l.status === 'active').length}</b>active leases</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-2 text-xs">
                  {ctx.can.rent.view && (od > 0 ? <span className="font-medium text-red-700">Overdue {inr(od)}</span> : <span className="text-green-700">No overdue rent</span>)}
                  {miss > 0 && <span className="text-red-700">{miss} paper(s) missing</span>}
                </div>
              </Card>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- list pages
export function LandRecordsPage() {
  const ctx = useLand();
  const [params] = useSearchParams();
  return (
    <Shell ctx={ctx}>
      <PageHeader icon={LandPlot} title="All Land Records" description="Every land parcel under every plant. Open a plant for its full land file." />
      <ParcelsPanel ctx={ctx} initialFilter={params.get('docs') ?? undefined} />
      <PlantCards ctx={ctx} />
    </Shell>
  );
}
export function LandOwnersPage() {
  const ctx = useLand();
  return <Shell ctx={ctx}><PageHeader icon={Contact} title="Landowners" description="Contact, ID proof and bank account. Full numbers are shown only to authorised people, and every view is logged." /><OwnersPanel ctx={ctx} /></Shell>;
}
export function LandLeasesPage() {
  const ctx = useLand();
  const [params] = useSearchParams();
  return <Shell ctx={ctx}><PageHeader icon={ScrollText} title="Lease Agreements" description="Terms, rent, escalation, expiry and renewals." /><LeasesPanel key={params.toString()} ctx={ctx} initialFilter={params.get('status') ?? undefined} /></Shell>;
}
export function LandDocumentsPage() {
  const ctx = useLand();
  const [params] = useSearchParams();
  return <Shell ctx={ctx}><PageHeader icon={FolderOpen} title="Document Register" description="Lease deeds, mauka muwana, survey reports, records, maps, NOCs and receipts — with versions and what is missing." /><DocumentsPanel key={params.toString()} ctx={ctx} initialFilter={params.get('view') ?? undefined} /></Shell>;
}
export function LandRentPage() {
  const ctx = useLand();
  const [params] = useSearchParams();
  return (
    <Shell ctx={ctx}>
      <PageHeader icon={IndianRupee} title="Rent Management" description="Upcoming, due today and overdue rent; record payments; full payment history." />
      <RentPanel key={params.toString()} ctx={ctx} leaseId={params.get('lease')} initialView={params.get('view') ?? (params.get('lease') ? 'outstanding' : undefined)} />
    </Shell>
  );
}
export function LandRemindersPage() {
  const ctx = useLand();
  const refresh = useLandRefresh();
  const [busy, setBusy] = useState(false);
  return (
    <Shell ctx={ctx}>
      <PageHeader icon={BellRing} title="Reminders & Notifications"
        description="Every reminder sent, to whom and how. Rent reminders go 30, 15 and 7 days before, on the due date and while overdue; lease reminders before expiry (change in Settings)."
        actions={ctx.can.reminders.create && (
          <Button variant="outline" disabled={busy} onClick={async () => {
            setBusy(true);
            try { const r = await sendQueuedEmails(); toast.success(`${r.sent} email(s) sent${r.failed ? `, ${r.failed} failed` : ''}`); await refresh(); }
            catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
          }}>{busy ? <Loader2 className="animate-spin" /> : <Mail />}Send queued emails now</Button>
        )} />
      <RemindersPanel ctx={ctx} />
    </Shell>
  );
}

// ---------------------------------------------------------------- plant
const PLANT_TABS: [string, string][] = [
  ['overview', 'Overview'], ['land', 'Land Details'], ['owners', 'Landowners'], ['leases', 'Lease Agreements'],
  ['documents', 'Documents'], ['rent', 'Rent & Payments'], ['reminders', 'Reminders'], ['activity', 'Activity History'],
];
export function LandPlantPage() {
  const { siteId = '' } = useParams();
  const ctx = useLand();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'overview';
  const f = useFigures(ctx, siteId);
  const site = ctx.maps.site.get(siteId);
  const [addLand, setAddLand] = useState(false);
  const tabs = PLANT_TABS.filter(([k]) => (k !== 'rent' || ctx.can.rent.view) && (k !== 'reminders' || ctx.can.reminders.view));
  if (!ctx.loading && !site) return <EmptyState icon={LandPlot} title="Plant not found" description="It does not exist or is not one of your plants." />;
  return (
    <Shell ctx={ctx}>
      <PageHeader icon={LandPlot} title={site ? `${site.name} — Land` : 'Plant land'}
        description={<Link to="/land/records" className="inline-flex items-center gap-1 hover:underline"><ChevronLeft className="h-3.5 w-3.5" />All land records</Link>}
        actions={ctx.can.records.create && <Button onClick={() => setAddLand(true)}><Plus />Add land</Button>} />
      <Tabs value={tab} onValueChange={(v) => setParams({ tab: v }, { replace: true })}>
        <TabsList className="mb-4 h-auto flex-wrap">{tabs.map(([k, l]) => <TabsTrigger key={k} value={k}>{l}</TabsTrigger>)}</TabsList>
        <TabsContent value="overview">
          <StatGrid ctx={ctx} f={f} siteId={siteId} />
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Panel title="Land">
              {!f.parcels.length ? <p className="text-sm text-muted-foreground">No land recorded.</p> : (
                <ul className="divide-y text-sm">{f.parcels.map((p) => (
                  <li key={p.id} className="flex justify-between gap-2 py-1.5"><span>{parcelName(p)}<span className="text-xs text-muted-foreground"> · {[p.village, p.tehsil].filter(Boolean).join(', ')}{p.ownership_type && ` · ${OWNERSHIP[p.ownership_type]}`}</span></span><span className="tabular shrink-0">{p.area ? `${p.area} ${AREA_UNIT[p.area_unit]}` : '—'}</span></li>
                ))}</ul>
              )}
            </Panel>
            <Panel title="Leases">
              {!f.leases.length ? <p className="text-sm text-muted-foreground">No lease recorded.</p> : (
                <ul className="divide-y text-sm">{f.leases.map((l) => (
                  <li key={l.id} className="flex items-center justify-between gap-2 py-1.5"><span className="min-w-0 truncate">{ctx.leaseTitle(l)}<span className="text-xs text-muted-foreground"> · {fmtDMY(l.start_date)} – {fmtDMY(l.end_date, 'open')}</span></span><LeasePill lease={l} /></li>
                ))}</ul>
              )}
            </Panel>
          </div>
          <div className="mt-4"><Charts ctx={ctx} f={f} siteId={siteId} /></div>
        </TabsContent>
        <TabsContent value="land"><ParcelsPanel ctx={ctx} siteId={siteId} /></TabsContent>
        <TabsContent value="owners"><OwnersPanel ctx={ctx} siteId={siteId} /></TabsContent>
        <TabsContent value="leases"><LeasesPanel ctx={ctx} siteId={siteId} initialFilter={params.get('status') ?? undefined} /></TabsContent>
        <TabsContent value="documents"><DocumentsPanel ctx={ctx} siteId={siteId} initialFilter={params.get('view') ?? undefined} /></TabsContent>
        <TabsContent value="rent"><RentPanel ctx={ctx} siteId={siteId} initialView={params.get('view') ?? undefined} /></TabsContent>
        <TabsContent value="reminders"><RemindersPanel ctx={ctx} siteId={siteId} /></TabsContent>
        <TabsContent value="activity"><ActivityPanel siteId={siteId} /></TabsContent>
      </Tabs>
      {addLand && <ParcelDialog ctx={ctx} parcel="new" siteId={siteId} onClose={() => setAddLand(false)} />}
    </Shell>
  );
}

// ---------------------------------------------------------------- calendar
export function LandCalendarPage() {
  const ctx = useLand();
  const [plant, setPlant] = useState(ALL);
  const [month, setMonth] = useState(todayIST().slice(0, 7));
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7; // Monday first
  const shift = (n: number) => setMonth(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7));
  const dues = ctx.d.installments.filter((i) => i.due_date.startsWith(month) && (plant === ALL || i.site_id === plant));
  const exp = ctx.d.leases.filter((l) => l.end_date?.startsWith(month) && l.status === 'active' && (plant === ALL || l.site_id === plant));
  const today = todayIST();
  const total = dues.reduce((s, i) => s + Number(i.amount), 0);
  const bal = dues.reduce((s, i) => s + Number(i.land_inst_state.balance), 0);
  return (
    <Shell ctx={ctx}>
      <PageHeader icon={CalendarDays} title="Rent Calendar" description="Rent due dates and lease expiries, month by month." />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <Button size="icon-sm" variant="outline" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft /></Button>
          <b className="w-36 text-center">{monthLabel(month).replace(/ (\d\d)$/, ' 20$1')}</b>
          <Button size="icon-sm" variant="outline" onClick={() => shift(1)} aria-label="Next month"><ChevronRight /></Button>
          <Button size="sm" variant="ghost" onClick={() => setMonth(today.slice(0, 7))}>Today</Button>
          <div className="min-w-[180px]"><FilterSelect value={plant} onChange={setPlant} options={plantOptions(ctx)} /></div>
          <span className="ml-auto text-sm text-muted-foreground">Due this month <b className="tabular text-foreground">{inr(total)}</b> · unpaid <b className="tabular text-foreground">{inr(bal)}</b></span>
        </div>
        <div className="grid grid-cols-7 border-b text-center text-xs font-medium text-muted-foreground">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="py-2">{d}</div>)}</div>
        <div className="grid grid-cols-7">
          {Array.from({ length: lead }, (_, i) => <div key={`l${i}`} className="min-h-24 border-b border-r bg-muted/30" />)}
          {Array.from({ length: days }, (_, i) => {
            const d = `${month}-${String(i + 1).padStart(2, '0')}`;
            const di = dues.filter((x) => x.due_date === d);
            const de = exp.filter((l) => l.end_date === d);
            return (
              <div key={d} className={cn('min-h-24 border-b border-r p-1.5 text-xs', d === today && 'bg-primary/5')}>
                <div className={cn('mb-1 font-medium', d === today && 'text-primary')}>{i + 1}</div>
                <div className="space-y-1">
                  {di.map((x) => { const l = ctx.maps.lease.get(x.lease_id); const st = x.land_inst_state.status; return (
                    <Link key={x.id} to={`/land/rent?lease=${x.lease_id}`} title={`${ctx.leaseTitle(l)} · ${inr(x.amount)}`}
                      className={cn('block truncate rounded px-1 py-0.5 ring-1 ring-inset',
                        st === 'paid' ? 'bg-green-50 text-green-700 ring-green-200' : st === 'overdue' ? 'bg-red-50 text-red-700 ring-red-200'
                        : st === 'partially_paid' ? 'bg-violet-50 text-violet-700 ring-violet-200' : st === 'due_today' ? 'bg-orange-50 text-orange-700 ring-orange-300'
                        : st === 'due_soon' ? 'bg-yellow-50 text-yellow-800 ring-yellow-300' : 'bg-sky-50 text-sky-700 ring-sky-200')}>
                      {inr(x.amount)} · {ctx.maps.owner.get(l?.owner_id ?? '')?.name}
                    </Link>); })}
                  {de.map((l) => <Link key={l.id} to="/land/leases?status=expiring" className="block truncate rounded bg-slate-800 px-1 py-0.5 text-white" title={ctx.leaseTitle(l)}>Lease ends · {ctx.maps.owner.get(l.owner_id)?.name}</Link>)}
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-2 p-3">{(['paid', 'upcoming', 'due_soon', 'due_today', 'overdue', 'partially_paid'] as const).map((s) => <StatusKeyPill key={s} status={s} />)}
          <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-white">Lease expiry</span></div>
      </Card>
    </Shell>
  );
}

// ---------------------------------------------------------------- settings
const parseDays = (s: string) => [...new Set(s.split(/[,\s]+/).filter(Boolean).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 400))].sort((a, b) => b - a);

export function LandSettingsPage() {
  const ctx = useLand();
  const roles = useRoles();
  const refresh = useLandRefresh();
  const [v, setV] = useState<LandSettings | null>(null);
  const s = v ?? ctx.settings;
  const [rentDays, setRentDays] = useState<string | null>(null);
  const [leaseDays, setLeaseDays] = useState<string | null>(null);
  const [newCat, setNewCat] = useState('');
  const [busy, setBusy] = useState(false);
  const edit = ctx.can.settings.edit;
  const up = (patch: Partial<LandSettings>) => setV({ ...s, ...patch });
  const cats = docCategories(s).filter((c) => c.key !== 'rent_receipt');
  const save = async () => {
    const next = { ...s, rent_days: rentDays != null ? parseDays(rentDays) : s.rent_days, lease_days: leaseDays != null ? parseDays(leaseDays) : s.lease_days };
    setBusy(true);
    try { await saveSettings(next); toast.success('Land settings saved'); setV(null); setRentDays(null); setLeaseDays(null); await refresh(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Shell ctx={ctx}>
      <PageHeader icon={Settings} title="Land Settings" description="Reminder schedule, who is reminded and how, payment approval and document categories."
        actions={edit && <Button onClick={() => void save()} disabled={busy}>{busy && <Loader2 className="animate-spin" />}Save settings</Button>} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Rent reminders">
          <div className="grid gap-3">
            <Field label="Days before the due date (0 = on the day)" hint="Separated by commas. Default 30, 15, 7, 0.">
              <Input disabled={!edit} value={rentDays ?? s.rent_days.join(', ')} onChange={(e) => setRentDays(e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="First overdue alert (days after)"><Input disabled={!edit} type="number" min="1" value={s.overdue_first} onChange={(e) => up({ overdue_first: Number(e.target.value) })} /></Field>
              <Field label="Then repeat every (days)" hint="0 = no repeats"><Input disabled={!edit} type="number" min="0" value={s.overdue_every} onChange={(e) => up({ overdue_every: Number(e.target.value) })} /></Field>
            </div>
            <Field label="Show as “Due soon” within (days)"><Input disabled={!edit} type="number" min="1" max="365" value={s.due_soon_days} onChange={(e) => up({ due_soon_days: Number(e.target.value) })} /></Field>
            <p className="text-xs text-muted-foreground">Priority: 30 days normal, 15 medium, 7 and on the day high, overdue critical. Reminders stop once paid in full and continue on part payment.</p>
          </div>
        </Panel>
        <Panel title="Lease expiry reminders">
          <Field label="Days before the expiry" hint="Default 180, 90, 60, 30, 7, 0.">
            <Input disabled={!edit} value={leaseDays ?? s.lease_days.join(', ')} onChange={(e) => setLeaseDays(e.target.value)} />
          </Field>
        </Panel>
        <Panel title="Who is reminded">
          <p className="mb-2 text-xs text-muted-foreground">People with these roles who can see the plant:</p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {(roles.data ?? []).filter((r) => r.is_active).map((r) => (
              <label key={r.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" disabled={!edit} checked={s.recipients.roles.includes(r.key)}
                  onChange={(e) => up({ recipients: { ...s.recipients, roles: e.target.checked ? [...s.recipients.roles, r.key] : s.recipients.roles.filter((k) => k !== r.key) } })} />
                {r.name}
              </label>
            ))}
          </div>
          <div className="mt-3 space-y-2">
            <label className="flex items-center justify-between gap-2 text-sm">The lease’s responsible person<Switch disabled={!edit} checked={s.recipients.responsible} onCheckedChange={(c) => up({ recipients: { ...s.recipients, responsible: c } })} /></label>
            <label className="flex items-center justify-between gap-2 text-sm">Super Admins<Switch disabled={!edit} checked={s.recipients.super_admins} onCheckedChange={(c) => up({ recipients: { ...s.recipients, super_admins: c } })} /></label>
          </div>
          <Field label="Also these people" className="mt-3">
            <FilterSelect value="__add__" onChange={(id) => id !== '__add__' && !s.recipients.users.includes(id) && up({ recipients: { ...s.recipients, users: [...s.recipients.users, id] } })}
              options={[['__add__', 'Add a person…'], ...ctx.people.map((p) => [p.id, p.full_name] as [string, string])]} />
          </Field>
          <div className="mt-2 flex flex-wrap gap-1.5">{s.recipients.users.map((id) => (
            <span key={id} className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">{ctx.maps.person.get(id)?.full_name ?? 'Unknown'}
              {edit && <button type="button" aria-label="Remove" onClick={() => up({ recipients: { ...s.recipients, users: s.recipients.users.filter((u) => u !== id) } })}><X className="h-3 w-3" /></button>}</span>
          ))}</div>
        </Panel>
        <Panel title="Channels and approval">
          <div className="space-y-2">
            <label className="flex items-center justify-between gap-2 text-sm">In-app notifications (bell, dashboard)<Switch disabled={!edit} checked={s.channels.in_app} onCheckedChange={(c) => up({ channels: { ...s.channels, in_app: c } })} /></label>
            <label className="flex items-center justify-between gap-2 text-sm">Email (company Gmail account)<Switch disabled={!edit} checked={s.channels.email} onCheckedChange={(c) => up({ channels: { ...s.channels, email: c } })} /></label>
            <p className="text-xs text-muted-foreground">WhatsApp is not connected to the Suite. It can be added later with a WhatsApp Business API provider.</p>
            <label className="flex items-center justify-between gap-2 pt-2 text-sm">Rent payments need approval (Management / Finance)<Switch disabled={!edit} checked={s.payment_approval} onCheckedChange={(c) => up({ payment_approval: c })} /></label>
          </div>
        </Panel>
        <Panel title="Documents" className="lg:col-span-2">
          <p className="mb-2 text-xs text-muted-foreground">Required papers (shown as missing when not filed on an active lease):</p>
          <div className="grid gap-1.5 sm:grid-cols-3">
            {cats.map((c) => (
              <label key={c.key} className="flex items-center gap-2 text-sm">
                <input type="checkbox" disabled={!edit} checked={s.required_docs.includes(c.key)}
                  onChange={(e) => up({ required_docs: e.target.checked ? [...s.required_docs, c.key] : s.required_docs.filter((k) => k !== c.key) })} />
                {c.label}
              </label>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-end gap-2">
            <Field label="Add a custom category" className="min-w-[240px] flex-1"><Input disabled={!edit} value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="e.g. Mutation order" /></Field>
            <Button variant="outline" disabled={!edit || newCat.trim().length < 3} onClick={() => {
              const key = `custom_${newCat.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40)}`;
              if (cats.some((c) => c.key === key)) return toast.error('That category exists.');
              up({ custom_doc_categories: [...s.custom_doc_categories, { key, label: newCat.trim() }] }); setNewCat('');
            }}><Plus />Add</Button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">{s.custom_doc_categories.map((c) => (
            <span key={c.key} className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">{c.label}
              {edit && <button type="button" aria-label="Remove" onClick={() => up({ custom_doc_categories: s.custom_doc_categories.filter((x) => x.key !== c.key), required_docs: s.required_docs.filter((k) => k !== c.key) })}><X className="h-3 w-3" /></button>}</span>
          ))}</div>
        </Panel>
      </div>
    </Shell>
  );
}
