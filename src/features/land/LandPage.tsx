// Land Management: the land under each plant, its papers and its rent.
//
//   * One row per leased parcel (a plant may stand on several), with the
//     landowner, the rent, the next due date and how many of the five
//     required papers are filed.
//   * Opening a row shows the details, the papers (lease deed, mauka
//     muwana, surveyor's report, landowner ID, bank details, and any other)
//     and the rent: what is due, payment history, record a payment.
//   * The database reminds the people who manage land 30, 15 and 7 days
//     before a due date, on the day and when it is overdue; the bell links
//     here with ?parcel=<id>, which opens that record.
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import {
  AlertTriangle, BellRing, CheckCircle2, Download, Eye, FileText, IndianRupee, LandPlot, Loader2, Pencil, Plus, Trash2, Upload,
} from 'lucide-react';
import { errorMessage } from '@/lib/errors';
import { exportXlsx } from '@/lib/export';
import { fmtDate, fmtINR, fmtNumber, todayIST } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useCan } from '@/auth/AccessProvider';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ConfirmDialog, EmptyState, ErrorState, Field, PageHeader, SearchInput, StatCard } from '@/components/common';
import { FilterSelect } from '@/features/admin/users/UsersPage';
import { usePeople, useSites } from '@/features/admin/api';
import { canPreview, openDocument, removeDocument } from '@/features/documents/api';
import {
  AREA_UNIT, DOC_LABEL, FREQUENCY, ID_TYPE, LAND_MODULE, OTHER_DOCS, PAY_MODE, RENT_STATE, REQUIRED_DOCS,
  dueText, masked, recordPayment, removeParcel, removePayment, saveParcel, uploadLandDoc, useDocCounts, useLandDocs,
  useLandRefresh, useParcels, usePayments,
  type LandDoc, type LandParcel, type ParcelInput, type RentPayment,
} from '@/features/land/api';

const ALL = 'all';
const NONE = '__none__';
const STATUS_FILTER: [string, string][] = [
  [ALL, 'Any rent status'], ['attention', 'Overdue or due in 30 days'], ['overdue', 'Overdue'], ['due_soon', 'Due in 30 days'],
  ['paid_up', 'Paid up'], ['upcoming', 'Upcoming'], ['no_rent', 'No rent set'], ['closed', 'Lease closed'],
];
const landName = (p: Pick<LandParcel, 'title' | 'khasra_no' | 'village'>) =>
  [p.title, p.khasra_no && `Khasra ${p.khasra_no}`, p.village].filter(Boolean).join(' · ') || 'Land';
const attention = (p: LandParcel) => ['overdue', 'due_today', 'due_soon'].includes(p.land_rent_status.state);

export function LandPage() {
  const can = useCan(LAND_MODULE);
  const parcels = useParcels();
  const sites = useSites();
  const docCounts = useDocCounts();
  const refresh = useLandRefresh();
  const [params, setParams] = useSearchParams();
  const [plant, setPlant] = useState(ALL);
  const [status, setStatus] = useState(ALL);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<LandParcel | 'new' | null>(null);

  const siteName = (id: string) => sites.data?.find((s) => s.id === id)?.name ?? '—';
  const list = parcels.data ?? [];
  const openId = params.get('parcel');
  const open = list.find((p) => p.id === openId) ?? null;
  const setOpen = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set('parcel', id); else next.delete('parcel');
    setParams(next, { replace: true });
  };
  const papers = (id: string) => REQUIRED_DOCS.filter(([k]) => docCounts.data?.get(id)?.has(k)).length;

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return list.filter((p) => {
      const st = p.land_rent_status.state;
      return (plant === ALL || p.site_id === plant)
        && (status === ALL
            || (status === 'attention' && attention(p))
            || (status === 'overdue' && st === 'overdue')
            || (status === 'due_soon' && (st === 'due_soon' || st === 'due_today'))
            || st === status)
        && (!q || [p.owner_name, p.title, p.khasra_no, p.village, p.tehsil, p.owner_phone, p.lease_reg_no, siteName(p.site_id)]
          .some((v) => v?.toLowerCase().includes(q)));
    });
  }, [list, plant, status, search, sites.data]);

  const active = list.filter((p) => p.status === 'active');
  const overdue = active.filter((p) => p.land_rent_status.state === 'overdue');
  const soon = active.filter((p) => ['due_soon', 'due_today'].includes(p.land_rent_status.state));
  const missing = active.filter((p) => papers(p.id) < REQUIRED_DOCS.length);
  const sum = (ps: LandParcel[]) => ps.reduce((s, p) => s + Number(p.land_rent_status.balance || 0), 0);
  const plants = new Set(active.map((p) => p.site_id)).size;

  async function doExport() {
    try {
      await exportXlsx(LAND_MODULE, `land-records-${todayIST()}.xlsx`, rows, [
        { header: 'Plant', value: (p) => siteName(p.site_id), width: 22 },
        { header: 'Land', value: (p) => p.title ?? '', width: 16 },
        { header: 'Village', value: (p) => p.village ?? '' },
        { header: 'Tehsil', value: (p) => p.tehsil ?? '' },
        { header: 'District', value: (p) => p.district ?? '' },
        { header: 'Khasra no.', value: (p) => p.khasra_no ?? '' },
        { header: 'Area', value: (p) => (p.area == null ? '' : `${p.area} ${AREA_UNIT[p.area_unit] ?? p.area_unit}`) },
        { header: 'Landowner', value: (p) => p.owner_name, width: 22 },
        { header: 'Phone', value: (p) => p.owner_phone ?? '' },
        { header: 'Bank', value: (p) => [p.bank_name, p.bank_account_no && `A/c ${p.bank_account_no}`, p.bank_ifsc].filter(Boolean).join(' · '), width: 30 },
        { header: 'Lease reg. no.', value: (p) => p.lease_reg_no ?? '' },
        { header: 'Lease from', value: (p) => p.lease_start ?? '' },
        { header: 'Lease to', value: (p) => p.lease_end ?? '' },
        { header: 'Rent (₹)', value: (p) => Number(p.rent_amount), numFmt: '#,##0' },
        { header: 'Frequency', value: (p) => FREQUENCY[p.rent_frequency] ?? p.rent_frequency },
        { header: 'Next due', value: (p) => p.next_due_date ?? '' },
        { header: 'Balance due (₹)', value: (p) => Number(p.land_rent_status.balance), numFmt: '#,##0' },
        { header: 'Status', value: (p) => RENT_STATE[p.land_rent_status.state].label },
        { header: 'Papers filed', value: (p) => `${papers(p.id)} of ${REQUIRED_DOCS.length}` },
      ], { sheet: 'Land', title: ['Land records and rent', `Exported ${fmtDate(todayIST())}`] });
    } catch (e) { toast.error(errorMessage(e)); }
  }

  return (
    <>
      <PageHeader icon={LandPlot} title="Land & Rent"
        description="The land under each plant: lease deed, mauka muwana, survey, landowner ID and bank details, the rent and when it is due."
        actions={(
          <>
            {can.export && <Button variant="outline" onClick={() => void doExport()} disabled={!rows.length}><Download /> Export Excel</Button>}
            {can.create && <Button onClick={() => setEditing('new')}><Plus /> Add land record</Button>}
          </>
        )} />

      <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label="Land records" value={fmtNumber(active.length)} hint={`${plants} plant${plants === 1 ? '' : 's'}`} icon={LandPlot} tone="slate" loading={parcels.isLoading} />
        <StatCard label="Rent overdue" value={fmtNumber(overdue.length)} hint={overdue.length ? fmtINR(sum(overdue), true) : 'Nothing overdue'} icon={AlertTriangle} tone="red" loading={parcels.isLoading} />
        <StatCard label="Due in 30 days" value={fmtNumber(soon.length)} hint={soon.length ? fmtINR(sum(soon), true) : 'Nothing due'} icon={BellRing} tone="amber" loading={parcels.isLoading} />
        <StatCard label="Papers missing" value={fmtNumber(missing.length)} hint="Records without all 5 papers" icon={FileText} tone="blue" loading={parcels.isLoading} />
      </div>

      <Card className="mb-3 flex flex-wrap items-center gap-2 p-3">
        <div className="w-full sm:w-56">
          <FilterSelect value={plant} onChange={setPlant}
            options={[[ALL, 'All plants'], ...(sites.data ?? []).map((s) => [s.id, s.name] as [string, string])]} />
        </div>
        <div className="w-full sm:w-60"><FilterSelect value={status} onChange={setStatus} options={STATUS_FILTER} /></div>
        <SearchInput value={search} onChange={setSearch} placeholder="Search landowner, khasra, village…" className="sm:ml-auto" />
      </Card>

      {parcels.isLoading ? <Skeleton className="h-60 rounded-xl" /> : parcels.error ? (
        <Card><ErrorState message={errorMessage(parcels.error)} onRetry={() => parcels.refetch()} /></Card>
      ) : !list.length ? (
        <Card><EmptyState icon={LandPlot} title="No land records yet"
          description={can.create ? 'Add the land under each plant: the landowner, the lease, the rent and its papers.' : 'No land has been recorded for your plants.'} /></Card>
      ) : !rows.length ? (
        <Card><EmptyState icon={LandPlot} title="Nothing matches" description="Change the plant, status or search." /></Card>
      ) : (
        <Card className="overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Plant</TableHead>
                <TableHead>Land</TableHead>
                <TableHead>Landowner</TableHead>
                <TableHead className="text-right">Rent</TableHead>
                <TableHead>Next due</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Papers</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((p) => {
                const s = p.land_rent_status;
                const n = papers(p.id);
                return (
                  <TableRow key={p.id} className="cursor-pointer" onClick={() => setOpen(p.id)}>
                    <TableCell className="font-medium">{siteName(p.site_id)}</TableCell>
                    <TableCell>
                      <p>{landName(p)}</p>
                      {p.area != null && <p className="text-xs text-muted-foreground">{fmtNumber(p.area, 2)} {AREA_UNIT[p.area_unit]}</p>}
                    </TableCell>
                    <TableCell>
                      <p>{p.owner_name}</p>
                      {p.owner_phone && <p className="text-xs text-muted-foreground">{p.owner_phone}</p>}
                    </TableCell>
                    <TableCell className="tabular text-right">
                      <p>{fmtINR(p.rent_amount)}</p>
                      <p className="text-xs text-muted-foreground">{FREQUENCY[p.rent_frequency]}</p>
                    </TableCell>
                    <TableCell>
                      <p>{fmtDate(p.next_due_date)}</p>
                      <p className={cn('text-xs', s.state === 'overdue' || s.state === 'due_today' ? 'text-red-700' : 'text-muted-foreground')}>{dueText(s)}</p>
                    </TableCell>
                    <TableCell>
                      <Badge variant={RENT_STATE[s.state].tone}>{RENT_STATE[s.state].label}</Badge>
                      {s.part_paid && <p className="mt-1 text-xs text-amber-700">Part paid · {fmtINR(s.balance)} left</p>}
                    </TableCell>
                    <TableCell>
                      <span className={cn('text-sm', n < REQUIRED_DOCS.length ? 'text-amber-700' : 'text-emerald-700')}>{n} of {REQUIRED_DOCS.length}</span>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      {open && (
        <ParcelDialog parcel={open} siteName={siteName(open.site_id)} onClose={() => setOpen(null)}
          onEdit={() => setEditing(open)} onChanged={refresh} />
      )}
      {editing && (
        <ParcelForm parcel={editing === 'new' ? null : editing} onClose={() => setEditing(null)}
          onSaved={async (id) => { await refresh(); setEditing(null); setOpen(id); }} />
      )}
    </>
  );
}

// ======================================================================== one record
function ParcelDialog({ parcel: p, siteName, onClose, onEdit, onChanged }: {
  parcel: LandParcel; siteName: string; onClose: () => void; onEdit: () => void; onChanged: () => unknown;
}) {
  const can = useCan(LAND_MODULE);
  const [removing, setRemoving] = useState(false);
  const s = p.land_rent_status;
  async function remove() {
    try { await removeParcel(p.id); toast.success('Land record deleted'); onClose(); await onChanged(); } catch (e) { toast.error(errorMessage(e)); }
    setRemoving(false);
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {siteName} · {landName(p)}
            <Badge variant={RENT_STATE[s.state].tone}>{RENT_STATE[s.state].label}</Badge>
          </DialogTitle>
          <DialogDescription>
            Landowner {p.owner_name}{p.next_due_date && s.state !== 'closed' ? ` · rent ${fmtINR(s.balance || p.rent_amount)} due ${fmtDate(p.next_due_date)}${dueText(s) ? ` (${dueText(s)})` : ''}` : ''}
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="rent">
          <TabsList>
            <TabsTrigger value="rent">Rent & payments</TabsTrigger>
            <TabsTrigger value="docs">Documents</TabsTrigger>
            <TabsTrigger value="details">Details</TabsTrigger>
          </TabsList>
          <TabsContent value="rent"><RentTab parcel={p} onChanged={onChanged} /></TabsContent>
          <TabsContent value="docs"><DocsTab parcel={p} onChanged={onChanged} /></TabsContent>
          <TabsContent value="details"><DetailsTab parcel={p} /></TabsContent>
        </Tabs>
        <DialogFooter className="gap-2 sm:justify-between">
          <div>{can.delete && <Button variant="ghost" className="text-destructive" onClick={() => setRemoving(true)}><Trash2 /> Delete record</Button>}</div>
          <div className="flex gap-2">
            {can.edit && <Button variant="outline" onClick={onEdit}><Pencil /> Edit details</Button>}
            <Button variant="outline" onClick={onClose}>Close</Button>
          </div>
        </DialogFooter>
        <ConfirmDialog open={removing} onOpenChange={setRemoving} destructive confirmLabel="Delete"
          title="Delete this land record?" description="The record, its payment history and reminders are removed from the list. Its papers stay in the document store."
          onConfirm={() => void remove()} />
      </DialogContent>
    </Dialog>
  );
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="break-words text-sm">{value || '—'}</p>
    </div>
  );
}

function DetailsTab({ parcel: p }: { parcel: LandParcel }) {
  const people = usePeople();
  const responsible = people.data?.find((x) => x.id === p.responsible_id)?.full_name;
  const section = 'grid gap-3 rounded-lg border p-3 sm:grid-cols-3';
  return (
    <div className="grid gap-3 pt-2">
      <p className="text-sm font-semibold">Land</p>
      <div className={section}>
        <Info label="Name / block" value={p.title} />
        <Info label="Khasra no." value={p.khasra_no} />
        <Info label="Area" value={p.area != null ? `${fmtNumber(p.area, 4)} ${AREA_UNIT[p.area_unit]}` : null} />
        <Info label="Village" value={p.village} />
        <Info label="Tehsil" value={p.tehsil} />
        <Info label="District" value={p.district} />
      </div>
      <p className="text-sm font-semibold">Landowner</p>
      <div className={section}>
        <Info label="Name" value={p.owner_name} />
        <Info label="Father’s / husband’s name" value={p.owner_father_name} />
        <Info label="Phone" value={p.owner_phone} />
        <Info label="Address" value={p.owner_address} />
        <Info label="ID proof" value={p.owner_id_type ? `${ID_TYPE[p.owner_id_type]} ${p.owner_id_number ?? ''}` : null} />
      </div>
      <p className="text-sm font-semibold">Bank account (for rent)</p>
      <div className={section}>
        <Info label="Account holder" value={p.bank_account_name} />
        <Info label="Bank" value={p.bank_name} />
        <Info label="Branch" value={p.bank_branch} />
        <Info label="Account no." value={p.bank_account_no} />
        <Info label="IFSC" value={p.bank_ifsc} />
        <Info label="UPI" value={p.upi_id} />
      </div>
      <p className="text-sm font-semibold">Lease and rent</p>
      <div className={section}>
        <Info label="Lease registration no." value={p.lease_reg_no} />
        <Info label="Registered on" value={p.lease_reg_date && fmtDate(p.lease_reg_date)} />
        <Info label="Lease period" value={p.lease_start || p.lease_end ? `${fmtDate(p.lease_start)} – ${fmtDate(p.lease_end)}` : null} />
        <Info label="Rent" value={`${fmtINR(p.rent_amount)} · ${FREQUENCY[p.rent_frequency]}`} />
        <Info label="Next due" value={fmtDate(p.next_due_date)} />
        <Info label="Escalation" value={p.escalation_pct ? `${p.escalation_pct}% every ${p.escalation_every ?? 1} year(s)` : null} />
        <Info label="Responsible for paying" value={responsible} />
        <Info label="Lease status" value={p.status === 'closed' ? 'Closed' : 'Active'} />
      </div>
      {p.notes && <p className="whitespace-pre-wrap rounded-lg border p-3 text-sm">{p.notes}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------- rent
function RentTab({ parcel: p, onChanged }: { parcel: LandParcel; onChanged: () => unknown }) {
  const can = useCan(LAND_MODULE);
  const payments = usePayments(p.id);
  const [paying, setPaying] = useState(false);
  const [removing, setRemoving] = useState<RentPayment | null>(null);
  const s = p.land_rent_status;
  const list = payments.data ?? [];
  const total = list.reduce((t, x) => t + Number(x.amount), 0);
  const canPay = can.edit && p.status === 'active' && p.rent_amount > 0 && Boolean(p.next_due_date);

  async function remove(x: RentPayment) {
    try { await removePayment(x.id); toast.success('Payment removed'); await Promise.all([payments.refetch(), onChanged()]); } catch (e) { toast.error(errorMessage(e)); }
    setRemoving(null);
  }

  return (
    <div className="grid gap-3 pt-2">
      <div className={cn('flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3',
        s.state === 'overdue' || s.state === 'due_today' ? 'border-red-200 bg-red-50' : s.state === 'due_soon' ? 'border-amber-200 bg-amber-50' : 'bg-muted/40')}>
        <div>
          {s.state === 'no_rent' ? <p className="text-sm">Set the rent amount and the next due date (Edit details) to track payments and send reminders.</p>
            : s.state === 'closed' ? <p className="text-sm">The lease is closed: no more reminders.</p> : (
              <>
                <p className="text-sm text-muted-foreground">Next due · {FREQUENCY[p.rent_frequency]} rent</p>
                <p className="text-xl font-semibold">{fmtINR(s.balance)} on {fmtDate(s.due_date)}</p>
                <p className={cn('text-sm', s.state === 'overdue' || s.state === 'due_today' ? 'text-red-700' : 'text-muted-foreground')}>
                  {s.part_paid ? `${fmtINR(s.paid)} of ${fmtINR(s.amount)} paid · ` : ''}{dueText(s) && `Due ${dueText(s)}`}
                </p>
              </>
            )}
        </div>
        {canPay && <Button onClick={() => setPaying(true)}><IndianRupee /> Record payment</Button>}
      </div>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <BellRing className="h-3.5 w-3.5" /> Reminders go to the bell 30, 15 and 7 days before the due date, on the day, and every week while overdue.
      </p>

      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold">Payment history</p>
        {list.length > 0 && <p className="text-sm text-muted-foreground">{list.length} payment{list.length === 1 ? '' : 's'} · {fmtINR(total)}</p>}
      </div>
      {payments.isLoading ? <Skeleton className="h-24" /> : !list.length ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">No payments recorded yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Paid on</TableHead>
                <TableHead>For due</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead>Reference</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map((x, i) => (
                <TableRow key={x.id}>
                  <TableCell>{fmtDate(x.paid_on)}</TableCell>
                  <TableCell>{fmtDate(x.due_date)}</TableCell>
                  <TableCell className="tabular text-right">{fmtINR(x.amount)}</TableCell>
                  <TableCell>{PAY_MODE[x.mode] ?? x.mode}</TableCell>
                  <TableCell className="max-w-48">
                    <p className="truncate">{x.reference || '—'}</p>
                    {x.notes && <p className="truncate text-xs text-muted-foreground">{x.notes}</p>}
                  </TableCell>
                  <TableCell className="text-right">
                    {can.delete && i === 0 && (
                      <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setRemoving(x)} aria-label="Remove payment"><Trash2 /></Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {paying && (
        <PaymentForm parcel={p} onClose={() => setPaying(false)}
          onSaved={async () => { setPaying(false); await Promise.all([payments.refetch(), onChanged()]); }} />
      )}
      <ConfirmDialog open={Boolean(removing)} onOpenChange={(o) => !o && setRemoving(null)} destructive confirmLabel="Remove"
        title="Remove this payment?" description="Use this for a payment recorded by mistake. If its due is then no longer paid in full, the due date goes back to it."
        onConfirm={() => removing && void remove(removing)} />
    </div>
  );
}

function PaymentForm({ parcel: p, onClose, onSaved }: { parcel: LandParcel; onClose: () => void; onSaved: () => unknown }) {
  const s = p.land_rent_status;
  const [f, setF] = useState({ amount: String(s.balance || p.rent_amount), paidOn: todayIST(), mode: 'bank_transfer', reference: '', notes: '' });
  const [busy, setBusy] = useState(false);
  const amount = Number(f.amount);
  async function save() {
    if (!(amount > 0)) return toast.error('Enter the amount paid.');
    setBusy(true);
    try {
      await recordPayment({ parcelId: p.id, amount, paidOn: f.paidOn, mode: f.mode, reference: f.reference.trim(), notes: f.notes.trim() });
      toast.success(amount >= s.balance ? 'Rent paid: the next due date has moved on' : 'Part payment recorded');
      await onSaved();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Record rent payment</DialogTitle>
          <DialogDescription>{p.owner_name} · due {fmtDate(s.due_date)} · {fmtINR(s.balance)} to pay</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Amount (₹)" required><Input type="number" min="1" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
            <Field label="Paid on" required><Input type="date" max={todayIST()} value={f.paidOn} onChange={(e) => setF({ ...f, paidOn: e.target.value })} /></Field>
          </div>
          <Field label="Mode"><FilterSelect value={f.mode} onChange={(v) => setF({ ...f, mode: v })} options={Object.entries(PAY_MODE)} /></Field>
          <Field label="Reference" hint="UTR, cheque no. or receipt no."><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
          <Field label="Notes"><Textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
          {amount > 0 && amount < s.balance && <p className="text-xs text-amber-700">Part payment: {fmtINR(s.balance - amount)} will still be due on {fmtDate(s.due_date)}.</p>}
          {amount > s.balance && <p className="text-xs text-amber-700">More than the {fmtINR(s.balance)} due: the extra is not carried to the next due.</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => void save()} disabled={busy}>{busy && <Loader2 className="animate-spin" />} Save payment</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ----------------------------------------------------------------- documents
function DocsTab({ parcel: p, onChanged }: { parcel: LandParcel; onChanged: () => unknown }) {
  const can = useCan(LAND_MODULE);
  const docs = useLandDocs(p.id);
  const [uploading, setUploading] = useState<string | null>(null);   // category being uploaded
  const [removing, setRemoving] = useState<LandDoc | null>(null);
  const [otherType, setOtherType] = useState('other');
  const list = docs.data ?? [];
  const canUpload = can.create || can.edit;
  const byType = (k: string) => list.filter((d) => d.category === k);
  const others = list.filter((d) => !REQUIRED_DOCS.some(([k]) => k === d.category));

  async function upload(category: string, fileList: FileList | null) {
    if (!fileList?.length) return;
    setUploading(category);
    try {
      for (const file of Array.from(fileList)) await uploadLandDoc(p, file, category);
      toast.success(fileList.length === 1 ? 'Document uploaded' : `${fileList.length} documents uploaded`);
      await Promise.all([docs.refetch(), onChanged()]);
    } catch (e) { toast.error(errorMessage(e)); } finally { setUploading(null); }
  }
  async function remove(d: LandDoc) {
    try { await removeDocument(d); toast.success('Document deleted'); await Promise.all([docs.refetch(), onChanged()]); } catch (e) { toast.error(errorMessage(e)); }
    setRemoving(null);
  }
  const open = (d: LandDoc, download: boolean) => openDocument(d, download).catch((e) => toast.error(errorMessage(e)));

  const UploadButton = ({ category, label }: { category: string; label: string }) => (
    <label className={cn('inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-sm hover:bg-accent', uploading && 'pointer-events-none opacity-60')}>
      {uploading === category ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} {label}
      <input type="file" multiple className="sr-only" onChange={(e) => { void upload(category, e.target.files); e.target.value = ''; }} />
    </label>
  );
  const DocLine = ({ d }: { d: LandDoc }) => (
    <div className="flex items-center gap-2 rounded-md bg-muted/40 px-2 py-1.5 text-sm">
      <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate" title={d.file_name}>{d.file_name}</span>
      <span className="hidden text-xs text-muted-foreground sm:inline">{fmtDate(d.created_at)}</span>
      {canPreview(d) && <Button size="sm" variant="ghost" onClick={() => void open(d, false)} aria-label="Preview"><Eye /></Button>}
      <Button size="sm" variant="ghost" onClick={() => void open(d, true)} aria-label="Download"><Download /></Button>
      {(can.delete || can.edit) && <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setRemoving(d)} aria-label="Delete"><Trash2 /></Button>}
    </div>
  );

  if (docs.isLoading) return <Skeleton className="mt-2 h-48" />;
  return (
    <div className="grid gap-3 pt-2">
      {REQUIRED_DOCS.map(([k, label]) => {
        const have = byType(k);
        return (
          <div key={k} className="rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-2 text-sm font-medium">
                {have.length ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <AlertTriangle className="h-4 w-4 text-amber-600" />}
                {label}
              </p>
              {canUpload && <UploadButton category={k} label={have.length ? 'Add another' : 'Upload'} />}
            </div>
            {have.length > 0 ? <div className="mt-2 grid gap-1.5">{have.map((d) => <DocLine key={d.id} d={d} />)}</div>
              : <p className="mt-1 text-xs text-muted-foreground">Not uploaded yet.</p>}
          </div>
        );
      })}
      <div className="rounded-lg border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium">Other land documents</p>
          {canUpload && (
            <div className="flex items-center gap-2">
              <div className="w-56"><FilterSelect value={otherType} onChange={setOtherType} options={OTHER_DOCS} /></div>
              <UploadButton category={otherType} label="Upload" />
            </div>
          )}
        </div>
        {others.length > 0 ? (
          <div className="mt-2 grid gap-1.5">
            {others.map((d) => (
              <div key={d.id}>
                <p className="mb-0.5 text-xs text-muted-foreground">{DOC_LABEL[d.category ?? ''] ?? d.category ?? 'Document'}</p>
                <DocLine d={d} />
              </div>
            ))}
          </div>
        ) : <p className="mt-1 text-xs text-muted-foreground">Rent receipts, jamabandi, conversion order, NOCs and anything else.</p>}
      </div>
      <ConfirmDialog open={Boolean(removing)} onOpenChange={(o) => !o && setRemoving(null)} destructive confirmLabel="Delete"
        title={`Delete ${removing?.file_name}?`} description="The file is removed for everyone."
        onConfirm={() => removing && void remove(removing)} />
    </div>
  );
}

// ---------------------------------------------------------------------- form
const blank = (): ParcelInput => ({
  site_id: '', title: '', village: '', tehsil: '', district: '', khasra_no: '', area: null, area_unit: 'bigha',
  owner_name: '', owner_father_name: '', owner_phone: '', owner_address: '', owner_id_type: null, owner_id_number: '',
  bank_account_name: '', bank_name: '', bank_account_no: '', bank_ifsc: '', bank_branch: '', upi_id: '',
  lease_reg_no: '', lease_reg_date: null, lease_start: null, lease_end: null,
  rent_amount: 0, rent_frequency: 'yearly', next_due_date: null, escalation_pct: null, escalation_every: null,
  responsible_id: null, status: 'active', notes: '',
});

function ParcelForm({ parcel, onClose, onSaved }: { parcel: LandParcel | null; onClose: () => void; onSaved: (id: string) => unknown }) {
  const sites = useSites();
  const people = usePeople();
  const [f, setF] = useState<ParcelInput>(() => {
    if (!parcel) return blank();
    const { id: _i, created_at: _c, land_rent_status: _s, ...rest } = parcel;
    return rest;
  });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // A new record: suggest the plant's district.
    if (!parcel && f.site_id && !f.district) {
      const d = sites.data?.find((s) => s.id === f.site_id)?.district;
      if (d) setF((x) => ({ ...x, district: d }));
    }
  }, [f.site_id]);

  const set = <K extends keyof ParcelInput>(k: K, v: ParcelInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const text = (k: keyof ParcelInput, props: React.ComponentProps<typeof Input> = {}) => (
    <Input value={(f[k] as string | null) ?? ''} onChange={(e) => set(k, e.target.value as never)} {...props} />
  );
  const date = (k: 'lease_reg_date' | 'lease_start' | 'lease_end' | 'next_due_date') => (
    <Input type="date" value={f[k] ?? ''} onChange={(e) => set(k, e.target.value || null)} />
  );
  const number = (k: 'area' | 'rent_amount' | 'escalation_pct' | 'escalation_every', props: React.ComponentProps<typeof Input> = {}) => (
    <Input type="number" inputMode="decimal" value={f[k] == null || (k === 'rent_amount' && !f[k]) ? '' : String(f[k])}
      onChange={(e) => set(k, (e.target.value === '' ? (k === 'rent_amount' ? 0 : null) : Number(e.target.value)) as never)} {...props} />
  );

  async function save() {
    if (!f.site_id) return toast.error('Choose the plant.');
    if (f.owner_name.trim().length < 2) return toast.error('Enter the landowner’s name.');
    if (f.rent_amount > 0 && !f.next_due_date) return toast.error('Enter the next rent due date, so reminders can be sent.');
    if (f.bank_ifsc && !/^[a-z]{4}0[a-z0-9]{6}$/i.test(f.bank_ifsc.trim())) return toast.error('The IFSC should look like SBIN0001234.');
    if (f.lease_start && f.lease_end && f.lease_end <= f.lease_start) return toast.error('The lease must end after it starts.');
    setBusy(true);
    try {
      const id = await saveParcel({ ...f, owner_name: f.owner_name.trim(), bank_ifsc: f.bank_ifsc?.trim() || null }, parcel?.id);
      toast.success(parcel ? 'Land record saved' : 'Land record added: now upload its papers');
      await onSaved(id);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }

  const grid = 'grid gap-3 sm:grid-cols-3';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{parcel ? 'Edit land record' : 'Add land record'}</DialogTitle>
          <DialogDescription>One record per leased parcel. A plant on several parcels gets one record for each landowner.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <section className="grid gap-3">
            <p className="text-sm font-semibold">Land</p>
            <div className={grid}>
              <Field label="Plant" required>
                <FilterSelect value={f.site_id || NONE} onChange={(v) => set('site_id', v === NONE ? '' : v)}
                  options={[[NONE, 'Choose…'], ...(sites.data ?? []).map((s) => [s.id, s.name] as [string, string])]} />
              </Field>
              <Field label="Name / block" hint="e.g. Parcel A">{text('title')}</Field>
              <Field label="Khasra no.">{text('khasra_no')}</Field>
              <Field label="Village">{text('village')}</Field>
              <Field label="Tehsil">{text('tehsil')}</Field>
              <Field label="District">{text('district')}</Field>
              <Field label="Area">{number('area', { min: 0, step: 'any' })}</Field>
              <Field label="Unit"><FilterSelect value={f.area_unit} onChange={(v) => set('area_unit', v)} options={Object.entries(AREA_UNIT)} /></Field>
            </div>
          </section>
          <section className="grid gap-3">
            <p className="text-sm font-semibold">Landowner</p>
            <div className={grid}>
              <Field label="Name" required>{text('owner_name')}</Field>
              <Field label="Father’s / husband’s name">{text('owner_father_name')}</Field>
              <Field label="Phone">{text('owner_phone', { inputMode: 'tel' })}</Field>
              <Field label="ID proof">
                <FilterSelect value={f.owner_id_type ?? NONE} onChange={(v) => set('owner_id_type', v === NONE ? null : v)}
                  options={[[NONE, 'Not recorded'], ...Object.entries(ID_TYPE)]} />
              </Field>
              <Field label="ID number" hint={f.owner_id_number ? `Shown in lists as ${masked(f.owner_id_number)}` : undefined}>{text('owner_id_number')}</Field>
              <Field label="Address" className="sm:col-span-3"><Textarea rows={2} value={f.owner_address ?? ''} onChange={(e) => set('owner_address', e.target.value)} /></Field>
            </div>
          </section>
          <section className="grid gap-3">
            <p className="text-sm font-semibold">Bank account for rent</p>
            <div className={grid}>
              <Field label="Account holder">{text('bank_account_name')}</Field>
              <Field label="Bank">{text('bank_name')}</Field>
              <Field label="Branch">{text('bank_branch')}</Field>
              <Field label="Account no.">{text('bank_account_no', { inputMode: 'numeric' })}</Field>
              <Field label="IFSC">{text('bank_ifsc', { className: 'uppercase' })}</Field>
              <Field label="UPI ID">{text('upi_id')}</Field>
            </div>
          </section>
          <section className="grid gap-3">
            <p className="text-sm font-semibold">Lease and rent</p>
            <div className={grid}>
              <Field label="Lease registration no.">{text('lease_reg_no')}</Field>
              <Field label="Registered on">{date('lease_reg_date')}</Field>
              <Field label="Lease status">
                <FilterSelect value={f.status} onChange={(v) => set('status', v as ParcelInput['status'])} options={[['active', 'Active'], ['closed', 'Closed (no reminders)']]} />
              </Field>
              <Field label="Lease from">{date('lease_start')}</Field>
              <Field label="Lease to">{date('lease_end')}</Field>
              <div />
              <Field label="Rent amount (₹)">{number('rent_amount', { min: 0 })}</Field>
              <Field label="Paid">
                <FilterSelect value={f.rent_frequency} onChange={(v) => set('rent_frequency', v)} options={Object.entries(FREQUENCY)} />
              </Field>
              <Field label="Next due date" required={f.rent_amount > 0} hint="Reminders count down to this date">{date('next_due_date')}</Field>
              <Field label="Escalation (%)" hint="Increase in rent, for reference">{number('escalation_pct', { min: 0, max: 100, step: 'any' })}</Field>
              <Field label="Every (years)">{number('escalation_every', { min: 1, max: 30 })}</Field>
              <Field label="Responsible for paying" hint="Also gets the reminders">
                <FilterSelect value={f.responsible_id ?? NONE} onChange={(v) => set('responsible_id', v === NONE ? null : v)}
                  options={[[NONE, 'Nobody in particular'], ...(people.data ?? []).map((x) => [x.id, x.full_name] as [string, string])]} />
              </Field>
            </div>
            <Field label="Notes"><Textarea rows={2} value={f.notes ?? ''} onChange={(e) => set('notes', e.target.value)} /></Field>
          </section>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => void save()} disabled={busy}>{busy && <Loader2 className="animate-spin" />} {parcel ? 'Save' : 'Add land record'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
