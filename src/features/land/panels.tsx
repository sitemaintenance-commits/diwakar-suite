// Land Management: the tables, used on their own pages and inside a plant's
// tabs (siteId set). Each one searches, filters, sorts and pages on its own.
import { Children, Fragment, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  ArrowDownUp, BellRing, Check, Download, Eye, FileText, History, IndianRupee, LockKeyhole, Pencil, Plus, RefreshCw,
  Trash2, Upload, X,
} from 'lucide-react';
import { errorMessage } from '@/lib/errors';
import { supabase } from '@/lib/supabase';
import { fmtDateTime, todayIST } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ConfirmDialog, EmptyState, Pagination, SearchInput, TableSkeleton } from '@/components/common';
import { FilterSelect } from '@/features/admin/users/UsersPage';
import { canPreview, openDocument, removeDocument } from '@/features/documents/api';
import {
  AREA_UNIT, FREQUENCY, ID_TYPE, OWNERSHIP, PAY_MODE, acres, annualRent, approvePayment, categoryLabel, daysUntil,
  docCategories, parcelName, removeRecord, sendReminder, useLandActivity, useLandDocs, useLandRefresh, useReminderLog,
  verifyBank, voidPayment,
  type Installment, type InstStatus, type LandDoc, type Lease, type Owner, type Parcel, type Payment,
} from '@/features/land/api';
import {
  EditPaymentDialog, LeaseDialog, OwnerDialog, ParcelDialog, PaymentDialog, RenewDialog, RevealSecrets, UploadDialog,
  type DocTarget,
} from '@/features/land/forms';
import {
  ALL, BankPill, INST_STATUS, LeasePill, MissingPill, PriorityPill, StatusPill, fmtDMY, inr, plantOptions, type LandCtx,
} from '@/features/land/ui';

const PAGE = 25;

function usePaged<T>(rows: T[], deps: unknown[]) {
  const [page, setPage] = useState(0);
  const key = JSON.stringify(deps);
  const [lastKey, setLastKey] = useState(key);
  if (key !== lastKey) { setLastKey(key); setPage(0); }
  const p = Math.min(page, Math.max(0, Math.ceil(rows.length / PAGE) - 1));
  return { rows: rows.slice(p * PAGE, (p + 1) * PAGE), pager: rows.length > PAGE ? <Pagination page={p} pageSize={PAGE} total={rows.length} onPage={setPage} /> : null };
}

function useSort<T>(rows: T[], keys: Record<string, (r: T) => string | number>, initial: string, initialDesc = false) {
  const [by, setBy] = useState(initial);
  const [desc, setDesc] = useState(initialDesc);
  const sorted = useMemo(() => {
    const f = keys[by];
    if (!f) return rows;
    return [...rows].sort((a, b) => { const x = f(a), y = f(b); return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1); });
  }, [rows, by, desc]); // eslint-disable-line react-hooks/exhaustive-deps
  const head = (key: string, label: ReactNode, cls?: string) => (
    <TableHead className={cls}>
      <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => { if (by === key) setDesc(!desc); else { setBy(key); setDesc(false); } }}>
        {label}<ArrowDownUp className={cn('h-3 w-3', by === key ? 'opacity-100' : 'opacity-30')} />
      </button>
    </TableHead>
  );
  return { sorted, head };
}

const match = (q: string, ...v: (string | null | undefined)[]) => !q || v.some((x) => x?.toLowerCase().includes(q));

/** Search first (takes the room), then filters and buttons at their own width. */
function Toolbar({ children }: { children: ReactNode }) {
  const items = Children.toArray(children).filter(Boolean);
  return (
    <div className="flex flex-wrap items-center gap-2 border-b p-3">
      {items.map((c, i) => <div key={i} className={i === 0 ? 'min-w-[220px] flex-1' : 'w-full sm:w-auto sm:min-w-[180px]'}>{c}</div>)}
    </div>
  );
}

// ---------------------------------------------------------------- land parcels
export function ParcelsPanel({ ctx, siteId, initialFilter }: { ctx: LandCtx; siteId?: string | null; initialFilter?: string }) {
  const [plant, setPlant] = useState(siteId ?? ALL);
  const [search, setSearch] = useState('');
  const [docs, setDocs] = useState(initialFilter ?? ALL);
  const [edit, setEdit] = useState<Parcel | 'new' | null>(null);
  const [del, setDel] = useState<Parcel | null>(null);
  const refresh = useLandRefresh();
  const missingBy = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of ctx.d.missing) if (x.entity_type === 'land_parcel') m.set(x.entity_id, (m.get(x.entity_id) ?? 0) + 1);
    return m;
  }, [ctx.d.missing]);
  const q = search.trim().toLowerCase();
  const rows = ctx.d.parcels.filter((p) => (plant === ALL || p.site_id === plant)
    && (docs === ALL || (docs === 'missing' && (missingBy.get(p.id) ?? 0) > 0))
    && match(q, p.parcel_code, p.title, p.khasra_no, p.khatauni_no, p.village, p.tehsil, p.district, ctx.siteName(p.site_id)));
  const { sorted, head } = useSort(rows, { code: (p) => p.parcel_code, plant: (p) => ctx.siteName(p.site_id), area: (p) => acres(p), village: (p) => p.village ?? '' }, 'plant');
  const { rows: page, pager } = usePaged(sorted, [plant, q, docs]);
  const leasesOf = (id: string) => ctx.d.leases.filter((l) => l.parcel_id === id && l.status === 'active');
  return (
    <Card>
      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search khasra, village, plant…" />
        {!siteId && <FilterSelect value={plant} onChange={setPlant} options={plantOptions(ctx)} />}
        <FilterSelect value={docs} onChange={setDocs} options={[[ALL, 'Any papers'], ['missing', 'Papers missing']]} />
        {ctx.can.records.create && <Button onClick={() => setEdit('new')} className="w-full sm:w-auto"><Plus />Add land</Button>}
      </Toolbar>
      {ctx.loading ? <TableSkeleton cols={7} /> : !rows.length ? (
        <EmptyState title="No land here" description={ctx.can.records.create ? 'Add the land under the plant: khasra, area, location.' : 'Nothing matches the filters.'} />
      ) : (
        <Table>
          <TableHeader><TableRow>
            {head('code', 'Code')}{!siteId && head('plant', 'Plant')}<TableHead>Land</TableHead>{head('village', 'Location')}
            {head('area', 'Area', 'text-right')}<TableHead>Ownership</TableHead><TableHead>Landowner(s)</TableHead><TableHead>Papers</TableHead><TableHead />
          </TableRow></TableHeader>
          <TableBody>
            {page.map((p) => (
              <TableRow key={p.id}>
                <TableCell className="font-mono text-xs">{p.parcel_code}</TableCell>
                {!siteId && <TableCell><Link className="hover:underline" to={`/land/plant/${p.site_id}`}>{ctx.siteName(p.site_id)}</Link></TableCell>}
                <TableCell><div className="font-medium">{p.title || '—'}</div><div className="text-xs text-muted-foreground">{[p.khasra_no && `Khasra ${p.khasra_no}`, p.khatauni_no && `Khatauni ${p.khatauni_no}`].filter(Boolean).join(' · ')}</div></TableCell>
                <TableCell className="text-sm">{[p.village, p.tehsil, p.district].filter(Boolean).join(', ') || '—'}</TableCell>
                <TableCell className="tabular text-right">{p.area ? `${p.area} ${AREA_UNIT[p.area_unit] ?? p.area_unit}` : '—'}</TableCell>
                <TableCell className="text-sm">{p.ownership_type ? OWNERSHIP[p.ownership_type] : '—'}</TableCell>
                <TableCell className="text-sm">{[...new Set(leasesOf(p.id).map((l) => ctx.maps.owner.get(l.owner_id)?.name))].filter(Boolean).join(', ') || '—'}</TableCell>
                <TableCell><MissingPill n={missingBy.get(p.id) ?? 0} /></TableCell>
                <TableCell className="whitespace-nowrap text-right">
                  {ctx.can.records.edit && <Button size="icon-sm" variant="ghost" onClick={() => setEdit(p)} aria-label="Edit"><Pencil /></Button>}
                  {ctx.can.records.delete && <Button size="icon-sm" variant="ghost" onClick={() => setDel(p)} aria-label="Delete"><Trash2 /></Button>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {pager}
      {edit && <ParcelDialog ctx={ctx} parcel={edit} siteId={siteId ?? (plant !== ALL ? plant : null)} onClose={() => setEdit(null)} />}
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} title="Delete this land?" destructive confirmLabel="Delete"
        description="It is removed from the lists (kept in the audit log). Leases on it must be removed first."
        onConfirm={async () => { try { await removeRecord('land_parcels', del!.id); toast.success('Land deleted'); await refresh(); } catch (e) { toast.error(errorMessage(e)); } setDel(null); }} />
    </Card>
  );
}

// ---------------------------------------------------------------- landowners
export function OwnersPanel({ ctx, siteId }: { ctx: LandCtx; siteId?: string | null }) {
  const [plant, setPlant] = useState(siteId ?? ALL);
  const [search, setSearch] = useState('');
  const [bank, setBank] = useState(ALL);
  const [edit, setEdit] = useState<Owner | 'new' | null>(null);
  const [del, setDel] = useState<Owner | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const refresh = useLandRefresh();
  const q = search.trim().toLowerCase();
  const rows = ctx.d.owners.filter((o) => (plant === ALL || o.site_id === plant) && (bank === ALL || o.bank_status === bank)
    && match(q, o.name, o.father_name, o.phone, o.email, o.bank_name, o.ifsc, ctx.siteName(o.site_id)));
  const { sorted, head } = useSort(rows, { name: (o) => o.name, plant: (o) => ctx.siteName(o.site_id) }, 'name');
  const { rows: page, pager } = usePaged(sorted, [plant, q, bank]);
  const outstanding = (id: string) => ctx.d.leases.filter((l) => l.owner_id === id)
    .flatMap((l) => ctx.maps.instsByLease.get(l.id) ?? []).filter((i) => i.due_date <= todayIST()).reduce((s, i) => s + Number(i.land_inst_state.balance), 0);
  return (
    <Card>
      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search name, phone, bank…" />
        {!siteId && <FilterSelect value={plant} onChange={setPlant} options={plantOptions(ctx)} />}
        <FilterSelect value={bank} onChange={setBank} options={[[ALL, 'Any bank status'], ['verified', 'Bank verified'], ['not_verified', 'Not verified'], ['rejected', 'Rejected']]} />
        {ctx.can.owners.create && <Button onClick={() => setEdit('new')} className="w-full sm:w-auto"><Plus />Add landowner</Button>}
      </Toolbar>
      {ctx.loading ? <TableSkeleton cols={7} /> : !rows.length ? <EmptyState title="No landowners here" /> : (
        <Table>
          <TableHeader><TableRow>
            {head('name', 'Landowner')}{!siteId && head('plant', 'Plant')}<TableHead>Contact</TableHead><TableHead>ID proof</TableHead>
            <TableHead>Bank account</TableHead><TableHead>Bank status</TableHead>{ctx.can.rent.view && <TableHead className="text-right">Outstanding</TableHead>}<TableHead />
          </TableRow></TableHeader>
          <TableBody>
            {page.map((o) => (
              <Fragment key={o.id}>
                <TableRow className="cursor-pointer" onClick={() => setOpen(open === o.id ? null : o.id)}>
                  <TableCell><div className="font-medium">{o.name}</div>{o.father_name && <div className="text-xs text-muted-foreground">s/o, w/o {o.father_name}</div>}</TableCell>
                  {!siteId && <TableCell>{ctx.siteName(o.site_id)}</TableCell>}
                  <TableCell className="text-sm">{o.phone ?? '—'}{o.email && <div className="text-xs text-muted-foreground">{o.email}</div>}</TableCell>
                  <TableCell className="text-sm">{o.id_type ? `${ID_TYPE[o.id_type]} ${o.id_last4 ? `•••• ${o.id_last4}` : ''}` : '—'}</TableCell>
                  <TableCell className="text-sm">{o.bank_name ? <>{o.bank_name}<div className="tabular text-xs text-muted-foreground">{o.account_last4 ? `A/c •••• ${o.account_last4}` : 'No account no.'} · {o.ifsc ?? 'No IFSC'}</div></> : '—'}</TableCell>
                  <TableCell><BankPill status={o.bank_status} /></TableCell>
                  {ctx.can.rent.view && <TableCell className="tabular text-right">{inr(outstanding(o.id))}</TableCell>}
                  <TableCell className="whitespace-nowrap text-right" onClick={(e) => e.stopPropagation()}>
                    {ctx.can.owners.edit && <Button size="icon-sm" variant="ghost" onClick={() => setEdit(o)} aria-label="Edit"><Pencil /></Button>}
                    {ctx.can.owners.delete && <Button size="icon-sm" variant="ghost" onClick={() => setDel(o)} aria-label="Delete"><Trash2 /></Button>}
                  </TableCell>
                </TableRow>
                {open === o.id && (
                  <TableRow className="bg-muted/30 hover:bg-muted/30">
                    <TableCell colSpan={8}>
                      <div className="grid gap-2 text-sm sm:grid-cols-3">
                        <div><span className="text-muted-foreground">Address: </span>{o.address ?? '—'}</div>
                        <div><span className="text-muted-foreground">Account holder: </span>{o.account_holder ?? '—'}</div>
                        <div><span className="text-muted-foreground">Branch: </span>{o.bank_branch ?? '—'} · {o.account_type ?? '—'}</div>
                        <div><span className="text-muted-foreground">UPI: </span>{o.upi_id ?? '—'}</div>
                        <div><span className="text-muted-foreground">Alt. phone: </span>{o.alt_phone ?? '—'}</div>
                        <div><span className="text-muted-foreground">Remarks: </span>{o.remarks ?? '—'}</div>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {ctx.can.sensitive.view ? <RevealSecrets owner={o} />
                          : <span className="flex items-center gap-1 text-xs text-muted-foreground"><LockKeyhole className="h-3.5 w-3.5" />Full bank and ID numbers are restricted.</span>}
                        {ctx.can.sensitive.edit && o.bank_status !== 'verified' && (
                          <Button size="sm" variant="outline" onClick={async () => { try { await verifyBank(o.id, 'verified'); toast.success('Bank details marked verified'); await refresh(); } catch (e) { toast.error(errorMessage(e)); } }}><Check />Mark bank verified</Button>
                        )}
                        {ctx.can.sensitive.edit && o.bank_status !== 'rejected' && (
                          <Button size="sm" variant="ghost" onClick={async () => { try { await verifyBank(o.id, 'rejected'); toast.success('Bank details marked rejected'); await refresh(); } catch (e) { toast.error(errorMessage(e)); } }}><X />Reject</Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            ))}
          </TableBody>
        </Table>
      )}
      {pager}
      {edit && <OwnerDialog ctx={ctx} owner={edit} siteId={siteId ?? (plant !== ALL ? plant : null)} onClose={() => setEdit(null)} />}
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} title="Delete this landowner?" destructive confirmLabel="Delete"
        description="Removed from the lists; kept in the audit log."
        onConfirm={async () => { try { await removeRecord('land_owners', del!.id); toast.success('Landowner deleted'); await refresh(); } catch (e) { toast.error(errorMessage(e)); } setDel(null); }} />
    </Card>
  );
}

// ---------------------------------------------------------------- leases
export function LeasesPanel({ ctx, siteId, initialFilter }: { ctx: LandCtx; siteId?: string | null; initialFilter?: string }) {
  const [plant, setPlant] = useState(siteId ?? ALL);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState(initialFilter ?? ALL);
  const [edit, setEdit] = useState<Lease | 'new' | null>(null);
  const [renew, setRenew] = useState<Lease | null>(null);
  const [del, setDel] = useState<Lease | null>(null);
  const refresh = useLandRefresh();
  const q = search.trim().toLowerCase();
  const rows = ctx.d.leases.filter((l) => {
    const d = daysUntil(l.end_date);
    return (plant === ALL || l.site_id === plant)
      && (status === ALL || l.status === status || (status === 'expiring' && l.status === 'active' && d != null && d >= 0 && d <= 180))
      && match(q, l.agreement_no, l.registration_no, ctx.maps.owner.get(l.owner_id)?.name, parcelName(ctx.maps.parcel.get(l.parcel_id)), ctx.siteName(l.site_id));
  });
  const { sorted, head } = useSort(rows, {
    plant: (l) => ctx.siteName(l.site_id), start: (l) => l.start_date, end: (l) => l.end_date ?? '9999', rent: (l) => annualRent(l),
  }, 'end');
  const { rows: page, pager } = usePaged(sorted, [plant, q, status]);
  return (
    <Card>
      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search agreement, landowner, khasra…" />
        {!siteId && <FilterSelect value={plant} onChange={setPlant} options={plantOptions(ctx)} />}
        <FilterSelect value={status} onChange={setStatus} options={[[ALL, 'Any status'], ['active', 'Active'], ['expiring', 'Expiring in 180 days'], ['expired', 'Expired'], ['renewed', 'Renewed'], ['terminated', 'Terminated']]} />
        {ctx.can.leases.create && <Button onClick={() => setEdit('new')} className="w-full sm:w-auto"><Plus />Add lease</Button>}
      </Toolbar>
      {ctx.loading ? <TableSkeleton cols={8} /> : !rows.length ? <EmptyState title="No lease agreements here" /> : (
        <Table>
          <TableHeader><TableRow>
            <TableHead>Agreement</TableHead>{!siteId && head('plant', 'Plant')}<TableHead>Landowner · Land</TableHead>
            {head('start', 'Start')}{head('end', 'Expiry')}<TableHead>Rent</TableHead>{head('rent', 'Annual now', 'text-right')}<TableHead>Status</TableHead><TableHead />
          </TableRow></TableHeader>
          <TableBody>
            {page.map((l) => (
              <TableRow key={l.id}>
                <TableCell><div className="font-medium">{l.agreement_no ?? '—'}</div><div className="text-xs text-muted-foreground">{l.registration_no ? `Reg. ${l.registration_no}${l.registration_date ? `, ${fmtDMY(l.registration_date)}` : ''}` : 'Not registered'}{l.previous_lease_id && ' · renewal'}</div></TableCell>
                {!siteId && <TableCell><Link className="hover:underline" to={`/land/plant/${l.site_id}`}>{ctx.siteName(l.site_id)}</Link></TableCell>}
                <TableCell className="text-sm"><div>{ctx.maps.owner.get(l.owner_id)?.name ?? '—'}</div><div className="text-xs text-muted-foreground">{parcelName(ctx.maps.parcel.get(l.parcel_id))}</div></TableCell>
                <TableCell className="tabular whitespace-nowrap text-sm">{fmtDMY(l.start_date)}</TableCell>
                <TableCell className="tabular whitespace-nowrap text-sm">{fmtDMY(l.end_date, 'Open-ended')}</TableCell>
                <TableCell className="text-sm">{inr(l.rent_amount)} {FREQUENCY[l.rent_frequency]?.toLowerCase()}{l.rent_frequency === 'custom' && ` (${l.custom_months} mo)`}
                  {Number(l.escalation_pct) > 0 && <div className="text-xs text-muted-foreground">+{Number(l.escalation_pct)}% every {l.escalation_every} yr</div>}</TableCell>
                <TableCell className="tabular text-right">{inr(annualRent(l))}</TableCell>
                <TableCell><LeasePill lease={l} /></TableCell>
                <TableCell className="whitespace-nowrap text-right">
                  {ctx.can.leases.create && ctx.can.leases.edit && ['active', 'expired'].includes(l.status) && <Button size="sm" variant="outline" onClick={() => setRenew(l)}><RefreshCw />Renew</Button>}
                  {ctx.can.leases.edit && <Button size="icon-sm" variant="ghost" onClick={() => setEdit(l)} aria-label="Edit"><Pencil /></Button>}
                  {ctx.can.leases.delete && <Button size="icon-sm" variant="ghost" onClick={() => setDel(l)} aria-label="Delete"><Trash2 /></Button>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {pager}
      {edit && <LeaseDialog ctx={ctx} lease={edit} siteId={siteId ?? (plant !== ALL ? plant : null)} onClose={() => setEdit(null)} />}
      {renew && <RenewDialog lease={renew} onClose={() => setRenew(null)} />}
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} title="Delete this lease?" destructive confirmLabel="Delete"
        description="Unpaid installments are cancelled; paid ones and payments are kept."
        onConfirm={async () => { try { await removeRecord('land_leases', del!.id); toast.success('Lease deleted'); await refresh(); } catch (e) { toast.error(errorMessage(e)); } setDel(null); }} />
    </Card>
  );
}

// ---------------------------------------------------------------- documents
export function DocumentsPanel({ ctx, siteId, initialFilter }: { ctx: LandCtx; siteId?: string | null; initialFilter?: string }) {
  const [plant, setPlant] = useState(siteId ?? ALL);
  const [cat, setCat] = useState(ALL);
  const [view, setView] = useState(initialFilter ?? 'files');
  const [search, setSearch] = useState('');
  const [history, setHistory] = useState(false);
  const [upload, setUpload] = useState<{ category?: string | null; replaces?: LandDoc | null } | null>(null);
  const [del, setDel] = useState<LandDoc | null>(null);
  const refresh = useLandRefresh();
  const site = siteId ?? (plant !== ALL ? plant : null);
  const docsQ = useLandDocs({ all: true });
  const cats = docCategories(ctx.settings);
  const entityLabel = (d: Pick<LandDoc, 'entity_type' | 'entity_id'>) =>
    d.entity_type === 'land_parcel' ? parcelName(ctx.maps.parcel.get(d.entity_id))
      : d.entity_type === 'land_owner' ? ctx.maps.owner.get(d.entity_id)?.name ?? '—'
      : ctx.leaseTitle(ctx.maps.lease.get(d.entity_id));
  const targets: DocTarget[] = [
    ...ctx.d.parcels.filter((p) => !site || p.site_id === site).map((p) => ({ entityType: 'land_parcel' as const, entityId: p.id, siteId: p.site_id, label: `${ctx.siteName(p.site_id)} · ${parcelName(p)}` })),
    ...ctx.d.owners.filter((o) => !site || o.site_id === site).map((o) => ({ entityType: 'land_owner' as const, entityId: o.id, siteId: o.site_id, label: `${ctx.siteName(o.site_id)} · ${o.name}` })),
    ...ctx.d.leases.filter((l) => (!site || l.site_id === site) && l.status !== 'renewed').map((l) => ({ entityType: 'land_lease' as const, entityId: l.id, siteId: l.site_id, label: `${ctx.siteName(l.site_id)} · ${ctx.leaseTitle(l)}` })),
  ];
  const q = search.trim().toLowerCase();
  const docs = (docsQ.data ?? []).filter((d) => (!site || d.site_id === site) && (cat === ALL || d.category === cat)
    && (history || !d.details?.replaced_by)
    && match(q, d.file_name, d.notes, categoryLabel(d.category, ctx.settings), entityLabel(d), ctx.siteName(d.site_id)));
  const { sorted, head } = useSort(docs, { date: (d) => d.created_at, name: (d) => d.file_name.toLowerCase(), cat: (d) => categoryLabel(d.category, ctx.settings), exp: (d) => d.valid_until ?? '9999' }, 'date', true);
  const { rows: page, pager } = usePaged(sorted, [site, cat, q, history, view]);
  const missing = ctx.d.missing.filter((m) => (!site || m.site_id === site) && (cat === ALL || m.category === cat));
  const missingKey = [...new Map(missing.map((m) => [`${m.entity_id}:${m.category}`, m])).values()];
  const canUpload = ctx.can.documents.create || ctx.can.documents.edit;
  const who = (id: string | null) => (id && ctx.maps.person.get(id)?.full_name) || '—';
  // Sensitive papers the person cannot open still show as present (from land_doc_presence).
  const hiddenSensitive = ctx.can.sensitive.view ? [] : ctx.d.presence.filter((p) => ['owner_id', 'bank_details', 'cancelled_cheque'].includes(p.category)
    && (!site || ctx.maps.owner.get(p.entity_id)?.site_id === site));
  return (
    <Card>
      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search file, category, landowner…" />
        {!siteId && <FilterSelect value={plant} onChange={setPlant} options={plantOptions(ctx)} />}
        <FilterSelect value={cat} onChange={setCat} options={[[ALL, 'All categories'], ...cats.map((c) => [c.key, c.label] as [string, string])]} />
        <FilterSelect value={view} onChange={setView} options={[['files', 'Files'], ['missing', `Missing papers (${missingKey.length})`]]} />
        {view === 'files' && <Button variant={history ? 'secondary' : 'outline'} onClick={() => setHistory(!history)} className="w-full sm:w-auto"><History />{history ? 'Hide old versions' : 'Show old versions'}</Button>}
        {canUpload && <Button onClick={() => setUpload({})} className="w-full sm:w-auto" disabled={!targets.length}><Upload />Upload</Button>}
      </Toolbar>
      {view === 'missing' ? (
        !missingKey.length ? <EmptyState title="Nothing missing" description="Every active lease has the required papers." /> : (
          <Table>
            <TableHeader><TableRow><TableHead>Plant</TableHead><TableHead>Missing paper</TableHead><TableHead>For</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {missingKey.map((m) => (
                <TableRow key={`${m.entity_id}:${m.category}`}>
                  <TableCell>{ctx.siteName(m.site_id)}</TableCell>
                  <TableCell><span className="inline-flex items-center gap-1.5 font-medium text-red-700"><X className="h-3.5 w-3.5" />{categoryLabel(m.category, ctx.settings)}</span></TableCell>
                  <TableCell className="text-sm">{entityLabel(m)}</TableCell>
                  <TableCell className="text-right">{canUpload && (!['owner_id', 'bank_details'].includes(m.category) || ctx.can.sensitive.edit) &&
                    <Button size="sm" variant="outline" onClick={() => setUpload({ category: m.category })}><Upload />Upload</Button>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )
      ) : docsQ.isLoading ? <TableSkeleton cols={6} /> : !docs.length && !hiddenSensitive.length ? <EmptyState icon={FileText} title="No documents yet" /> : (
        <Table>
          <TableHeader><TableRow>
            {head('name', 'Document')}{head('cat', 'Category')}<TableHead>For</TableHead>{!siteId && <TableHead>Plant</TableHead>}
            {head('date', 'Uploaded')}{head('exp', 'Valid until')}<TableHead />
          </TableRow></TableHeader>
          <TableBody>
            {page.map((d) => {
              const exp = daysUntil(d.valid_until);
              const old = !!d.details?.replaced_by;
              return (
                <TableRow key={d.id} className={cn(old && 'opacity-60')}>
                  <TableCell>
                    <div className="flex items-center gap-1.5 font-medium">{d.module_key === 'land.sensitive' && <LockKeyhole className="h-3.5 w-3.5 text-amber-600" />}{d.file_name}</div>
                    <div className="text-xs text-muted-foreground">v{d.details?.version ?? 1}{old && ` · replaced ${fmtDMY(d.details?.replaced_on)}`}{d.notes && ` · ${d.notes}`}</div>
                  </TableCell>
                  <TableCell className="text-sm">{categoryLabel(d.category, ctx.settings)}</TableCell>
                  <TableCell className="text-sm">{d.entity_type === 'land_payment' ? `Rent receipt · ${ctx.leaseTitle(ctx.maps.lease.get(d.entity_id))}` : entityLabel(d)}</TableCell>
                  {!siteId && <TableCell className="text-sm">{ctx.siteName(d.site_id)}</TableCell>}
                  <TableCell className="whitespace-nowrap text-sm"><div className="tabular">{fmtDMY(d.created_at)}</div><div className="text-xs text-muted-foreground">{who(d.created_by)}</div></TableCell>
                  <TableCell className={cn('tabular text-sm', exp != null && exp < 0 && 'font-medium text-red-700', exp != null && exp >= 0 && exp <= 30 && 'text-orange-700')}>
                    {fmtDMY(d.valid_until)}{exp != null && exp < 0 && ' (expired)'}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {canPreview(d) && <Button size="icon-sm" variant="ghost" aria-label="Preview" onClick={() => openDocument(d, false).catch((e) => toast.error(errorMessage(e)))}><Eye /></Button>}
                    <Button size="icon-sm" variant="ghost" aria-label="Download" onClick={() => openDocument(d, true).catch((e) => toast.error(errorMessage(e)))}><Download /></Button>
                    {canUpload && !old && (d.module_key !== 'land.sensitive' || ctx.can.sensitive.edit) && <Button size="icon-sm" variant="ghost" aria-label="Replace with a new version" title="Replace (keeps the old version)" onClick={() => setUpload({ replaces: d })}><RefreshCw /></Button>}
                    {ctx.can.documents.delete && <Button size="icon-sm" variant="ghost" aria-label="Delete" onClick={() => setDel(d)}><Trash2 /></Button>}
                  </TableCell>
                </TableRow>
              );
            })}
            {hiddenSensitive.map((p) => (
              <TableRow key={`h-${p.entity_id}-${p.category}`} className="text-muted-foreground">
                <TableCell><span className="flex items-center gap-1.5"><LockKeyhole className="h-3.5 w-3.5" />{p.docs} restricted file(s)</span></TableCell>
                <TableCell className="text-sm">{categoryLabel(p.category, ctx.settings)}</TableCell>
                <TableCell className="text-sm">{ctx.maps.owner.get(p.entity_id)?.name ?? '—'}</TableCell>
                {!siteId && <TableCell className="text-sm">{ctx.siteName(ctx.maps.owner.get(p.entity_id)?.site_id)}</TableCell>}
                <TableCell colSpan={3} className="text-xs">Filed. Only people allowed to see bank and ID details can open it.</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {view === 'files' && pager}
      {upload && <UploadDialog ctx={ctx} targets={targets} category={upload.category} replaces={upload.replaces} onClose={() => setUpload(null)} />}
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} title={`Delete ${del?.file_name}?`} destructive confirmLabel="Delete"
        description="The file is deleted for good. To keep the old file, use Replace instead."
        onConfirm={async () => { try { await removeDocument(del!); toast.success('Document deleted'); await refresh(); } catch (e) { toast.error(errorMessage(e)); } setDel(null); }} />
    </Card>
  );
}

// ---------------------------------------------------------------- rent
export const RENT_VIEWS: [string, string][] = [
  ['upcoming', 'Upcoming'], ['due_soon', 'Due soon'], ['due_today', 'Due today'], ['overdue', 'Overdue'], ['outstanding', 'All outstanding'],
  ['schedule', 'Full schedule'], ['history', 'Payment history'], ['pending', 'Awaiting approval'],
];
function inView(i: Installment, view: string, soon: number) {
  const s = i.land_inst_state;
  switch (view) {
    case 'upcoming': return s.balance > 0 && s.days > 0 && s.days <= Math.max(soon, 90);
    case 'due_soon': return s.balance > 0 && s.days >= 0 && s.days <= soon;
    case 'due_today': return s.balance > 0 && s.days === 0;
    case 'overdue': return s.balance > 0 && s.days < 0;
    case 'outstanding': return s.balance > 0 && s.days <= 0;
    default: return true;
  }
}

export function RentPanel({ ctx, siteId, leaseId, initialView }: { ctx: LandCtx; siteId?: string | null; leaseId?: string | null; initialView?: string }) {
  const [view, setView] = useState(initialView ?? 'upcoming');
  const [plant, setPlant] = useState(siteId ?? ALL);
  const [status, setStatus] = useState(ALL);
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [pay, setPay] = useState<{ inst?: Installment | null; lease?: string | null } | null>(null);
  const [edit, setEdit] = useState<Payment | null>(null);
  const [voiding, setVoiding] = useState<Payment | null>(null);
  const [reason, setReason] = useState('');
  const refresh = useLandRefresh();
  const q = search.trim().toLowerCase();
  const leaseOk = (l: Lease | undefined) => !!l && (plant === ALL || l.site_id === plant) && (!leaseId || l.id === leaseId)
    && match(q, l.agreement_no, ctx.maps.owner.get(l.owner_id)?.name, parcelName(ctx.maps.parcel.get(l.parcel_id)), ctx.siteName(l.site_id));
  const insts = ctx.d.installments.filter((i) => leaseOk(ctx.maps.lease.get(i.lease_id)) && inView(i, view, ctx.settings.due_soon_days)
    && (status === ALL || i.land_inst_state.status === status || (status === 'overdue' && i.land_inst_state.overdue))
    && (!from || i.due_date >= from) && (!to || i.due_date <= to)
    && (view !== 'schedule' || true));
  const pays = ctx.d.payments.filter((p) => leaseOk(ctx.maps.lease.get(p.lease_id)) && (view !== 'pending' || (p.approval_status === 'pending' && !p.deleted_at))
    && (!from || p.paid_on >= from) && (!to || p.paid_on <= to));
  const instSort = useSort(insts, { due: (i) => i.due_date, amount: (i) => Number(i.amount), balance: (i) => Number(i.land_inst_state.balance), plant: (i) => ctx.siteName(i.site_id) }, 'due');
  const paySort = useSort(pays, { date: (p) => p.paid_on, amount: (p) => Number(p.amount) }, 'date', true);
  const isPay = view === 'history' || view === 'pending';
  const { rows: page, pager } = usePaged<Installment | Payment>(isPay ? paySort.sorted : instSort.sorted, [view, plant, status, q, from, to]);
  const total = (isPay ? pays.filter((p) => !p.deleted_at && p.approval_status !== 'rejected').reduce((s, p) => s + Number(p.amount), 0)
    : insts.reduce((s, i) => s + Number(i.land_inst_state.balance), 0));
  const who = (id: string | null) => (id && ctx.maps.person.get(id)?.full_name) || '—';
  const leaseCell = (leaseId2: string) => {
    const l = ctx.maps.lease.get(leaseId2);
    return <div className="text-sm"><div>{ctx.maps.owner.get(l?.owner_id ?? '')?.name ?? '—'}</div><div className="text-xs text-muted-foreground">{!siteId && `${ctx.siteName(l?.site_id)} · `}{parcelName(ctx.maps.parcel.get(l?.parcel_id ?? ''))}</div></div>;
  };
  return (
    <Card>
      <div className="flex flex-wrap gap-1 border-b px-3 pt-3">
        {RENT_VIEWS.map(([k, label]) => (
          <button key={k} type="button" onClick={() => setView(k)}
            className={cn('-mb-px border-b-2 px-3 py-2 text-sm font-medium', view === k ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>
            {label}{k === 'pending' && ctx.d.payments.some((p) => p.approval_status === 'pending' && !p.deleted_at) && <span className="ml-1 rounded-full bg-orange-100 px-1.5 text-xs text-orange-700">{ctx.d.payments.filter((p) => p.approval_status === 'pending' && !p.deleted_at).length}</span>}
          </button>
        ))}
      </div>
      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search landowner, agreement, khasra…" />
        {!siteId && <FilterSelect value={plant} onChange={setPlant} options={plantOptions(ctx)} />}
        {!isPay && <FilterSelect value={status} onChange={setStatus} options={[[ALL, 'Any status'], ...(Object.keys(INST_STATUS) as InstStatus[]).filter((s) => s !== 'cancelled').map((s) => [s, INST_STATUS[s].label] as [string, string])]} />}
        <label className="flex items-center gap-1 text-xs text-muted-foreground">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9 rounded-md border bg-card px-2 text-sm" /></label>
        <label className="flex items-center gap-1 text-xs text-muted-foreground">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-9 rounded-md border bg-card px-2 text-sm" /></label>
        {ctx.can.rent.create && <Button onClick={() => setPay({ lease: leaseId })} className="w-full sm:w-auto"><IndianRupee />Record payment</Button>}
      </Toolbar>
      <div className="flex items-center justify-between px-4 py-2 text-sm text-muted-foreground">
        <span>{isPay ? `${pays.length} payment(s)` : `${insts.length} installment(s)`}</span>
        <span className="tabular">{isPay ? 'Total paid' : 'Balance'}: <b className="text-foreground">{inr(total)}</b></span>
      </div>
      {ctx.loading ? <TableSkeleton cols={8} /> : !(isPay ? pays.length : insts.length) ? (
        <EmptyState title={view === 'overdue' ? 'Nothing overdue' : view === 'due_today' ? 'Nothing due today' : 'Nothing here'} />
      ) : isPay ? (
        <Table>
          <TableHeader><TableRow>
            {paySort.head('date', 'Paid on')}<TableHead>Landowner · Land</TableHead><TableHead>For period</TableHead>{paySort.head('amount', 'Amount', 'text-right')}
            <TableHead>Mode · UTR</TableHead><TableHead>Status</TableHead><TableHead>Recorded by</TableHead><TableHead />
          </TableRow></TableHeader>
          <TableBody>
            {(page as unknown as Payment[]).map((p) => {
              const i = ctx.d.installments.find((x) => x.id === p.installment_id);
              return (
                <TableRow key={p.id} className={cn(p.deleted_at && 'opacity-60 line-through decoration-slate-400')}>
                  <TableCell className="tabular whitespace-nowrap">{fmtDMY(p.paid_on)}</TableCell>
                  <TableCell>{leaseCell(p.lease_id)}</TableCell>
                  <TableCell className="tabular text-sm">{i ? `${fmtDMY(i.period_start)} – ${fmtDMY(i.period_end)}` : '—'}<div className="text-xs text-muted-foreground">due {fmtDMY(i?.due_date)}</div></TableCell>
                  <TableCell className="tabular text-right font-medium">{inr(p.amount)}</TableCell>
                  <TableCell className="text-sm">{PAY_MODE[p.mode] ?? p.mode}<div className="text-xs text-muted-foreground">{p.reference ?? '—'}</div></TableCell>
                  <TableCell className="text-sm">
                    {p.deleted_at ? <span className="text-red-700 no-underline">Voided{p.void_reason && `: ${p.void_reason}`}</span>
                      : p.approval_status === 'pending' ? <span className="text-orange-700">Awaiting approval</span>
                      : p.approval_status === 'rejected' ? <span className="text-red-700">Rejected{p.approval_note && `: ${p.approval_note}`}</span>
                      : <span className="text-green-700">Approved</span>}
                    {p.remarks && <div className="text-xs text-muted-foreground">{p.remarks}</div>}
                  </TableCell>
                  <TableCell className="text-sm">{who(p.created_by)}<div className="text-xs text-muted-foreground">{fmtDateTime(p.created_at)}</div></TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {p.receipt_doc_id && <ReceiptButton id={p.receipt_doc_id} />}
                    {!p.deleted_at && p.approval_status === 'pending' && ctx.can.rent.approve && (
                      <>
                        <Button size="icon-sm" variant="ghost" aria-label="Approve" title="Approve" onClick={async () => { try { await approvePayment(p.id, true); toast.success('Approved'); await refresh(); } catch (e) { toast.error(errorMessage(e)); } }}><Check className="text-green-700" /></Button>
                        <Button size="icon-sm" variant="ghost" aria-label="Reject" title="Reject" onClick={async () => { const note = window.prompt('Why is it rejected?') ?? ''; try { await approvePayment(p.id, false, note); toast.success('Rejected'); await refresh(); } catch (e) { toast.error(errorMessage(e)); } }}><X className="text-red-700" /></Button>
                      </>
                    )}
                    {!p.deleted_at && ctx.can.rent.edit && <Button size="icon-sm" variant="ghost" aria-label="Correct" title="Correct" onClick={() => setEdit(p)}><Pencil /></Button>}
                    {!p.deleted_at && ctx.can.rent.delete && <Button size="icon-sm" variant="ghost" aria-label="Void" title="Void" onClick={() => { setReason(''); setVoiding(p); }}><Trash2 /></Button>}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : (
        <Table>
          <TableHeader><TableRow>
            {instSort.head('due', 'Due date')}<TableHead>Landowner · Land</TableHead><TableHead>Period</TableHead>
            {instSort.head('amount', 'Amount', 'text-right')}<TableHead className="text-right">Paid</TableHead>{instSort.head('balance', 'Balance', 'text-right')}<TableHead>Status</TableHead><TableHead />
          </TableRow></TableHeader>
          <TableBody>
            {(page as unknown as Installment[]).map((i) => {
              const s = i.land_inst_state;
              return (
                <TableRow key={i.id}>
                  <TableCell className="tabular whitespace-nowrap"><div>{fmtDMY(i.due_date)}</div><div className="text-xs text-muted-foreground">{s.balance <= 0 ? '' : s.days > 0 ? `in ${s.days} days` : s.days === 0 ? 'today' : `${-s.days} days late`}</div></TableCell>
                  <TableCell>{leaseCell(i.lease_id)}</TableCell>
                  <TableCell className="tabular text-sm">{fmtDMY(i.period_start)} – {fmtDMY(i.period_end)}{i.escalation_step > 0 && <div className="text-xs text-muted-foreground">escalated ×{i.escalation_step}</div>}</TableCell>
                  <TableCell className="tabular text-right">{inr(i.amount)}</TableCell>
                  <TableCell className="tabular text-right">{inr(s.paid)}</TableCell>
                  <TableCell className="tabular text-right font-medium">{inr(s.balance)}</TableCell>
                  <TableCell><StatusPill inst={i} /></TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {s.balance > 0 && ctx.can.rent.create && <Button size="sm" variant="outline" onClick={() => setPay({ inst: i })}>Pay</Button>}
                    {s.balance > 0 && ctx.can.reminders.create && <Button size="icon-sm" variant="ghost" aria-label="Send reminder now" title="Send reminder now"
                      onClick={async () => { try { const n = await sendReminder(i.id); toast.success(`Reminder sent to ${n} people`); await refresh(); } catch (e) { toast.error(errorMessage(e)); } }}><BellRing /></Button>}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {pager}
      {pay && <PaymentDialog ctx={ctx} leaseId={pay.lease} installment={pay.inst} onClose={() => setPay(null)} />}
      {edit && <EditPaymentDialog payment={edit} onClose={() => setEdit(null)} />}
      <ConfirmDialog open={!!voiding} onOpenChange={(o) => !o && setVoiding(null)} title="Void this payment?" destructive confirmLabel="Void payment"
        description={<span className="block space-y-2"><span className="block">It stays in the history, struck through, with the reason. The installment becomes due again.</span>
          <input autoFocus className="h-9 w-full rounded-md border bg-card px-2 text-sm text-foreground" placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} /></span>}
        onConfirm={async () => { try { await voidPayment(voiding!.id, reason); toast.success('Payment voided'); await refresh(); } catch (e) { toast.error(errorMessage(e)); } setVoiding(null); }} />
    </Card>
  );
}

function ReceiptButton({ id }: { id: string }) {
  return (
    <Button size="icon-sm" variant="ghost" aria-label="Receipt" title="Open receipt" onClick={async () => {
      try {
        const { data, error } = await supabase.from('documents').select('storage_path, file_name').eq('id', id).single();
        if (error) throw error;
        await openDocument(data, false);
      } catch (e) { toast.error(errorMessage(e)); }
    }}><FileText /></Button>
  );
}

// ---------------------------------------------------------------- reminders
export function RemindersPanel({ ctx, siteId }: { ctx: LandCtx; siteId?: string | null }) {
  const log = useReminderLog(ctx.can.reminders.view);
  const [plant, setPlant] = useState(siteId ?? ALL);
  const [kind, setKind] = useState(ALL);
  const [channel, setChannel] = useState(ALL);
  const [search, setSearch] = useState('');
  const q = search.trim().toLowerCase();
  const rows = (log.data ?? []).filter((r) => (plant === ALL || r.site_id === plant) && (kind === ALL || r.kind === kind || (kind === 'manual' && r.manual))
    && (channel === ALL || r.channel === channel || r.status === channel) && match(q, r.title, r.body, who(r.user_id), r.email));
  function who(id: string | null) { return (id && ctx.maps.person.get(id)?.full_name) || '—'; }
  const { rows: page, pager } = usePaged(rows, [plant, kind, channel, q]);
  if (!ctx.can.reminders.view) return <EmptyState icon={BellRing} title="Reminder history is not available to you" />;
  return (
    <Card>
      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search reminder, person…" />
        {!siteId && <FilterSelect value={plant} onChange={setPlant} options={plantOptions(ctx)} />}
        <FilterSelect value={kind} onChange={setKind} options={[[ALL, 'Rent and lease'], ['rent', 'Rent'], ['lease', 'Lease expiry'], ['manual', 'Sent by hand']]} />
        <FilterSelect value={channel} onChange={setChannel} options={[[ALL, 'All channels'], ['in_app', 'In-app'], ['email', 'Email'], ['queued', 'Email queued'], ['failed', 'Email failed']]} />
      </Toolbar>
      {log.isLoading ? <TableSkeleton cols={6} /> : !rows.length ? <EmptyState icon={BellRing} title="No reminders yet" description="Reminders are sent every morning at 9:00 am." /> : (
        <Table>
          <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Reminder</TableHead><TableHead>Priority</TableHead><TableHead>To</TableHead><TableHead>Channel</TableHead><TableHead>Delivery</TableHead></TableRow></TableHeader>
          <TableBody>
            {page.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="tabular whitespace-nowrap text-sm">{fmtDateTime(r.created_at)}</TableCell>
                <TableCell className="max-w-md"><div className="font-medium">{r.title}</div><div className="text-xs text-muted-foreground">{r.body}</div></TableCell>
                <TableCell><PriorityPill p={r.priority} /></TableCell>
                <TableCell className="text-sm">{who(r.user_id)}{r.channel === 'email' && <div className="text-xs text-muted-foreground">{r.email}</div>}</TableCell>
                <TableCell className="text-sm">{r.channel === 'email' ? 'Email' : 'In-app'}{r.manual && <div className="text-xs text-muted-foreground">by {who(r.sent_by)}</div>}</TableCell>
                <TableCell className={cn('text-sm', r.status === 'failed' && 'text-red-700', r.status === 'queued' && 'text-orange-700', r.status === 'sent' && 'text-green-700')}>
                  {r.status === 'sent' ? 'Delivered' : r.status === 'queued' ? 'Queued' : r.status === 'failed' ? 'Failed' : r.status}
                  {r.error && <div className="max-w-[220px] truncate text-xs" title={r.error}>{r.error}</div>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {pager}
    </Card>
  );
}

// ---------------------------------------------------------------- activity
export function ActivityPanel({ siteId }: { siteId: string | null }) {
  const a = useLandActivity(siteId);
  const { rows, pager } = usePaged(a.data ?? [], [siteId]);
  return (
    <Card>
      {a.isLoading ? <TableSkeleton cols={3} /> : !a.data?.length ? <EmptyState icon={History} title="No activity yet" /> : (
        <ul className="divide-y">
          {rows.map((x, i) => (
            <li key={i} className="flex gap-3 px-4 py-2.5 text-sm">
              <span className="tabular w-36 shrink-0 text-xs text-muted-foreground">{fmtDateTime(x.occurred_at)}</span>
              <span className="min-w-0"><b className="font-medium">{x.actor_name ?? 'System'}</b> · {x.summary ?? x.action.replace(/[._]/g, ' ')}
                {x.entity_table && <span className="text-xs text-muted-foreground"> ({x.entity_table.replace('land_', '').replace(/_/g, ' ')})</span>}</span>
            </li>
          ))}
        </ul>
      )}
      {pager}
    </Card>
  );
}
