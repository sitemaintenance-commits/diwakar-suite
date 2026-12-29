// Land Management: the land under each plant (land_parcels), its papers
// (public.documents, module 'land.records', entity 'land_parcel') and the
// rent paid (land_rent_payments). The rent state comes from the database
// (land_rent_status); recording or removing a payment goes through RPCs
// that move the next due date. Reminders are sent by the database every
// morning (30, 15, 7 days before, on the day, and when overdue).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { files } from '@/lib/files';
import type { BadgeTone } from '@/lib/types';

export const LAND_MODULE = 'land.records';

export const FREQUENCY: Record<string, string> = {
  monthly: 'Monthly', quarterly: 'Quarterly', half_yearly: 'Half-yearly', yearly: 'Yearly',
};
export const AREA_UNIT: Record<string, string> = { bigha: 'Bigha', acre: 'Acre', hectare: 'Hectare', sq_m: 'Sq. m' };
export const ID_TYPE: Record<string, string> = {
  aadhaar: 'Aadhaar', pan: 'PAN', voter_id: 'Voter ID', passport: 'Passport', driving_licence: 'Driving licence', other: 'Other',
};
export const PAY_MODE: Record<string, string> = {
  bank_transfer: 'Bank transfer', upi: 'UPI', cash: 'Cash', cheque: 'Cheque', other: 'Other',
};

/** The papers every land record should have, in order; then the extras. */
export const REQUIRED_DOCS: [string, string][] = [
  ['lease_deed', 'Registered Lease Deed'],
  ['mauka_muwana', 'Mauka Muwana'],
  ['surveyor_report', 'Surveyor’s Report'],
  ['owner_id', 'Landowner’s ID Proof'],
  ['bank_details', 'Landowner’s Bank Details (passbook / cancelled cheque)'],
];
export const OTHER_DOCS: [string, string][] = [
  ['rent_receipt', 'Rent receipt'],
  ['jamabandi', 'Jamabandi / land record copy'],
  ['conversion', 'Land conversion order'],
  ['noc', 'NOC'],
  ['other', 'Other land document'],
];
export const DOC_LABEL: Record<string, string> = Object.fromEntries([...REQUIRED_DOCS, ...OTHER_DOCS]);

export type RentState = 'no_rent' | 'closed' | 'paid_up' | 'upcoming' | 'due_soon' | 'due_today' | 'overdue';
export interface RentStatus {
  due_date: string | null;
  amount: number;
  paid: number;
  balance: number;
  days: number | null;
  part_paid: boolean;
  state: RentState;
}

export interface LandParcel {
  id: string;
  site_id: string;
  title: string | null;
  village: string | null;
  tehsil: string | null;
  district: string | null;
  khasra_no: string | null;
  area: number | null;
  area_unit: string;
  owner_name: string;
  owner_father_name: string | null;
  owner_phone: string | null;
  owner_address: string | null;
  owner_id_type: string | null;
  owner_id_number: string | null;
  bank_account_name: string | null;
  bank_name: string | null;
  bank_account_no: string | null;
  bank_ifsc: string | null;
  bank_branch: string | null;
  upi_id: string | null;
  lease_reg_no: string | null;
  lease_reg_date: string | null;
  lease_start: string | null;
  lease_end: string | null;
  rent_amount: number;
  rent_frequency: string;
  next_due_date: string | null;
  escalation_pct: number | null;
  escalation_every: number | null;
  responsible_id: string | null;
  status: 'active' | 'closed';
  notes: string | null;
  created_at: string;
  land_rent_status: RentStatus;
}
export type ParcelInput = Omit<LandParcel, 'id' | 'created_at' | 'land_rent_status'>;

export interface RentPayment {
  id: string;
  parcel_id: string;
  due_date: string;
  amount: number;
  paid_on: string;
  mode: string;
  reference: string | null;
  notes: string | null;
  created_at: string;
}

export interface LandDoc {
  id: string;
  entity_id: string;
  category: string | null;
  file_name: string;
  storage_path: string;
  mime_type: string | null;
  size_bytes: number | null;
  notes: string | null;
  created_at: string;
  created_by: string | null;
}

export const RENT_STATE: Record<RentState, { label: string; tone: BadgeTone }> = {
  overdue: { label: 'Overdue', tone: 'destructive' },
  due_today: { label: 'Due today', tone: 'destructive' },
  due_soon: { label: 'Due soon', tone: 'warning' },
  upcoming: { label: 'Upcoming', tone: 'info' },
  paid_up: { label: 'Paid', tone: 'success' },
  no_rent: { label: 'No rent set', tone: 'secondary' },
  closed: { label: 'Lease closed', tone: 'secondary' },
};

/** "Due in 12 days" · "Due today" · "Overdue by 3 days". */
export function dueText(s: RentStatus): string {
  if (s.days == null || s.state === 'no_rent' || s.state === 'closed') return '';
  if (s.days > 0) return `in ${s.days} day${s.days === 1 ? '' : 's'}`;
  if (s.days === 0) return 'today';
  return `overdue by ${-s.days} day${s.days === -1 ? '' : 's'}`;
}

/** An ID or account number with only the last 4 characters shown. */
export const masked = (v: string | null | undefined) => {
  const t = (v ?? '').replace(/\s+/g, '');
  return !t ? '' : t.length <= 4 ? t : `••••${t.slice(-4)}`;
};

const qk = {
  parcels: ['land', 'parcels'] as const,
  payments: (id: string) => ['land', 'payments', id] as const,
  docs: (id: string) => ['land', 'docs', id] as const,
  docCounts: ['land', 'doc-counts'] as const,
};

export function useParcels() {
  return useQuery({
    queryKey: qk.parcels,
    queryFn: async () => {
      const { data, error } = await supabase.from('land_parcels').select('*, land_rent_status')
        .order('next_due_date', { ascending: true, nullsFirst: false });
      if (error) throw error;
      return (data ?? []) as LandParcel[];
    },
  });
}

export function usePayments(parcelId: string | null) {
  return useQuery({
    queryKey: qk.payments(parcelId ?? ''),
    enabled: Boolean(parcelId),
    queryFn: async () => {
      const { data, error } = await supabase.from('land_rent_payments').select('*')
        .eq('parcel_id', parcelId!).order('paid_on', { ascending: false }).order('created_at', { ascending: false });
      if (error) throw error;
      return (data ?? []) as RentPayment[];
    },
  });
}

export function useLandDocs(parcelId: string | null) {
  return useQuery({
    queryKey: qk.docs(parcelId ?? ''),
    enabled: Boolean(parcelId),
    queryFn: async () => {
      const { data, error } = await supabase.from('documents')
        .select('id, entity_id, category, file_name, storage_path, mime_type, size_bytes, notes, created_at, created_by')
        .eq('module_key', LAND_MODULE).eq('entity_type', 'land_parcel').eq('entity_id', parcelId!)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return (data ?? []) as LandDoc[];
    },
  });
}

/** Which required papers each land record has: parcel id -> set of categories. */
export function useDocCounts() {
  return useQuery({
    queryKey: qk.docCounts,
    queryFn: async () => {
      const { data, error } = await supabase.from('documents').select('entity_id, category')
        .eq('module_key', LAND_MODULE).eq('entity_type', 'land_parcel');
      if (error) throw error;
      const m = new Map<string, Set<string>>();
      for (const d of data ?? []) {
        if (!m.has(d.entity_id)) m.set(d.entity_id, new Set());
        if (d.category) m.get(d.entity_id)!.add(d.category);
      }
      return m;
    },
  });
}

export function useLandRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['land'] });
}

const blankToNull = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' && v.trim() === '' ? null : v])) as T;

export async function saveParcel(input: ParcelInput, id?: string | null) {
  const row = blankToNull({ ...input, bank_ifsc: input.bank_ifsc?.toUpperCase() ?? null });
  const q = id ? supabase.from('land_parcels').update(row).eq('id', id).select('id').single()
               : supabase.from('land_parcels').insert(row).select('id').single();
  const { data, error } = await q;
  if (error) throw error;
  return data.id as string;
}

export async function removeParcel(id: string) {
  const { error } = await supabase.rpc('soft_delete_record', { p_table: 'land_parcels', p_id: id });
  if (error) throw error;
}

export async function recordPayment(p: { parcelId: string; amount: number; paidOn: string; mode: string; reference: string; notes: string }) {
  const { error } = await supabase.rpc('land_record_payment', {
    p_parcel: p.parcelId, p_amount: p.amount, p_paid_on: p.paidOn, p_mode: p.mode,
    p_reference: p.reference || null, p_notes: p.notes || null,
  });
  if (error) throw error;
}

export async function removePayment(id: string) {
  const { error } = await supabase.rpc('land_remove_payment', { p_payment: id });
  if (error) throw error;
}

const BLOCKED_FILE = /\.(exe|msi|bat|cmd|com|scr|ps1|vbs|vbe|js|mjs|jar|sh|apk|dll|html?|xhtml|svg|php|asp|aspx|jsp|hta|lnk|reg)$/i;
const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** Files one paper against a land record (in the document store, under the record's plant). */
export async function uploadLandDoc(parcel: Pick<LandParcel, 'id' | 'site_id'>, file: File, category: string, notes?: string) {
  if (BLOCKED_FILE.test(file.name)) throw new Error(`${file.name}: programs and web pages cannot be uploaded.`);
  if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is larger than 50 MB.`);
  const safeName = file.name.replace(/[^\w.\-() ]+/g, '_').slice(-120);
  const path = `${LAND_MODULE}/${parcel.id}/${crypto.randomUUID()}-${safeName}`;
  const up = await files.from('documents').upload(path, file, { contentType: file.type || undefined });
  if (up.error) throw up.error;
  const { error } = await supabase.from('documents').insert({
    module_key: LAND_MODULE, entity_type: 'land_parcel', entity_id: parcel.id, site_id: parcel.site_id,
    category, notes: notes || null, file_name: file.name, storage_path: path,
    mime_type: file.type || null, size_bytes: file.size,
  });
  if (error) {
    await files.from('documents').remove([path]);
    throw error;
  }
}
