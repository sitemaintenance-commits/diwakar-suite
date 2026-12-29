// Land Management: data and actions.
//
// One query loads the land of every plant the person can see (parcels,
// landowners, leases, the rent schedule with each installment's state,
// payments, which papers are filed and which are missing); the pages filter
// it. Everything is enforced in the database: rows the person may not see
// never arrive, bank and ID numbers come masked, and the full values only
// through land_reveal_owner() (logged).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { files } from '@/lib/files';
import { todayIST } from '@/lib/format';

export const M = {
  dashboard: 'land.dashboard', records: 'land.records', owners: 'land.owners', leases: 'land.leases',
  documents: 'land.documents', rent: 'land.rent', calendar: 'land.calendar', reminders: 'land.reminders',
  reports: 'land.reports', settings: 'land.settings', sensitive: 'land.sensitive',
} as const;

// ---------------------------------------------------------------- labels
export const FREQUENCY: Record<string, string> = {
  monthly: 'Monthly', quarterly: 'Quarterly', half_yearly: 'Half-yearly', yearly: 'Yearly', custom: 'Custom',
};
export const AREA_UNIT: Record<string, string> = {
  bigha: 'Bigha', acre: 'Acre', hectare: 'Hectare', sq_m: 'Sq. m', sq_ft: 'Sq. ft', biswa: 'Biswa',
};
/** Area in acres (Rajasthan pucca bigha = 0.625 acre), for totals across units. */
export const TO_ACRES: Record<string, number> = { bigha: 0.625, acre: 1, hectare: 2.47105, sq_m: 1 / 4046.86, sq_ft: 1 / 43560, biswa: 0.03125 };
export const OWNERSHIP: Record<string, string> = {
  private_khatedari: 'Private khatedari', agricultural: 'Agricultural', converted: 'Converted (non-agricultural)',
  government: 'Government', panchayat: 'Panchayat', company_owned: 'Company owned', other: 'Other',
};
export const ID_TYPE: Record<string, string> = {
  aadhaar: 'Aadhaar', pan: 'PAN', voter_id: 'Voter ID', passport: 'Passport', driving_licence: 'Driving licence', other: 'Other',
};
export const ACCOUNT_TYPE: Record<string, string> = { savings: 'Savings', current: 'Current', joint: 'Joint', other: 'Other' };
export const PAY_MODE: Record<string, string> = {
  bank_transfer: 'Bank transfer', upi: 'UPI', cash: 'Cash', cheque: 'Cheque', dd: 'Demand draft', other: 'Other',
};
export const LEASE_STATUS: Record<string, string> = { active: 'Active', expired: 'Expired', renewed: 'Renewed', terminated: 'Terminated' };
export const BANK_STATUS: Record<string, string> = { not_verified: 'Not verified', verified: 'Verified', rejected: 'Rejected' };

export type EntityType = 'land_parcel' | 'land_owner' | 'land_lease' | 'land_payment';
export interface DocCategory { key: string; label: string; entity: EntityType; sensitive?: boolean; replace?: boolean }
/** Built-in categories; more can be added in Settings (they attach to the lease). */
export const DOC_CATEGORIES: DocCategory[] = [
  { key: 'lease_deed', label: 'Registered Lease Deed', entity: 'land_lease', replace: true },
  { key: 'mauka_muwana', label: 'Mauka Muwana', entity: 'land_parcel', replace: true },
  { key: 'surveyor_report', label: 'Surveyor’s Report', entity: 'land_parcel', replace: true },
  { key: 'owner_id', label: 'Landowner ID Proof', entity: 'land_owner', sensitive: true },
  { key: 'bank_details', label: 'Bank Details (passbook)', entity: 'land_owner', sensitive: true },
  { key: 'cancelled_cheque', label: 'Cancelled Cheque', entity: 'land_owner', sensitive: true },
  { key: 'ownership', label: 'Land Ownership Document', entity: 'land_parcel' },
  { key: 'khasra_khatauni', label: 'Khasra / Khatauni / Jamabandi', entity: 'land_parcel' },
  { key: 'site_map', label: 'Land Map / Site Plan', entity: 'land_parcel' },
  { key: 'noc', label: 'NOC / Permission', entity: 'land_lease' },
  { key: 'rent_receipt', label: 'Rent Payment Receipt', entity: 'land_payment' },
  { key: 'other', label: 'Other Land Document', entity: 'land_lease' },
];
export const isSensitiveCategory = (k: string) => ['owner_id', 'bank_details', 'cancelled_cheque'].includes(k);
export const ALLOWED_FILE = /\.(pdf|jpe?g|png|docx)$/i;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

// ---------------------------------------------------------------- settings
export interface LandSettings {
  rent_days: number[];
  overdue_first: number;
  overdue_every: number;
  lease_days: number[];
  channels: { in_app: boolean; email: boolean };
  recipients: { roles: string[]; users: string[]; responsible: boolean; super_admins: boolean };
  payment_approval: boolean;
  due_soon_days: number;
  custom_doc_categories: { key: string; label: string }[];
  required_docs: string[];
}
export const DEFAULT_SETTINGS: LandSettings = {
  rent_days: [30, 15, 7, 0], overdue_first: 1, overdue_every: 7, lease_days: [180, 90, 60, 30, 7, 0],
  channels: { in_app: true, email: true },
  recipients: { roles: ['admin', 'accountant', 'om_manager'], users: [], responsible: true, super_admins: true },
  payment_approval: false, due_soon_days: 30, custom_doc_categories: [],
  required_docs: ['lease_deed', 'mauka_muwana', 'surveyor_report', 'owner_id', 'bank_details'],
};

// ---------------------------------------------------------------- rows
export interface Parcel {
  id: string; site_id: string; parcel_code: string; title: string | null; address: string | null; village: string | null;
  tehsil: string | null; district: string | null; state: string | null; khasra_no: string | null; khatauni_no: string | null;
  area: number | null; area_unit: string; ownership_type: string | null; latitude: number | null; longitude: number | null;
  remarks: string | null; created_at: string;
}
export interface Owner {
  id: string; site_id: string; name: string; father_name: string | null; phone: string | null; alt_phone: string | null;
  email: string | null; address: string | null; id_type: string | null; id_last4: string | null; account_holder: string | null;
  bank_name: string | null; bank_branch: string | null; account_last4: string | null; ifsc: string | null;
  account_type: string | null; upi_id: string | null; bank_status: string; bank_verified_at: string | null;
  remarks: string | null; created_at: string;
}
export interface Lease {
  id: string; site_id: string; parcel_id: string; owner_id: string; agreement_no: string | null; registration_no: string | null;
  registration_date: string | null; start_date: string; end_date: string | null; rent_amount: number; rent_frequency: string;
  custom_months: number | null; first_due_date: string | null; escalation_pct: number; escalation_every: number;
  escalation_effective: string | null; responsible_id: string | null; status: string; previous_lease_id: string | null;
  remarks: string | null; created_at: string;
}
export type InstStatus = 'paid' | 'upcoming' | 'due_soon' | 'due_today' | 'overdue' | 'partially_paid' | 'cancelled';
export interface Installment {
  id: string; lease_id: string; site_id: string; seq: number; period_start: string; period_end: string; due_date: string;
  amount: number; escalation_step: number; cancelled: boolean;
  land_inst_state: { paid: number; balance: number; days: number; status: InstStatus; overdue: boolean; part_paid: boolean };
}
export interface Payment {
  id: string; installment_id: string; lease_id: string; site_id: string; amount: number; paid_on: string; mode: string;
  reference: string | null; remarks: string | null; receipt_doc_id: string | null; approval_status: string;
  approved_by: string | null; approved_at: string | null; approval_note: string | null; void_reason: string | null;
  created_at: string; created_by: string | null; deleted_at: string | null;
}
export interface DocPresence { entity_type: EntityType; entity_id: string; category: string; docs: number; expires: string | null }
export interface MissingDoc { lease_id: string; site_id: string; category: string; entity_type: EntityType; entity_id: string }
export interface LandDoc {
  id: string; module_key: string; entity_type: EntityType; entity_id: string; category: string | null; file_name: string;
  storage_path: string; mime_type: string | null; size_bytes: number | null; notes: string | null; valid_until: string | null;
  site_id: string | null; details: Record<string, string> | null; created_at: string; created_by: string | null;
}
export interface ReminderLog {
  id: string; kind: 'rent' | 'lease'; ref_id: string; lease_id: string | null; site_id: string | null; due_date: string; mark: number;
  priority: 'normal' | 'medium' | 'high' | 'critical'; title: string; body: string | null; user_id: string; channel: 'in_app' | 'email';
  status: string; email: string | null; error: string | null; manual: boolean; sent_by: string | null; created_at: string; sent_at: string | null;
}

export interface LandData {
  parcels: Parcel[]; owners: Owner[]; leases: Lease[]; installments: Installment[]; payments: Payment[];
  presence: DocPresence[]; missing: MissingDoc[];
}

const OWNER_COLS = 'id, site_id, name, father_name, phone, alt_phone, email, address, id_type, id_last4, account_holder, bank_name, bank_branch, account_last4, ifsc, account_type, upi_id, bank_status, bank_verified_at, remarks, created_at';

async function all<T>(q: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as T[];
}

export const landKey = ['land'] as const;

/** Everything the person may see; rent rows only with Rent VIEW. */
export function useLandData(rent: boolean) {
  return useQuery({
    queryKey: [...landKey, 'data', rent],
    queryFn: async (): Promise<LandData> => {
      const [parcels, owners, leases, installments, payments, presence, missing] = await Promise.all([
        all<Parcel>(supabase.from('land_parcels').select('*').is('deleted_at', null).order('parcel_code')),
        all<Owner>(supabase.from('land_owners').select(OWNER_COLS).is('deleted_at', null).order('name')),
        all<Lease>(supabase.from('land_leases').select('*').is('deleted_at', null).order('start_date', { ascending: false })),
        rent ? all<Installment>(supabase.from('land_rent_installments').select('*, land_inst_state').eq('cancelled', false).order('due_date').limit(20000)) : Promise.resolve([]),
        rent ? all<Payment>(supabase.from('land_rent_payments').select('*').order('paid_on', { ascending: false }).limit(20000)) : Promise.resolve([]),
        all<DocPresence>(supabase.rpc('land_doc_presence')),
        all<MissingDoc>(supabase.rpc('land_missing_documents')),
      ]);
      return { parcels, owners, leases, installments, payments, presence, missing };
    },
  });
}

export function useLandSettings() {
  return useQuery({
    queryKey: [...landKey, 'settings'],
    queryFn: async (): Promise<LandSettings> => {
      const { data, error } = await supabase.from('app_settings').select('value').eq('key', 'land').maybeSingle();
      if (error) throw error;
      const v = (data?.value ?? {}) as Partial<LandSettings>;
      return { ...DEFAULT_SETTINGS, ...v, channels: { ...DEFAULT_SETTINGS.channels, ...v.channels },
               recipients: { ...DEFAULT_SETTINGS.recipients, ...v.recipients } };
    },
    staleTime: 60_000,
  });
}

export function docCategories(s?: LandSettings): DocCategory[] {
  return [...DOC_CATEGORIES.filter((c) => c.key !== 'other'),
          ...(s?.custom_doc_categories ?? []).map((c) => ({ key: c.key, label: c.label, entity: 'land_lease' as EntityType })),
          DOC_CATEGORIES.find((c) => c.key === 'other')!];
}
export const categoryLabel = (k: string | null, s?: LandSettings) =>
  docCategories(s).find((c) => c.key === k)?.label ?? (k ? k.replace(/_/g, ' ') : 'Uncategorised');

export function useLandDocs(filter: { entityIds?: string[]; all?: boolean }, enabled = true) {
  return useQuery({
    queryKey: [...landKey, 'docs', filter.all ? 'all' : [...(filter.entityIds ?? [])].sort().join(',')],
    enabled,
    queryFn: async () => {
      let q = supabase.from('documents')
        .select('id, module_key, entity_type, entity_id, category, file_name, storage_path, mime_type, size_bytes, notes, valid_until, site_id, details, created_at, created_by')
        .in('module_key', [M.documents, M.sensitive]).is('deleted_at', null).order('created_at', { ascending: false }).limit(5000);
      if (!filter.all) q = q.in('entity_id', filter.entityIds?.length ? filter.entityIds : ['00000000-0000-0000-0000-000000000000']);
      return all<LandDoc>(q);
    },
  });
}

export function useReminderLog(enabled = true) {
  return useQuery({
    queryKey: [...landKey, 'reminders'],
    enabled,
    queryFn: () => all<ReminderLog>(supabase.from('land_reminder_log').select('*').order('created_at', { ascending: false }).limit(2000)),
  });
}

export interface Activity { occurred_at: string; actor_name: string | null; action: string; entity_table: string | null; entity_id: string | null; summary: string | null }
export function useLandActivity(siteId: string | null, enabled = true) {
  return useQuery({
    queryKey: [...landKey, 'activity', siteId],
    enabled,
    queryFn: () => all<Activity>(supabase.rpc('land_activity', { p_site: siteId, p_limit: 300 })),
  });
}

export function useLandRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: landKey });
}

// ---------------------------------------------------------------- writes
const blank = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' && v.trim() === '' ? null : v])) as T;

async function save(table: string, row: Record<string, unknown>, id?: string | null): Promise<string> {
  const q = id ? supabase.from(table).update(blank(row)).eq('id', id).select('id').single()
               : supabase.from(table).insert(blank(row)).select('id').single();
  const { data, error } = await q;
  if (error) throw error;
  return (data as { id: string }).id;
}
export const saveParcel = (row: Partial<Parcel>, id?: string | null) => save('land_parcels', row, id);
export const saveOwner = (row: Partial<Owner>, id?: string | null) =>
  save('land_owners', { ...row, ifsc: row.ifsc ? row.ifsc.toUpperCase().trim() : null }, id);
export const saveLease = (row: Partial<Lease>, id?: string | null) => save('land_leases', row, id);

export async function removeRecord(table: 'land_parcels' | 'land_owners' | 'land_leases', id: string) {
  const { error } = await supabase.rpc('soft_delete_record', { p_table: table, p_id: id });
  if (error) throw error;
}

export async function setOwnerSecrets(owner: string, idNumber: string | null, accountNo: string | null) {
  const { error } = await supabase.rpc('land_set_owner_secrets', { p_owner: owner, p_id_number: idNumber || null, p_account_no: accountNo || null });
  if (error) throw error;
}
export async function revealOwner(owner: string): Promise<{ id_number: string | null; account_no: string | null }> {
  const { data, error } = await supabase.rpc('land_reveal_owner', { p_owner: owner });
  if (error) throw error;
  return data as { id_number: string | null; account_no: string | null };
}
export async function verifyBank(owner: string, status: string) {
  const { error } = await supabase.rpc('land_verify_bank', { p_owner: owner, p_status: status });
  if (error) throw error;
}

export async function recordPayment(p: { lease: string; installment?: string | null; amount: number; paidOn: string; mode: string;
  reference?: string; remarks?: string; receipt?: File | null; siteId: string }) {
  let receiptId: string | null = null;
  if (p.receipt) receiptId = await uploadLandDoc({ entityType: 'land_payment', entityId: p.lease, siteId: p.siteId, category: 'rent_receipt', file: p.receipt });
  const { data, error } = await supabase.rpc('land_record_payment', {
    p_lease: p.lease, p_amount: p.amount, p_paid_on: p.paidOn, p_mode: p.mode, p_reference: p.reference || null,
    p_remarks: p.remarks || null, p_installment: p.installment || null, p_receipt_doc: receiptId,
  });
  if (error) throw error;
  return data as string[];
}
export async function updatePayment(id: string, patch: Partial<Pick<Payment, 'amount' | 'paid_on' | 'mode' | 'reference' | 'remarks'>>) {
  const { error } = await supabase.from('land_rent_payments').update(blank(patch)).eq('id', id);
  if (error) throw error;
}
export async function approvePayment(id: string, approve: boolean, note?: string) {
  const { error } = await supabase.rpc('land_approve_payment', { p_payment: id, p_approve: approve, p_note: note || null });
  if (error) throw error;
}
export async function voidPayment(id: string, reason: string) {
  const { error } = await supabase.rpc('land_void_payment', { p_payment: id, p_reason: reason });
  if (error) throw error;
}
export async function renewLease(p: { lease: string; start: string; end: string | null; rent: number; frequency: string; customMonths: number | null;
  escalationPct: number; escalationEvery: number; agreementNo: string; registrationNo: string; registrationDate: string | null; remarks: string }) {
  const { data, error } = await supabase.rpc('land_renew_lease', {
    p_lease: p.lease, p_start: p.start, p_end: p.end || null, p_rent: p.rent, p_frequency: p.frequency,
    p_custom_months: p.customMonths, p_escalation_pct: p.escalationPct, p_escalation_every: p.escalationEvery,
    p_agreement_no: p.agreementNo || null, p_registration_no: p.registrationNo || null,
    p_registration_date: p.registrationDate || null, p_remarks: p.remarks || null,
  });
  if (error) throw error;
  return data as string;
}
export async function sendReminder(installment: string) {
  const { data, error } = await supabase.rpc('land_send_reminder', { p_installment: installment, p_users: null });
  if (error) throw error;
  return data as number;
}
export async function sendQueuedEmails() {
  const { data, error } = await supabase.functions.invoke('land-reminders', { body: {} });
  if (error) {
    const ctx = (error as { context?: Response }).context;
    const body = ctx && typeof ctx.json === 'function' ? await ctx.json().catch(() => null) : null;
    throw new Error(body?.error ?? error.message);
  }
  return data as { sent: number; failed: number };
}
export async function saveSettings(v: LandSettings) {
  const { error } = await supabase.rpc('land_save_settings', { p_value: v });
  if (error) throw error;
}

/** Files one paper (ID proof, bank papers and cheques under the restricted module). Returns the document id. */
export async function uploadLandDoc(o: { entityType: EntityType; entityId: string; siteId: string; category: string; file: File;
  notes?: string | null; validUntil?: string | null; replaces?: LandDoc | null }): Promise<string> {
  const { file } = o;
  if (!ALLOWED_FILE.test(file.name)) throw new Error(`${file.name}: only PDF, JPG, JPEG, PNG and DOCX files can be uploaded.`);
  if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is larger than 25 MB.`);
  const module = isSensitiveCategory(o.category) ? M.sensitive : M.documents;
  const safe = file.name.replace(/[^\w.\-() ]+/g, '_').slice(-120);
  const path = `${module}/${o.entityId}/${crypto.randomUUID()}-${safe}`;
  const up = await files.from('documents').upload(path, file, { contentType: file.type || undefined });
  if (up.error) throw up.error;
  const version = o.replaces ? String(Number(o.replaces.details?.version ?? 1) + 1) : '1';
  const { data, error } = await supabase.from('documents').insert({
    module_key: module, entity_type: o.entityType, entity_id: o.entityId, site_id: o.siteId, category: o.category,
    notes: o.notes || null, valid_until: o.validUntil || null, file_name: file.name, storage_path: path,
    mime_type: file.type || null, size_bytes: file.size,
    details: { version, ...(o.replaces ? { replaces: o.replaces.id } : {}) },
  }).select('id').single();
  if (error) {
    await files.from('documents').remove([path]);
    throw error;
  }
  if (o.replaces) {
    const { error: e2 } = await supabase.from('documents')
      .update({ details: { ...(o.replaces.details ?? {}), replaced_by: data.id, replaced_on: todayIST() } }).eq('id', o.replaces.id);
    if (e2) throw e2;
  }
  return data.id as string;
}

// ---------------------------------------------------------------- helpers
export const masked = (last4: string | null | undefined) => (last4 ? `•••• ${last4}` : '—');
export const parcelName = (p: Pick<Parcel, 'title' | 'khasra_no' | 'parcel_code'> | undefined) =>
  !p ? '—' : [p.title || p.parcel_code, p.khasra_no && `Khasra ${p.khasra_no}`].filter(Boolean).join(' · ');
export const acres = (p: Parcel) => (p.area ? Number(p.area) * (TO_ACRES[p.area_unit] ?? 1) : 0);

const periodMonths = (l: Pick<Lease, 'rent_frequency' | 'custom_months'>) =>
  l.rent_frequency === 'monthly' ? 1 : l.rent_frequency === 'quarterly' ? 3 : l.rent_frequency === 'half_yearly' ? 6
    : l.rent_frequency === 'custom' ? Math.max(l.custom_months ?? 12, 1) : 12;

/** Annual rent of a lease on a date (escalation applied), as the database computes it. */
export function annualRent(l: Lease, on = todayIST()): number {
  const eff = l.escalation_effective ?? addYears(l.start_date, 1);
  let step = 0;
  if (Number(l.escalation_pct) > 0 && on >= eff) step = 1 + Math.floor(yearsBetween(eff, on) / Math.max(l.escalation_every, 1));
  return Math.round(Number(l.rent_amount) * Math.pow(1 + Number(l.escalation_pct) / 100, step)) * (12 / periodMonths(l));
}
export function addYears(d: string, n: number) {
  const [y, m, day] = d.split('-').map(Number);
  return `${y + n}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
export function addDays(d: string, n: number) {
  return new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
}
function yearsBetween(a: string, b: string) {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  let y = y2 - y1;
  if (m2 < m1 || (m2 === m1 && d2 < d1)) y--;
  return y;
}
export function daysUntil(d: string | null, from = todayIST()) {
  if (!d) return null;
  return Math.round((Date.parse(d) - Date.parse(from)) / 86_400_000);
}
/** The Indian financial year (April–March) of a date: "2026-27". */
export function finYear(d: string) {
  const [y, m] = d.split('-').map(Number);
  const s = m >= 4 ? y : y - 1;
  return `${s}-${String((s + 1) % 100).padStart(2, '0')}`;
}
