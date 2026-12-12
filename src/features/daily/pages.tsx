// Daily Review — rebuilt natively from the existing Daily Review CRM.
//   Daily Reports      file / edit one report per department per day
//   Review Summary     the day, another day beside it when one is chosen, plus the month view
//   Management Review  CCM and Founder remarks, mark reviewed / returned
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CalendarDays, CheckCircle2, ClipboardCheck, ClipboardList, Download, ImageDown, Loader2, MessageSquareText, Megaphone, Plus, Printer, Save, Send, TriangleAlert, Trash2,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/errors';
import { printDayReview, type PrintableReview } from '@/features/daily/print';
import { downloadReviewDay, HEAD_REMARKS } from '@/features/daily/reviewExcel';
import { TL_DEPARTMENT, WorkItemsEditor, hasWork, itemsToWorkRows, workRowsToItems, type WorkRow } from '@/features/daily/workItems';
import { snapshotReviewDay } from '@/features/daily/snapshot';
import { DEPARTMENT_HEADS } from '@/features/daily/heads';
import { fmtDate, fmtDateTime, fmtNumber, safeNum, todayIST } from '@/lib/format';
import type { BadgeTone } from '@/lib/types';
import { useAccess, useCan } from '@/auth/AccessProvider';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ConfirmDialog, EmptyState, ErrorState, Field, PageHeader, StatCard } from '@/components/common';
import { FilterSelect } from '@/features/admin/users/UsersPage';
import { useDepartments } from '@/features/admin/api';
import { StatusChip } from '@/features/crm/shared';

// ---------------------------------------------------------------- shared
export const HEALTH: Record<string, { label: string; tone: BadgeTone }> = {
  on_track: { label: 'On track', tone: 'success' },
  needs_attention: { label: 'Needs attention', tone: 'warning' },
  critical: { label: 'Critical', tone: 'destructive' },
};

const REPORT_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  draft: { label: 'Draft', tone: 'secondary' },
  submitted: { label: 'Submitted', tone: 'info' },
  reviewed: { label: 'Reviewed', tone: 'success' },
  returned: { label: 'Returned', tone: 'destructive' },
};

/** A text box that grows with what is typed, so the whole text is always visible. */
function GrowingText({ className, value, ...props }: React.ComponentProps<typeof Textarea>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  return <Textarea ref={ref} rows={1} value={value} className={cn('min-h-8 resize-none overflow-hidden py-1.5 leading-snug', className)} {...props} />;
}

interface Metric {
  label: string;
  value: string;
  /** Optional additional information under the row. */
  note?: string | null;
}

/**
 * The metric rows used by the legacy Daily Review CRM. Keeping the same
 * labels makes the Supabase-backed replacement familiar on day one while
 * still allowing users to add, rename or remove rows for a particular day.
 */
export const DEFAULT_METRICS_BY_DEPARTMENT: Record<string, string[]> = {
  'Design & Engineering': ['Designs completed', 'Drawings pending', 'BOMs released'],
  'Procurement & Stores': [
    'POs Raised & Pending',
    'Material Dispatched & Received',
    'Critical Material Pending',
    'Inventory & Store Management',
  ],
  'Projects & Installation': ['Project Progress Stage', 'Active Sites', 'Key Issues', 'Project Activity Plan'],
  'O&M / Service': [
    'Plant Daily Generation Report',
    'Equipment Status & Issues',
    'Faults & Rectification',
    'Daily O&M Activities',
  ],
  HR: ['Staff present', 'Absent', 'New joinees', 'Open positions'],
  Admin: ['Attendance register status', 'Office housekeeping', 'Facility & asset status', 'Site admin support'],
};

/** Under a remark: when. CCM and Founder remarks carry only their badge, no person's name. */
function RemarkMeta({ action, by, at }: { action: string; by: string | null; at: string }) {
  const who = action === 'founder_remark' || action === 'ccm_remark' ? null : by ?? 'Management';
  return (
    <span className="block text-xs text-muted-foreground">
      {who ? `${who} · ` : ''}{fmtDateTime(at)}
    </span>
  );
}

/** Deletes one CCM / Founder remark after a confirmation. Shown only where the database allows it. */
function DeleteRemarkButton({ remark, onDeleted }: { remark: Remark; onDeleted?: (id: string) => void }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!remark.id || !remark.can_delete) return null;
  const id = remark.id;

  async function remove() {
    setBusy(true);
    // Ask for the deleted row back: RLS hides a refused delete instead of raising an error.
    const { data, error } = await supabase.from('review_actions').delete().eq('id', id).select('id');
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    if (!data?.length) return toast.error('This remark could not be deleted. You can delete remarks you wrote, or any remark if you can edit Management Review.');
    toast.success('Remark deleted');
    onDeleted?.(id);
    await qc.invalidateQueries({ queryKey: ['daily-review'] });
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="ml-1 align-middle text-muted-foreground hover:text-destructive"
        disabled={busy}
        onClick={() => setConfirming(true)}
        aria-label="Delete remark"
        title="Delete remark"
      >
        {busy ? <Loader2 className="animate-spin" /> : <Trash2 />}
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Delete this remark?"
        description={<>“{remark.comment}” will be removed from the review and from future Excel exports. This is recorded in the audit log.</>}
        confirmLabel="Delete remark"
        destructive
        onConfirm={() => void remove()}
      />
    </>
  );
}

function DepartmentHead({ name }: { name: string }) {
  const head = DEPARTMENT_HEADS[name];
  return head ? <div className="text-xs text-muted-foreground">Head: {head}</div> : null;
}

/** A new report's rows: the department's own (setting daily_report_rows), else the usual ones. */
function emptyMetricsFor(departmentName: string, saved?: unknown): Metric[] {
  const labels = Array.isArray(saved) ? (saved as string[]) : DEFAULT_METRICS_BY_DEPARTMENT[departmentName];
  return labels?.length ? labels.map((label) => ({ label, value: '' })) : [{ label: '', value: '' }];
}

/** Keep a department's rows for its next report. */
async function saveDepartmentRows(departmentId: string, rows: Metric[]) {
  const { error } = await supabase.rpc('set_department_report_rows', {
    p_department: departmentId,
    p_labels: rows.map((m) => m.label.trim()).filter(Boolean),
  });
  if (error) throw error;
}

interface DeptReport {
  id: string;
  health: string;
  status: string;
  work_completed: string | null;
  issues: string | null;
  next_day_plan: string | null;
  remarks: string | null;
  reporter: string | null;
  metrics: Metric[];
  reviews: Remark[];
}
interface Remark {
  id?: string;
  action: string;
  comment: string | null;
  at: string;
  by: string | null;
  /** The database's own rule: the writer, or Management Review editors; never history entries. */
  can_delete?: boolean;
}
interface DailyReview {
  date: string;
  compare_date: string;
  headline: { metrics: Metric[]; note: string | null } | null;
  totals: { departments: number; reported: number; drafts: number; reviewed: number; on_track: number; needs_attention: number; critical: number; with_issues: number };
  departments: { department_id: string; name: string; color: string; today: DeptReport | null; previous: DeptReport | null }[];
}

function useDailyReview(date: string, compare?: string) {
  return useQuery({
    queryKey: ['daily-review', date, compare ?? ''],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_daily_review', { p_date: date, p_compare: compare ?? null });
      if (error) throw error;
      return (data ?? {}) as DailyReview;
    },
  });
}

function useDailyMonth(month: string) {
  return useQuery({
    queryKey: ['daily-month', month],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_daily_month', { p_month: `${month}-01` });
      if (error) throw error;
      return (data ?? []) as { date: string; reported: number; critical: number; needs_attention: number; issues: number }[];
    },
  });
}

/** The day shown, as a picture to share. */
function SnapshotButton({ moduleKey, review, company }: { moduleKey: string; review: PrintableReview | undefined; company: string }) {
  const [busy, setBusy] = useState(false);
  async function onClick() {
    if (!review) return;
    setBusy(true);
    try {
      const copied = await snapshotReviewDay(moduleKey, review, company);
      toast.success(`Snapshot for ${fmtDate(review.date)} downloaded${copied ? ' and copied' : ''}.`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button variant="outline" onClick={() => void onClick()} disabled={!review || busy} title={review ? `Download ${fmtDate(review.date)} as a picture` : undefined}>
      {busy ? <Loader2 className="animate-spin" /> : <ImageDown />} Snapshot
    </Button>
  );
}

// ==================================================================== Daily reports
export function DailyReportsPage() {
  const can = useCan('daily.reports');
  const qc = useQueryClient();
  const [date, setDate] = useState(todayIST());
  const review = useDailyReview(date);
  const [editing, setEditing] = useState<{ departmentId: string; name: string; report: DeptReport | null } | null>(null);
  // A department head who does not see every report (e.g. Technical & Liaisoning's
  // head) sees only the departments they head.
  const heads = useQuery({
    queryKey: ['my-head-departments'],
    enabled: can.scope !== 'all',
    queryFn: async () => {
      const { data, error } = await supabase.rpc('my_head_departments');
      if (error) throw error;
      return (data ?? []) as string[];
    },
    staleTime: 5 * 60_000,
  });
  const headOnly = can.scope !== 'all' && (heads.data?.length ?? 0) > 0;
  const departments = (review.data?.departments ?? []).filter((d) => !headOnly || heads.data!.includes(d.department_id));

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['daily-review'] });
    await qc.invalidateQueries({ queryKey: ['daily-month'] });
    await qc.invalidateQueries({ queryKey: ['dashboard-summary'] });
  };

  const t = review.data?.totals;

  return (
    <>
      <PageHeader
        icon={ClipboardList}
        title="Department Reports"
        description="One report per department per day: the department's numbers and its head's remarks."
      />

      <Card className="mb-6">
        <CardContent className="flex flex-wrap items-end gap-3 p-4">
          <label className="grid gap-1.5">
            <span className="text-xs text-muted-foreground">Date</span>
            <Input type="date" value={date} max={todayIST()} onChange={(e) => setDate(e.target.value)} className="w-44" />
          </label>
          <div className="flex flex-wrap gap-2 text-sm">
            {!headOnly && (
            <Badge variant="secondary">
              {fmtNumber(t?.reported)} of {fmtNumber(t?.departments)} reported
            </Badge>
            )}
            {safeNum(t?.critical) > 0 && <Badge variant="destructive">{fmtNumber(t?.critical)} critical</Badge>}
            {safeNum(t?.needs_attention) > 0 && <Badge variant="warning">{fmtNumber(t?.needs_attention)} need attention</Badge>}
            {safeNum(t?.with_issues) > 0 && <Badge variant="info">{fmtNumber(t?.with_issues)} with issues</Badge>}
          </div>
        </CardContent>
      </Card>

      {review.isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-48 rounded-xl" />
          ))}
        </div>
      ) : review.error ? (
        <Card>
          <ErrorState message={errorMessage(review.error)} onRetry={() => review.refetch()} />
        </Card>
      ) : !departments.length ? (
        <Card>
          <EmptyState icon={ClipboardList} title="No departments" description="Departments are managed under HR → Departments." />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {departments.map((d) => (
            <Card key={d.department_id}>
              <CardHeader className="flex-row items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="h-3 w-3 rounded-full" style={{ background: d.color }} />
                    <CardTitle className="text-base">{d.name}</CardTitle>
                  </div>
                  <div className="pl-5"><DepartmentHead name={d.name} /></div>
                </div>
                {d.today ? <StatusChip map={REPORT_STATUS} value={d.today.status} /> : <Badge variant="secondary">Not filed</Badge>}
              </CardHeader>
              <CardContent className="grid gap-3">
                {d.today ? (
                  <>
                    <StatusChip map={HEALTH} value={d.today.health} />
                    {d.today.metrics.length > 0 && (
                      <dl className="grid gap-1 text-sm">
                        {d.today.metrics.map((m, i) => (
                          <div key={i}>
                            <div className="flex justify-between gap-3">
                              <dt className="text-muted-foreground">{m.label}</dt>
                              <dd className="tabular font-medium">{m.value}</dd>
                            </div>
                            {m.note && <p className="mt-0.5 whitespace-pre-wrap text-xs text-muted-foreground/90">{m.note}</p>}
                          </div>
                        ))}
                      </dl>
                    )}
                    {d.today.work_completed && <p className="line-clamp-3 text-sm">{d.today.work_completed}</p>}
                    {d.today.issues && (
                      <p className="flex gap-1.5 rounded-lg bg-amber-50 px-2 py-1.5 text-xs text-amber-800">
                        <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
                        {d.today.issues}
                      </p>
                    )}
                    {d.today.reviews.length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        <MessageSquareText className="mr-1 inline h-3.5 w-3.5" />
                        {fmtNumber(d.today.reviews.length)} management remark(s)
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">No report filed for this day.</p>
                )}
                {(can.create || can.edit) && (
                  <Button size="sm" variant={d.today ? 'outline' : 'default'} onClick={() => setEditing({ departmentId: d.department_id, name: d.name, report: d.today })}>
                    {d.today ? 'Open report' : <><Plus /> File report</>}
                  </Button>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <ReportEditor entry={editing} date={date} onClose={() => setEditing(null)} onSaved={refresh} />
    </>
  );
}

function ReportEditor({
  entry,
  date,
  onClose,
  onSaved,
}: {
  entry: { departmentId: string; name: string; report: DeptReport | null } | null;
  date: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const can = useCan('daily.reports');
  const { setting, refresh: refreshAccess } = useAccess();
  const savedRows = setting<Record<string, unknown>>('daily_report_rows', {});
  // The form asks only for the department's numbers and today's key remarks,
  // as the legacy Daily Review sheet does.
  const [work, setWork] = useState('');
  const [metrics, setMetrics] = useState<Metric[]>([{ label: '', value: '' }]);
  // Technical & Liaisoning reports work items instead of numbers.
  const [workRows, setWorkRows] = useState<WorkRow[]>(() => itemsToWorkRows([]));
  const [busy, setBusy] = useState(false);
  // Remarks deleted while this dialog is open (its report is a snapshot).
  const [removedRemarks, setRemovedRemarks] = useState<string[]>([]);

  useEffect(() => {
    const r = entry?.report;
    setWork(r?.work_completed ?? '');
    // A filed report shows exactly what was saved -- rows deleted from it stay deleted;
    // a new report starts from the department's own rows.
    setMetrics(r
      ? (r.metrics?.length ? r.metrics.map((m) => ({ ...m })) : [{ label: '', value: '' }])
      : emptyMetricsFor(entry?.name ?? '', entry ? savedRows[entry.departmentId] : undefined));
    setWorkRows(itemsToWorkRows(r?.metrics));
    // Only when another report is opened: a refreshed setting must not wipe what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry]);

  if (!entry) return null;
  const locked = entry.report?.status === 'reviewed' && !can.edit;
  const workItems = entry.name === TL_DEPARTMENT;

  /**
   * The bin on a row. The row leaves the department's rows there and then, so
   * it does not come back on a refresh or on the next day's report; on a
   * report already filed it is also deleted from that report.
   */
  async function removeMetric(i: number) {
    const next = metrics.filter((_, j) => j !== i);
    setMetrics(next.length ? next : [{ label: '', value: '' }]);
    const r = entry!.report;
    const removed = metrics[i];
    if (locked) return;
    if (removed.label.trim()) {
      try {
        await saveDepartmentRows(entry!.departmentId, next);
        await refreshAccess();
      } catch (e) {
        setMetrics(metrics);
        return toast.error(errorMessage(e));
      }
      if (!r) toast.success(`"${removed.label}" removed`);
    }
    if (!r || !removed.label.trim() || !removed.value.trim()) return;
    const items = next.filter((m) => m.label.trim() && m.value.trim());
    if (!items.length && !work.trim() && !r.issues?.trim() && !r.next_day_plan?.trim() && !r.remarks?.trim() && !r.reviews?.length) {
      toast.info('Row removed. Save to clear the report.');
      return;
    }
    const { error } = await supabase.rpc('save_daily_report', {
      p_report: {
        report_date: date,
        department_id: entry!.departmentId,
        health: r.health ?? 'on_track',
        work_completed: work.trim() || null,
        issues: r.issues ?? null,
        next_day_plan: r.next_day_plan ?? null,
        remarks: r.remarks ?? null,
        status: r.status,
      },
      p_items: items,
      p_id: r.id,
    });
    if (error) {
      setMetrics(metrics);
      return toast.error(errorMessage(error));
    }
    toast.success(`"${removed.label}" removed`);
  }

  async function save(status: 'draft' | 'submitted') {
    setBusy(true);
    const r = entry!.report;
    const hasContent = Boolean(
      work.trim()
      || (workItems ? hasWork(workRows) : metrics.some((m) => m.value.trim() || (m.note ?? '').trim()))
      || r?.issues?.trim()
      || r?.next_day_plan?.trim()
      || r?.remarks?.trim()
      || r?.reviews?.length,
    );
    if (!hasContent) {
      if (r) {
        const { error } = await supabase.rpc('clear_daily_report', { p_id: r.id });
        setBusy(false);
        if (error) return toast.error(errorMessage(error));
        toast.success('Report cleared — it is now not filed');
        await onSaved();
        onClose();
        return;
      }
      setBusy(false);
      toast.info('Nothing entered — the report remains not filed');
      onClose();
      return;
    }
    const { error } = await supabase.rpc('save_daily_report', {
      p_report: {
        report_date: date,
        department_id: entry!.departmentId,
        // No longer asked in the form: a report filed earlier keeps what it had.
        health: r?.health ?? 'on_track',
        work_completed: work.trim() || null,
        issues: r?.issues ?? null,
        next_day_plan: r?.next_day_plan ?? null,
        remarks: r?.remarks ?? null,
        status,
      },
      // A default label without a value is only a prompt, not a filed update.
      p_items: workItems
        ? workRowsToItems(workRows)
        : metrics
          .filter((m) => m.label.trim() && (m.value.trim() || (m.note ?? '').trim()))
          .map((m) => ({ label: m.label, value: m.value, note: (m.note ?? '').trim() || null })),
      p_id: entry!.report?.id ?? null,
    });
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    // Rows added or renamed today are there again tomorrow (work items are the day's own).
    if (!workItems) {
      try {
        await saveDepartmentRows(entry!.departmentId, metrics);
        await refreshAccess();
      } catch {
        /* the report is saved; its rows are kept next time */
      }
    }
    toast.success(status === 'submitted' ? 'Report submitted' : 'Draft saved');
    await onSaved();
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={workItems ? 'max-h-[94vh] max-w-5xl overflow-y-auto' : 'max-w-2xl'}>
        <DialogHeader>
          <DialogTitle>
            {entry.name} · {fmtDate(date)}
          </DialogTitle>
          <DialogDescription>
            {entry.report ? 'Report filed for this day' : 'New daily report'}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          {workItems ? (
            <div>
              <p className="mb-2 text-sm font-medium">Employee daily report</p>
              <WorkItemsEditor rows={workRows} onChange={setWorkRows} disabled={locked} />
            </div>
          ) : (
          <div>
            <p className="mb-2 text-sm font-medium">Department updates</p>
            <div className="grid gap-2">
              {metrics.map((m, i) => (
                <div key={i} className="grid gap-1.5 rounded-lg border border-transparent p-0.5 focus-within:border-border focus-within:bg-muted/30">
                <div className="flex items-start gap-2">
                  <GrowingText
                    value={m.label}
                    onChange={(e) => setMetrics((ms) => ms.map((x, j) => (j === i ? { ...x, label: e.target.value.replace(/\n/g, ' ') } : x)))}
                    placeholder="Label (e.g. Collections today ₹)"
                    className="flex-1 text-sm"
                  />
                  <GrowingText
                    value={m.value}
                    onChange={(e) => setMetrics((ms) => ms.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                    placeholder="Value"
                    className="w-48 shrink-0 text-sm sm:w-56"
                  />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-destructive"
                    onClick={() => void removeMetric(i)}
                    disabled={locked}
                    aria-label="Remove metric"
                  >
                    <Trash2 />
                  </Button>
                </div>
                <GrowingText
                  value={m.note ?? ''}
                  onChange={(e) => setMetrics((ms) => ms.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))}
                  placeholder="Additional information (optional)"
                  maxLength={2000}
                  className="text-xs"
                />
                </div>
              ))}
              <Button variant="outline" size="sm" className="w-fit" onClick={() => setMetrics((ms) => [...ms, { label: '', value: '' }])}>
                <Plus /> Add number
              </Button>
            </div>
          </div>
          )}

          <Field label={DEPARTMENT_HEADS[entry.name] ? `${HEAD_REMARKS} (${DEPARTMENT_HEADS[entry.name]})` : HEAD_REMARKS} htmlFor="d_work">
            <Textarea id="d_work" rows={5} value={work} onChange={(e) => setWork(e.target.value)} disabled={locked} />
          </Field>

          {entry.report?.reviews?.length ? (
            <div className="rounded-lg border p-3">
              <p className="mb-2 text-sm font-medium">Management remarks</p>
              <ul className="grid gap-2 text-sm">
                {entry.report.reviews.filter((r) => !r.id || !removedRemarks.includes(r.id)).map((r, i) => (
                  <li key={r.id ?? i}>
                    <Badge variant={r.action === 'founder_remark' ? 'destructive' : 'warning'}>
                      {r.action === 'founder_remark' ? 'Founder' : r.action === 'ccm_remark' ? 'CCM' : r.action}
                    </Badge>{' '}
                    {r.comment}
                    <DeleteRemarkButton remark={r} onDeleted={(id) => setRemovedRemarks((ids) => [...ids, id])} />
                    <RemarkMeta action={r.action} by={r.by} at={r.at} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="outline" onClick={() => save('draft')} disabled={busy || locked}>
            {busy ? <Loader2 className="animate-spin" /> : <Save />} Save draft
          </Button>
          <Button onClick={() => save('submitted')} disabled={busy || locked}>
            <Send /> Submit
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ==================================================================== Review summary
export function ReviewSummaryPage() {
  const can = useCan('daily.summary');
  const { setting } = useAccess();
  const [date, setDate] = useState(todayIST());
  // The other day's column appears only once a "Compare with" date is chosen.
  const [compare, setCompare] = useState('');
  const comparing = Boolean(compare);
  const review = useDailyReview(date, compare || undefined);
  const [month, setMonth] = useState(todayIST().slice(0, 7));
  const monthData = useDailyMonth(month);
  const t = review.data?.totals;


  async function onExport() {
    if (!review.data) return;
    try {
      await downloadReviewDay('daily.summary', review.data, setting('brand_name', 'Diwakar Solar'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  function onPrint() {
    if (!review.data) return;
    try {
      printDayReview(review.data, setting('company_name', 'Diwakar Renewable & Infra Pvt. Ltd.'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <>
      <PageHeader
        icon={ClipboardCheck}
        title="Review Summary"
        description="The day at a glance. Pick a Compare with date to see another day side by side."
        actions={
          <>
            <Button variant="outline" onClick={onPrint} disabled={!review.data}>
              <Printer /> Print / PDF
            </Button>
            {can.export && (
              <Button variant="outline" onClick={onExport} disabled={!review.data}>
                <Download /> Download Excel
              </Button>
            )}
            {can.export && (
              <SnapshotButton moduleKey="daily.summary" review={review.data} company={setting('company_name', 'Diwakar Renewable & Infra Pvt. Ltd.')} />
            )}
          </>
        }
      />

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Reported" value={`${fmtNumber(t?.reported)} / ${fmtNumber(t?.departments)}`} icon={ClipboardList} loading={review.isLoading} />
        <StatCard label="On track" value={safeNum(t?.on_track)} icon={CheckCircle2} tone="green" loading={review.isLoading} />
        <StatCard label="Need attention" value={safeNum(t?.needs_attention) + safeNum(t?.critical)} icon={TriangleAlert} tone="amber" loading={review.isLoading} />
        <StatCard label="With open issues" value={safeNum(t?.with_issues)} icon={MessageSquareText} tone="red" loading={review.isLoading} />
      </div>

      <Tabs defaultValue="compare">
        <TabsList>
          <TabsTrigger value="compare">Day comparison</TabsTrigger>
          <TabsTrigger value="month">Month</TabsTrigger>
        </TabsList>

        <TabsContent value="compare">
          <Card>
            <CardHeader className="flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <CardTitle>{fmtDate(date)}</CardTitle>
                <CardDescription>
                  {comparing ? `Compared with ${fmtDate(compare)}` : 'Choose a Compare with date to see another day side by side.'}
                </CardDescription>
              </div>
              <div className="flex gap-3">
                <label className="grid gap-1.5">
                  <span className="text-xs text-muted-foreground">Date</span>
                  <Input type="date" value={date} max={todayIST()} onChange={(e) => setDate(e.target.value)} className="w-40" />
                </label>
                <label className="grid gap-1.5">
                  <span className="text-xs text-muted-foreground">Compare with</span>
                  <Input type="date" value={compare} max={date} onChange={(e) => setCompare(e.target.value)} className="w-40" />
                </label>
                {comparing && (
                  <Button variant="ghost" size="sm" className="self-end" onClick={() => setCompare('')}>
                    Clear
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {review.data?.headline?.metrics?.length ? (
                <div className="flex flex-wrap gap-4 border-y bg-primary-soft/40 px-5 py-3">
                  {review.data.headline.metrics.map((m, i) => (
                    <div key={i}>
                      <div className="text-xs text-muted-foreground">{m.label}</div>
                      <div className="tabular text-lg font-bold">{m.value}</div>
                    </div>
                  ))}
                  {review.data.headline.note && <p className="self-center text-sm text-muted-foreground">{review.data.headline.note}</p>}
                </div>
              ) : null}

              {review.isLoading ? (
                <Skeleton className="m-4 h-64" />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Department</TableHead>
                      <TableHead>Health</TableHead>
                      <TableHead>Department updates</TableHead>
                      <TableHead>Today</TableHead>
                      {comparing && <TableHead className="hidden lg:table-cell">{fmtDate(compare)}</TableHead>}
                      <TableHead>Management</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(review.data?.departments ?? []).map((d) => (
                      <TableRow key={d.department_id}>
                        <TableCell>
                          <span className="flex items-center gap-2 font-medium">
                            <span className="h-2.5 w-2.5 rounded-full" style={{ background: d.color }} />
                            {d.name}
                          </span>
                        </TableCell>
                        <TableCell>
                          {d.today ? <StatusChip map={HEALTH} value={d.today.health} /> : <Badge variant="secondary">Not filed</Badge>}
                        </TableCell>
                        <TableCell className="text-sm">
                          {(d.today?.metrics ?? []).map((m, i) => (
                            <div key={i}>
                              <div className="whitespace-nowrap">
                                <span className="text-muted-foreground">{m.label}: </span>
                                <span className="tabular font-medium">{m.value}</span>
                              </div>
                              {m.note && <div className="max-w-xs whitespace-pre-wrap text-xs text-muted-foreground">{m.note}</div>}
                            </div>
                          ))}
                        </TableCell>
                        <TableCell className="max-w-xs text-sm">
                          {d.today?.work_completed ?? '—'}
                          {d.today?.issues && <div className="mt-1 text-xs text-amber-700">Issue: {d.today.issues}</div>}
                        </TableCell>
                        {comparing && (
                          <TableCell className="hidden max-w-xs text-sm text-muted-foreground lg:table-cell">
                            {d.previous?.work_completed ?? '—'}
                          </TableCell>
                        )}
                        <TableCell className="text-sm">
                          {(d.today?.reviews ?? []).map((r, i) => (
                            <div key={r.id ?? i} className="mb-1">
                              <Badge variant={r.action === 'founder_remark' ? 'destructive' : 'warning'}>
                                {r.action === 'founder_remark' ? 'Founder' : 'CCM'}
                              </Badge>{' '}
                              <span className="text-xs">{r.comment}</span>
                              <DeleteRemarkButton remark={r} />
                            </div>
                          ))}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="month">
          <Card>
            <CardHeader className="flex-row items-end justify-between">
              <div>
                <CardTitle>Reporting through the month</CardTitle>
                <CardDescription>How many departments reported each day</CardDescription>
              </div>
              <Input type="month" value={month} max={todayIST().slice(0, 7)} onChange={(e) => setMonth(e.target.value)} className="w-44" />
            </CardHeader>
            <CardContent className="p-0">
              {monthData.isLoading ? (
                <Skeleton className="m-4 h-40" />
              ) : !monthData.data?.length ? (
                <EmptyState icon={CalendarDays} title="No reports this month" />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead className="text-right">Departments reported</TableHead>
                      <TableHead className="text-right">Needs attention</TableHead>
                      <TableHead className="text-right">Critical</TableHead>
                      <TableHead className="text-right">With issues</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {monthData.data.map((d) => (
                      <TableRow key={d.date}>
                        <TableCell>{fmtDate(d.date)}</TableCell>
                        <TableCell className="tabular text-right">{fmtNumber(d.reported)}</TableCell>
                        <TableCell className="tabular text-right">{fmtNumber(d.needs_attention)}</TableCell>
                        <TableCell className="tabular text-right">{d.critical > 0 ? <Badge variant="destructive">{fmtNumber(d.critical)}</Badge> : '0'}</TableCell>
                        <TableCell className="tabular text-right">{fmtNumber(d.issues)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}

// ==================================================================== Management review
export function ManagementReviewPage() {
  const can = useCan('daily.review');
  const qc = useQueryClient();
  const { access } = useAccess();
  const departments = useDepartments();
  const [date, setDate] = useState(todayIST());
  const review = useDailyReview(date);
  const [remarkFor, setRemarkFor] = useState<{ report: DeptReport; department: string } | null>(null);
  const [headlineOpen, setHeadlineOpen] = useState(false);
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const reports = useCan('daily.reports');
  const summary = useCan('daily.summary');
  const { setting } = useAccess();

  async function onDownload() {
    if (!review.data) return;
    try {
      await downloadReviewDay(summary.export ? 'daily.summary' : 'daily.reports', review.data, setting('brand_name', 'Diwakar Solar'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  function onPrint() {
    if (!review.data) return;
    try {
      printDayReview(review.data, setting('company_name', 'Diwakar Renewable & Infra Pvt. Ltd.'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['daily-review'] });
    await qc.invalidateQueries({ queryKey: ['dashboard-summary'] });
  };

  async function markReviewed(report: DeptReport) {
    const { error } = await supabase.from('daily_reports').update({ status: 'reviewed' }).eq('id', report.id);
    if (error) return toast.error(errorMessage(error));
    toast.success('Report marked reviewed');
    await refresh();
  }

  const filed = (review.data?.departments ?? []).filter((d) => d.today);
  const pending = filed.filter((d) => d.today?.status === 'submitted');

  return (
    <>
      <PageHeader
        icon={MessageSquareText}
        title="Management Review"
        description="Read the day's reports, add CCM and Founder remarks, and close the loop."
        actions={
          <>
            {(can.create || can.approve) && (
              <Button variant="outline" onClick={() => setBroadcastOpen(true)}>
                <Megaphone /> Remark to all
              </Button>
            )}
            {(can.edit || reports.create) && (
              <Button variant="outline" onClick={() => setHeadlineOpen(true)}>
                <Plus /> Day headline
              </Button>
            )}
            {(summary.export || reports.export) && (
              <Button variant="outline" onClick={() => void onDownload()} disabled={!review.data}>
                <Download /> Download Excel
              </Button>
            )}
            {(summary.export || reports.export) && (
              <SnapshotButton moduleKey={summary.export ? 'daily.summary' : 'daily.reports'} review={review.data}
                company={setting('company_name', 'Diwakar Renewable & Infra Pvt. Ltd.')} />
            )}
            <Button variant="outline" onClick={onPrint} disabled={!review.data}>
              <Printer /> Print / PDF
            </Button>
          </>
        }
      />

      <Card className="mb-6">
        <CardContent className="flex flex-wrap items-end gap-3 p-4">
          <label className="grid gap-1.5">
            <span className="text-xs text-muted-foreground">Date</span>
            <Input type="date" value={date} max={todayIST()} onChange={(e) => setDate(e.target.value)} className="w-44" />
          </label>
          <Badge variant="info">{fmtNumber(pending.length)} awaiting review</Badge>
          <Badge variant="secondary">{fmtNumber(filed.length)} filed</Badge>
          {departments.data && <Badge variant="outline">{fmtNumber(departments.data.filter((d) => d.status === 'active').length)} departments</Badge>}
        </CardContent>
      </Card>

      {review.isLoading ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : !filed.length ? (
        <Card>
          <EmptyState icon={ClipboardList} title="Nothing filed for this day" description="Reports appear here as departments submit them." />
        </Card>
      ) : (
        <div className="grid gap-4">
          {filed.map((d) => (
            <Card key={d.department_id}>
              <CardHeader className="flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: d.color }} />
                    {d.name}
                    <StatusChip map={HEALTH} value={d.today!.health} />
                    <StatusChip map={REPORT_STATUS} value={d.today!.status} />
                  </CardTitle>
                  <DepartmentHead name={d.name} />
                  <CardDescription>Reported by CCM</CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  {can.create && (
                    <Button size="sm" variant="outline" onClick={() => setRemarkFor({ report: d.today!, department: d.name })}>
                      <MessageSquareText /> Add remark
                    </Button>
                  )}
                  {can.approve && d.today!.status !== 'reviewed' && (
                    <Button size="sm" onClick={() => markReviewed(d.today!)}>
                      <CheckCircle2 /> Mark reviewed
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="grid gap-3 text-sm">
                {d.today!.metrics.length > 0 && (
                  <div className="flex flex-wrap gap-4">
                    {d.today!.metrics.map((m, i) => (
                      <div key={i} className="max-w-[16rem]">
                        <div className="text-xs text-muted-foreground">{m.label}</div>
                        <div className="tabular font-semibold">{m.value}</div>
                        {m.note && <div className="mt-0.5 whitespace-pre-wrap text-xs text-muted-foreground">{m.note}</div>}
                      </div>
                    ))}
                  </div>
                )}
                {d.today!.work_completed && (
                  <div>
                    <div className="text-xs text-muted-foreground">{HEAD_REMARKS}</div>
                    <p className="whitespace-pre-wrap">{d.today!.work_completed}</p>
                  </div>
                )}
                {d.today!.issues && (
                  <div className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">
                    <div className="text-xs font-medium">Issues</div>
                    <p className="whitespace-pre-wrap">{d.today!.issues}</p>
                  </div>
                )}
                {d.today!.next_day_plan && (
                  <div>
                    <div className="text-xs text-muted-foreground">Plan for tomorrow</div>
                    <p className="whitespace-pre-wrap">{d.today!.next_day_plan}</p>
                  </div>
                )}
                {d.today!.reviews.length > 0 && (
                  <ul className="grid gap-2 border-t pt-3">
                    {d.today!.reviews.map((r, i) => (
                      <li key={r.id ?? i}>
                        <Badge variant={r.action === 'founder_remark' ? 'destructive' : 'warning'}>
                          {r.action === 'founder_remark' ? 'Founder' : 'CCM'}
                        </Badge>{' '}
                        {r.comment}
                        <DeleteRemarkButton remark={r} />
                        <RemarkMeta action={r.action} by={r.by} at={r.at} />
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <RemarkDialog entry={remarkFor} onClose={() => setRemarkFor(null)} onSaved={refresh} reviewerId={access?.profile?.id ?? null} />
      <HeadlineDialog open={headlineOpen} onOpenChange={setHeadlineOpen} date={date} existing={review.data?.headline ?? null} onSaved={refresh} />
      <BroadcastRemarkDialog
        open={broadcastOpen}
        onOpenChange={setBroadcastOpen}
        date={date}
        departments={(review.data?.departments ?? []).map((d) => ({
          id: d.department_id,
          name: d.name,
          reported: !!d.today,
        }))}
        onSaved={refresh}
      />
    </>
  );
}

function RemarkDialog({
  entry,
  onClose,
  onSaved,
  reviewerId,
}: {
  entry: { report: DeptReport; department: string } | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
  reviewerId: string | null;
}) {
  const [action, setAction] = useState('ccm_remark');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setAction('ccm_remark');
    setComment('');
  }, [entry]);

  if (!entry) return null;

  async function save() {
    setBusy(true);
    const { error } = await supabase.from('review_actions').insert({
      report_id: entry!.report.id,
      action,
      comment: comment.trim() || null,
      reviewer_id: reviewerId,
    });
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    toast.success('Remark added');
    await onSaved();
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remark on {entry.department}</DialogTitle>
          <DialogDescription>The department sees this on their report.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field label="Remark type">
            <FilterSelect
              value={action}
              onChange={setAction}
              options={[
                ['ccm_remark', 'CCM remark'],
                ['founder_remark', 'Founder remark'],
                ['returned', 'Send back for correction'],
              ]}
            />
          </Field>
          <Field label="Remark" htmlFor="rk_comment" required>
            <Textarea id="rk_comment" rows={4} value={comment} onChange={(e) => setComment(e.target.value)} autoFocus />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || !comment.trim()}>
            {busy && <Loader2 className="animate-spin" />} Add remark
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HeadlineDialog({
  open,
  onOpenChange,
  date,
  existing,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  date: string;
  existing: { metrics: Metric[]; note: string | null } | null;
  onSaved: () => Promise<void>;
}) {
  const [metrics, setMetrics] = useState<Metric[]>([{ label: '', value: '' }]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMetrics(existing?.metrics?.length ? existing.metrics.map((m) => ({ ...m })) : [{ label: '', value: '' }]);
    setNote(existing?.note ?? '');
  }, [open, existing]);

  const suggestions = useMemo(
    () => ['Collections today (₹)', 'New order value (₹)', 'Installed today (kWp)', 'Generation (kWh)', 'Cash / bank balance (₹)'],
    [],
  );

  async function save() {
    setBusy(true);
    const payload = {
      headline_date: date,
      metrics: metrics.filter((m) => m.label.trim()),
      note: note.trim() || null,
    };
    const { error } = await supabase.from('daily_headlines').upsert(payload, { onConflict: 'headline_date' });
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    toast.success('Headline saved');
    await onSaved();
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Day headline · {fmtDate(date)}</DialogTitle>
          <DialogDescription>The company-wide numbers shown at the top of the review.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {metrics.map((m, i) => (
            <div key={i} className="flex gap-2">
              <Input
                list="headline-suggestions"
                value={m.label}
                onChange={(e) => setMetrics((ms) => ms.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                placeholder="Label"
                className="h-8"
              />
              <Input
                value={m.value}
                onChange={(e) => setMetrics((ms) => ms.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                placeholder="Value"
                className="h-8 w-40"
              />
            </div>
          ))}
          <datalist id="headline-suggestions">
            {suggestions.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
          <Button variant="outline" size="sm" className="w-fit" onClick={() => setMetrics((ms) => [...ms, { label: '', value: '' }])}>
            <Plus /> Add number
          </Button>
          <Field label="Note" htmlFor="h_note">
            <Textarea id="h_note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />} Save headline
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


/**
 * The founder's panel from the old app: one instruction, a date, and
 * either one department or all of them.
 *
 * A remark hangs off a report, so a department that did not report that
 * day cannot receive one. Rather than quietly dropping those, the dialog
 * says up front who will miss it and the result says who did.
 */
function BroadcastRemarkDialog({
  open,
  onOpenChange,
  date,
  departments,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  date: string;
  departments: { id: string; name: string; reported: boolean }[];
  onSaved: () => Promise<void>;
}) {
  const [target, setTarget] = useState('all');
  const [action, setAction] = useState('founder_remark');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setTarget('all');
      setAction('founder_remark');
      setComment('');
    }
  }, [open]);

  const chosen = target === 'all' ? departments : departments.filter((d) => d.id === target);
  const willGet = chosen.filter((d) => d.reported);
  const willMiss = chosen.filter((d) => !d.reported);

  async function save() {
    setBusy(true);
    const { data, error } = await supabase.rpc('save_review_remark', {
      p_date: date,
      p_comment: comment.trim(),
      p_department_ids: target === 'all' ? null : [target],
      p_action: action,
    });
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    const r = data as { applied?: number; already_had_it?: number; no_report_that_day?: string[] };
    const missed = r?.no_report_that_day ?? [];
    const applied = safeNum(r?.applied);
    if (applied === 0 && safeNum(r?.already_had_it) > 0) toast.info('They already have that remark.');
    else
      toast.success(
        `Remark added to ${fmtNumber(applied)} report(s)` +
          (missed.length ? ` — ${missed.join(', ')} did not report` : ''),
      );
    await onSaved();
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remark for {fmtDate(date)}</DialogTitle>
          <DialogDescription>
            Send one instruction to a single department or to all of them at once.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field label="Goes to">
            <FilterSelect
              value={target}
              onChange={setTarget}
              options={[
                ['all', `All departments (${fmtNumber(departments.length)})`],
                ...departments.map((d) => [d.id, d.reported ? d.name : `${d.name} — not reported`] as [string, string]),
              ]}
            />
          </Field>
          <Field label="Remark type">
            <FilterSelect
              value={action}
              onChange={setAction}
              options={[
                ['founder_remark', 'Founder remark'],
                ['ccm_remark', 'CCM remark'],
              ]}
            />
          </Field>
          <Field label="Remarks / instructions" htmlFor="br_comment" required>
            <Textarea id="br_comment" rows={4} value={comment} onChange={(e) => setComment(e.target.value)} autoFocus />
          </Field>
          {willMiss.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {willMiss.map((d) => d.name).join(', ')} {willMiss.length === 1 ? 'has' : 'have'} no report on this
                day, so {willMiss.length === 1 ? 'it' : 'they'} will not receive this. It reaches{' '}
                {fmtNumber(willGet.length)} of {fmtNumber(chosen.length)}.
              </span>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || !comment.trim() || willGet.length === 0}>
            {busy && <Loader2 className="animate-spin" />} Send to {fmtNumber(willGet.length)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
