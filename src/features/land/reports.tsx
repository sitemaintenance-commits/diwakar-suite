// Land Management: reports. Each report is a table built from the land data
// the person may see, shown on screen and exported to Excel or PDF (both
// recorded in the audit log; refused without Reports EXPORT). Bank and ID
// numbers never appear in full in a report.
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces';
import { BarChart3, FileSpreadsheet, FileText, Loader2 } from 'lucide-react';
import { errorMessage } from '@/lib/errors';
import { exportXlsx, recordExport } from '@/lib/export';
import { todayIST } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { EmptyState, ErrorState, Field, PageHeader } from '@/components/common';
import { FilterSelect } from '@/features/admin/users/UsersPage';
import {
  AREA_UNIT, LEASE_STATUS, M, OWNERSHIP, PAY_MODE, annualRent, categoryLabel, daysUntil, finYear,
  parcelName, useLandDocs,
} from '@/features/land/api';
import { ALL, INST_STATUS, fmtDMY, inr, plantOptions, useLand, type LandCtx } from '@/features/land/ui';

interface Col { header: string; value: (r: Row) => string | number; money?: boolean; width?: number }
type Row = Record<string, unknown>;
interface Report { title: string; cols: Col[]; rows: Row[]; totals?: Record<number, number> }

const REPORTS: [string, string][] = [
  ['plant_land', 'Plant-wise land report'], ['owner_rent', 'Landowner-wise rent report'],
  ['statement', 'Rent statement (monthly / annual)'], ['upcoming', 'Upcoming dues'], ['overdue', 'Overdue rent'],
  ['payments', 'Payment history'], ['outstanding', 'Outstanding balances'], ['lease_expiry', 'Lease expiry report'],
  ['missing_docs', 'Missing documents'], ['doc_register', 'Document register'],
];

function fyRange(fy: string): [string, string] {
  const s = Number(fy.slice(0, 4));
  return [`${s}-04-01`, `${s + 1}-03-31`];
}

function build(ctx: LandCtx, kind: string, f: Filters, docs: ReturnType<typeof useLandDocs>['data']): Report {
  const today = todayIST();
  const [from, to] = f.fy !== ALL ? fyRange(f.fy) : [f.from || '0000-01-01', f.to || '9999-12-31'];
  const siteOk = (id: string | null | undefined) => f.plant === ALL || id === f.plant;
  const leases = ctx.d.leases.filter((l) => siteOk(l.site_id) && (f.owner === ALL || l.owner_id === f.owner) && (f.lease === ALL || l.status === f.lease));
  const leaseIds = new Set(leases.map((l) => l.id));
  const owner = (l: { owner_id: string } | undefined) => ctx.maps.owner.get(l?.owner_id ?? '')?.name ?? '—';
  const land = (l: { parcel_id: string } | undefined) => parcelName(ctx.maps.parcel.get(l?.parcel_id ?? ''));
  const insts = ctx.d.installments.filter((i) => leaseIds.has(i.lease_id)
    && (f.pay === ALL || i.land_inst_state.status === f.pay || (f.pay === 'overdue' && i.land_inst_state.overdue)));
  const instCols: Col[] = [
    { header: 'Plant', value: (r) => ctx.siteName(r.site_id as string), width: 20 },
    { header: 'Landowner', value: (r) => owner(ctx.maps.lease.get(r.lease_id as string)), width: 22 },
    { header: 'Land', value: (r) => land(ctx.maps.lease.get(r.lease_id as string)), width: 22 },
    { header: 'Period', value: (r) => `${fmtDMY(r.period_start as string)} – ${fmtDMY(r.period_end as string)}`, width: 24 },
    { header: 'Due date', value: (r) => fmtDMY(r.due_date as string) },
    { header: 'Amount', value: (r) => Number(r.amount), money: true },
    { header: 'Paid', value: (r) => Number((r.land_inst_state as { paid: number }).paid), money: true },
    { header: 'Balance', value: (r) => Number((r.land_inst_state as { balance: number }).balance), money: true },
    { header: 'Status', value: (r) => { const s = r.land_inst_state as { status: keyof typeof INST_STATUS; overdue: boolean }; return INST_STATUS[s.status].label + (s.status === 'partially_paid' && s.overdue ? ' (overdue)' : ''); } },
  ];
  const sum = (rows: Row[], c: Col[]) => Object.fromEntries(c.map((col, i) => [i, col.money ? rows.reduce((s, r) => s + Number(col.value(r) || 0), 0) : null]).filter(([, v]) => v != null)) as Record<number, number>;
  const out = (title: string, cols: Col[], rows: Row[], totals = true): Report => ({ title, cols, rows, totals: totals ? sum(rows, cols) : undefined });

  switch (kind) {
    case 'plant_land': {
      const rows = ctx.d.parcels.filter((p) => siteOk(p.site_id)) as unknown as Row[];
      return out('Plant-wise land report', [
        { header: 'Plant', value: (r) => ctx.siteName(r.site_id as string), width: 20 },
        { header: 'Code', value: (r) => r.parcel_code as string },
        { header: 'Land', value: (r) => (r.title as string) ?? '' },
        { header: 'Khasra', value: (r) => (r.khasra_no as string) ?? '' },
        { header: 'Khatauni', value: (r) => (r.khatauni_no as string) ?? '' },
        { header: 'Village', value: (r) => (r.village as string) ?? '' },
        { header: 'Tehsil', value: (r) => (r.tehsil as string) ?? '' },
        { header: 'District', value: (r) => (r.district as string) ?? '' },
        { header: 'Area', value: (r) => (r.area ? `${r.area} ${AREA_UNIT[r.area_unit as string]}` : '') },
        { header: 'Ownership', value: (r) => (r.ownership_type ? OWNERSHIP[r.ownership_type as string] : '') },
        { header: 'Landowner(s)', value: (r) => [...new Set(ctx.d.leases.filter((l) => l.parcel_id === r.id && l.status === 'active').map((l) => owner(l)))].join(', '), width: 26 },
      ], rows, false);
    }
    case 'owner_rent': {
      const owners = ctx.d.owners.filter((o) => siteOk(o.site_id) && (f.owner === ALL || o.id === f.owner));
      const rows = owners.map((o) => {
        const ls = leases.filter((l) => l.owner_id === o.id);
        const is = ctx.d.installments.filter((i) => ls.some((l) => l.id === i.lease_id));
        const ps = ctx.d.payments.filter((p) => ls.some((l) => l.id === p.lease_id) && !p.deleted_at && p.approval_status !== 'rejected' && p.paid_on >= from && p.paid_on <= to);
        return { o, annual: ls.filter((l) => l.status === 'active').reduce((s, l) => s + annualRent(l), 0),
          due: is.filter((i) => i.due_date >= from && i.due_date <= to).reduce((s, i) => s + Number(i.amount), 0),
          paid: ps.reduce((s, p) => s + Number(p.amount), 0),
          outstanding: is.filter((i) => i.due_date <= today).reduce((s, i) => s + Number(i.land_inst_state.balance), 0) } as Row;
      });
      return out('Landowner-wise rent report', [
        { header: 'Landowner', value: (r) => (r.o as { name: string }).name, width: 24 },
        { header: 'Plant', value: (r) => ctx.siteName((r.o as { site_id: string }).site_id), width: 20 },
        { header: 'Phone', value: (r) => (r.o as { phone: string | null }).phone ?? '' },
        { header: 'Bank', value: (r) => { const o = r.o as { bank_name: string | null; account_last4: string | null; ifsc: string | null }; return [o.bank_name, o.account_last4 && `A/c ••${o.account_last4}`, o.ifsc].filter(Boolean).join(' · '); }, width: 28 },
        { header: 'Annual rent', value: (r) => r.annual as number, money: true },
        { header: 'Due in period', value: (r) => r.due as number, money: true },
        { header: 'Paid in period', value: (r) => r.paid as number, money: true },
        { header: 'Outstanding', value: (r) => r.outstanding as number, money: true },
      ], rows);
    }
    case 'statement':
      return out('Rent statement', instCols, insts.filter((i) => i.due_date >= from && i.due_date <= to) as unknown as Row[]);
    case 'upcoming':
      return out('Upcoming rent dues', instCols, insts.filter((i) => i.land_inst_state.balance > 0 && i.due_date >= today && i.due_date <= (f.to || f.fy !== ALL ? to : '9999')) as unknown as Row[]);
    case 'overdue':
      return out('Overdue rent', [...instCols, { header: 'Days late', value: (r) => -Number((r.land_inst_state as { days: number }).days) }],
        insts.filter((i) => i.land_inst_state.balance > 0 && i.land_inst_state.days < 0) as unknown as Row[]);
    case 'payments': {
      const rows = ctx.d.payments.filter((p) => leaseIds.has(p.lease_id) && p.paid_on >= from && p.paid_on <= to) as unknown as Row[];
      return out('Rent payment history', [
        { header: 'Paid on', value: (r) => fmtDMY(r.paid_on as string) },
        { header: 'Plant', value: (r) => ctx.siteName(r.site_id as string), width: 20 },
        { header: 'Landowner', value: (r) => owner(ctx.maps.lease.get(r.lease_id as string)), width: 22 },
        { header: 'For due date', value: (r) => fmtDMY(ctx.d.installments.find((i) => i.id === r.installment_id)?.due_date) },
        { header: 'Amount', value: (r) => (r.deleted_at || r.approval_status === 'rejected' ? 0 : Number(r.amount)), money: true },
        { header: 'Mode', value: (r) => PAY_MODE[r.mode as string] ?? (r.mode as string) },
        { header: 'UTR / ref.', value: (r) => (r.reference as string) ?? '' },
        { header: 'Status', value: (r) => (r.deleted_at ? `Voided: ${r.void_reason ?? ''}` : r.approval_status as string) },
        { header: 'Recorded by', value: (r) => ctx.maps.person.get(r.created_by as string)?.full_name ?? '' },
        { header: 'Remarks', value: (r) => (r.remarks as string) ?? '', width: 24 },
      ], rows);
    }
    case 'outstanding': {
      const rows = leases.map((l) => {
        const is = (ctx.maps.instsByLease.get(l.id) ?? []).filter((i) => i.due_date <= today && i.land_inst_state.balance > 0);
        return { l, n: is.length, oldest: is[0]?.due_date ?? null, bal: is.reduce((s, i) => s + Number(i.land_inst_state.balance), 0) } as Row;
      }).filter((r) => (r.bal as number) > 0);
      return out('Outstanding rent balances', [
        { header: 'Plant', value: (r) => ctx.siteName((r.l as { site_id: string }).site_id), width: 20 },
        { header: 'Landowner', value: (r) => owner(r.l as { owner_id: string }), width: 22 },
        { header: 'Land', value: (r) => land(r.l as { parcel_id: string }), width: 22 },
        { header: 'Agreement', value: (r) => (r.l as { agreement_no: string | null }).agreement_no ?? '' },
        { header: 'Installments', value: (r) => r.n as number },
        { header: 'Oldest due', value: (r) => fmtDMY(r.oldest as string) },
        { header: 'Outstanding', value: (r) => r.bal as number, money: true },
      ], rows);
    }
    case 'lease_expiry': {
      const rows = leases.filter((l) => l.end_date && l.end_date >= (f.fy !== ALL || f.from ? from : '0000') && l.end_date <= to)
        .sort((a, b) => a.end_date!.localeCompare(b.end_date!)) as unknown as Row[];
      return out('Lease expiry report', [
        { header: 'Plant', value: (r) => ctx.siteName(r.site_id as string), width: 20 },
        { header: 'Landowner', value: (r) => owner(r as unknown as { owner_id: string }), width: 22 },
        { header: 'Land', value: (r) => land(r as unknown as { parcel_id: string }), width: 22 },
        { header: 'Agreement', value: (r) => (r.agreement_no as string) ?? '' },
        { header: 'Start', value: (r) => fmtDMY(r.start_date as string) },
        { header: 'Expiry', value: (r) => fmtDMY(r.end_date as string) },
        { header: 'Days left', value: (r) => daysUntil(r.end_date as string) ?? '' },
        { header: 'Status', value: (r) => LEASE_STATUS[r.status as string] },
        { header: 'Annual rent', value: (r) => annualRent(r as never), money: true },
      ], rows, false);
    }
    case 'missing_docs': {
      const rows = ctx.d.missing.filter((m) => siteOk(m.site_id) && leaseIds.has(m.lease_id)) as unknown as Row[];
      return out('Missing land documents', [
        { header: 'Plant', value: (r) => ctx.siteName(r.site_id as string), width: 20 },
        { header: 'Lease', value: (r) => ctx.leaseTitle(ctx.maps.lease.get(r.lease_id as string)), width: 40 },
        { header: 'Missing', value: (r) => categoryLabel(r.category as string, ctx.settings), width: 28 },
      ], rows, false);
    }
    case 'doc_register': {
      const rows = (docs ?? []).filter((d) => siteOk(d.site_id) && d.created_at.slice(0, 10) >= from && d.created_at.slice(0, 10) <= to) as unknown as Row[];
      return out('Land document register', [
        { header: 'Plant', value: (r) => ctx.siteName(r.site_id as string), width: 20 },
        { header: 'Category', value: (r) => categoryLabel(r.category as string, ctx.settings), width: 24 },
        { header: 'File', value: (r) => r.file_name as string, width: 30 },
        { header: 'Version', value: (r) => `v${(r.details as Record<string, string> | null)?.version ?? 1}${(r.details as Record<string, string> | null)?.replaced_by ? ' (old)' : ''}` },
        { header: 'Uploaded', value: (r) => fmtDMY(r.created_at as string) },
        { header: 'By', value: (r) => ctx.maps.person.get(r.created_by as string)?.full_name ?? '' },
        { header: 'Valid until', value: (r) => fmtDMY(r.valid_until as string, '') },
      ], rows, false);
    }
  }
  return { title: '', cols: [], rows: [] };
}

interface Filters { plant: string; owner: string; fy: string; from: string; to: string; lease: string; pay: string }

export function LandReportsPage() {
  const ctx = useLand();
  const [kind, setKind] = useState('statement');
  const [f, setF] = useState<Filters>({ plant: ALL, owner: ALL, fy: finYear(todayIST()), from: '', to: '', lease: ALL, pay: ALL });
  const [busy, setBusy] = useState<string | null>(null);
  const docs = useLandDocs({ all: true }, kind === 'doc_register');
  const report = useMemo(() => build(ctx, kind, f, docs.data), [ctx, kind, f, docs.data]);
  const set = (k: keyof Filters) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const thisFy = Number(finYear(todayIST()).slice(0, 4));
  const fys = Array.from({ length: 8 }, (_, i) => thisFy + 1 - i).map((y) => `${y}-${String((y + 1) % 100).padStart(2, '0')}`);
  const subtitle = [
    f.plant !== ALL ? ctx.siteName(f.plant) : 'All plants',
    f.fy !== ALL ? `FY ${f.fy}` : f.from || f.to ? `${fmtDMY(f.from, 'start')} to ${fmtDMY(f.to, 'today')}` : 'All dates',
    f.owner !== ALL ? ctx.maps.owner.get(f.owner)?.name : null,
  ].filter(Boolean).join(' · ');
  const file = `${report.title} ${todayIST()}`.replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-');

  async function excel() {
    setBusy('xlsx');
    try {
      await exportXlsx(M.reports, `${file}.xlsx`, report.rows, report.cols.map((c) => ({ header: c.header, value: c.value, numFmt: c.money ? '#,##,##0' : undefined, width: c.width })),
        { sheet: report.title.slice(0, 31), title: [report.title, subtitle, `Generated ${fmtDMY(todayIST())}`], totals: report.totals ? { 0: 'Total', ...report.totals } : undefined });
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }
  async function pdf() {
    setBusy('pdf');
    try {
      await recordExport(M.reports, `Exported ${report.rows.length} row(s) to ${file}.pdf`);
      const [pdfModule, vfsModule] = await Promise.all([import('pdfmake/build/pdfmake'), import('pdfmake/build/vfs_fonts')]);
      const pdfMake = ((pdfModule as unknown as { default?: typeof pdfModule }).default ?? pdfModule) as typeof pdfModule;
      const vfs = ((vfsModule as unknown as { default?: unknown }).default ?? vfsModule) as Parameters<typeof pdfModule.addVirtualFileSystem>[0];
      pdfMake.addVirtualFileSystem(vfs);
      const cell = (c: Col, r: Row) => { const v = c.value(r); return c.money ? { text: inr(v), alignment: 'right' as const } : { text: String(v ?? '') }; };
      const body = [
        report.cols.map((c) => ({ text: c.header, bold: true, fillColor: '#f1f5f9', alignment: c.money ? 'right' as const : 'left' as const })),
        ...report.rows.map((r) => report.cols.map((c) => cell(c, r))),
        ...(report.totals ? [report.cols.map((_c, i) => (i === 0 ? { text: 'Total', bold: true } : report.totals![i] != null ? { text: inr(report.totals![i]), bold: true, alignment: 'right' as const } : { text: '' }))] : []),
      ];
      const content: Content[] = [
        { text: 'Diwakar Solar — Land Management', color: '#f97316', bold: true, fontSize: 9 },
        { text: report.title, fontSize: 15, bold: true, margin: [0, 2, 0, 0] },
        { text: `${subtitle} · generated ${fmtDMY(todayIST())}`, fontSize: 8, color: '#64748b', margin: [0, 0, 0, 8] },
        report.rows.length ? { table: { headerRows: 1, widths: report.cols.map(() => 'auto'), body }, layout: 'lightHorizontalLines', fontSize: 7.5 } : { text: 'No rows.' },
      ];
      const doc: TDocumentDefinitions = {
        pageSize: 'A4', pageOrientation: report.cols.length > 6 ? 'landscape' : 'portrait', pageMargins: [28, 28, 28, 34], content,
        defaultStyle: { fontSize: 8 },
        footer: (page, pages) => ({ text: `Page ${page} of ${pages}`, alignment: 'right', fontSize: 7, color: '#94a3b8', margin: [28, 10] }),
      };
      await pdfMake.createPdf(doc).download(`${file}.pdf`);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }

  if (ctx.q.error) return <ErrorState message={errorMessage(ctx.q.error)} />;
  const owners = ctx.d.owners.filter((o) => f.plant === ALL || o.site_id === f.plant);
  return (
    <>
      <PageHeader icon={BarChart3} title="Land Reports" description="Pick a report and filters; download it as Excel or PDF."
        actions={ctx.can.reports.export && (
          <>
            <Button variant="outline" onClick={() => void excel()} disabled={!!busy || !report.rows.length}>{busy === 'xlsx' ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />}Excel</Button>
            <Button variant="outline" onClick={() => void pdf()} disabled={!!busy || !report.rows.length}>{busy === 'pdf' ? <Loader2 className="animate-spin" /> : <FileText />}PDF</Button>
          </>
        )} />
      <Card className="mb-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Report"><FilterSelect value={kind} onChange={setKind} options={REPORTS.filter(([k]) => ctx.can.rent.view || !['owner_rent', 'statement', 'upcoming', 'overdue', 'payments', 'outstanding'].includes(k))} /></Field>
        <Field label="Plant"><FilterSelect value={f.plant} onChange={(v) => setF((x) => ({ ...x, plant: v, owner: ALL }))} options={plantOptions(ctx)} /></Field>
        <Field label="Landowner"><FilterSelect value={f.owner} onChange={set('owner')} options={[[ALL, 'All landowners'], ...owners.map((o) => [o.id, o.name] as [string, string])]} /></Field>
        <Field label="Financial year"><FilterSelect value={f.fy} onChange={set('fy')} options={[[ALL, 'Use the dates'], ...fys.map((y) => [y, `FY ${y}`] as [string, string])]} /></Field>
        <Field label="From"><Input type="date" value={f.from} disabled={f.fy !== ALL} onChange={(e) => set('from')(e.target.value)} /></Field>
        <Field label="To"><Input type="date" value={f.to} disabled={f.fy !== ALL} onChange={(e) => set('to')(e.target.value)} /></Field>
        <Field label="Lease status"><FilterSelect value={f.lease} onChange={set('lease')} options={[[ALL, 'Any'], ...Object.entries(LEASE_STATUS)]} /></Field>
        <Field label="Payment status"><FilterSelect value={f.pay} onChange={set('pay')} options={[[ALL, 'Any'], ...Object.entries(INST_STATUS).filter(([k]) => k !== 'cancelled').map(([k, v]) => [k, v.label] as [string, string])]} /></Field>
      </Card>
      <Card>
        <div className="flex items-baseline justify-between border-b px-4 py-3"><div><b>{report.title}</b><span className="ml-2 text-xs text-muted-foreground">{subtitle}</span></div><span className="text-xs text-muted-foreground">{report.rows.length} row(s){report.rows.length > 300 && ' · first 300 shown'}</span></div>
        {!report.rows.length ? <EmptyState icon={BarChart3} title="No rows for these filters" /> : (
          <Table>
            <TableHeader><TableRow>{report.cols.map((c) => <TableHead key={c.header} className={c.money ? 'text-right' : ''}>{c.header}</TableHead>)}</TableRow></TableHeader>
            <TableBody>
              {report.rows.slice(0, 300).map((r, i) => <TableRow key={i}>{report.cols.map((c) => <TableCell key={c.header} className={c.money ? 'tabular text-right' : 'text-sm'}>{c.money ? inr(c.value(r)) : String(c.value(r) ?? '')}</TableCell>)}</TableRow>)}
              {report.totals && <TableRow className="font-semibold">{report.cols.map((c, i) => <TableCell key={c.header} className={c.money ? 'tabular text-right' : ''}>{i === 0 ? 'Total' : report.totals![i] != null ? inr(report.totals![i]) : ''}</TableCell>)}</TableRow>}
            </TableBody>
          </Table>
        )}
      </Card>
      <p className="mt-2 text-xs text-muted-foreground">Rent statement, upcoming dues and payment history use the financial year or the dates. ID and account numbers are never shown in full in reports. Annual rent is at today’s escalated rates.</p>
    </>
  );
}
