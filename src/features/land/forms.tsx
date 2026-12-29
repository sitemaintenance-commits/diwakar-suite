// Land Management: the forms — land parcel, landowner (with bank and ID
// details), lease, renewal, rent payment, payment correction, document upload.
import { cloneElement, isValidElement, useEffect, useId, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Eye, EyeOff, Loader2, LockKeyhole } from 'lucide-react';
import { errorMessage } from '@/lib/errors';
import { todayIST } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field as BaseField } from '@/components/common';
import { FilterSelect } from '@/features/admin/users/UsersPage';
import {
  ACCOUNT_TYPE, ALLOWED_FILE, AREA_UNIT, FREQUENCY, ID_TYPE, OWNERSHIP, PAY_MODE, docCategories, isSensitiveCategory,
  parcelName, recordPayment, renewLease, revealOwner, saveLease, saveOwner, saveParcel, setOwnerSecrets, updatePayment,
  uploadLandDoc, useLandRefresh,
  type EntityType, type Installment, type LandDoc, type Lease, type Owner, type Parcel, type Payment,
} from '@/features/land/api';
import { fmtDMY, inr, type LandCtx } from '@/features/land/ui';

const NONE = '__none__';

/** Field with its label tied to the input (screen readers, click-to-focus). */
function Field({ children, ...props }: ComponentProps<typeof BaseField>) {
  const id = useId();
  const name = isValidElement(children) ? (children.type as { displayName?: string }).displayName : undefined;
  const child = name === 'Input' || name === 'Textarea' ? cloneElement(children as ReactElement<{ id?: string }>, { id }) : children;
  return <BaseField {...props} htmlFor={child !== children ? id : undefined}>{child}</BaseField>;
}
const opts = (m: Record<string, string>, none?: string): [string, string][] =>
  [...(none ? [[NONE, none] as [string, string]] : []), ...Object.entries(m)];
const num = (v: string) => (v.trim() === '' ? null : Number(v));

function FormDialog({ open, onClose, title, description, busy, onSubmit, children, wide, submit = 'Save' }: {
  open: boolean; onClose: () => void; title: string; description?: ReactNode; busy: boolean; onSubmit: () => void;
  children: ReactNode; wide?: boolean; submit?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className={wide ? 'sm:max-w-3xl' : 'sm:max-w-lg'}>
        <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }} className="contents">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          <div className="max-h-[65vh] overflow-y-auto pr-1">{children}</div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy && <Loader2 className="animate-spin" />}{submit}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
const Grid = ({ children }: { children: ReactNode }) => <div className="grid gap-3 sm:grid-cols-2">{children}</div>;
const Sub = ({ children }: { children: ReactNode }) => <h4 className="col-span-full mt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{children}</h4>;

function useSubmit(onDone: () => void) {
  const refresh = useLandRefresh();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    run: async (fn: () => Promise<unknown>, ok: string) => {
      setBusy(true);
      try {
        await fn();
        toast.success(ok);
        await refresh();
        onDone();
      } catch (e) {
        toast.error(errorMessage(e));
      } finally {
        setBusy(false);
      }
    },
  };
}

// ---------------------------------------------------------------- parcel
export function ParcelDialog({ ctx, parcel, siteId, onClose }: { ctx: LandCtx; parcel: Parcel | 'new'; siteId?: string | null; onClose: () => void }) {
  const p = parcel === 'new' ? null : parcel;
  const [f, setF] = useState(() => ({
    site_id: p?.site_id ?? siteId ?? '', title: p?.title ?? '', address: p?.address ?? '', village: p?.village ?? '',
    tehsil: p?.tehsil ?? '', district: p?.district ?? '', state: p?.state ?? 'Rajasthan', khasra_no: p?.khasra_no ?? '',
    khatauni_no: p?.khatauni_no ?? '', area: p?.area?.toString() ?? '', area_unit: p?.area_unit ?? 'bigha',
    ownership_type: p?.ownership_type ?? NONE, latitude: p?.latitude?.toString() ?? '', longitude: p?.longitude?.toString() ?? '',
    remarks: p?.remarks ?? '',
  }));
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const { busy, run } = useSubmit(onClose);
  const submit = () => {
    if (!f.site_id) return toast.error('Choose the plant.');
    if (!f.khasra_no.trim() && !f.title.trim()) return toast.error('Give the khasra number or a name for the land.');
    if (f.area && !(Number(f.area) > 0)) return toast.error('The area must be a positive number.');
    void run(() => saveParcel({
      ...f, area: num(f.area), latitude: num(f.latitude), longitude: num(f.longitude),
      ownership_type: f.ownership_type === NONE ? null : f.ownership_type,
    } as Partial<Parcel>, p?.id), p ? 'Land details saved' : 'Land added');
  };
  return (
    <FormDialog open onClose={onClose} busy={busy} onSubmit={submit} wide title={p ? `Edit ${p.parcel_code}` : 'Add land'}
                description="A piece of land under a plant. A plant can have several.">
      <Grid>
        <Field label="Plant" required><FilterSelect value={f.site_id || NONE} onChange={(v) => set('site_id')(v === NONE ? '' : v)}
          options={[[NONE, 'Choose a plant'], ...ctx.plants.map((s) => [s.id, s.name] as [string, string])]} /></Field>
        <Field label="Name of the land" hint="e.g. Parcel A, North block"><Input value={f.title} onChange={(e) => set('title')(e.target.value)} maxLength={120} /></Field>
        <Field label="Khasra / survey no."><Input value={f.khasra_no} onChange={(e) => set('khasra_no')(e.target.value)} /></Field>
        <Field label="Khatauni no."><Input value={f.khatauni_no} onChange={(e) => set('khatauni_no')(e.target.value)} /></Field>
        <Field label="Area"><Input type="number" step="0.0001" min="0" value={f.area} onChange={(e) => set('area')(e.target.value)} /></Field>
        <Field label="Unit"><FilterSelect value={f.area_unit} onChange={set('area_unit')} options={opts(AREA_UNIT)} /></Field>
        <Field label="Type of ownership"><FilterSelect value={f.ownership_type} onChange={set('ownership_type')} options={opts(OWNERSHIP, 'Not set')} /></Field>
        <Sub>Location</Sub>
        <Field label="Village"><Input value={f.village} onChange={(e) => set('village')(e.target.value)} /></Field>
        <Field label="Tehsil"><Input value={f.tehsil} onChange={(e) => set('tehsil')(e.target.value)} /></Field>
        <Field label="District"><Input value={f.district} onChange={(e) => set('district')(e.target.value)} /></Field>
        <Field label="State"><Input value={f.state} onChange={(e) => set('state')(e.target.value)} /></Field>
        <Field label="Address / location" className="sm:col-span-2"><Input value={f.address} onChange={(e) => set('address')(e.target.value)} /></Field>
        <Field label="Latitude"><Input type="number" step="0.000001" value={f.latitude} onChange={(e) => set('latitude')(e.target.value)} /></Field>
        <Field label="Longitude"><Input type="number" step="0.000001" value={f.longitude} onChange={(e) => set('longitude')(e.target.value)} /></Field>
        <Field label="Remarks" className="sm:col-span-2"><Textarea rows={2} value={f.remarks} onChange={(e) => set('remarks')(e.target.value)} /></Field>
      </Grid>
    </FormDialog>
  );
}

// ---------------------------------------------------------------- owner
export function OwnerDialog({ ctx, owner, siteId, onClose }: { ctx: LandCtx; owner: Owner | 'new'; siteId?: string | null; onClose: () => void }) {
  const o = owner === 'new' ? null : owner;
  const canSecret = ctx.can.sensitive.edit;
  const [f, setF] = useState(() => ({
    site_id: o?.site_id ?? siteId ?? '', name: o?.name ?? '', father_name: o?.father_name ?? '', phone: o?.phone ?? '',
    alt_phone: o?.alt_phone ?? '', email: o?.email ?? '', address: o?.address ?? '', id_type: o?.id_type ?? NONE,
    account_holder: o?.account_holder ?? '', bank_name: o?.bank_name ?? '', bank_branch: o?.bank_branch ?? '', ifsc: o?.ifsc ?? '',
    account_type: o?.account_type ?? NONE, upi_id: o?.upi_id ?? '', remarks: o?.remarks ?? '',
    id_number: '', account_no: '', account_no2: '',
  }));
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const { busy, run } = useSubmit(onClose);
  const submit = () => {
    if (!f.site_id) return toast.error('Choose the plant.');
    if (f.name.trim().length < 2) return toast.error('Give the landowner’s name.');
    if (f.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email)) return toast.error('The email address does not look right.');
    if (f.phone && !/^[+\d][\d\s-]{6,}$/.test(f.phone)) return toast.error('The phone number does not look right.');
    if (f.ifsc && !/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(f.ifsc.trim())) return toast.error('IFSC is 11 characters, like SBIN0001234.');
    if (f.account_no && f.account_no !== f.account_no2) return toast.error('The two account numbers do not match.');
    const { id_number, account_no, account_no2: _, ...row } = f;
    void run(async () => {
      const id = await saveOwner({ ...row, id_type: row.id_type === NONE ? null : row.id_type,
        account_type: row.account_type === NONE ? null : row.account_type } as Partial<Owner>, o?.id);
      if (canSecret && (id_number || account_no)) await setOwnerSecrets(id, id_number || null, account_no || null);
    }, o ? 'Landowner saved' : 'Landowner added');
  };
  return (
    <FormDialog open onClose={onClose} busy={busy} onSubmit={submit} wide title={o ? `Edit ${o.name}` : 'Add landowner'}>
      <Grid>
        <Field label="Plant" required><FilterSelect value={f.site_id || NONE} onChange={(v) => set('site_id')(v === NONE ? '' : v)}
          options={[[NONE, 'Choose a plant'], ...ctx.plants.map((s) => [s.id, s.name] as [string, string])]} /></Field>
        <Field label="Name" required><Input value={f.name} onChange={(e) => set('name')(e.target.value)} maxLength={200} /></Field>
        <Field label="Father’s / husband’s name"><Input value={f.father_name} onChange={(e) => set('father_name')(e.target.value)} /></Field>
        <Field label="Phone"><Input value={f.phone} onChange={(e) => set('phone')(e.target.value)} inputMode="tel" /></Field>
        <Field label="Alternate phone"><Input value={f.alt_phone} onChange={(e) => set('alt_phone')(e.target.value)} inputMode="tel" /></Field>
        <Field label="Email"><Input type="email" value={f.email} onChange={(e) => set('email')(e.target.value)} /></Field>
        <Field label="Address" className="sm:col-span-2"><Input value={f.address} onChange={(e) => set('address')(e.target.value)} /></Field>
        <Sub>Identity</Sub>
        <Field label="ID proof"><FilterSelect value={f.id_type} onChange={set('id_type')} options={opts(ID_TYPE, 'Not set')} /></Field>
        {canSecret ? (
          <Field label="ID number" hint={o?.id_last4 ? `Saved: •••• ${o.id_last4}. Leave empty to keep it.` : 'Stored encrypted.'}>
            <Input value={f.id_number} onChange={(e) => set('id_number')(e.target.value)} autoComplete="off" />
          </Field>
        ) : <RestrictedNote />}
        <Sub>Bank account</Sub>
        <Field label="Account holder"><Input value={f.account_holder} onChange={(e) => set('account_holder')(e.target.value)} /></Field>
        <Field label="Bank"><Input value={f.bank_name} onChange={(e) => set('bank_name')(e.target.value)} /></Field>
        <Field label="Branch"><Input value={f.bank_branch} onChange={(e) => set('bank_branch')(e.target.value)} /></Field>
        <Field label="IFSC"><Input value={f.ifsc} onChange={(e) => set('ifsc')(e.target.value.toUpperCase())} maxLength={11} /></Field>
        <Field label="Account type"><FilterSelect value={f.account_type} onChange={set('account_type')} options={opts(ACCOUNT_TYPE, 'Not set')} /></Field>
        <Field label="UPI ID"><Input value={f.upi_id} onChange={(e) => set('upi_id')(e.target.value)} /></Field>
        {canSecret ? (
          <>
            <Field label="Account number" hint={o?.account_last4 ? `Saved: •••• ${o.account_last4}. Leave empty to keep it.` : 'Stored encrypted.'}>
              <Input value={f.account_no} onChange={(e) => set('account_no')(e.target.value.replace(/\s/g, ''))} autoComplete="off" inputMode="numeric" />
            </Field>
            <Field label="Account number again"><Input value={f.account_no2} onChange={(e) => set('account_no2')(e.target.value.replace(/\s/g, ''))} autoComplete="off" inputMode="numeric" /></Field>
          </>
        ) : <RestrictedNote />}
        <Field label="Remarks" className="sm:col-span-2"><Textarea rows={2} value={f.remarks} onChange={(e) => set('remarks')(e.target.value)} /></Field>
      </Grid>
    </FormDialog>
  );
}
function RestrictedNote() {
  return <p className="flex items-center gap-1.5 self-end pb-2 text-xs text-muted-foreground"><LockKeyhole className="h-3.5 w-3.5" />Only authorised people can enter the full number.</p>;
}

/** Shows a landowner's full ID and account number on request (logged). */
export function RevealSecrets({ owner }: { owner: Owner }) {
  const [shown, setShown] = useState<{ id_number: string | null; account_no: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setShown(null), [owner.id]);
  if (shown) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm">
        <span>ID: <b className="tabular">{shown.id_number ?? '—'}</b></span>
        <span>A/c: <b className="tabular">{shown.account_no ?? '—'}</b></span>
        <Button size="sm" variant="ghost" onClick={() => setShown(null)}><EyeOff />Hide</Button>
      </div>
    );
  }
  return (
    <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
      setBusy(true);
      try { setShown(await revealOwner(owner.id)); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
    }}>{busy ? <Loader2 className="animate-spin" /> : <Eye />}Show full numbers</Button>
  );
}

// ---------------------------------------------------------------- lease
export function LeaseDialog({ ctx, lease, siteId, parcelId, onClose }: {
  ctx: LandCtx; lease: Lease | 'new'; siteId?: string | null; parcelId?: string | null; onClose: () => void;
}) {
  const l = lease === 'new' ? null : lease;
  const [site, setSite] = useState(l?.site_id ?? siteId ?? (parcelId ? ctx.maps.parcel.get(parcelId)?.site_id : '') ?? '');
  const [f, setF] = useState(() => ({
    parcel_id: l?.parcel_id ?? parcelId ?? NONE, owner_id: l?.owner_id ?? NONE, agreement_no: l?.agreement_no ?? '',
    registration_no: l?.registration_no ?? '', registration_date: l?.registration_date ?? '', start_date: l?.start_date ?? '',
    end_date: l?.end_date ?? '', rent_amount: l?.rent_amount?.toString() ?? '', rent_frequency: l?.rent_frequency ?? 'yearly',
    custom_months: l?.custom_months?.toString() ?? '', first_due_date: l?.first_due_date ?? '',
    escalation_pct: l?.escalation_pct?.toString() ?? '0', escalation_every: l?.escalation_every?.toString() ?? '1',
    escalation_effective: l?.escalation_effective ?? '', responsible_id: l?.responsible_id ?? NONE, remarks: l?.remarks ?? '',
  }));
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const { busy, run } = useSubmit(onClose);
  const parcels = ctx.d.parcels.filter((p) => p.site_id === site);
  const owners = ctx.d.owners.filter((o) => o.site_id === site);
  const years = f.start_date && f.end_date ? ((Date.parse(f.end_date) - Date.parse(f.start_date)) / (365.25 * 86_400_000)) : null;
  const submit = () => {
    if (f.parcel_id === NONE || f.owner_id === NONE) return toast.error('Choose the land and the landowner.');
    if (!f.start_date) return toast.error('Give the lease start date.');
    if (f.end_date && f.end_date <= f.start_date) return toast.error('The expiry must be after the start.');
    if (!(Number(f.rent_amount) >= 0) || f.rent_amount === '') return toast.error('Give the rent amount (0 if none).');
    if (f.rent_frequency === 'custom' && !(Number(f.custom_months) >= 1)) return toast.error('Give the number of months in each rent period.');
    if (Number(f.escalation_pct) < 0 || Number(f.escalation_pct) > 100) return toast.error('Escalation is between 0 and 100%.');
    void run(() => saveLease({
      parcel_id: f.parcel_id, owner_id: f.owner_id, agreement_no: f.agreement_no, registration_no: f.registration_no,
      registration_date: f.registration_date || null, start_date: f.start_date, end_date: f.end_date || null,
      rent_amount: Number(f.rent_amount), rent_frequency: f.rent_frequency,
      custom_months: f.rent_frequency === 'custom' ? Number(f.custom_months) : null, first_due_date: f.first_due_date || null,
      escalation_pct: Number(f.escalation_pct || 0), escalation_every: Number(f.escalation_every || 1),
      escalation_effective: f.escalation_effective || null, responsible_id: f.responsible_id === NONE ? null : f.responsible_id,
      remarks: f.remarks,
    } as Partial<Lease>, l?.id), l ? 'Lease saved; the rent schedule is updated' : 'Lease added; the rent schedule is ready');
  };
  return (
    <FormDialog open onClose={onClose} busy={busy} onSubmit={submit} wide title={l ? 'Edit lease agreement' : 'Add lease agreement'}
                description="The rent schedule (due dates and amounts with escalation) is built from these terms. Paid installments are never changed.">
      <Grid>
        <Field label="Plant" required><FilterSelect value={site || NONE} onChange={(v) => { setSite(v === NONE ? '' : v); setF((x) => ({ ...x, parcel_id: NONE, owner_id: NONE })); }}
          options={[[NONE, 'Choose a plant'], ...ctx.plants.map((s) => [s.id, s.name] as [string, string])]} /></Field>
        <div />
        <Field label="Land" required hint={site && !parcels.length ? 'Add the land first.' : undefined}>
          <FilterSelect value={f.parcel_id} onChange={set('parcel_id')} options={[[NONE, 'Choose'], ...parcels.map((p) => [p.id, parcelName(p)] as [string, string])]} />
        </Field>
        <Field label="Landowner" required hint={site && !owners.length ? 'Add the landowner first.' : undefined}>
          <FilterSelect value={f.owner_id} onChange={set('owner_id')} options={[[NONE, 'Choose'], ...owners.map((o) => [o.id, o.name] as [string, string])]} />
        </Field>
        <Field label="Lease agreement no."><Input value={f.agreement_no} onChange={(e) => set('agreement_no')(e.target.value)} /></Field>
        <Field label="Registration no."><Input value={f.registration_no} onChange={(e) => set('registration_no')(e.target.value)} /></Field>
        <Field label="Registration date"><Input type="date" value={f.registration_date} onChange={(e) => set('registration_date')(e.target.value)} /></Field>
        <div />
        <Field label="Lease start" required><Input type="date" value={f.start_date} onChange={(e) => set('start_date')(e.target.value)} /></Field>
        <Field label="Lease expiry" hint={years ? `Duration: ${years.toFixed(1)} years` : 'Leave empty if open-ended'}>
          <Input type="date" value={f.end_date} onChange={(e) => set('end_date')(e.target.value)} />
        </Field>
        <Sub>Rent</Sub>
        <Field label="Rent per period (₹)" required><Input type="number" min="0" step="1" value={f.rent_amount} onChange={(e) => set('rent_amount')(e.target.value)} /></Field>
        <Field label="Frequency"><FilterSelect value={f.rent_frequency} onChange={set('rent_frequency')} options={opts(FREQUENCY)} /></Field>
        {f.rent_frequency === 'custom' && (
          <Field label="Months in each period" required><Input type="number" min="1" max="120" value={f.custom_months} onChange={(e) => set('custom_months')(e.target.value)} /></Field>
        )}
        <Field label="First due date" hint="Default: the lease start date"><Input type="date" value={f.first_due_date} onChange={(e) => set('first_due_date')(e.target.value)} /></Field>
        <Field label="Escalation (%)"><Input type="number" min="0" max="100" step="0.01" value={f.escalation_pct} onChange={(e) => set('escalation_pct')(e.target.value)} /></Field>
        <Field label="Every (years)"><Input type="number" min="1" max="30" value={f.escalation_every} onChange={(e) => set('escalation_every')(e.target.value)} /></Field>
        <Field label="Escalation effective from" hint="Default: one year after the start"><Input type="date" value={f.escalation_effective} onChange={(e) => set('escalation_effective')(e.target.value)} /></Field>
        <Field label="Responsible person" hint="Also gets the reminders">
          <FilterSelect value={f.responsible_id} onChange={set('responsible_id')} options={[[NONE, 'Nobody'], ...ctx.people.map((p) => [p.id, p.full_name] as [string, string])]} />
        </Field>
        <Field label="Remarks" className="sm:col-span-2"><Textarea rows={2} value={f.remarks} onChange={(e) => set('remarks')(e.target.value)} /></Field>
      </Grid>
    </FormDialog>
  );
}

export function RenewDialog({ lease, onClose }: { lease: Lease; onClose: () => void }) {
  const [f, setF] = useState(() => ({
    start: lease.end_date ?? todayIST(), end: '', rent: lease.rent_amount.toString(), frequency: lease.rent_frequency,
    custom: lease.custom_months?.toString() ?? '', pct: lease.escalation_pct.toString(), every: lease.escalation_every.toString(),
    agreement: '', registration: '', regDate: '', remarks: '',
  }));
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const { busy, run } = useSubmit(onClose);
  return (
    <FormDialog open onClose={onClose} busy={busy} wide submit="Renew lease" title="Renew lease"
      description="The current lease is closed the day the renewal starts and kept in the history. Upload the new deed on the renewed lease."
      onSubmit={() => {
        if (!f.start) return toast.error('Give the start date.');
        if (f.end && f.end <= f.start) return toast.error('The expiry must be after the start.');
        void run(() => renewLease({ lease: lease.id, start: f.start, end: f.end || null, rent: Number(f.rent), frequency: f.frequency,
          customMonths: f.frequency === 'custom' ? Number(f.custom) : null, escalationPct: Number(f.pct || 0), escalationEvery: Number(f.every || 1),
          agreementNo: f.agreement, registrationNo: f.registration, registrationDate: f.regDate || null, remarks: f.remarks }), 'Lease renewed');
      }}>
      <Grid>
        <Field label="Renewed from" required><Input type="date" value={f.start} onChange={(e) => set('start')(e.target.value)} /></Field>
        <Field label="New expiry"><Input type="date" value={f.end} onChange={(e) => set('end')(e.target.value)} /></Field>
        <Field label="Revised rent per period (₹)" required><Input type="number" min="0" value={f.rent} onChange={(e) => set('rent')(e.target.value)} /></Field>
        <Field label="Frequency"><FilterSelect value={f.frequency} onChange={set('frequency')} options={opts(FREQUENCY)} /></Field>
        {f.frequency === 'custom' && <Field label="Months in each period"><Input type="number" min="1" value={f.custom} onChange={(e) => set('custom')(e.target.value)} /></Field>}
        <Field label="Escalation (%)"><Input type="number" min="0" max="100" step="0.01" value={f.pct} onChange={(e) => set('pct')(e.target.value)} /></Field>
        <Field label="Every (years)"><Input type="number" min="1" value={f.every} onChange={(e) => set('every')(e.target.value)} /></Field>
        <Field label="New agreement no."><Input value={f.agreement} onChange={(e) => set('agreement')(e.target.value)} /></Field>
        <Field label="Registration no."><Input value={f.registration} onChange={(e) => set('registration')(e.target.value)} /></Field>
        <Field label="Registration date"><Input type="date" value={f.regDate} onChange={(e) => set('regDate')(e.target.value)} /></Field>
        <Field label="Remarks" className="sm:col-span-2"><Textarea rows={2} value={f.remarks} onChange={(e) => set('remarks')(e.target.value)} /></Field>
      </Grid>
    </FormDialog>
  );
}

// ---------------------------------------------------------------- payment
export function PaymentDialog({ ctx, leaseId, installment, onClose }: {
  ctx: LandCtx; leaseId?: string | null; installment?: Installment | null; onClose: () => void;
}) {
  const [lease, setLease] = useState(installment?.lease_id ?? leaseId ?? NONE);
  const open = (ctx.maps.instsByLease.get(lease) ?? []).filter((i) => i.land_inst_state.balance > 0);
  const [inst, setInst] = useState(installment?.id ?? NONE);
  const target = open.find((i) => i.id === inst) ?? open[0];
  const [f, setF] = useState({ amount: installment ? String(installment.land_inst_state.balance) : '', paidOn: todayIST(), mode: 'bank_transfer', reference: '', remarks: '' });
  const [receipt, setReceipt] = useState<File | null>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const { busy, run } = useSubmit(onClose);
  const leases = ctx.d.leases.filter((l) => (ctx.maps.instsByLease.get(l.id) ?? []).some((i) => i.land_inst_state.balance > 0));
  const totalDue = open.reduce((s, i) => s + Number(i.land_inst_state.balance), 0);
  const submit = () => {
    if (lease === NONE) return toast.error('Choose the lease.');
    const amt = Number(f.amount);
    if (!(amt > 0)) return toast.error('Enter the amount paid.');
    if (amt > totalDue + 0.001) return toast.error(`That is more than everything due on this lease (${inr(totalDue)}).`);
    if (!f.paidOn || f.paidOn > todayIST()) return toast.error('The payment date cannot be in the future.');
    if (f.mode !== 'cash' && !f.reference.trim()) return toast.error('Give the UTR / transaction or cheque number.');
    if (receipt && !ALLOWED_FILE.test(receipt.name)) return toast.error('The receipt must be PDF, JPG, PNG or DOCX.');
    const site = ctx.maps.lease.get(lease)!.site_id;
    void run(() => recordPayment({ lease, installment: inst === NONE ? null : inst, amount: amt, paidOn: f.paidOn, mode: f.mode,
      reference: f.reference, remarks: f.remarks, receipt, siteId: site }),
      ctx.settings.payment_approval ? 'Payment recorded; waiting for approval' : 'Payment recorded');
  };
  return (
    <FormDialog open onClose={onClose} busy={busy} onSubmit={submit} title="Record rent payment" submit="Record payment"
      description="An amount larger than the selected installment is applied to the next ones automatically.">
      <div className="grid gap-3">
        <Field label="Lease" required>
          <FilterSelect value={lease} onChange={(v) => { setLease(v); setInst(NONE); }}
            options={[[NONE, 'Choose'], ...leases.map((l) => [l.id, `${ctx.siteName(l.site_id)} · ${ctx.leaseTitle(l)}`] as [string, string])]} />
        </Field>
        {lease !== NONE && (
          <Field label="Against installment" hint={`Outstanding on this lease: ${inr(totalDue)}`}>
            <FilterSelect value={inst} onChange={(v) => { setInst(v); const i = open.find((x) => x.id === v); if (i) set('amount')(String(i.land_inst_state.balance)); }}
              options={[[NONE, `Oldest unpaid (${target ? fmtDMY(target.due_date) : '—'})`],
                ...open.map((i) => [i.id, `Due ${fmtDMY(i.due_date)} · balance ${inr(i.land_inst_state.balance)}`] as [string, string])]} />
          </Field>
        )}
        <Grid>
          <Field label="Amount paid (₹)" required><Input type="number" min="1" step="0.01" value={f.amount} onChange={(e) => set('amount')(e.target.value)} /></Field>
          <Field label="Payment date" required><Input type="date" max={todayIST()} value={f.paidOn} onChange={(e) => set('paidOn')(e.target.value)} /></Field>
          <Field label="Mode"><FilterSelect value={f.mode} onChange={set('mode')} options={opts(PAY_MODE)} /></Field>
          <Field label="UTR / transaction ref." required={f.mode !== 'cash'}><Input value={f.reference} onChange={(e) => set('reference')(e.target.value)} /></Field>
        </Grid>
        <Field label="Receipt" hint="PDF, JPG, PNG or DOCX"><Input type="file" accept=".pdf,.jpg,.jpeg,.png,.docx" onChange={(e) => setReceipt(e.target.files?.[0] ?? null)} /></Field>
        <Field label="Remarks"><Textarea rows={2} value={f.remarks} onChange={(e) => set('remarks')(e.target.value)} /></Field>
      </div>
    </FormDialog>
  );
}

export function EditPaymentDialog({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const [f, setF] = useState({ amount: String(payment.amount), paid_on: payment.paid_on, mode: payment.mode, reference: payment.reference ?? '', remarks: payment.remarks ?? '' });
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const { busy, run } = useSubmit(onClose);
  return (
    <FormDialog open onClose={onClose} busy={busy} title="Correct payment" submit="Save correction"
      description="The change and who made it are kept in the activity history."
      onSubmit={() => {
        if (!(Number(f.amount) > 0)) return toast.error('Enter the amount.');
        if (f.paid_on > todayIST()) return toast.error('The payment date cannot be in the future.');
        void run(() => updatePayment(payment.id, { ...f, amount: Number(f.amount) }), 'Payment corrected');
      }}>
      <Grid>
        <Field label="Amount (₹)"><Input type="number" min="1" step="0.01" value={f.amount} onChange={(e) => set('amount')(e.target.value)} /></Field>
        <Field label="Payment date"><Input type="date" max={todayIST()} value={f.paid_on} onChange={(e) => set('paid_on')(e.target.value)} /></Field>
        <Field label="Mode"><FilterSelect value={f.mode} onChange={set('mode')} options={opts(PAY_MODE)} /></Field>
        <Field label="UTR / reference"><Input value={f.reference} onChange={(e) => set('reference')(e.target.value)} /></Field>
        <Field label="Remarks" className="sm:col-span-2"><Textarea rows={2} value={f.remarks} onChange={(e) => set('remarks')(e.target.value)} /></Field>
      </Grid>
    </FormDialog>
  );
}

// ---------------------------------------------------------------- documents
export interface DocTarget { entityType: EntityType; entityId: string; siteId: string; label: string }

/** Upload one or more files under a category; or a new version of a document. */
export function UploadDialog({ ctx, targets, category, replaces, onClose }: {
  ctx: LandCtx; targets: DocTarget[]; category?: string | null; replaces?: LandDoc | null; onClose: () => void;
}) {
  const cats = docCategories(ctx.settings).filter((c) => c.key !== 'rent_receipt' && (ctx.can.sensitive.edit || !c.sensitive));
  const [cat, setCat] = useState(replaces?.category ?? category ?? cats[0]?.key ?? 'other');
  const allowed = targets.filter((t) => t.entityType === (cats.find((c) => c.key === cat)?.entity ?? 'land_lease'));
  const [target, setTarget] = useState<string>(replaces ? `${replaces.entity_type}:${replaces.entity_id}` : '');
  const chosen = allowed.find((t) => `${t.entityType}:${t.entityId}` === target) ?? allowed[0];
  const [list, setList] = useState<File[]>([]);
  const [validUntil, setValidUntil] = useState(replaces?.valid_until ?? '');
  const [notes, setNotes] = useState('');
  const { busy, run } = useSubmit(onClose);
  const submit = () => {
    if (!chosen) return toast.error('There is nothing to attach this category to here.');
    if (!list.length) return toast.error('Choose the file(s).');
    const bad = list.find((f) => !ALLOWED_FILE.test(f.name));
    if (bad) return toast.error(`${bad.name}: only PDF, JPG, JPEG, PNG and DOCX files can be uploaded.`);
    void run(async () => {
      for (const file of list) {
        await uploadLandDoc({ entityType: chosen.entityType, entityId: chosen.entityId, siteId: chosen.siteId, category: cat, file,
          notes, validUntil: validUntil || null, replaces: replaces ?? null });
      }
    }, replaces ? 'New version uploaded' : `${list.length} document(s) uploaded`);
  };
  return (
    <FormDialog open onClose={onClose} busy={busy} onSubmit={submit} title={replaces ? `Replace ${replaces.file_name}` : 'Upload documents'} submit="Upload"
      description={replaces ? 'The old file is kept as an earlier version.' : 'PDF, JPG, JPEG, PNG or DOCX, up to 25 MB each.'}>
      <div className="grid gap-3">
        {!replaces && (
          <Field label="Category"><FilterSelect value={cat} onChange={(v) => { setCat(v); setTarget(''); }} options={cats.map((c) => [c.key, `${c.label}${c.sensitive ? ' (restricted)' : ''}`] as [string, string])} /></Field>
        )}
        {!replaces && allowed.length > 1 && (
          <Field label={allowed[0].entityType === 'land_owner' ? 'Landowner' : allowed[0].entityType === 'land_parcel' ? 'Land' : 'Lease'}>
            <FilterSelect value={chosen ? `${chosen.entityType}:${chosen.entityId}` : ''} onChange={setTarget}
              options={allowed.map((t) => [`${t.entityType}:${t.entityId}`, t.label] as [string, string])} />
          </Field>
        )}
        {!replaces && !allowed.length && <p className="text-sm text-destructive">Add a {cats.find((c) => c.key === cat)?.entity.replace('land_', '').replace('parcel', 'land')} first.</p>}
        {isSensitiveCategory(cat) && <p className="flex items-center gap-1.5 text-xs text-amber-700"><LockKeyhole className="h-3.5 w-3.5" />Restricted: only people allowed to see bank and ID details can open it.</p>}
        <Field label="Files" required><Input type="file" multiple={!replaces} accept=".pdf,.jpg,.jpeg,.png,.docx" onChange={(e) => setList([...(e.target.files ?? [])])} /></Field>
        <Field label="Valid until" hint="For papers that expire (NOCs, permissions)"><Input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></Field>
        <Field label="Notes"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
    </FormDialog>
  );
}
