// Recruitment: candidates who sent a CV to the HR mailbox. The mailbox's
// script and the Suite read each CV and the candidate's reply to the
// Candidate Information Form automatically; HR sees them here like a sheet,
// sets each candidate's status and exports Excel.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Contact, Download, ExternalLink, Loader2, Mail, Save, Trash2 } from 'lucide-react';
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

  const list = useQuery({
    queryKey: ['candidates'],
    queryFn: async () => {
      const { data, error } = await supabase.from('candidates').select('*').order('last_mail_at', { ascending: false, nullsFirst: false }).limit(2000);
      if (error) throw error;
      return (data ?? []) as Candidate[];
    },
    refetchInterval: 120_000,
  });
  const all = list.data ?? [];
  const q = search.trim().toLowerCase();
  const rows = all.filter((c) => (status === ALL || c.status === status)
    && (!q || [c.name, c.email, c.phone, c.position_applied, c.current_company, c.current_location, c.hometown, c.skills]
      .some((v) => v?.toLowerCase().includes(q))));
  const count = (s: Status[]) => all.filter((c) => s.includes(c.status)).length;
  const open = all.find((c) => c.id === openId) ?? null;

  async function onExport() {
    try {
      await exportXlsx(MODULE, `candidates-${todayIST()}`, rows, [
        { header: 'Received', value: (c) => fmtDate(c.first_mail_at), width: 12 },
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
        actions={can.export && <Button variant="outline" onClick={() => void onExport()} disabled={!rows.length}><Download /> Export Excel</Button>}
      />

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label="Candidates" value={all.length} tone="slate" loading={list.isLoading} />
        <StatCard label="Form sent, waiting" value={count(['form_sent'])} tone="blue" loading={list.isLoading} />
        <StatCard label="Form received" value={count(['form_received'])} tone="amber" loading={list.isLoading} />
        <StatCard label="Shortlisted / interview" value={count(['shortlisted', 'interview'])} tone="green" loading={list.isLoading} />
      </div>

      <Card>
        <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="w-56">
            <FilterSelect value={status} onChange={setStatus}
              options={[[ALL, 'Any status'], ...Object.entries(STATUS).map(([k, v]) => [k, v.label] as [string, string])]} />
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
                <TableHead>Name</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead>Position</TableHead>
                <TableHead>Experience</TableHead>
                <TableHead>Solar O&amp;M</TableHead>
                <TableHead>Current company</TableHead>
                <TableHead>Location</TableHead>
                <TableHead>Notice</TableHead>
                <TableHead>Current CTC</TableHead>
                <TableHead>Expected CTC</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>CV</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((c) => (
                <TableRow key={c.id} className="cursor-pointer" onClick={() => setOpenId(c.id)}>
                  <TableCell className="whitespace-nowrap text-xs">{fmtDate(c.first_mail_at)}</TableCell>
                  <TableCell className="whitespace-nowrap font-medium">{c.name ?? '—'}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs">{c.phone ?? '—'}<div className="text-muted-foreground">{c.email}</div></TableCell>
                  <TableCell className="max-w-48"><div className="truncate" title={c.position_applied ?? ''}>{c.position_applied ?? '—'}</div></TableCell>
                  <TableCell className="whitespace-nowrap">{c.total_experience ?? '—'}</TableCell>
                  <TableCell className="whitespace-nowrap">{c.solar_om_experience ?? '—'}</TableCell>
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

      {open && <CandidateDialog candidate={open} canEdit={can.edit} canDelete={can.delete} onClose={() => setOpenId(null)}
        onChanged={() => qc.invalidateQueries({ queryKey: ['candidates'] })} />}
    </>
  );
}

function CandidateDialog({ candidate: c, canEdit, canDelete, onClose, onChanged }: {
  candidate: Candidate; canEdit: boolean; canDelete: boolean; onClose: () => void; onChanged: () => Promise<void>;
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
      const patch: Record<string, unknown> = { status: f.status, hr_notes: f.hr_notes?.trim() || null };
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
          <div className="flex flex-wrap gap-2">
            {c.cv_url && <Button size="sm" variant="outline" asChild><a href={c.cv_url} target="_blank" rel="noopener noreferrer"><ExternalLink /> Open CV{c.cv_file_name ? ` (${c.cv_file_name})` : ''}</a></Button>}
            <Button size="sm" variant="outline" asChild><a href={`https://mail.google.com/mail/u/0/#search/from%3A${encodeURIComponent(c.email)}`} target="_blank" rel="noopener noreferrer"><Mail /> Open in Gmail</a></Button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Status">
              <FilterSelect value={f.status} onChange={(v) => setF((s) => ({ ...s, status: v as Status }))}
                options={Object.entries(STATUS).map(([k, v]) => [k, v.label] as [string, string])} />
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
