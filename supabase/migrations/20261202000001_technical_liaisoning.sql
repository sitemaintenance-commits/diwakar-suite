-- =====================================================================
-- TECHNICAL & LIAISONING — EMPLOYEE DAILY REPORT
--
-- A page under Department Review where each employee files today's
-- report: up to 10 work items, each with its key activities, a status
-- (planned / in progress / completed / blocked), remarks and a timeline.
-- The CCM (Department Review Coordinator), Admin and Management see every
-- employee's report and download it: Excel for a day, a snapshot picture
-- of yesterday, and the history by date.
--
--   * An employee files and edits their own report for today only.
--   * Everyone else sees only their own reports unless their role sees
--     the whole module (VIEW with scope "all").
--   * One report per person per day; its items are rows, not text.
-- =====================================================================

insert into public.modules
  (group_id, key, label, description, route, icon, sort_order, supported_actions,
   supports_scope, is_site_scoped, show_in_nav, is_enabled, phase)
select g.id, 'daily.liaison', 'Technical & Liaisoning',
       'Employee daily report: work items, key activities, status, remarks and timeline',
       '/daily-review/technical-liaisoning', 'Handshake', 40, '{view,create,edit,export}', true, false, true, true, 6
from public.module_groups g where g.key = 'daily_review'
on conflict (key) do update
  set group_id = excluded.group_id, label = excluded.label, description = excluded.description,
      route = excluded.route, icon = excluded.icon, sort_order = excluded.sort_order,
      supported_actions = excluded.supported_actions, show_in_nav = true, is_enabled = true, updated_at = now();

-- Employees file their own; the CCM, Admin and Management see and download everyone's.
insert into public.role_permissions (role_id, module_id, action, scope)
select r.id, m.id, a.action::public.perm_action, a.scope::public.perm_scope
from public.roles r
cross join public.modules m
cross join (values ('view', 'own'), ('create', 'own')) as a(action, scope)
where m.key = 'daily.liaison' and r.key = 'employee'
on conflict (role_id, module_id, action) do nothing;

insert into public.role_permissions (role_id, module_id, action, scope)
select r.id, m.id, a.action::public.perm_action, 'all'
from public.roles r
cross join public.modules m
cross join (values ('view'), ('export')) as a(action)
where m.key = 'daily.liaison' and r.key in ('review_coordinator', 'admin', 'management')
on conflict (role_id, module_id, action) do update set scope = 'all';

-- ------------------------------------------------------------------ tables
create table public.liaison_reports (
  id            uuid primary key default gen_random_uuid(),
  report_date   date not null,
  user_id       uuid not null references public.profiles(id) on delete restrict,
  employee_id   uuid references public.employees(id) on delete set null,
  employee_name text not null check (length(btrim(employee_name)) between 1 and 120),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  created_by    uuid default auth.uid(),
  updated_by    uuid,
  unique (user_id, report_date)
);
create index liaison_reports_date_idx on public.liaison_reports(report_date desc);

create table public.liaison_report_items (
  id             uuid primary key default gen_random_uuid(),
  report_id      uuid not null references public.liaison_reports(id) on delete cascade,
  line_no        int not null check (line_no between 1 and 10),
  work_item      text check (work_item is null or length(work_item) <= 1000),
  key_activities text check (key_activities is null or length(key_activities) <= 4000),
  status         text check (status is null or status in ('planned', 'in_progress', 'completed', 'blocked')),
  remarks        text check (remarks is null or length(remarks) <= 2000),
  timeline       text check (timeline is null or length(timeline) <= 200),
  created_at     timestamptz not null default now(),
  unique (report_id, line_no)
);

comment on table public.liaison_reports is 'Technical & Liaisoning: one employee''s daily report.';
comment on table public.liaison_report_items is 'The work items of a Technical & Liaisoning daily report.';

-- Closed to the app: reading and writing go through the functions below.
alter table public.liaison_reports enable row level security;
alter table public.liaison_report_items enable row level security;
revoke all on public.liaison_reports, public.liaison_report_items from anon, authenticated;

create trigger touch_row before update on public.liaison_reports for each row execute function app.touch_row();
create trigger audit_row after insert or update or delete on public.liaison_reports
  for each row execute function app.audit_row_change('daily.liaison');
create trigger audit_row after insert or update or delete on public.liaison_report_items
  for each row execute function app.audit_row_change('daily.liaison');

-- ---------------------------------------------------------------- functions
create or replace function app.liaison_report_json(p_id uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.id, 'report_date', r.report_date, 'user_id', r.user_id, 'employee_name', r.employee_name,
    'employee_code', (select e.employee_code from public.employees e where e.id = r.employee_id),
    'created_at', r.created_at, 'updated_at', r.updated_at,
    'items', coalesce((select jsonb_agg(jsonb_build_object(
                         'line_no', i.line_no, 'work_item', i.work_item, 'key_activities', i.key_activities,
                         'status', i.status, 'remarks', i.remarks, 'timeline', i.timeline) order by i.line_no)
                       from public.liaison_report_items i where i.report_id = r.id), '[]'::jsonb))
  from public.liaison_reports r where r.id = p_id;
$$;
revoke execute on function app.liaison_report_json(uuid) from public, anon, authenticated;

/** The caller's own report for today, and whether they may file it. */
create or replace function public.liaison_my_report()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_id uuid;
begin
  if not app.is_active_user() or not app.has_perm('daily.liaison', 'view') then
    raise exception 'Access denied: Technical & Liaisoning VIEW permission required.' using errcode = '42501';
  end if;
  select id into v_id from public.liaison_reports where user_id = auth.uid() and report_date = v_today;
  return jsonb_build_object(
    'date', v_today,
    'can_file', app.has_perm('daily.liaison', 'create'),
    'default_name', coalesce(
      (select e.full_name from public.profiles p join public.employees e on e.id = p.employee_id where p.id = auth.uid()),
      app.user_name(auth.uid())),
    'report', case when v_id is null then null else app.liaison_report_json(v_id) end);
end;
$$;

/**
 * Files (or updates) the caller's report for today. p_items: up to 10
 * objects { line_no, work_item, key_activities, status, remarks, timeline };
 * empty rows are dropped. Returns the report id.
 */
create or replace function public.save_liaison_report(p_employee_name text, p_items jsonb)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_name text := btrim(coalesce(p_employee_name, ''));
  v_id uuid;
  v_item jsonb;
  v_line int := 0;
  v_status text;
  v_kept int := 0;
begin
  if not app.is_active_user() or not app.has_perm('daily.liaison', 'create') then
    raise exception 'Access denied: you cannot file Technical & Liaisoning reports.' using errcode = '42501';
  end if;
  if v_name = '' then
    raise exception 'Enter the employee name.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'The report has no rows.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 10 then
    raise exception 'A report has at most 10 work items.' using errcode = '22023';
  end if;

  insert into public.liaison_reports (report_date, user_id, employee_id, employee_name, updated_by)
  values (v_today, auth.uid(), app.my_employee_id(), v_name, auth.uid())
  on conflict (user_id, report_date) do update
    set employee_name = excluded.employee_name, employee_id = excluded.employee_id, updated_by = auth.uid(), updated_at = now()
  returning id into v_id;

  delete from public.liaison_report_items where report_id = v_id;
  for v_item in select * from jsonb_array_elements(p_items) loop
    -- A row counts once anything is written in it; the status alone does not make a row.
    if coalesce(btrim(v_item->>'work_item'), '') = '' and coalesce(btrim(v_item->>'key_activities'), '') = ''
       and coalesce(btrim(v_item->>'remarks'), '') = '' and coalesce(btrim(v_item->>'timeline'), '') = '' then
      continue;
    end if;
    v_line := v_line + 1;
    v_status := nullif(v_item->>'status', '');
    if v_status is not null and v_status not in ('planned', 'in_progress', 'completed', 'blocked') then
      raise exception 'Row %: unknown status %.', v_line, v_status using errcode = '22023';
    end if;
    insert into public.liaison_report_items (report_id, line_no, work_item, key_activities, status, remarks, timeline)
    values (v_id, v_line,
            nullif(btrim(v_item->>'work_item'), ''), nullif(btrim(v_item->>'key_activities'), ''), v_status,
            nullif(btrim(v_item->>'remarks'), ''), nullif(btrim(v_item->>'timeline'), ''));
    v_kept := v_kept + 1;
  end loop;
  if v_kept = 0 then
    raise exception 'Fill in at least one work item.' using errcode = '22023';
  end if;
  return v_id;
end;
$$;

/** Reports between two dates: everyone's for those who see the whole module, else the caller's own. */
create or replace function public.list_liaison_reports(p_from date, p_to date)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_all boolean := app.sees_all('daily.liaison');
begin
  if not app.is_active_user() or not app.has_perm('daily.liaison', 'view') then
    raise exception 'Access denied: Technical & Liaisoning VIEW permission required.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Choose a date range.' using errcode = '22023';
  end if;
  if p_to - p_from > 366 then
    raise exception 'Choose a range of a year or less.' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'sees_all', v_all,
    'reports', coalesce((
      select jsonb_agg(app.liaison_report_json(r.id) order by r.report_date desc, lower(r.employee_name))
      from public.liaison_reports r
      where r.report_date between p_from and p_to
        and (v_all or r.user_id = auth.uid())), '[]'::jsonb));
end;
$$;

revoke execute on function public.liaison_my_report(), public.save_liaison_report(text, jsonb),
                           public.list_liaison_reports(date, date) from public, anon;
grant execute on function public.liaison_my_report(), public.save_liaison_report(text, jsonb),
                          public.list_liaison_reports(date, date) to authenticated;
