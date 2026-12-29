-- =====================================================================
-- LAND MANAGEMENT — ITS OWN SECTION
--
-- The land under every plant: one record per leased parcel (a plant may
-- stand on several, each with its own landowner and lease).
--
--   land_parcels         plant, khasra / village / area, the landowner
--                        (name, phone, address, ID proof, bank account),
--                        the registered lease (number, dates), the rent
--                        (amount, how often, next due date) and who is
--                        responsible for paying it.
--   documents            the papers, in the Suite's document store
--                        (module 'land.records', entity 'land_parcel'):
--                        registered lease deed, mauka muwana, surveyor's
--                        report, landowner's ID proof, bank details, rent
--                        receipts and any other land document.
--   land_rent_payments   every rent payment: for which due date, amount,
--                        paid on, mode, reference. Paying a due in full
--                        moves the parcel's next due date on by one period.
--   land_rent_status()   computed per parcel: due date, paid, balance,
--                        days to go and the state (paid up / upcoming /
--                        due soon / due today / overdue / part paid).
--
-- Rent reminders (every morning, 9 am IST) in the bell of the people who
-- manage land for that plant, the parcel's responsible person and every
-- Super Admin: 30, 15 and 7 days before the due date, on the due date,
-- and when overdue (the day after, then every 7 days until paid). Each
-- reminder goes once per due date (land_rent_alerts remembers).
--
-- Access: Super Admin and Admin everything; Management view and export;
-- Accountant and Finance view, record payments (edit) and export.
-- =====================================================================

-- ------------------------------------------------------------------ section
insert into public.module_groups (key, label, icon, sort_order)
values ('land', 'Land Management', 'LandPlot', 29)
on conflict (key) do update set label = excluded.label, icon = excluded.icon, sort_order = excluded.sort_order;

insert into public.modules
  (group_id, key, label, description, route, icon, sort_order, supported_actions,
   supports_scope, is_site_scoped, show_in_nav, is_enabled, phase)
select g.id, 'land.records', 'Land & Rent',
       'Land under each plant: lease deed, mauka muwana, survey, landowner ID and bank details, rent and reminders',
       '/land', 'LandPlot', 1, '{view,create,edit,delete,export}'::public.perm_action[], false, true, true, true, 4
from public.module_groups g where g.key = 'land'
on conflict (key) do update
  set group_id = excluded.group_id, label = excluded.label, description = excluded.description,
      route = excluded.route, icon = excluded.icon, sort_order = excluded.sort_order,
      is_site_scoped = true, show_in_nav = true, is_enabled = true, updated_at = now();

insert into public.role_permissions (role_id, module_id, action, scope)
select r.id, m.id, g.action::public.perm_action, 'all'
from (values
  ('admin', 'view'), ('admin', 'create'), ('admin', 'edit'), ('admin', 'delete'), ('admin', 'export'),
  ('management', 'view'), ('management', 'export'),
  ('accountant', 'view'), ('accountant', 'edit'), ('accountant', 'export'),
  ('finance', 'view'), ('finance', 'edit'), ('finance', 'export')
) as g(role, action)
join public.roles r on r.key = g.role
join public.modules m on m.key = 'land.records'
on conflict (role_id, module_id, action) do nothing;

-- ------------------------------------------------------------------ parcels
create table public.land_parcels (
  id                 uuid primary key default gen_random_uuid(),
  site_id            uuid not null references public.sites(id) on delete restrict,
  title              text check (title is null or length(btrim(title)) <= 120),   -- e.g. "Parcel A", "North block"
  village            text,
  tehsil             text,
  district           text,
  khasra_no          text,
  area               numeric(12,4) check (area is null or area > 0),
  area_unit          text not null default 'bigha' check (area_unit in ('bigha', 'acre', 'hectare', 'sq_m')),
  -- the landowner
  owner_name         text not null check (length(btrim(owner_name)) between 2 and 200),
  owner_father_name  text,
  owner_phone        text,
  owner_address      text,
  owner_id_type      text check (owner_id_type is null or owner_id_type in ('aadhaar', 'pan', 'voter_id', 'passport', 'driving_licence', 'other')),
  owner_id_number    text,
  bank_account_name  text,
  bank_name          text,
  bank_account_no    text,
  bank_ifsc          text check (bank_ifsc is null or bank_ifsc ~* '^[a-z]{4}0[a-z0-9]{6}$'),
  bank_branch        text,
  upi_id             text,
  -- the lease
  lease_reg_no       text,
  lease_reg_date     date,
  lease_start        date,
  lease_end          date check (lease_end is null or lease_start is null or lease_end > lease_start),
  -- the rent
  rent_amount        numeric(14,2) not null default 0 check (rent_amount >= 0),
  rent_frequency     text not null default 'yearly' check (rent_frequency in ('monthly', 'quarterly', 'half_yearly', 'yearly')),
  next_due_date      date,
  escalation_pct     numeric(5,2) check (escalation_pct is null or (escalation_pct >= 0 and escalation_pct <= 100)),
  escalation_every   int check (escalation_every is null or escalation_every between 1 and 30),   -- years
  responsible_id     uuid references public.profiles(id) on delete set null,
  status             text not null default 'active' check (status in ('active', 'closed')),
  notes              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  created_by         uuid default auth.uid(),
  updated_by         uuid,
  deleted_at         timestamptz
);
comment on table public.land_parcels is 'Land leased under a plant: the landowner, the registered lease, the rent and when it is next due.';
create index land_parcels_site_idx on public.land_parcels(site_id) where deleted_at is null;
create index land_parcels_due_idx on public.land_parcels(next_due_date) where deleted_at is null and status = 'active';

-- ------------------------------------------------------------------ payments
create table public.land_rent_payments (
  id          uuid primary key default gen_random_uuid(),
  parcel_id   uuid not null references public.land_parcels(id) on delete cascade,
  site_id     uuid not null references public.sites(id) on delete restrict,     -- the parcel's plant, for access
  due_date    date not null,                                                     -- the due this pays (part of)
  amount      numeric(14,2) not null check (amount > 0),
  paid_on     date not null default (now() at time zone 'Asia/Kolkata')::date,
  mode        text not null default 'bank_transfer' check (mode in ('bank_transfer', 'upi', 'cash', 'cheque', 'other')),
  reference   text,
  notes       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid default auth.uid(),
  updated_by  uuid,
  deleted_at  timestamptz
);
create index land_rent_payments_parcel_idx on public.land_rent_payments(parcel_id, due_date) where deleted_at is null;

/** A payment belongs to its parcel's plant (set here, never by the client). */
create or replace function app.land_payment_site()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  select p.site_id into new.site_id from public.land_parcels p where p.id = new.parcel_id;
  if new.site_id is null then
    raise exception 'Land record not found.' using errcode = 'P0002';
  end if;
  return new;
end;
$$;
create trigger land_payment_site before insert or update of parcel_id on public.land_rent_payments
  for each row execute function app.land_payment_site();

select app.apply_standard_policies('land_parcels', 'land.records', 'site_id', array['created_by', 'responsible_id']);
select app.apply_standard_policies('land_rent_payments', 'land.records', 'site_id', array['created_by']);

-- ------------------------------------------------------------------ rent rules
/** The due after p_due, one rent period on. */
create or replace function app.land_next_due(p_due date, p_frequency text)
returns date
language sql immutable
set search_path = ''
as $$
  select (p_due + case p_frequency
                    when 'monthly' then interval '1 month'
                    when 'quarterly' then interval '3 months'
                    when 'half_yearly' then interval '6 months'
                    else interval '1 year' end)::date;
$$;

/** What has been paid against one due of a parcel. */
create or replace function app.land_paid_for(p_parcel uuid, p_due date)
returns numeric
language sql stable security definer
set search_path = ''
as $$
  select coalesce(sum(amount), 0) from public.land_rent_payments
  where parcel_id = p_parcel and due_date = p_due and deleted_at is null;
$$;
revoke execute on function app.land_paid_for(uuid, date) from public, anon;
grant execute on function app.land_paid_for(uuid, date) to authenticated;

/**
 * The rent state of a parcel (PostgREST computed field: select=*,land_rent_status):
 * { due_date, amount, paid, balance, days, state }
 * state: no_rent | closed | paid_up | upcoming | due_soon (30 days) | due_today | overdue,
 * and part_paid = true when something is paid against the current due.
 */
create or replace function public.land_rent_status(p public.land_parcels)
returns jsonb
language sql stable
set search_path = ''
as $$
  with x as (
    select p.next_due_date as due,
           p.rent_amount as amount,
           app.land_paid_for(p.id, p.next_due_date) as paid,
           p.next_due_date - (now() at time zone 'Asia/Kolkata')::date as days
  )
  select jsonb_build_object(
    'due_date', x.due, 'amount', x.amount, 'paid', x.paid,
    'balance', greatest(x.amount - x.paid, 0), 'days', x.days,
    'part_paid', x.paid > 0 and x.paid < x.amount,
    'state', case
      when p.status = 'closed' then 'closed'
      when x.amount <= 0 or x.due is null then 'no_rent'
      when x.paid >= x.amount then 'paid_up'
      when x.days < 0 then 'overdue'
      when x.days = 0 then 'due_today'
      when x.days <= 30 then 'due_soon'
      else 'upcoming' end)
  from x;
$$;
grant execute on function public.land_rent_status(public.land_parcels) to authenticated;

/**
 * Records a rent payment against the parcel's current due. A due paid in
 * full moves next_due_date on by one period. Returns the payment id.
 */
create or replace function public.land_record_payment(
  p_parcel uuid, p_amount numeric, p_paid_on date default null,
  p_mode text default 'bank_transfer', p_reference text default null, p_notes text default null)
returns uuid
language plpgsql security invoker
set search_path = ''
as $$
declare
  v public.land_parcels;
  v_id uuid;
begin
  if not app.has_perm('land.records', 'edit') then
    raise exception 'You do not have permission to record rent payments.' using errcode = '42501';
  end if;
  select * into v from public.land_parcels where id = p_parcel for update;
  if not found then
    raise exception 'Land record not found or not permitted.' using errcode = 'P0002';
  end if;
  if v.next_due_date is null or v.rent_amount <= 0 then
    raise exception 'Set the rent amount and the next due date first.' using errcode = '22023';
  end if;
  if coalesce(p_amount, 0) <= 0 then
    raise exception 'Enter the amount paid.' using errcode = '22023';
  end if;
  if coalesce(p_paid_on, (now() at time zone 'Asia/Kolkata')::date) > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'The payment date cannot be in the future.' using errcode = '22023';
  end if;

  -- Inserted as the trusted server (the caller's EDIT was checked above),
  -- so a role that records payments needs no CREATE on land records.
  v_id := app.land_insert_payment(v.id, v.next_due_date, p_amount, p_paid_on, p_mode, p_reference, p_notes);

  if app.land_paid_for(v.id, v.next_due_date) >= v.rent_amount then
    update public.land_parcels set next_due_date = app.land_next_due(v.next_due_date, v.rent_frequency) where id = v.id;
  end if;
  return v_id;
end;
$$;
grant execute on function public.land_record_payment(uuid, numeric, date, text, text, text) to authenticated;

create or replace function app.land_insert_payment(
  p_parcel uuid, p_due date, p_amount numeric, p_paid_on date, p_mode text, p_reference text, p_notes text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  -- Callable only for the parcel's current due, by someone with EDIT on
  -- land records who can reach its plant.
  if not app.has_perm('land.records', 'edit') then
    raise exception 'You do not have permission to record rent payments.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.land_parcels p
                 where p.id = p_parcel and p.deleted_at is null and p.next_due_date = p_due
                   and app.can_access_site(p.site_id)) then
    raise exception 'Land record not found or not permitted.' using errcode = 'P0002';
  end if;
  insert into public.land_rent_payments (parcel_id, site_id, due_date, amount, paid_on, mode, reference, notes, created_by)
  values (p_parcel, (select site_id from public.land_parcels where id = p_parcel), p_due, round(p_amount, 2),
          coalesce(p_paid_on, (now() at time zone 'Asia/Kolkata')::date),
          coalesce(nullif(p_mode, ''), 'bank_transfer'), nullif(btrim(coalesce(p_reference, '')), ''),
          nullif(btrim(coalesce(p_notes, '')), ''), auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function app.land_insert_payment(uuid, date, numeric, date, text, text, text) from public, anon;
grant execute on function app.land_insert_payment(uuid, date, numeric, date, text, text, text) to authenticated;

/**
 * Removes a payment recorded by mistake. Only the latest payment of a
 * parcel; if its due is no longer paid in full, the parcel's next due
 * date goes back to it.
 */
create or replace function public.land_remove_payment(p_payment uuid)
returns void
language plpgsql security invoker
set search_path = ''
as $$
declare
  pay public.land_rent_payments;
  v public.land_parcels;
begin
  select * into pay from public.land_rent_payments where id = p_payment;
  if not found then
    raise exception 'Payment not found or not permitted.' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.land_rent_payments x
             where x.parcel_id = pay.parcel_id and x.deleted_at is null and x.id <> pay.id
               and (x.due_date > pay.due_date or (x.due_date = pay.due_date and x.created_at > pay.created_at))) then
    raise exception 'Only the latest payment of a land record can be removed.' using errcode = '22023';
  end if;
  perform public.soft_delete_record('land_rent_payments', pay.id);
  select * into v from public.land_parcels where id = pay.parcel_id for update;
  if v.next_due_date > pay.due_date and app.land_paid_for(v.id, pay.due_date) < v.rent_amount then
    update public.land_parcels set next_due_date = pay.due_date where id = v.id;
  end if;
end;
$$;
grant execute on function public.land_remove_payment(uuid) to authenticated;

-- ------------------------------------------------------------------ reminders
create table public.land_rent_alerts (
  parcel_id uuid not null references public.land_parcels(id) on delete cascade,
  due_date  date not null,
  mark      int  not null,          -- days before the due (30, 15, 7, 0) or negative: days overdue
  sent_at   timestamptz not null default now(),
  primary key (parcel_id, due_date, mark)
);
alter table public.land_rent_alerts enable row level security;
revoke all on public.land_rent_alerts from anon, authenticated;

/** Who is reminded about a parcel's rent: land managers of its plant, its responsible person, Super Admins. */
create or replace function app.land_rent_recipients(p_parcel uuid)
returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select distinct u.id
  from public.land_parcels lp
  cross join lateral (
    select ur.user_id as id
    from public.user_roles ur
    join public.roles r on r.id = ur.role_id and r.is_active
    join public.role_permissions rp on rp.role_id = r.id and rp.action = 'edit'
    join public.modules m on m.id = rp.module_id and m.key = 'land.records' and m.is_enabled
    join public.profiles pr on pr.id = ur.user_id
    where pr.all_sites or exists (select 1 from public.user_sites us where us.user_id = ur.user_id and us.site_id = lp.site_id)
    union all
    select ur.user_id from public.user_roles ur join public.roles r on r.id = ur.role_id and r.is_system and r.is_active
    union all
    select lp.responsible_id
  ) u
  join public.profiles p on p.id = u.id and p.status = 'active'
  where lp.id = p_parcel and u.id is not null;
$$;
revoke execute on function app.land_rent_recipients(uuid) from public, anon, authenticated;

create or replace function app.send_land_rent_alerts()
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  r record;
  u uuid;
  v_days int;
  v_title text;
  v_sent int := 0;
begin
  for r in
    select lp.id, lp.next_due_date as due, lp.rent_amount, lp.owner_name, lp.title, lp.khasra_no, s.name as site,
           app.land_paid_for(lp.id, lp.next_due_date) as paid
    from public.land_parcels lp
    join public.sites s on s.id = lp.site_id
    where lp.deleted_at is null and lp.status = 'active' and lp.rent_amount > 0 and lp.next_due_date is not null
  loop
    continue when r.paid >= r.rent_amount;
    v_days := r.due - v_today;
    continue when not (v_days in (30, 15, 7, 0) or v_days = -1 or (v_days < 0 and (-v_days) % 7 = 0));
    continue when exists (select 1 from public.land_rent_alerts a
                          where a.parcel_id = r.id and a.due_date = r.due and a.mark = v_days);
    insert into public.land_rent_alerts (parcel_id, due_date, mark) values (r.id, r.due, v_days);

    v_title := case
      when v_days > 0 then 'Land rent due in ' || v_days || ' days'
      when v_days = 0 then 'Land rent due today'
      else 'Land rent overdue by ' || (-v_days) || case when v_days = -1 then ' day' else ' days' end end;
    for u in select app.land_rent_recipients(r.id) loop
      insert into public.notifications (user_id, kind, title, body, link, entity_type, entity_id)
      values (u, case when v_days < 0 then 'land.rent_overdue' else 'land.rent_due' end, v_title,
              concat_ws(' · ', r.site, nullif(r.title, ''), r.owner_name, 'Khasra ' || nullif(r.khasra_no, ''))
                || ' — ₹' || to_char(r.rent_amount - r.paid, 'FM99,99,99,99,990') || ' due on ' || to_char(r.due, 'DD Mon YYYY'),
              '/land?parcel=' || r.id, 'land_parcel', r.id);
      v_sent := v_sent + 1;
    end loop;
  end loop;
  return v_sent;
end;
$$;
revoke all on function app.send_land_rent_alerts() from public, anon, authenticated;

-- Every day at 03:30 UTC = 9:00 am IST.
do $$
begin
  perform cron.unschedule('land-rent-alerts') where exists (select 1 from cron.job where jobname = 'land-rent-alerts');
  perform cron.schedule('land-rent-alerts', '30 3 * * *', 'select app.send_land_rent_alerts()');
exception when others then
  raise notice 'pg_cron not available; land rent alerts not scheduled';
end $$;
