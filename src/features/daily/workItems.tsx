// Technical & Liaisoning's own report form: up to ten work items, each with
// key activities, a status, remarks and a timeline. They are saved as the
// report's rows (label = work item, value = status, note = the rest), so the
// department card, Management Review, Excel, snapshot and print show them
// like any other department's numbers.
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export const TL_DEPARTMENT = 'Technical & Liaisoning';
export const WORK_ROWS = 10;

export const WORK_STATUS = ['Planned', 'In progress', 'Completed', 'Blocked'] as const;

export interface WorkRow { work_item: string; key_activities: string; status: string; remarks: string; timeline: string }
interface Metric { label: string; value: string; note?: string | null }

const blank = (): WorkRow => ({ work_item: '', key_activities: '', status: '', remarks: '', timeline: '' });
const filled = (r: WorkRow) => Boolean(r.work_item.trim() || r.key_activities.trim() || r.remarks.trim() || r.timeline.trim());
const PARTS = [['key_activities', 'Key activities'], ['remarks', 'Remarks'], ['timeline', 'Timeline']] as const;

/** The form's rows → the report's rows. Blank rows are dropped. */
export function workRowsToItems(rows: WorkRow[]): Metric[] {
  return rows.filter(filled).map((r, i) => ({
    label: r.work_item.trim().replace(/\s*\n\s*/g, ' ') || `Work item ${i + 1}`,
    value: r.status,
    note: PARTS.filter(([k]) => r[k].trim()).map(([k, title]) => `${title}: ${r[k].trim()}`).join('\n') || null,
  }));
}

/** A saved report's rows → the form (ten rows). */
export function itemsToWorkRows(items: Metric[] | undefined): WorkRow[] {
  const rows = (items ?? []).slice(0, WORK_ROWS).map((m) => {
    const r: WorkRow = { ...blank(), work_item: m.label, status: (WORK_STATUS as readonly string[]).includes(m.value) ? m.value : '' };
    // A note line "Title: text" fills that field; following lines without a title continue it.
    let current: keyof WorkRow | null = null;
    for (const line of (m.note ?? '').split('\n')) {
      const part = PARTS.find(([, title]) => line.startsWith(`${title}: `));
      if (part) { current = part[0]; r[current] = line.slice(part[1].length + 2); }
      else if (current) r[current] += `\n${line}`;
    }
    if (!r.status && m.value && !(WORK_STATUS as readonly string[]).includes(m.value)) r.remarks = [m.value, r.remarks].filter(Boolean).join('\n');
    return r;
  });
  while (rows.length < WORK_ROWS) rows.push(blank());
  return rows;
}

export const hasWork = (rows: WorkRow[]) => rows.some(filled);

/** One line tall; grows with what is typed. */
const FIELD = 'min-h-8 max-h-36 resize-none px-2.5 py-1.5 leading-5 shadow-none [field-sizing:content]';

export function WorkItemsEditor({ rows, onChange, disabled }: { rows: WorkRow[]; onChange: (rows: WorkRow[]) => void; disabled?: boolean }) {
  const set = (i: number, patch: Partial<WorkRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full min-w-[820px] border-collapse text-sm">
        <thead>
          <tr className="border-b bg-slate-50/80 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <th className="w-12 px-3 py-2.5">No.</th>
            <th className="w-[21%] px-3 py-2.5">Work item</th>
            <th className="w-[27%] px-3 py-2.5">Key activities</th>
            <th className="w-36 px-3 py-2.5">Status</th>
            <th className="w-[20%] px-3 py-2.5">Remarks</th>
            <th className="w-28 px-3 py-2.5">Timeline</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={cn('border-b align-top last:border-0', i % 2 === 1 && 'bg-slate-50/50')}>
              <td className="px-3 py-2.5 tabular font-semibold text-primary">{String(i + 1).padStart(2, '0')}</td>
              <td className="border-l px-2 py-1.5">
                <Textarea aria-label={`Work item ${i + 1}`} rows={1} className={FIELD} value={r.work_item} maxLength={300} disabled={disabled}
                  onChange={(e) => set(i, { work_item: e.target.value })} />
              </td>
              <td className="border-l px-2 py-1.5">
                <Textarea aria-label={`Key activities ${i + 1}`} rows={1} className={FIELD} value={r.key_activities} maxLength={2000} disabled={disabled}
                  onChange={(e) => set(i, { key_activities: e.target.value })} />
              </td>
              <td className="border-l px-2 py-1.5">
                <select aria-label={`Status ${i + 1}`} value={r.status} disabled={disabled} onChange={(e) => set(i, { status: e.target.value })}
                  className="h-8 w-full rounded-lg border border-input bg-card px-2 text-sm">
                  <option value="">Select status</option>
                  {WORK_STATUS.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </td>
              <td className="border-l px-2 py-1.5">
                <Textarea aria-label={`Remarks ${i + 1}`} rows={1} className={FIELD} value={r.remarks} maxLength={1000} disabled={disabled}
                  onChange={(e) => set(i, { remarks: e.target.value })} />
              </td>
              <td className="border-l px-2 py-1.5">
                <Input aria-label={`Timeline ${i + 1}`} value={r.timeline} maxLength={100} placeholder="e.g. 5 Dec" className="h-8 px-2.5 shadow-none" disabled={disabled}
                  onChange={(e) => set(i, { timeline: e.target.value })} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">
        <span className="mr-2 font-semibold uppercase tracking-wide">Status guide</span>Planned / In progress / Completed / Blocked
      </p>
    </div>
  );
}
