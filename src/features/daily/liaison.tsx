// Technical & Liaisoning: each employee files today's daily report (up to
// 10 work items with key activities, status, remarks and timeline); the
// CCM sees everyone's reports and downloads them -- today's Excel,
// yesterday's snapshot picture, and the history by date.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileSpreadsheet, Handshake, ImageDown, Loader2, Save } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/errors';
import { exportXlsx, recordExport } from '@/lib/export';
import { shareImage, tableImage, type SnapColumn } from '@/lib/snapshot';
import { fmtDate, fmtDateTime, todayIST, yesterdayIST } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useAccess, useCan } from '@/auth/AccessProvider';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorState, PageHeader, TableSkeleton } from '@/components/common';

const MODULE = 'daily.liaison';
const ROWS = 10;

type Status = 'planned' | 'in_progress' | 'completed' | 'blocked';
const STATUS: Record<Status, { label: string; tone: 'secondary' | 'info' | 'success' | 'destructive' }> = {
  planned: { label: 'Planned', tone: 'secondary' },
  in_progress: { label: 'In progress', tone: 'info' },
  completed: { label: 'Completed', tone: 'success' },
  blocked: { label: 'Blocked', tone: 'destructive' },
};
const statusLabel = (s: string | null) => (s ? STATUS[s as Status]?.label ?? s : '');

interface Item {
  line_no: number;
  work_item: string | null;
  key_activities: string | null;
  status: Status | null;
  remarks: string | null;
  timeline: string | null;
}
interface Report {
  id: string;
  report_date: string;
  user_id: string;
  employee_name: string;
  employee_code: string | null;
  created_at: string;
  updated_at: string;
  items: Item[];
}
interface MyReport { date: string; can_file: boolean; default_name: string | null; report: Report | null }

const keys = {
  mine: ['liaison', 'mine'] as const,
  range: (from: string, to: string) => ['liaison', 'range', from, to] as const,
};

function useMyReport(enabled: boolean) {
  return useQuery({
    queryKey: keys.mine,
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('liaison_my_report');
      if (error) throw error;
      return data as MyReport;
    },
  });
}

async function fetchReports(from: string, to: string) {
  const { data, error } = await supabase.rpc('list_liaison_reports', { p_from: from, p_to: to });
  if (error) throw error;
  return data as { sees_all: boolean; reports: Report[] };
}
function useReports(from: string, to: string) {
  return useQuery({ queryKey: keys.range(from, to), queryFn: () => fetchReports(from, to) });
}

// ------------------------------------------------------------- downloads
type Line = { report: Report; item: Item };
const linesOf = (reports: Report[]): Line[] => reports.flatMap((report) => report.items.map((item) => ({ report, item })));

async function downloadExcel(date: string) {
  const { reports } = await fetchReports(date, date);
  await exportXlsx(MODULE, `technical-liaisoning-${date}`, linesOf(reports), [
    { header: 'Date', value: (l) => fmtDate(l.report.report_date), width: 13 },
    { header: 'Employee', value: (l) => l.report.employee_name, width: 22 },
    { header: 'No.', value: (l) => l.item.line_no, width: 5 },
    { header: 'Work item', value: (l) => l.item.work_item ?? '', width: 32 },
    { header: 'Key activities', value: (l) => l.item.key_activities ?? '', width: 48 },
    { header: 'Status', value: (l) => statusLabel(l.item.status), width: 13 },
    { header: 'Remarks', value: (l) => l.item.remarks ?? '', width: 36 },
    { header: 'Timeline', value: (l) => l.item.timeline ?? '', width: 16 },
  ], { sheet: 'Daily reports', title: ['TECHNICAL & LIAISONING — EMPLOYEE DAILY REPORT', `${fmtDate(date)} · ${reports.length} report(s)`] });
  return reports.length;
}

const SNAP: SnapColumn<Line>[] = [
  { header: 'Employee', width: 150, value: (l) => (l.item.line_no === 1 ? l.report.employee_name : '') },
  { header: 'No.', width: 44, value: (l) => String(l.item.line_no).padStart(2, '0') },
  { header: 'Work item', width: 220, value: (l) => l.item.work_item ?? '' },
  { header: 'Key activities', width: 330, value: (l) => l.item.key_activities ?? '' },
  { header: 'Status', width: 100, value: (l) => statusLabel(l.item.status) },
  { header: 'Remarks', width: 240, value: (l) => l.item.remarks ?? '' },
  { header: 'Timeline', width: 110, value: (l) => l.item.timeline ?? '' },
];

async function downloadSnapshot(date: string) {
  const { reports } = await fetchReports(date, date);
  const blob = await tableImage({
    title: 'TECHNICAL & LIAISONING',
    subtitle: `Employee daily report · ${fmtDate(date)} · ${reports.length} report(s)`,
    columns: SNAP,
    rows: linesOf(reports),
    empty: 'No reports filed for this day.',
  });
  await recordExport(MODULE, `Downloaded the ${date} Technical & Liaisoning snapshot`);
  return shareImage(blob, `technical-liaisoning-${date}.png`);
}

// ------------------------------------------------------------------ page
type View = 'entry' | 'today' | 'yesterday' | 'history';

export function TechnicalLiaisoningPage() {
  const can = useCan(MODULE);
  const [view, setView] = useState<View>(can.create ? 'entry' : 'today');
  const [historyDate, setHistoryDate] = useState(yesterdayIST());
  const [busy, setBusy] = useState<'excel' | 'snap' | null>(null);

  async function run(kind: 'excel' | 'snap', work: () => Promise<string>) {
    setBusy(kind);
    try {
      toast.success(await work());
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }
  const excel = (date: string) => run('excel', async () => `Excel for ${fmtDate(date)} downloaded (${await downloadExcel(date)} report(s)).`);
  const snap = (date: string) => run('snap', async () => `Snapshot for ${fmtDate(date)} downloaded${(await downloadSnapshot(date)) ? ' and copied' : ''}.`);

  return (
    <>
      <PageHeader
        icon={Handshake}
        title="Technical & Liaisoning"
        description="Employee daily report: work items, key activities, status, remarks and timeline."
        actions={can.export && (
          <>
            <Button variant="outline" disabled={busy !== null} onClick={() => void excel(todayIST())}>
              {busy === 'excel' ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />} Download Excel — today
            </Button>
            <Button variant="outline" disabled={busy !== null} onClick={() => void snap(yesterdayIST())}>
              {busy === 'snap' ? <Loader2 className="animate-spin" /> : <ImageDown />} Yesterday&apos;s snapshot
            </Button>
          </>
        )}
      />

      <Tabs value={view} onValueChange={(v) => setView(v as View)} className="mb-4">
        <TabsList>
          {can.create && <TabsTrigger value="entry">Entry</TabsTrigger>}
          <TabsTrigger value="today">Today</TabsTrigger>
          <TabsTrigger value="yesterday">Yesterday</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>
      </Tabs>

      {view === 'entry' && can.create && <EntryForm />}
      {view === 'today' && <DayReports date={todayIST()} />}
      {view === 'yesterday' && <DayReports date={yesterdayIST()} />}
      {view === 'history' && (
        <>
          <Card className="mb-4 flex flex-wrap items-end gap-3 p-4">
            <label className="grid gap-1 text-sm">
              <span className="text-xs font-medium text-muted-foreground">Report date</span>
              <Input type="date" value={historyDate} max={todayIST()} onChange={(e) => e.target.value && setHistoryDate(e.target.value)} className="h-9 w-44" />
            </label>
            {can.export && (
              <>
                <Button variant="outline" disabled={busy !== null} onClick={() => void excel(historyDate)}>
                  {busy === 'excel' ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />} Download Excel
                </Button>
                <Button variant="outline" disabled={busy !== null} onClick={() => void snap(historyDate)}>
                  {busy === 'snap' ? <Loader2 className="animate-spin" /> : <ImageDown />} Snapshot
                </Button>
              </>
            )}
          </Card>
          <DayReports date={historyDate} />
        </>
      )}
    </>
  );
}

// ----------------------------------------------------------------- entry
type FormRow = { work_item: string; key_activities: string; status: Status | ''; remarks: string; timeline: string };
const blankRow = (): FormRow => ({ work_item: '', key_activities: '', status: '', remarks: '', timeline: '' });

function EntryForm() {
  const { access } = useAccess();
  const qc = useQueryClient();
  const mine = useMyReport(true);
  const [name, setName] = useState('');
  const [rows, setRows] = useState<FormRow[]>(() => Array.from({ length: ROWS }, blankRow));
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Fill the form once per day's data, so a background refetch never wipes typing.
  const loadKey = mine.data ? `${mine.data.date}:${mine.data.report?.id ?? 'new'}` : null;
  if (mine.data && loadKey !== loadedFor) {
    setLoadedFor(loadKey);
    setName(mine.data.report?.employee_name ?? mine.data.default_name ?? access?.profile?.full_name ?? '');
    const next = Array.from({ length: ROWS }, blankRow);
    for (const it of mine.data.report?.items ?? []) {
      if (it.line_no >= 1 && it.line_no <= ROWS) {
        next[it.line_no - 1] = {
          work_item: it.work_item ?? '', key_activities: it.key_activities ?? '', status: it.status ?? '',
          remarks: it.remarks ?? '', timeline: it.timeline ?? '',
        };
      }
    }
    setRows(next);
  }

  const set = (i: number, patch: Partial<FormRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function save() {
    if (!name.trim()) return toast.error('Enter the employee name.');
    if (!rows.some((r) => r.work_item.trim() || r.key_activities.trim() || r.remarks.trim() || r.timeline.trim())) {
      return toast.error('Fill in at least one work item.');
    }
    setSaving(true);
    try {
      const { error } = await supabase.rpc('save_liaison_report', {
        p_employee_name: name,
        p_items: rows.map((r, i) => ({ line_no: i + 1, ...r })),
      });
      if (error) throw error;
      toast.success('Report saved. The CCM can see it now.');
      setLoadedFor(null);
      await qc.invalidateQueries({ queryKey: ['liaison'] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  if (mine.isLoading) return <Card><TableSkeleton rows={6} cols={5} /></Card>;
  if (mine.error || !mine.data) return <Card><ErrorState message={errorMessage(mine.error)} onRetry={() => mine.refetch()} /></Card>;
  const saved = mine.data.report;

  return (
    <Card className="overflow-hidden p-0">
      <div className="flex flex-wrap items-end justify-between gap-2 border-b px-5 py-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">Work tracking · Daily review</p>
          <h2 className="mt-0.5 text-lg font-bold tracking-tight sm:text-xl">Employee daily report</h2>
        </div>
        <span className="rounded-full bg-primary-soft px-3 py-1 text-sm font-medium text-primary">{fmtDate(mine.data.date)}</span>
      </div>

      <div className="p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-end gap-4">
          <label className="grid gap-1 text-sm">
            <span className="text-xs font-medium text-muted-foreground">Employee</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Employee name" className="h-9 w-72" />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-xs font-medium text-muted-foreground">Report date</span>
            <Input type="date" value={mine.data.date} disabled title="You file today's report only" className="h-9 w-44" />
          </label>
          {saved && <span className="pb-2 text-xs text-muted-foreground">Saved {fmtDateTime(saved.updated_at)}</span>}
        </div>

        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[900px] border-collapse text-sm">
            <thead>
              <tr className="border-b bg-slate-50/80 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <th className="w-12 px-3 py-2.5">No.</th>
                <th className="w-[19%] px-3 py-2.5">Work item</th>
                <th className="w-[27%] px-3 py-2.5">Key activities</th>
                <th className="w-36 px-3 py-2.5">Status</th>
                <th className="w-[20%] px-3 py-2.5">Remarks</th>
                <th className="w-32 px-3 py-2.5">Timeline</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className={cn('border-b align-top last:border-0', i % 2 && 'bg-slate-50/50')}>
                  <td className="px-3 py-2.5 tabular font-semibold text-primary">{String(i + 1).padStart(2, '0')}</td>
                  <Cell><Textarea aria-label={`Work item ${i + 1}`} rows={1} className={FIELD} value={r.work_item} maxLength={1000} onChange={(e) => set(i, { work_item: e.target.value })} /></Cell>
                  <Cell><Textarea aria-label={`Key activities ${i + 1}`} rows={1} className={FIELD} value={r.key_activities} maxLength={4000} onChange={(e) => set(i, { key_activities: e.target.value })} /></Cell>
                  <Cell>
                    <select aria-label={`Status ${i + 1}`} value={r.status} onChange={(e) => set(i, { status: e.target.value as Status | '' })}
                      className="h-8 w-full rounded-lg border border-input bg-card px-2 text-sm">
                      <option value="">Select status</option>
                      {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                    </select>
                  </Cell>
                  <Cell><Textarea aria-label={`Remarks ${i + 1}`} rows={1} className={FIELD} value={r.remarks} maxLength={2000} onChange={(e) => set(i, { remarks: e.target.value })} /></Cell>
                  <Cell><Input aria-label={`Timeline ${i + 1}`} value={r.timeline} maxLength={200} placeholder="e.g. 5 Dec" className="h-8 px-2.5 shadow-none" onChange={(e) => set(i, { timeline: e.target.value })} /></Cell>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">
            <span className="mr-3 text-xs font-semibold uppercase tracking-wide">Status guide</span>
            Planned / In progress / Completed / Blocked
          </p>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? <Loader2 className="animate-spin" /> : <Save />} {saved ? 'Update report' : 'Save report'}
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** One line tall; grows with what is typed (up to about six lines). */
const FIELD = 'min-h-8 max-h-36 resize-none px-2.5 py-1.5 leading-5 shadow-none [field-sizing:content]';

function Cell({ children }: { children: React.ReactNode }) {
  return <td className="border-l px-2 py-1.5">{children}</td>;
}

// --------------------------------------------------------------- reports
function DayReports({ date }: { date: string }) {
  const q = useReports(date, date);
  if (q.isLoading) return <Card><TableSkeleton rows={5} cols={5} /></Card>;
  if (q.error || !q.data) return <Card><ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /></Card>;
  const { reports, sees_all } = q.data;

  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">
        {fmtDate(date)} · {reports.length} report{reports.length === 1 ? '' : 's'}{sees_all ? '' : ' (yours)'}
      </p>
      {!reports.length ? (
        <Card><EmptyState icon={Handshake} title="No reports for this day" description={sees_all ? 'Nobody has filed a report for this date yet.' : 'You have not filed a report for this date.'} /></Card>
      ) : (
        reports.map((r) => (
          <Card key={r.id} className="overflow-hidden p-0">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-l-4 border-l-primary px-4 py-3">
              <span className="font-semibold">{r.employee_name}{r.employee_code ? <span className="ml-2 text-xs font-normal text-muted-foreground">{r.employee_code}</span> : null}</span>
              <span className="text-xs text-muted-foreground">Updated {fmtDateTime(r.updated_at)}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[800px] border-collapse text-sm">
                <thead>
                  <tr className="border-b bg-slate-50/80 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="w-12 px-3 py-2">No.</th>
                    <th className="px-3 py-2">Work item</th>
                    <th className="px-3 py-2">Key activities</th>
                    <th className="w-28 px-3 py-2">Status</th>
                    <th className="px-3 py-2">Remarks</th>
                    <th className="w-28 px-3 py-2">Timeline</th>
                  </tr>
                </thead>
                <tbody>
                  {r.items.map((it, i) => (
                    <tr key={it.line_no} className={cn('border-b align-top last:border-0', i % 2 && 'bg-slate-50/50')}>
                      <td className="px-3 py-2 tabular font-semibold text-primary">{String(it.line_no).padStart(2, '0')}</td>
                      <td className="whitespace-pre-wrap px-3 py-2 font-medium">{it.work_item ?? '—'}</td>
                      <td className="whitespace-pre-wrap px-3 py-2">{it.key_activities ?? '—'}</td>
                      <td className="px-3 py-2">{it.status ? <Badge variant={STATUS[it.status].tone}>{STATUS[it.status].label}</Badge> : '—'}</td>
                      <td className="whitespace-pre-wrap px-3 py-2">{it.remarks ?? '—'}</td>
                      <td className="whitespace-pre-wrap px-3 py-2">{it.timeline ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ))
      )}
    </div>
  );
}
