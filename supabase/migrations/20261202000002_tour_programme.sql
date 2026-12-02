-- =====================================================================
-- TOUR PROGRAMME — INTIMATION (HR)
--
-- The paper "Tour Programme – Intimation" form as an HR page: an employee
-- tells HR before a work trip where they are going, when, how, why, whom
-- they will meet, where they stay and how to reach them. HR sees every
-- employee's tour programmes, approves or rejects them with a note, prints
-- the form with its signature lines, and exports Excel.
--
--   * Employees file and see their own; they can edit or withdraw one
--     until HR has decided it.
--   * HR Admin (and Admin, Management) see everyone's; HR Admin approves.
--   * Everything goes through the functions below and is audited.
-- =====================================================================

insert into public.modules
  (group_id, key, label, description, route, icon, sort_order, supported_actions,
   supports_scope, is_site_scoped, show_in_nav, is_enabled, phase)
select g.id, 'hr.tours', 'Tour Programme',
       'Tour programme intimation: where, when, how and why an employee travels for work',
       '/hr/tour-programme', 'MapPin', 36, '{view,create,edit,delete,export,approve}', true, false, true, true, 5
from public.module_groups g where g.key = 'hr'
on conflict (key) do update
  set group_id = excluded.group_id, label = excluded.label, description = excluded.description,
      route = excluded.route, icon = excluded.icon, sort_order = excluded.sort_order,
      supported_actions = excluded.supported_actions, show_in_nav = true, is_enabled = true, updated_at = now();

insert into public.role_permissions (role_id, module_id, action, scope)
select r.id, m.id, a.action::public.perm_action, 'own'
from public.roles r
cross join public.modules m
cross join (values ('view'), ('create')) as a(action)
where m.key = 'hr.tours' and r.key = 'employee'
on conflict (role_id, module_id, action) do nothing;

insert into public.role_permissions (role_id, module_id, action, scope)
select r.id, m.id, a.action::public.perm_action, 'all'
from public.roles r
cross join public.modules m
cross join (values ('view'), ('export'), ('approve')) as a(action)
where m.key = 'hr.tours' and r.key = 'hr_admin'
on conflict (role_id, module_id, action) do update set scope = 'all';

insert into public.role_permissions (role_id, module_id, action, scope)
select r.id, m.id, a.action::public.perm_action, 'all'
from public.roles r
cross join public.modules m
cross join (values ('view'), ('export')) as a(action)
where m.key = 'hr.tours' and r.key in ('admin', 'management')
on conflict (role_id, module_id, action) do update set scope = 'all';

-- ------------------------------------------------------------------- table
create sequence if not exists public.tour_no_seq start 1;

create table public.tour_programmes (
  id                uuid primary key default gen_random_uuid(),
  tour_no           text not null unique default ('TP-' || lpad(nextval('public.tour_no_seq')::text, 4, '0')),
  user_id           uuid not null references public.profiles(id) on delete restrict,
  employee_id       uuid references public.employees(id) on delete set null,
  employee_name     text not null check (length(btrim(employee_name)) between 1 and 120),
  intimation_date   date not null,
  tour_from         text not null check (length(btrim(tour_from)) between 1 and 200),
  tour_to           text not null check (length(btrim(tour_to)) between 1 and 200),
  departure_at      timestamptz not null,
  return_at         timestamptz not null,
  destination       text not null check (length(btrim(destination)) between 1 and 200),
  travel_mode       text not null check (length(btrim(travel_mode)) between 1 and 60),
  purpose           text not null check (length(btrim(purpose)) between 1 and 2000),
  planned_meetings  text check (planned_meetings is null or length(planned_meetings) <= 4000),
  expected_outcome  text check (expected_outcome is null or length(expected_outcome) <= 4000),
  stay_details      text check (stay_details is null or length(stay_details) <= 2000),
  contact           text check (contact is null or length(contact) <= 200),
  remarks           text check (remarks is null or length(remarks) <= 2000),
  status            text not null default 'submitted' check (status in ('submitted', 'approved', 'rejected', 'withdrawn')),
  decided_by        uuid references public.profiles(id) on delete set null,
  decided_at        timestamptz,
  decision_note     text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  created_by        uuid default auth.uid(),
  updated_by        uuid,
  check (return_at >= departure_at)
);
create index tour_programmes_departure_idx on public.tour_programmes(departure_at desc);
create index tour_programmes_user_idx on public.tour_programmes(user_id, departure_at desc);
comment on table public.tour_programmes is 'Tour programme intimations: employees'' work trips, for HR.';

alter table public.tour_programmes enable row level security;
revoke all on public.tour_programmes from anon, authenticated;
create trigger touch_row before update on public.tour_programmes for each row execute function app.touch_row();
create trigger audit_row after insert or update or delete on public.tour_programmes
  for each row execute function app.audit_row_change('hr.tours');

-- --------------------------------------------------------------- functions
create or replace function app.tour_json(t public.tour_programmes)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select to_jsonb(t) - 'created_by' - 'updated_by' || jsonb_build_object(
    'employee_code', (select e.employee_code from public.employees e where e.id = t.employee_id),
    'department', (select d.name from public.employees e join public.departments d on d.id = e.department_id where e.id = t.employee_id),
    'decided_by_name', app.user_name(t.decided_by),
    'mine', t.user_id = auth.uid(),
    'can_edit', t.user_id = auth.uid() and t.status = 'submitted',
    'can_decide', t.status = 'submitted' and t.user_id <> auth.uid() and app.has_perm('hr.tours', 'approve'));
$$;
revoke execute on function app.tour_json(public.tour_programmes) from public, anon, authenticated;

/** Files a tour programme, or edits the caller's own while HR has not decided it. Returns its id. */
create or replace function public.save_tour_programme(p jsonb, p_id uuid default null)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  t public.tour_programmes;
  v_dep timestamptz;
  v_ret timestamptz;
  v_id uuid;
  v_txt text;
begin
  if not app.is_active_user() or not app.has_perm('hr.tours', 'create') then
    raise exception 'Access denied: you cannot file tour programmes.' using errcode = '42501';
  end if;
  foreach v_txt in array array['employee_name', 'tour_from', 'tour_to', 'destination', 'travel_mode', 'purpose'] loop
    if coalesce(btrim(p->>v_txt), '') = '' then
      raise exception 'Fill in %.', replace(replace(v_txt, 'travel_mode', 'mode of travel'), '_', ' ') using errcode = '22023';
    end if;
  end loop;
  begin
    -- Times arrive from the form as local India time ("2026-12-05T09:30").
    v_dep := (p->>'departure_at')::timestamp at time zone 'Asia/Kolkata';
    v_ret := (p->>'return_at')::timestamp at time zone 'Asia/Kolkata';
  exception when others then
    raise exception 'Enter the departure and return date and time.' using errcode = '22023';
  end;
  if v_dep is null or v_ret is null then
    raise exception 'Enter the departure and return date and time.' using errcode = '22023';
  end if;
  if v_ret < v_dep then
    raise exception 'The return cannot be before the departure.' using errcode = '22023';
  end if;

  if p_id is null then
    insert into public.tour_programmes
      (user_id, employee_id, employee_name, intimation_date, tour_from, tour_to, departure_at, return_at, destination,
       travel_mode, purpose, planned_meetings, expected_outcome, stay_details, contact, remarks, updated_by)
    values (auth.uid(), app.my_employee_id(), btrim(p->>'employee_name'), (now() at time zone 'Asia/Kolkata')::date,
            btrim(p->>'tour_from'), btrim(p->>'tour_to'), v_dep, v_ret, btrim(p->>'destination'), btrim(p->>'travel_mode'),
            btrim(p->>'purpose'), nullif(btrim(p->>'planned_meetings'), ''), nullif(btrim(p->>'expected_outcome'), ''),
            nullif(btrim(p->>'stay_details'), ''), nullif(btrim(p->>'contact'), ''), nullif(btrim(p->>'remarks'), ''), auth.uid())
    returning id into v_id;
    return v_id;
  end if;

  select * into t from public.tour_programmes where id = p_id for update;
  if t.id is null or t.user_id <> auth.uid() then
    raise exception 'Tour programme not found.' using errcode = 'P0002';
  end if;
  if t.status <> 'submitted' then
    raise exception 'This tour programme is already %; it can no longer be changed.', t.status using errcode = '42501';
  end if;
  update public.tour_programmes set
    employee_name = btrim(p->>'employee_name'), tour_from = btrim(p->>'tour_from'), tour_to = btrim(p->>'tour_to'),
    departure_at = v_dep, return_at = v_ret, destination = btrim(p->>'destination'), travel_mode = btrim(p->>'travel_mode'),
    purpose = btrim(p->>'purpose'), planned_meetings = nullif(btrim(p->>'planned_meetings'), ''),
    expected_outcome = nullif(btrim(p->>'expected_outcome'), ''), stay_details = nullif(btrim(p->>'stay_details'), ''),
    contact = nullif(btrim(p->>'contact'), ''), remarks = nullif(btrim(p->>'remarks'), ''), updated_by = auth.uid()
  where id = p_id;
  return p_id;
end;
$$;

/** HR approves or rejects a tour programme (a reason is needed to reject). */
create or replace function public.decide_tour_programme(p_id uuid, p_decision text, p_note text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  t public.tour_programmes;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not app.is_active_user() or not app.has_perm('hr.tours', 'approve') then
    raise exception 'Access denied: only HR approves tour programmes.' using errcode = '42501';
  end if;
  if p_decision not in ('approved', 'rejected') then
    raise exception 'Unknown decision %.', p_decision using errcode = '22023';
  end if;
  if p_decision = 'rejected' and v_note is null then
    raise exception 'Give a reason for rejecting it.' using errcode = '22023';
  end if;
  select * into t from public.tour_programmes where id = p_id for update;
  if t.id is null then
    raise exception 'Tour programme not found.' using errcode = 'P0002';
  end if;
  if t.user_id = auth.uid() then
    raise exception 'You cannot approve your own tour programme.' using errcode = '42501';
  end if;
  if t.status <> 'submitted' then
    raise exception 'This tour programme is already %.', t.status using errcode = '42501';
  end if;
  update public.tour_programmes set status = p_decision, decided_by = auth.uid(), decided_at = now(),
         decision_note = v_note, updated_by = auth.uid()
  where id = p_id;
end;
$$;

/** The employee withdraws their own tour programme before HR decides it. */
create or replace function public.withdraw_tour_programme(p_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  t public.tour_programmes;
begin
  select * into t from public.tour_programmes where id = p_id for update;
  if t.id is null or t.user_id <> auth.uid() or not app.is_active_user() then
    raise exception 'Tour programme not found.' using errcode = 'P0002';
  end if;
  if t.status <> 'submitted' then
    raise exception 'This tour programme is already %.', t.status using errcode = '42501';
  end if;
  update public.tour_programmes set status = 'withdrawn', updated_by = auth.uid() where id = p_id;
end;
$$;

/**
 * Tour programmes whose trip overlaps a date range: everyone's for those
 * who see the whole module (HR), else the caller's own. Optional status.
 */
create or replace function public.list_tour_programmes(p_from date, p_to date, p_status text default null)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_all boolean := app.sees_all('hr.tours');
begin
  if not app.is_active_user() or not app.has_perm('hr.tours', 'view') then
    raise exception 'Access denied: Tour Programme VIEW permission required.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'Choose a date range of a year or less.' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'sees_all', v_all,
    'can_approve', app.has_perm('hr.tours', 'approve'),
    'rows', coalesce((
      select jsonb_agg(app.tour_json(t) order by t.departure_at desc)
      from public.tour_programmes t
      where (t.departure_at at time zone 'Asia/Kolkata')::date <= p_to
        and (t.return_at at time zone 'Asia/Kolkata')::date >= p_from
        and (p_status is null or t.status = p_status)
        and (v_all or t.user_id = auth.uid())), '[]'::jsonb));
end;
$$;

/** The caller's name for a new form. */
create or replace function public.tour_form_defaults()
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'employee_name', coalesce(
      (select e.full_name from public.profiles p join public.employees e on e.id = p.employee_id where p.id = auth.uid()),
      app.user_name(auth.uid())),
    'today', (now() at time zone 'Asia/Kolkata')::date);
$$;

revoke execute on function public.save_tour_programme(jsonb, uuid), public.decide_tour_programme(uuid, text, text),
                           public.withdraw_tour_programme(uuid), public.list_tour_programmes(date, date, text),
                           public.tour_form_defaults() from public, anon;
grant execute on function public.save_tour_programme(jsonb, uuid), public.decide_tour_programme(uuid, text, text),
                          public.withdraw_tour_programme(uuid), public.list_tour_programmes(date, date, text),
                          public.tour_form_defaults() to authenticated;
