// Tour Programme — Intimation: an employee tells HR about a work trip
// before going (where, when, how, why, whom they meet, where they stay,
// how to reach them). HR sees everyone's, approves or rejects them, prints
// the form with its signature lines and exports Excel.
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Download, Loader2, MapPin, Pencil, Plus, Printer, Send, Undo2, XCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/errors';
import { exportXlsx } from '@/lib/export';
import { fmtDate, fmtDateTime, todayIST } from '@/lib/format';
import { useCan } from '@/auth/AccessProvider';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ConfirmDialog, EmptyState, ErrorState, Field, PageHeader, SearchInput, TableSkeleton } from '@/components/common';
import { FilterSelect } from '@/features/admin/users/UsersPage';

const MODULE = 'hr.tours';
const ALL = '__all__';

type Status = 'submitted' | 'approved' | 'rejected' | 'withdrawn';
const STATUS: Record<Status, { label: string; tone: 'warning' | 'success' | 'destructive' | 'secondary' }> = {
  submitted: { label: 'Awaiting HR', tone: 'warning' },
  approved: { label: 'Approved', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'destructive' },
  withdrawn: { label: 'Withdrawn', tone: 'secondary' },
};
const MODES = ['Train', 'Bus', 'Car', 'Company vehicle', 'Bike', 'Flight', 'Taxi'];

interface Tour {
  id: string;
  tour_no: string;
  user_id: string;
  employee_name: string;
  employee_code: string | null;
  department: string | null;
  intimation_date: string;
  tour_from: string;
  tour_to: string;
  departure_at: string;
  return_at: string;
  destination: string;
  travel_mode: string;
  purpose: string;
  planned_meetings: string | null;
  expected_outcome: string | null;
  stay_details: string | null;
  contact: string | null;
  remarks: string | null;
  status: Status;
  decided_by_name: string | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
  updated_at: string;
  mine: boolean;
  can_edit: boolean;
  can_decide: boolean;
}
interface TourList { sees_all: boolean; can_approve: boolean; rows: Tour[] }

type FormValues = Pick<Tour, 'employee_name' | 'tour_from' | 'tour_to' | 'departure_at' | 'return_at' | 'destination' | 'travel_mode' | 'purpose'>
  & { planned_meetings: string; expected_outcome: string; stay_details: string; contact: string; remarks: string };

/** A stored time as the India-time value a datetime-local input shows ("2026-12-05T09:30"). */
function toLocalInput(iso: string | null | undefined) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .format(new Date(iso)).replace(' ', 'T');
}
const plusDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString('en-CA');
};

const keys = { list: (from: string, to: string, status: string) => ['tours', from, to, status] as const };

export function TourProgrammePage() {
  const can = useCan(MODULE);
  const qc = useQueryClient();
  const [from, setFrom] = useState(plusDays(todayIST(), -30));
  const [to, setTo] = useState(plusDays(todayIST(), 60));
  const [status, setStatus] = useState(ALL);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Tour | 'new' | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const list = useQuery({
    queryKey: keys.list(from, to, status),
    queryFn: async () => {
      const { data, error } = await supabase.rpc('list_tour_programmes', { p_from: from, p_to: to, p_status: status === ALL ? null : status });
      if (error) throw error;
      return data as TourList;
    },
  });
  const q = search.trim().toLowerCase();
  const rows = (list.data?.rows ?? []).filter((r) => !q || [r.tour_no, r.employee_name, r.destination, r.tour_from, r.tour_to, r.purpose]
    .some((v) => v?.toLowerCase().includes(q)));
  const open = list.data?.rows.find((r) => r.id === openId) ?? null;
  const refresh = () => qc.invalidateQueries({ queryKey: ['tours'] });

  async function onExport() {
    try {
      await exportXlsx(MODULE, `tour-programmes-${from}-to-${to}`, rows, [
        { header: 'No.', value: (r) => r.tour_no, width: 9 },
        { header: 'Date of intimation', value: (r) => fmtDate(r.intimation_date), width: 13 },
        { header: 'Employee', value: (r) => r.employee_name, width: 22 },
        { header: 'Department', value: (r) => r.department ?? '', width: 18 },
        { header: 'Tour from', value: (r) => r.tour_from, width: 16 },
        { header: 'Tour to', value: (r) => r.tour_to, width: 16 },
        { header: 'Departure', value: (r) => fmtDateTime(r.departure_at), width: 19 },
        { header: 'Return', value: (r) => fmtDateTime(r.return_at), width: 19 },
        { header: 'Destination / city', value: (r) => r.destination, width: 18 },
        { header: 'Mode of travel', value: (r) => r.travel_mode, width: 13 },
        { header: 'Purpose', value: (r) => r.purpose, width: 36 },
        { header: 'Planned meetings / offices / sites', value: (r) => r.planned_meetings ?? '', width: 36 },
        { header: 'Expected work / outcome', value: (r) => r.expected_outcome ?? '', width: 36 },
        { header: 'Hotel / stay', value: (r) => r.stay_details ?? '', width: 24 },
        { header: 'Contact during tour', value: (r) => r.contact ?? '', width: 16 },
        { header: 'Remarks', value: (r) => r.remarks ?? '', width: 28 },
        { header: 'Status', value: (r) => STATUS[r.status]?.label ?? r.status, width: 12 },
        { header: 'Decided by', value: (r) => r.decided_by_name ?? '', width: 18 },
        { header: 'HR note', value: (r) => r.decision_note ?? '', width: 28 },
      ], { sheet: 'Tour programmes', title: ['TOUR PROGRAMME — INTIMATION', `${fmtDate(from)} to ${fmtDate(to)}`] });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <>
      <PageHeader
        icon={MapPin}
        title="Tour Programme"
        description={list.data?.sees_all
          ? 'Work trips intimated by employees: where, when, how and why. Approve them and print the form.'
          : 'Tell HR about a work trip before you go: where, when, how and why.'}
        actions={
          <>
            {can.export && <Button variant="outline" onClick={() => void onExport()} disabled={!rows.length}><Download /> Export Excel</Button>}
            {can.create && <Button onClick={() => setEditing('new')}><Plus /> New tour programme</Button>}
          </>
        }
      />

      <Card>
        <div className="flex flex-col gap-3 border-b p-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1 text-xs font-medium text-muted-foreground">Trips from
              <Input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="h-9 w-40" />
            </label>
            <label className="grid gap-1 text-xs font-medium text-muted-foreground">to
              <Input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} className="h-9 w-40" />
            </label>
            <div className="w-44">
              <FilterSelect value={status} onChange={setStatus}
                options={[[ALL, 'Any status'], ...Object.entries(STATUS).map(([k, v]) => [k, v.label] as [string, string])]} />
            </div>
          </div>
          <SearchInput value={search} onChange={setSearch} placeholder="Search name, place, purpose…" />
        </div>

        {list.isLoading ? <TableSkeleton cols={6} /> : list.error ? (
          <ErrorState message={errorMessage(list.error)} onRetry={() => list.refetch()} />
        ) : !rows.length ? (
          <EmptyState icon={MapPin} title="No tour programmes"
            description={can.create ? 'Use “New tour programme” before you travel for work.' : 'Nothing in these dates.'}
            action={can.create ? <Button onClick={() => setEditing('new')}><Plus /> New tour programme</Button> : undefined} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>No.</TableHead>
                {list.data?.sees_all && <TableHead>Employee</TableHead>}
                <TableHead>Route</TableHead>
                <TableHead>Departure</TableHead>
                <TableHead>Return</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Purpose</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id} className="cursor-pointer" onClick={() => setOpenId(r.id)}>
                  <TableCell className="tabular whitespace-nowrap font-medium">{r.tour_no}</TableCell>
                  {list.data?.sees_all && (
                    <TableCell className="whitespace-nowrap">{r.employee_name}{r.department && <div className="text-xs text-muted-foreground">{r.department}</div>}</TableCell>
                  )}
                  <TableCell className="whitespace-nowrap">{r.tour_from} → {r.tour_to}<div className="text-xs text-muted-foreground">{r.destination}</div></TableCell>
                  <TableCell className="whitespace-nowrap text-xs">{fmtDateTime(r.departure_at)}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs">{fmtDateTime(r.return_at)}</TableCell>
                  <TableCell className="whitespace-nowrap">{r.travel_mode}</TableCell>
                  <TableCell><Badge variant={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge></TableCell>
                  <TableCell className="max-w-56"><div className="truncate" title={r.purpose}>{r.purpose}</div></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      {editing && (
        <TourForm tour={editing === 'new' ? null : editing} onClose={() => setEditing(null)}
          onSaved={async (id) => { setEditing(null); await refresh(); setOpenId(id); }} />
      )}
      {open && (
        <TourDetail tour={open} onClose={() => setOpenId(null)} onEdit={() => { setOpenId(null); setEditing(open); }} onChanged={refresh} />
      )}
    </>
  );
}

// -------------------------------------------------------------------- form
function TourForm({ tour, onClose, onSaved }: { tour: Tour | null; onClose: () => void; onSaved: (id: string) => Promise<void> }) {
  const defaults = useQuery({
    queryKey: ['tours', 'defaults'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('tour_form_defaults');
      if (error) throw error;
      return data as { employee_name: string | null; today: string };
    },
    enabled: !tour,
  });
  const [f, setF] = useState<FormValues | null>(tour ? {
    employee_name: tour.employee_name, tour_from: tour.tour_from, tour_to: tour.tour_to,
    departure_at: toLocalInput(tour.departure_at), return_at: toLocalInput(tour.return_at), destination: tour.destination,
    travel_mode: tour.travel_mode, purpose: tour.purpose, planned_meetings: tour.planned_meetings ?? '',
    expected_outcome: tour.expected_outcome ?? '', stay_details: tour.stay_details ?? '', contact: tour.contact ?? '', remarks: tour.remarks ?? '',
  } : null);
  const [busy, setBusy] = useState(false);
  if (!f && defaults.data) {
    setF({ employee_name: defaults.data.employee_name ?? '', tour_from: '', tour_to: '', departure_at: '', return_at: '', destination: '',
      travel_mode: '', purpose: '', planned_meetings: '', expected_outcome: '', stay_details: '', contact: '', remarks: '' });
  }
  const set = (k: keyof FormValues, v: string) => setF((s) => (s ? { ...s, [k]: v } : s));

  async function submit() {
    if (!f) return;
    const missing = ([['employee_name', 'Employee name'], ['tour_from', 'Tour from'], ['tour_to', 'Tour to'], ['departure_at', 'Departure date & time'],
      ['return_at', 'Return date & time'], ['destination', 'Destination / city'], ['travel_mode', 'Mode of travel'], ['purpose', 'Purpose of tour']] as const)
      .filter(([k]) => !f[k].trim()).map(([, label]) => label);
    if (missing.length) return toast.error(`Fill in: ${missing.join(', ')}.`);
    if (f.return_at < f.departure_at) return toast.error('The return cannot be before the departure.');
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc('save_tour_programme', { p: f, p_id: tour?.id ?? null });
      if (error) throw error;
      toast.success(tour ? 'Tour programme updated' : 'Tour programme sent to HR');
      await onSaved(data as string);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const input = (k: keyof FormValues, props: Record<string, unknown> = {}) =>
    f && <Input value={f[k]} onChange={(e) => set(k, e.target.value)} className="h-9" {...props} />;
  // Starts as tall as a one-line box and grows with what is typed.
  const area = (k: keyof FormValues, placeholder?: string) =>
    f && <Textarea rows={1} value={f[k]} placeholder={placeholder} onChange={(e) => set(k, e.target.value)} className={AREA} />;

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[94vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{tour ? `Edit ${tour.tour_no}` : 'Tour Programme – Intimation'}</DialogTitle>
          <DialogDescription>
            {tour ? 'You can change it until HR decides it.' : 'Tell HR about a work trip before you go. Fields marked * are required.'}
          </DialogDescription>
        </DialogHeader>
        {!f ? <TableSkeleton rows={6} cols={2} /> : (
          <div className="grid gap-5">
            <Section title="Employee & trip">
              <Field label="Employee name" required>{input('employee_name', { maxLength: 120 })}</Field>
              <Field label="Date of intimation">
                <Input value={fmtDate(tour?.intimation_date ?? defaults.data?.today ?? todayIST())} disabled className="h-9" />
              </Field>
              <Field label="Tour from" required>{input('tour_from', { maxLength: 200, placeholder: 'e.g. Jaipur office' })}</Field>
              <Field label="Tour to" required>{input('tour_to', { maxLength: 200, placeholder: 'e.g. Sadas plant' })}</Field>
              <Field label="Departure date & time" required>{input('departure_at', { type: 'datetime-local' })}</Field>
              <Field label="Return date & time" required>{input('return_at', { type: 'datetime-local', min: f.departure_at || undefined })}</Field>
              <Field label="Destination / city" required>{input('destination', { maxLength: 200, placeholder: 'e.g. Sadas' })}</Field>
              <Field label="Mode of travel" required>
                {input('travel_mode', { maxLength: 60, list: 'tour-modes', placeholder: 'Train, bus, car…' })}
                <datalist id="tour-modes">{MODES.map((m) => <option key={m} value={m} />)}</datalist>
              </Field>
            </Section>
            <Section title="Plan">
              <Field label="Purpose of tour" required className="sm:col-span-2">{area('purpose', 'Why the trip is needed')}</Field>
              <Field label="Planned meetings / offices / sites">{area('planned_meetings', 'Whom and where you will meet')}</Field>
              <Field label="Expected work / outcome">{area('expected_outcome', 'What should be done by the end')}</Field>
              <Field label="Hotel / stay details (if any)">{area('stay_details', 'Hotel name and place')}</Field>
              <Field label="Contact during tour">{input('contact', { maxLength: 200, placeholder: 'Phone number', inputMode: 'tel' })}</Field>
              <Field label="Remarks" className="sm:col-span-2">{area('remarks')}</Field>
            </Section>
            <p className="rounded-lg border border-primary/20 bg-primary-soft/60 px-3 py-2 text-sm">
              <span className="font-semibold">Intimation:</span> I am submitting the above tour programme for information and approval.
            </p>
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !f} onClick={() => void submit()}>
            {busy ? <Loader2 className="animate-spin" /> : <Send />} {tour ? 'Save changes' : 'Submit to HR'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const AREA = 'min-h-9 max-h-40 resize-none py-1.5 leading-6 [field-sizing:content]';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-3">
      <h3 className="border-b pb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">{children}</div>
    </section>
  );
}

// The read-only form (detail view), in the site's table colours.
const LABEL = 'bg-slate-50 px-3 py-2.5 text-xs font-semibold text-muted-foreground';

function FormGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 overflow-hidden rounded-lg border sm:grid-cols-2 [&>*]:border-b [&>*:last-child]:border-b-0">{children}</div>;
}
function Pair({ label, required, children }: { label: string; required?: boolean; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[10.5rem_1fr] items-center sm:odd:border-r">
      <div className={`${LABEL} flex h-full items-center border-r`}>{label}{required && <span className="ml-0.5 text-destructive">*</span>}</div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
function Wide({ label, required, children }: { label: string; required?: boolean; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[10.5rem_1fr] sm:col-span-2">
      <div className={`${LABEL} flex items-center border-r`}>{label}{required && <span className="ml-0.5 text-destructive">*</span>}</div>
      <div className="min-w-0 whitespace-pre-wrap">{children}</div>
    </div>
  );
}

// ------------------------------------------------------------------ detail
function TourDetail({ tour: t, onClose, onEdit, onChanged }: { tour: Tour; onClose: () => void; onEdit: () => void; onChanged: () => Promise<void> }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);

  async function decide(decision: 'approved' | 'rejected') {
    if (decision === 'rejected' && !note.trim()) return toast.error('Give a reason for rejecting it.');
    setBusy(decision);
    try {
      const { error } = await supabase.rpc('decide_tour_programme', { p_id: t.id, p_decision: decision, p_note: note.trim() || null });
      if (error) throw error;
      toast.success(decision === 'approved' ? 'Tour programme approved' : 'Tour programme rejected');
      setNote('');
      await onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const text = (v: string | null) => <span className="block px-3 py-2.5 text-sm">{v || '—'}</span>;
  return (
    <>
      <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
        <DialogContent className="max-h-[94vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <span>Tour Programme</span><span className="tabular text-primary">{t.tour_no}</span>
            </DialogTitle>
            <DialogDescription className="flex flex-wrap items-center gap-2">
              <span>Filed {fmtDate(t.intimation_date)}</span>
              <Badge variant={STATUS[t.status].tone}>{STATUS[t.status].label}</Badge>
              {t.decided_by_name && <span>by {t.decided_by_name} · {fmtDateTime(t.decided_at)}</span>}
            </DialogDescription>
          </DialogHeader>
          <FormGrid>
            <Pair label="Employee Name">{text(`${t.employee_name}${t.employee_code ? ` (${t.employee_code})` : ''}`)}</Pair>
            <Pair label="Date of Intimation">{text(fmtDate(t.intimation_date))}</Pair>
            <Pair label="Tour From">{text(t.tour_from)}</Pair>
            <Pair label="Tour To">{text(t.tour_to)}</Pair>
            <Pair label="Departure Date & Time">{text(fmtDateTime(t.departure_at))}</Pair>
            <Pair label="Return Date & Time">{text(fmtDateTime(t.return_at))}</Pair>
            <Pair label="Destination / City">{text(t.destination)}</Pair>
            <Pair label="Mode of Travel">{text(t.travel_mode)}</Pair>
            <Wide label="Purpose of Tour">{text(t.purpose)}</Wide>
            <Wide label="Planned Meetings / Offices / Sites">{text(t.planned_meetings)}</Wide>
            <Wide label="Expected Work / Outcome">{text(t.expected_outcome)}</Wide>
            <Wide label="Hotel / Stay Details (if any)">{text(t.stay_details)}</Wide>
            <Wide label="Contact During Tour">{text(t.contact)}</Wide>
            <Wide label="Remarks">{text(t.remarks)}</Wide>
          </FormGrid>
          {t.decision_note && (
            <div className={`rounded-lg px-3 py-2 text-sm ${t.status === 'rejected' ? 'bg-red-50 text-red-900' : 'bg-green-50 text-green-900'}`}>
              <b>HR note:</b> {t.decision_note}
            </div>
          )}
          {t.can_decide && (
            <div className="grid gap-2 rounded-lg border bg-muted/30 p-3">
              <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for the employee (needed to reject)" />
              <div className="flex flex-wrap gap-2">
                <Button className="bg-green-600 hover:bg-green-700" disabled={!!busy} onClick={() => void decide('approved')}>
                  {busy === 'approved' ? <Loader2 className="animate-spin" /> : <CheckCircle2 />} Approve
                </Button>
                <Button variant="outline" className="text-destructive" disabled={!!busy} onClick={() => void decide('rejected')}>
                  {busy === 'rejected' ? <Loader2 className="animate-spin" /> : <XCircle />} Reject
                </Button>
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => { try { printTour(t); } catch (e) { toast.error(errorMessage(e)); } }}><Printer /> Print / PDF</Button>
            {t.can_edit && (
              <>
                <Button variant="outline" className="text-destructive" onClick={() => setWithdrawing(true)}><Undo2 /> Withdraw</Button>
                <Button onClick={onEdit}><Pencil /> Edit</Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={withdrawing} onOpenChange={setWithdrawing} title="Withdraw this tour programme?"
        description="HR will see it as withdrawn. You can file a new one later." confirmLabel="Withdraw" destructive
        onConfirm={async () => {
          const { error } = await supabase.rpc('withdraw_tour_programme', { p_id: t.id });
          if (error) return void toast.error(errorMessage(error));
          toast.success('Tour programme withdrawn');
          await onChanged();
        }} />
    </>
  );
}

// ------------------------------------------------------------------- print
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const cell = (s: string | null | undefined) => (s ? esc(s).replace(/\n/g, '<br>') : '');

/** The form as the paper template, in a new tab; the print dialog saves it as PDF. */
function printTour(t: Tour) {
  const w = window.open('', '_blank');
  if (!w) throw new Error('Allow pop-ups for this site to print the form.');
  const pair = (a: string, av: string, b: string, bv: string) =>
    `<tr><th>${a}</th><td>${av}</td><th>${b}</th><td>${bv}</td></tr>`;
  const wide = (a: string, v: string | null, h = 46) => `<tr><th>${a}</th><td colspan="3" style="height:${h}px">${cell(v)}</td></tr>`;
  const decided = t.status === 'approved' || t.status === 'rejected'
    ? `<p class="status">${esc(STATUS[t.status].label)} by ${esc(t.decided_by_name)} on ${esc(fmtDateTime(t.decided_at))}${t.decision_note ? ` — ${esc(t.decision_note)}` : ''}</p>` : '';
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Tour Programme ${esc(t.tour_no)} · ${esc(t.employee_name)}</title>
<style>
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font: 12px/1.4 Arial, Helvetica, sans-serif; color: #111; margin: 32px auto; max-width: 760px; }
  h1 { text-align: center; font-size: 19px; margin: 0; letter-spacing: .3px; }
  .sub { text-align: center; color: #333; font-size: 11px; margin: 4px 0 18px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #b9bfca; padding: 9px 8px; vertical-align: middle; text-align: left; }
  th { background: #e8eef7; width: 22%; font-size: 11.5px; }
  td { width: 28%; }
  .note { margin: 14px 18px; } .status { margin: 0 18px; color: #333; font-size: 11px; }
  .signs { display: flex; justify-content: space-around; border-top: 1px solid #888; margin: 46px 0 0; padding-top: 10px; }
  .bar { display: flex; gap: 10px; align-items: center; background: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 8px 12px; margin-bottom: 18px; color: #475569; }
  .bar button { font: inherit; font-weight: 600; color: #fff; background: #ea580c; border: 0; border-radius: 6px; padding: 6px 14px; cursor: pointer; }
  @media print { body { margin: 0 auto; } .bar { display: none; } @page { size: A4 portrait; margin: 14mm; } }
</style></head><body>
<div class="bar"><button type="button" id="save-pdf">Save as PDF</button><span>Change Printer (or Destination) to “Save as PDF”, then click Save.</span></div>
<h1>TOUR PROGRAMME – INTIMATION</h1>
<p class="sub">Liaison Manager | Diwakar Renewable &amp; Infra Pvt. Ltd. · ${esc(t.tour_no)}</p>
<table>
${pair('Employee Name:', cell(t.employee_name), 'Date of Intimation:', esc(fmtDate(t.intimation_date)))}
${pair('Tour From:', cell(t.tour_from), 'Tour To:', cell(t.tour_to))}
${pair('Departure Date &amp; Time:', esc(fmtDateTime(t.departure_at)), 'Return Date &amp; Time:', esc(fmtDateTime(t.return_at)))}
${pair('Destination / City:', cell(t.destination), 'Mode of Travel:', cell(t.travel_mode))}
${wide('Purpose of Tour:', t.purpose)}
${wide('Planned Meetings / Offices / Sites:', t.planned_meetings, 62)}
${wide('Expected Work / Outcome:', t.expected_outcome, 62)}
${wide('Hotel / Stay Details (if any):', t.stay_details)}
${wide('Contact During Tour:', t.contact, 30)}
${wide('Remarks:', t.remarks)}
</table>
<p class="note"><b>Intimation:</b> I am submitting the above tour programme for information and approval.</p>
${decided}
<div class="signs"><span>Employee Signature</span><span>Reporting Manager</span><span>Approved By</span></div>
</body></html>`);
  w.document.close();
  w.document.getElementById('save-pdf')?.addEventListener('click', () => w.print());
  w.focus();
  setTimeout(() => w.print(), 300);
}
