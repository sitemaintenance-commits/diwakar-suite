// Recruitment: candidates who sent a CV to the HR mailbox. The mailbox's
// script and the Suite read each CV and the candidate's reply to the
// Candidate Information Form automatically; HR sees them here like a sheet,
// sets each candidate's status and exports Excel.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Contact, Download, ExternalLink, Loader2, Mail, Plus, Save, SlidersHorizontal, Trash2 } from 'lucide-react';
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
import { Switch } from '@/components/ui/misc';
import { ctcPerYear } from './ctc';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ConfirmDialog, EmptyState, ErrorState, Field, PageHeader, SearchInput, StatCard, TableSkeleton } from '@/components/common';
import { FilterSelect } from '@/features/admin/users/UsersPage';

const MODULE = 'hr.recruitment';
const ALL = '__all__';

type Status = 'new' | 'form_sent' | 'form_received' | 'shortlisted' | 'interview' | 'rejected' | 'hired' | 'on_hold';
const STATUS: Record<Status, { label: string; tone: 'secondary' | 'info' | 'warning' | 'success' | 'destructive' | 'default' }> = {
  new: { label: 'New CV', tone: 'secondary' },
  form_sent: { label: 'Form sent', tone: 'info' },
  form_received: { label: 'Form received', tone: 'warning' },
  shortlisted: { label: 'Shortlisted', tone: 'default' },
  interview: { label: 'Interview', tone: 'default' },
  on_hold: { label: 'On hold', tone: 'secondary' },
  rejected: { label: 'Rejected', tone: 'destructive' },
  hired: { label: 'Hired', tone: 'success' },
};

interface Candidate {
  id: string; email: string; name: string | null; phone: string | null; position_applied: string | null;
  total_experience: string | null; solar_om_experience: string | null; current_company: string | null;
  current_location: string | null; currently_working: string | null; current_position: string | null;
  current_department: string | null; notice_period: string | null; current_ctc: string | null;
  current_in_hand: string | null; expected_ctc: string | null; hometown: string | null; preferred_location: string | null;
  education: string | null; skills: string | null; cv_summary: string | null; status: Status;
  cv_file_name: string | null; cv_url: string | null; first_mail_at: string | null; form_sent_at: string | null;
  form_received_at: string | null; last_mail_at: string | null; hr_notes: string | null; updated_at: string;
  role_id: string | null; candidate_ats: Ats;
}
/** The ATS score, worked out by the database (public.candidate_ats) for the candidate's role. */
interface Ats {
  score: number | null; role: string | null; role_id: string | null; auto: boolean; years?: number | null;
  parts?: { skills: number; experience: number; education: number; solar: number };
  matched?: string[]; missing?: string[];
}
interface Role {
  id: string; name: string; match_words: string[]; keywords: string[]; min_years: number;
  education_words: string[]; solar_required: boolean; sort_order: number; is_active: boolean;
}
const AUTO = '__auto__';
type Sort = 'recent' | 'ats' | 'ctc_high' | 'ctc_low';

/** Expected CTC ranges, in lakhs a year: [from, to) -- "to" not included. */
const CTC_RANGES: Record<string, { label: string; from: number; to: number }> = {
  upto2: { label: 'Up to 2 LPA', from: 0, to: 2 },
  '2to3': { label: '2 – 3 LPA', from: 2, to: 3 },
  '3to4': { label: '3 – 4 LPA', from: 3, to: 4 },
  '4to6': { label: '4 – 6 LPA', from: 4, to: 6 },
  '6to10': { label: '6 – 10 LPA', from: 6, to: 10 },
  above10: { label: 'Above 10 LPA', from: 10, to: Infinity },
};
const CTC_NONE = 'none';
const CTC_CUSTOM = 'custom';

function atsTone(score: number | null | undefined) {
  if (score == null) return 'bg-muted text-muted-foreground';
  if (score >= 75) return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300';
  if (score >= 50) return 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300';
  return 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300';
}
function AtsBadge({ ats }: { ats: Ats | undefined }) {
  return (
    <span className={`inline-flex min-w-10 justify-center rounded-md px-2 py-0.5 text-sm font-semibold tabular-nums ${atsTone(ats?.score)}`}
      title={ats?.role ? `${ats.role}${ats.auto ? ' (recognised from the position)' : ''}` : 'No role: open the candidate and choose one'}>
      {ats?.score ?? '—'}
    </span>
  );
}
interface Message { id: string; kind: string; subject: string | null; received_at: string | null; note: string | null; attachments: { name: string }[] }

/** The sheet's columns, in the form's order. */
const DETAILS: [keyof Candidate, string][] = [
  ['name', 'Name'], ['phone', 'Contact no.'], ['email', 'Email'], ['position_applied', 'Position applied for'],
  ['total_experience', 'Total experience'], ['solar_om_experience', 'Solar ground-mounted O&M experience'],
  ['current_company', 'Current company'], ['current_location', 'Current location'], ['currently_working', 'Currently working'],
  ['current_position', 'Current position'], ['current_department', 'Current department'], ['notice_period', 'Notice period'],
  ['current_ctc', 'Current CTC'], ['current_in_hand', 'Monthly in-hand'], ['expected_ctc', 'Expected CTC'],
  ['hometown', 'Hometown / permanent address'], ['preferred_location', 'Preferred job location'],
  ['education', 'Education'], ['skills', 'Skills'],
];

export function RecruitmentPage() {
  const can = useCan(MODULE);
  const qc = useQueryClient();
  const [status, setStatus] = useState(ALL);
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>('recent');
  const [roleFilter, setRoleFilter] = useState(ALL);
  const [ctcFilter, setCtcFilter] = useState(ALL);
  const [ctcFrom, setCtcFrom] = useState('');
  const [ctcTo, setCtcTo] = useState('');
  const [rolesOpen, setRolesOpen] = useState(false);

  const list = useQuery({
    queryKey: ['candidates'],
    queryFn: async () => {
      const { data, error } = await supabase.from('candidates').select('*, candidate_ats').order('last_mail_at', { ascending: false, nullsFirst: false }).limit(2000);
      if (error) throw error;
      return (data ?? []) as Candidate[];
    },
    refetchInterval: 120_000,
  });
  const roles = useQuery({
    queryKey: ['recruitment-roles'],
    queryFn: async () => {
      const { data, error } = await supabase.from('recruitment_roles').select('*').order('sort_order').order('name');
      if (error) throw error;
      return (data ?? []) as Role[];
    },
  });
  const all = list.data ?? [];
  const q = search.trim().toLowerCase();
  const rows = all.filter((c) => (status === ALL || c.status === status)
    && (roleFilter === ALL || (c.candidate_ats?.role_id ?? '') === (roleFilter === AUTO ? '' : roleFilter))
    && ctcMatches(c.expected_ctc, ctcFilter, ctcFrom, ctcTo)
    && (!q || [c.name, c.email, c.phone, c.position_applied, c.current_company, c.current_location, c.hometown, c.skills, c.education]
      .some((v) => v?.toLowerCase().includes(q))));
  if (sort === 'ats') rows.sort((a, b) => (b.candidate_ats?.score ?? -1) - (a.candidate_ats?.score ?? -1));
  if (sort === 'ctc_high' || sort === 'ctc_low') {
    // Unreadable or missing expected CTC goes last either way.
    const dir = sort === 'ctc_high' ? -1 : 1;
    rows.sort((a, b) => {
      const x = ctcPerYear(a.expected_ctc); const y = ctcPerYear(b.expected_ctc);
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return dir * (x - y);
    });
  }
  const count = (s: Status[]) => all.filter((c) => s.includes(c.status)).length;
  const open = all.find((c) => c.id === openId) ?? null;

  async function onExport() {
    try {
      await exportXlsx(MODULE, `candidates-${todayIST()}`, rows, [
        { header: 'Received', value: (c) => fmtDate(c.first_mail_at), width: 12 },
        { header: 'ATS score', value: (c) => c.candidate_ats?.score ?? '', width: 10 },
        { header: 'Role (ATS)', value: (c) => c.candidate_ats?.role ?? '', width: 24 },
        ...DETAILS.map(([k, label]) => ({ header: label, value: (c: Candidate) => c[k] ?? '', width: k === 'email' || k === 'skills' ? 28 : 18 })),
        { header: 'CV summary', value: (c) => c.cv_summary ?? '', width: 40 },
        { header: 'Status', value: (c) => STATUS[c.status]?.label ?? c.status, width: 14 },
        { header: 'Form sent', value: (c) => fmtDate(c.form_sent_at, ''), width: 12 },
        { header: 'Form received', value: (c) => fmtDate(c.form_received_at, ''), width: 13 },
        { header: 'CV', value: (c) => c.cv_url ?? c.cv_file_name ?? '', width: 30 },
        { header: 'HR notes', value: (c) => c.hr_notes ?? '', width: 30 },
      ], { sheet: 'Candidates', title: ['CANDIDATES — HR MAILBOX', fmtDate(todayIST())] });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <>
      <PageHeader
        icon={Contact}
        title="Recruitment"
        description="Candidates who e-mailed a CV to the HR mailbox: details read from the CV and from their Candidate Information Form, automatically."
        actions={<>
          <Button variant="outline" onClick={() => setRolesOpen(true)}><SlidersHorizontal /> Roles &amp; scoring</Button>
          {can.export && <Button variant="outline" onClick={() => void onExport()} disabled={!rows.length}><Download /> Export Excel</Button>}
        </>}
      />

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label="Candidates" value={all.length} tone="slate" loading={list.isLoading} />
        <StatCard label="Form sent, waiting" value={count(['form_sent'])} tone="blue" loading={list.isLoading} />
        <StatCard label="Form received" value={count(['form_received'])} tone="amber" loading={list.isLoading} />
        <StatCard label="Shortlisted / interview" value={count(['shortlisted', 'interview'])} tone="green" loading={list.isLoading} />
      </div>

      <Card>
        <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-2">
            <div className="w-44">
              <FilterSelect value={status} onChange={setStatus}
                options={[[ALL, 'Any status'], ...Object.entries(STATUS).map(([k, v]) => [k, v.label] as [string, string])]} />
            </div>
            <div className="w-56">
              <FilterSelect value={roleFilter} onChange={setRoleFilter}
                options={[[ALL, 'Any role'], ...(roles.data ?? []).map((r) => [r.id, r.name] as [string, string]), [AUTO, 'No role recognised']]} />
            </div>
            <div className="w-48">
              <FilterSelect value={ctcFilter} onChange={setCtcFilter}
                options={[[ALL, 'Any expected CTC'], ...Object.entries(CTC_RANGES).map(([k, r]) => [k, r.label] as [string, string]),
                  [CTC_CUSTOM, 'Custom range…'], [CTC_NONE, 'Not given / unclear']]} />
            </div>
            {ctcFilter === CTC_CUSTOM && (
              <div className="flex items-center gap-1.5 text-sm">
                <Input className="h-9 w-20" type="number" min={0} step={0.5} placeholder="From" value={ctcFrom}
                  onChange={(e) => setCtcFrom(e.target.value)} aria-label="Expected CTC from (LPA)" />
                <span className="text-muted-foreground">to</span>
                <Input className="h-9 w-20" type="number" min={0} step={0.5} placeholder="To" value={ctcTo}
                  onChange={(e) => setCtcTo(e.target.value)} aria-label="Expected CTC to (LPA)" />
                <span className="text-muted-foreground">LPA</span>
              </div>
            )}
            <div className="w-60">
              <FilterSelect value={sort} onChange={(v) => setSort(v as Sort)}
                options={[['recent', 'Newest first'], ['ats', 'Highest ATS score'],
                  ['ctc_high', 'Expected CTC: highest first'], ['ctc_low', 'Expected CTC: lowest first']]} />
            </div>
          </div>
          <SearchInput value={search} onChange={setSearch} placeholder="Search name, phone, company, place…" />
        </div>
        {list.isLoading ? <TableSkeleton cols={8} /> : list.error ? (
          <ErrorState message={errorMessage(list.error)} onRetry={() => list.refetch()} />
        ) : !rows.length ? (
          <EmptyState icon={Contact} title={all.length ? 'No candidates match' : 'No candidates yet'}
            description={all.length ? 'Try another status or search.' : 'Candidates appear here a few minutes after their CV reaches hr_admin@diwakarsolar.com.'} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Received</TableHead>
                <TableHead className="cursor-pointer" title="ATS score for the role, 0–100. Click to sort." onClick={() => setSort('ats')}>ATS</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead>Position</TableHead>
                <TableHead>Experience</TableHead>
                <TableHead>Solar O&amp;M</TableHead>
                <TableHead>Education</TableHead>
                <TableHead>Current company</TableHead>
                <TableHead>Location</TableHead>
                <TableHead>Notice</TableHead>
                <TableHead>Current CTC</TableHead>
                <TableHead className="cursor-pointer whitespace-nowrap" title="Click to sort by expected CTC (highest / lowest first)"
                  onClick={() => setSort((s) => (s === 'ctc_high' ? 'ctc_low' : 'ctc_high'))}>
                  Expected CTC{sort === 'ctc_high' ? ' ↓' : sort === 'ctc_low' ? ' ↑' : ''}
                </TableHead>
                <TableHead>Status</TableHead>
                <TableHead>CV</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((c) => (
                <TableRow key={c.id} className="cursor-pointer" onClick={() => setOpenId(c.id)}>
                  <TableCell className="whitespace-nowrap text-xs">{fmtDate(c.first_mail_at)}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <AtsBadge ats={c.candidate_ats} />
                    <div className="mt-0.5 max-w-32 truncate text-[11px] text-muted-foreground" title={c.candidate_ats?.role ?? ''}>{c.candidate_ats?.role ?? 'no role'}</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-medium">{c.name ?? '—'}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs">{c.phone ?? '—'}<div className="text-muted-foreground">{c.email}</div></TableCell>
                  <TableCell className="max-w-48"><div className="truncate" title={c.position_applied ?? ''}>{c.position_applied ?? '—'}</div></TableCell>
                  <TableCell className="whitespace-nowrap">{c.total_experience ?? '—'}</TableCell>
                  <TableCell className="whitespace-nowrap">{c.solar_om_experience ?? '—'}</TableCell>
                  <TableCell className="max-w-48"><div className="truncate" title={c.education ?? ''}>{c.education ?? '—'}</div></TableCell>
                  <TableCell className="max-w-44"><div className="truncate" title={c.current_company ?? ''}>{c.current_company ?? '—'}</div></TableCell>
                  <TableCell className="whitespace-nowrap">{c.current_location ?? '—'}</TableCell>
                  <TableCell className="whitespace-nowrap">{c.notice_period ?? '—'}</TableCell>
                  <TableCell className="whitespace-nowrap">{c.current_ctc ?? '—'}</TableCell>
                  <TableCell className="whitespace-nowrap">{c.expected_ctc ?? '—'}</TableCell>
                  <TableCell><Badge variant={STATUS[c.status]?.tone}>{STATUS[c.status]?.label ?? c.status}</Badge></TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    {c.cv_url ? (
                      <a href={c.cv_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
                        Open <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    ) : <span className="text-xs text-muted-foreground">{c.cv_file_name ?? '—'}</span>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      {open && <CandidateDialog candidate={open} roles={roles.data ?? []} canEdit={can.edit} canDelete={can.delete} onClose={() => setOpenId(null)}
        onChanged={() => qc.invalidateQueries({ queryKey: ['candidates'] })} />}
      {rolesOpen && <RolesDialog roles={roles.data ?? []} canEdit={can.edit} onClose={() => setRolesOpen(false)}
        onChanged={async () => { await qc.invalidateQueries({ queryKey: ['recruitment-roles'] }); await qc.invalidateQueries({ queryKey: ['candidates'] }); }} />}
    </>
  );
}

function CandidateDialog({ candidate: c, roles, canEdit, canDelete, onClose, onChanged }: {
  candidate: Candidate; roles: Role[]; canEdit: boolean; canDelete: boolean; onClose: () => void; onChanged: () => Promise<void>;
}) {
  const [f, setF] = useState<Candidate>({ ...c });
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const messages = useQuery({
    queryKey: ['candidate-messages', c.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('candidate_messages').select('id, kind, subject, received_at, note, attachments')
        .eq('candidate_id', c.id).order('received_at');
      if (error) throw error;
      return (data ?? []) as Message[];
    },
  });

  async function save() {
    setBusy(true);
    try {
      const patch: Record<string, unknown> = { status: f.status, hr_notes: f.hr_notes?.trim() || null, role_id: f.role_id };
      for (const [k] of DETAILS) if (k !== 'email') patch[k] = (f[k] as string | null)?.trim() || null;
      const { error } = await supabase.from('candidates').update(patch).eq('id', c.id);
      if (error) throw error;
      toast.success('Candidate saved');
      await onChanged();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
        <DialogContent className="max-h-[94vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              {c.name ?? c.email}
              <Badge variant={STATUS[c.status]?.tone}>{STATUS[c.status]?.label}</Badge>
            </DialogTitle>
            <DialogDescription>
              CV received {fmtDateTime(c.first_mail_at)}
              {c.form_sent_at ? ` · form sent ${fmtDateTime(c.form_sent_at)}` : ''}
              {c.form_received_at ? ` · form received ${fmtDateTime(c.form_received_at)}` : ''}
            </DialogDescription>
          </DialogHeader>

          {c.cv_summary && <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm">{c.cv_summary}</p>}
          <AtsPanel ats={c.candidate_ats} />
          <div className="flex flex-wrap gap-2">
            {c.cv_url && <Button size="sm" variant="outline" asChild><a href={c.cv_url} target="_blank" rel="noopener noreferrer"><ExternalLink /> Open CV{c.cv_file_name ? ` (${c.cv_file_name})` : ''}</a></Button>}
            <Button size="sm" variant="outline" asChild><a href={`https://mail.google.com/mail/u/0/#search/from%3A${encodeURIComponent(c.email)}`} target="_blank" rel="noopener noreferrer"><Mail /> Open in Gmail</a></Button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Status">
              <FilterSelect value={f.status} onChange={(v) => setF((s) => ({ ...s, status: v as Status }))}
                options={Object.entries(STATUS).map(([k, v]) => [k, v.label] as [string, string])} />
            </Field>
            <Field label="Role for the ATS score">
              {canEdit ? (
                <FilterSelect value={f.role_id ?? AUTO} onChange={(v) => setF((s) => ({ ...s, role_id: v === AUTO ? null : v }))}
                  options={[[AUTO, `Automatic${!c.role_id && c.candidate_ats?.role ? ` (${c.candidate_ats.role})` : ''}`],
                    ...roles.map((r) => [r.id, r.name] as [string, string])]} />
              ) : <Input value={c.candidate_ats?.role ?? '—'} disabled className="h-9" />}
            </Field>
            {DETAILS.map(([k, label]) => (
              <Field key={k} label={label} className={k === 'skills' || k === 'education' || k === 'hometown' ? 'sm:col-span-2' : undefined}>
                <Input value={(f[k] as string | null) ?? ''} disabled={!canEdit || k === 'email'} onChange={(e) => setF((s) => ({ ...s, [k]: e.target.value }))} className="h-9" />
              </Field>
            ))}
            <Field label="HR notes" className="sm:col-span-2">
              <Textarea rows={3} value={f.hr_notes ?? ''} disabled={!canEdit} onChange={(e) => setF((s) => ({ ...s, hr_notes: e.target.value }))} />
            </Field>
          </div>

          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">E-mails</p>
            <ul className="divide-y rounded-lg border text-sm">
              {(messages.data ?? []).map((m) => (
                <li key={m.id} className="flex flex-wrap items-baseline gap-2 px-3 py-2">
                  <Badge variant={m.kind === 'reply' ? 'warning' : m.kind === 'resume' ? 'info' : 'secondary'}>
                    {m.kind === 'reply' ? 'Form reply' : m.kind === 'resume' ? 'CV' : 'Other'}
                  </Badge>
                  <span className="flex-1 truncate">{m.subject || '(no subject)'}</span>
                  {m.note && <span className="w-full text-xs text-muted-foreground sm:order-last">{m.note}</span>}
                  <span className="text-xs text-muted-foreground">{fmtDateTime(m.received_at)}</span>
                </li>
              ))}
              {!messages.data?.length && <li className="px-3 py-2 text-muted-foreground">—</li>}
            </ul>
          </div>

          <DialogFooter className="gap-2">
            {canDelete && <Button variant="outline" className="mr-auto text-destructive" onClick={() => setDeleting(true)}><Trash2 /> Delete</Button>}
            <Button variant="outline" disabled={busy} onClick={onClose}>Close</Button>
            {canEdit && <Button disabled={busy} onClick={() => void save()}>{busy ? <Loader2 className="animate-spin" /> : <Save />} Save</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title="Delete this candidate?"
        description="They leave the list. If they send a CV again, they come back as a new candidate." confirmLabel="Delete" destructive
        onConfirm={async () => {
          const { error } = await supabase.from('candidates').update({ deleted_at: new Date().toISOString() }).eq('id', c.id);
          if (error) return void toast.error(errorMessage(error));
          toast.success('Candidate deleted');
          await onChanged();
          onClose();
        }} />
    </>
  );
}

/** How the score was made up, and which of the role's keywords were found. */
function AtsPanel({ ats }: { ats: Ats | undefined }) {
  if (!ats?.score && ats?.score !== 0) {
    return <p className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">No ATS score: the role could not be recognised from the position. Choose the role below and save.</p>;
  }
  const parts: [string, number, number][] = [
    ['Skills & keywords', ats.parts?.skills ?? 0, 40], ['Experience', ats.parts?.experience ?? 0, 30],
    ['Education', ats.parts?.education ?? 0, 20], ['Solar experience', ats.parts?.solar ?? 0, 10],
  ];
  return (
    <div className="rounded-lg border px-3 py-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <AtsBadge ats={ats} />
        <span className="font-medium">ATS score for {ats.role}</span>
        {ats.auto && <span className="text-xs text-muted-foreground">(role recognised from the position)</span>}
      </div>
      <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
        {parts.map(([label, got, max]) => (
          <div key={label}>
            <div className="flex justify-between"><span className="text-muted-foreground">{label}</span><span className="tabular-nums">{got}/{max}</span></div>
            <div className="mt-0.5 h-1.5 rounded-full bg-muted"><div className="h-1.5 rounded-full bg-primary" style={{ width: `${(got / max) * 100}%` }} /></div>
          </div>
        ))}
      </div>
      {!!ats.matched?.length && <p className="mt-2 text-xs"><span className="text-muted-foreground">Found: </span>{ats.matched.join(', ')}</p>}
      {!!ats.missing?.length && <p className="text-xs"><span className="text-muted-foreground">Not found: </span>{ats.missing.join(', ')}</p>}
    </div>
  );
}

const words = (v: string) => v.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
type RoleDraft = Omit<Role, 'id' | 'match_words' | 'keywords' | 'education_words'> & {
  id?: string; match_words: string; keywords: string; education_words: string;
};
const toDraft = (r: Role): RoleDraft => ({ ...r, match_words: r.match_words.join(', '), keywords: r.keywords.join(', '), education_words: r.education_words.join(', ') });

/** HR's list of roles: how each is recognised and what the ATS score looks for. */
function RolesDialog({ roles, canEdit, onClose, onChanged }: {
  roles: Role[]; canEdit: boolean; onClose: () => void; onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<RoleDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<Role | null>(null);

  async function save() {
    if (!editing) return;
    if (!editing.name.trim()) return void toast.error('Give the role a name.');
    setBusy(true);
    try {
      const row = {
        name: editing.name.trim(), match_words: words(editing.match_words), keywords: words(editing.keywords),
        education_words: words(editing.education_words), min_years: Number(editing.min_years) || 0,
        solar_required: editing.solar_required, is_active: editing.is_active, sort_order: Number(editing.sort_order) || 100,
      };
      const { error } = editing.id
        ? await supabase.from('recruitment_roles').update(row).eq('id', editing.id)
        : await supabase.from('recruitment_roles').insert(row);
      if (error) throw error;
      toast.success('Role saved: scores updated');
      await onChanged();
      setEditing(null);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
        <DialogContent className="max-h-[94vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Roles &amp; ATS scoring</DialogTitle>
            <DialogDescription>
              Each candidate is scored 0–100 for their role: skills &amp; keywords 40, experience 30, education 20, solar experience 10.
              The role is recognised from "position applied for" (first match from the top), or HR chooses it on the candidate.
            </DialogDescription>
          </DialogHeader>

          {editing ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Role name"><Input className="h-9" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Min. experience (years)"><Input className="h-9" type="number" min={0} step={0.5} value={editing.min_years} onChange={(e) => setEditing({ ...editing, min_years: Number(e.target.value) })} /></Field>
                <Field label="Order (lower first)"><Input className="h-9" type="number" value={editing.sort_order} onChange={(e) => setEditing({ ...editing, sort_order: Number(e.target.value) })} /></Field>
              </div>
              <Field label="Recognised from these words in the position (comma separated)" className="sm:col-span-2">
                <Textarea rows={2} value={editing.match_words} onChange={(e) => setEditing({ ...editing, match_words: e.target.value })} placeholder="technician, electrician, iti" />
              </Field>
              <Field label="Skills & keywords looked for in the CV (comma separated; 8 found = full marks)" className="sm:col-span-2">
                <Textarea rows={3} value={editing.keywords} onChange={(e) => setEditing({ ...editing, keywords: e.target.value })} placeholder="solar, inverter, scada, transformer" />
              </Field>
              <Field label="Qualifications wanted (comma separated)" className="sm:col-span-2">
                <Textarea rows={2} value={editing.education_words} onChange={(e) => setEditing({ ...editing, education_words: e.target.value })} placeholder="iti, diploma, b.tech, electrical" />
              </Field>
              <label className="flex items-center gap-2 text-sm"><Switch checked={editing.solar_required} onCheckedChange={(v) => setEditing({ ...editing, solar_required: v })} /> Solar experience counts for this role</label>
              <label className="flex items-center gap-2 text-sm"><Switch checked={editing.is_active} onCheckedChange={(v) => setEditing({ ...editing, is_active: v })} /> Recognise this role automatically</label>
            </div>
          ) : (
            <ul className="divide-y rounded-lg border text-sm">
              {roles.map((r) => (
                <li key={r.id} className="flex items-start gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{r.name} {!r.is_active && <Badge variant="secondary">not automatic</Badge>}</div>
                    <div className="truncate text-xs text-muted-foreground" title={r.keywords.join(', ')}>
                      {r.min_years > 0 ? `${r.min_years}+ yrs · ` : ''}{r.education_words.slice(0, 4).join(' / ') || 'any education'} · {r.keywords.slice(0, 6).join(', ')}{r.keywords.length > 6 ? '…' : ''}
                    </div>
                  </div>
                  {canEdit && <>
                    <Button size="sm" variant="outline" onClick={() => setEditing(toDraft(r))}>Edit</Button>
                    <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setDeleting(r)}><Trash2 /></Button>
                  </>}
                </li>
              ))}
              {!roles.length && <li className="px-3 py-2 text-muted-foreground">No roles yet.</li>}
            </ul>
          )}

          <DialogFooter className="gap-2">
            {editing ? <>
              <Button variant="outline" disabled={busy} onClick={() => setEditing(null)}>Back</Button>
              <Button disabled={busy} onClick={() => void save()}>{busy ? <Loader2 className="animate-spin" /> : <Save />} Save role</Button>
            </> : <>
              {canEdit && <Button variant="outline" className="mr-auto" onClick={() => setEditing({ name: '', match_words: '', keywords: '', education_words: '', min_years: 0, solar_required: true, is_active: true, sort_order: 100 })}><Plus /> Add role</Button>}
              <Button variant="outline" onClick={onClose}>Close</Button>
            </>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)} title={`Delete the role "${deleting?.name}"?`}
        description="Candidates set to this role go back to automatic recognition." confirmLabel="Delete" destructive
        onConfirm={async () => {
          const { error } = await supabase.from('recruitment_roles').delete().eq('id', deleting!.id);
          if (error) return void toast.error(errorMessage(error));
          toast.success('Role deleted');
          setDeleting(null);
          await onChanged();
        }} />
    </>
  );
}

/**
 * Whether a candidate's expected CTC falls in the chosen filter. Amounts in
 * lakhs a year (ctcPerYear reads "4 LPA", "25,000 per month", "35k"...).
 * A custom range includes both ends; an empty end is open.
 */
function ctcMatches(expected: string | null, filter: string, from: string, to: string) {
  if (filter === ALL) return true;
  const lakhs = (() => { const v = ctcPerYear(expected); return v === null ? null : v / 100_000; })();
  if (filter === CTC_NONE) return lakhs === null;
  if (lakhs === null) return false;
  if (filter === CTC_CUSTOM) {
    const lo = from.trim() === '' ? -Infinity : Number(from);
    const hi = to.trim() === '' ? Infinity : Number(to);
    return lakhs >= lo && lakhs <= hi;
  }
  const r = CTC_RANGES[filter];
  return r ? lakhs >= r.from && lakhs < r.to : true;
}
