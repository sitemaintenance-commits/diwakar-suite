-- =====================================================================
-- LAND MANAGEMENT — ITS OWN SECTION
--
-- The land under every plant, its landowners, lease agreements, papers and
-- rent, with automatic reminders. Plant = public.sites (name and code).
--
--   land_parcels            land under a plant: location, village, tehsil,
--                           district, state, khasra / khatauni, area, type
--                           of ownership. A plant may have many.
--   land_owners             the landowners of a plant: contact, address, ID
--                           proof and bank account. The ID number and the
--                           account number are ENCRYPTED (pgcrypto) and shown
--                           masked; the full values come only from
--                           land_reveal_owner(), which needs Land Sensitive
--                           Data VIEW and writes every look to the audit log.
--   land_leases             a lease agreement: parcel, landowner, agreement /
--                           registration, start and expiry, rent, frequency
--                           (monthly ... yearly or every N months), annual
--                           escalation % from an effective date. Renewal
--                           makes a new lease linked to the previous one.
--   land_rent_installments  the rent schedule, generated from the lease: one
--                           row per period with its due date and amount
--                           (escalation applied). Never past the lease
--                           expiry; open-ended leases are kept two years
--                           ahead. Regenerated when the lease terms change
--                           (installments with payments are kept).
--   land_rent_payments      payments: against an installment (a payment
--                           larger than its balance is split over the next
--                           ones), date, mode, UTR, receipt document,
--                           remarks, approval (optional), corrections (with
--                           the audit trail) and voiding.
--   documents               the papers, in the Suite's document store:
--                           module 'land.documents' (ID proof, bank details
--                           and cancelled cheque under 'land.sensitive', so
--                           only those allowed can list or open them, also
--                           through direct file links); entity land_parcel /
--                           land_owner / land_lease / land_payment; expiry in
--                           valid_until; versions in details (replaces /
--                           replaced_by). PDF, JPG, JPEG, PNG and DOCX only.
--   land_reminder_log       every reminder: rent (30/15/7 days before, on
--                           the day, overdue the day after and every 7 days)
--                           and lease expiry (180/90/60/30/7/0 days), per
--                           recipient and channel (in-app, email); manual
--                           reminders too. Duplicates are impossible (unique
--                           key). Emails are queued here and sent by the
--                           land-reminders Edge Function.
--   app_settings 'land'     reminder days, recipients (roles, people, the
--                           lease's responsible person, Super Admins),
--                           channels, payment approval, document categories
--                           and which papers are required.
--
-- The daily job (pg_cron, 9:00 am IST) runs without anyone signed in.
-- Permissions: modules land.* (see below); every table is plant-scoped.
-- =====================================================================

do $$ begin create schema if not exists extensions; exception when others then null; end $$;
do $$ begin create extension if not exists pgcrypto with schema extensions; exception when others then raise notice 'pgcrypto: %', sqlerrm; end $$;

-- ------------------------------------------------------------------ section
insert into public.module_groups (key, label, icon, sort_order)
values ('land', 'Land Management', 'LandPlot', 29)
on conflict (key) do update set label = excluded.label, icon = excluded.icon, sort_order = excluded.sort_order;

insert into public.modules
  (group_id, key, label, description, route, icon, sort_order, supported_actions,
   supports_scope, is_site_scoped, show_in_nav, is_enabled, phase)
select g.id, m.key, m.label, m.descr, m.route, m.icon, m.ord, m.actions::public.perm_action[], false, true, m.nav, true, 4
from public.module_groups g,
     (values
       ('land.dashboard', 'Dashboard', 'Land parcels, leases, rent paid and outstanding, dues, expiring leases, missing papers',
        '/land', 'LayoutDashboard', 1, '{view}', true),
       ('land.records', 'All Land Records', 'Land parcels under each plant: location, khasra, area, ownership',
        '/land/records', 'LandPlot', 2, '{view,create,edit,delete,export}', true),
       ('land.owners', 'Landowners', 'Landowners: contact, address, ID proof and bank account (masked)',
        '/land/owners', 'Contact', 3, '{view,create,edit,delete,export}', true),
       ('land.leases', 'Lease Agreements', 'Lease agreements: dates, rent, escalation, renewal and history',
        '/land/leases', 'ScrollText', 4, '{view,create,edit,delete,export}', true),
       ('land.documents', 'Document Register', 'Lease deeds, mauka muwana, survey reports, khasra records, maps, NOCs',
        '/land/documents', 'FolderOpen', 5, '{view,create,edit,delete,export}', true),
       ('land.rent', 'Rent Management', 'Rent schedule, payments, upcoming, due today, overdue and history',
        '/land/rent', 'IndianRupee', 6, '{view,create,edit,delete,export,approve}', true),
       ('land.calendar', 'Rent Calendar', 'Rent dues and lease expiries by month',
        '/land/calendar', 'CalendarDays', 7, '{view}', true),
       ('land.reminders', 'Reminders & Notifications', 'Reminder history and manual reminders',
        '/land/reminders', 'BellRing', 8, '{view,create}', true),
       ('land.reports', 'Reports', 'Land, rent, dues, lease expiry and document reports in Excel and PDF',
        '/land/reports', 'BarChart3', 9, '{view,export}', true),
       ('land.settings', 'Settings', 'Reminder schedule, recipients, channels, document categories',
        '/land/settings', 'Settings', 10, '{view,edit}', true),
       ('land.sensitive', 'Land Sensitive Data', 'Full ID and bank account numbers, ID proof and bank documents',
        null, 'LockKeyhole', 11, '{view,edit}', false)
     ) as m(key, label, descr, route, icon, ord, actions, nav)
where g.key = 'land'
on conflict (key) do update
  set group_id = excluded.group_id, label = excluded.label, description = excluded.description,
      route = excluded.route, icon = excluded.icon, sort_order = excluded.sort_order,
      supported_actions = excluded.supported_actions, is_site_scoped = true,
      show_in_nav = excluded.show_in_nav, is_enabled = true, updated_at = now();

-- ------------------------------------------------------------------ roles
insert into public.roles (key, name, description, is_system) values
  ('legal', 'Legal', 'Lease agreements, land records and land documents, including identity papers', false),
  ('land_viewer', 'Land Viewer', 'Read-only access to land records, leases, documents and rent (no bank or ID details)', false)
on conflict (key) do nothing;

do $$
declare
  all_land text[] := array['land.dashboard','land.records','land.owners','land.leases','land.documents','land.rent',
                           'land.calendar','land.reminders','land.reports','land.settings','land.sensitive'];
begin
  -- grant(role, modules, actions): only actions the module supports.
  create temporary table _g (role text, mods text[], acts text[]) on commit drop;
  insert into _g values
    ('admin', all_land, array['view','create','edit','delete','export','approve']),
    -- Management: view, reports and approvals
    ('management', array['land.dashboard','land.records','land.owners','land.leases','land.documents','land.rent',
                         'land.calendar','land.reminders','land.reports'], array['view','export']),
    ('management', array['land.rent'], array['approve']),
    -- Plant manager (O&M Manager): the assigned plants' records and documents
    ('om_manager', array['land.dashboard','land.records','land.owners','land.leases','land.documents','land.rent',
                         'land.calendar','land.reminders'], array['view']),
    ('om_manager', array['land.records','land.documents'], array['create','edit']),
    -- Accounts: rent and payments; bank details to pay
    ('accountant', array['land.dashboard','land.records','land.owners','land.leases','land.documents','land.calendar',
                         'land.reminders','land.reports'], array['view','export']),
    ('accountant', array['land.rent'], array['view','create','edit','export']),
    ('accountant', array['land.documents','land.reminders'], array['create']),
    ('accountant', array['land.sensitive'], array['view','edit']),
    ('finance', array['land.dashboard','land.records','land.owners','land.leases','land.documents','land.calendar',
                      'land.reminders','land.reports'], array['view','export']),
    ('finance', array['land.rent'], array['view','create','edit','export','approve']),
    ('finance', array['land.sensitive'], array['view']),
    -- Legal: leases and documents (identity papers included)
    ('legal', array['land.dashboard','land.records','land.owners','land.leases','land.documents','land.calendar',
                    'land.reports'], array['view','create','edit','export']),
    ('legal', array['land.rent','land.reminders'], array['view']),
    ('legal', array['land.sensitive'], array['view','edit']),
    -- Viewer: read only, nothing sensitive
    ('land_viewer', array['land.dashboard','land.records','land.owners','land.leases','land.documents','land.rent',
                          'land.calendar','land.reports'], array['view']);
  insert into public.role_permissions (role_id, module_id, action, scope)
  select distinct r.id, m.id, a::public.perm_action, 'all'::public.perm_scope
  from _g join public.roles r on r.key = _g.role
  cross join lateral unnest(_g.mods) mk
  join public.modules m on m.key = mk
  cross join lateral unnest(_g.acts) a
  where a::public.perm_action = any (m.supported_actions)
  on conflict (role_id, module_id, action) do nothing;
end $$;

-- ------------------------------------------------------------------ settings
insert into public.app_settings (key, value) values ('land', jsonb_build_object(
  'rent_days', jsonb_build_array(30, 15, 7, 0),
  'overdue_first', 1,
  'overdue_every', 7,
  'lease_days', jsonb_build_array(180, 90, 60, 30, 7, 0),
  'channels', jsonb_build_object('in_app', true, 'email', true),
  'recipients', jsonb_build_object('roles', jsonb_build_array('admin', 'accountant', 'om_manager'),
                                   'users', jsonb_build_array(), 'responsible', true, 'super_admins', true),
  'payment_approval', false,
  'due_soon_days', 30,
  'custom_doc_categories', jsonb_build_array(),
  'required_docs', jsonb_build_array('lease_deed', 'mauka_muwana', 'surveyor_report', 'owner_id', 'bank_details')))
on conflict (key) do nothing;

/** The land settings, with defaults for anything missing. */
create or replace function app.land_setting(p_key text)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select value->p_key from public.app_settings where key = 'land'),
    case p_key
      when 'rent_days' then '[30,15,7,0]'::jsonb when 'overdue_first' then '1'::jsonb when 'overdue_every' then '7'::jsonb
      when 'lease_days' then '[180,90,60,30,7,0]'::jsonb when 'channels' then '{"in_app":true,"email":true}'::jsonb
      when 'recipients' then '{"roles":["admin","accountant","om_manager"],"users":[],"responsible":true,"super_admins":true}'::jsonb
      when 'payment_approval' then 'false'::jsonb when 'due_soon_days' then '30'::jsonb
      else null end);
$$;

create or replace function public.land_save_settings(p_value jsonb)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  d int;
begin
  if not app.has_perm('land.settings', 'edit') then
    raise exception 'You do not have permission to change the land settings.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_value) <> 'object' then raise exception 'Settings must be an object.' using errcode = '22023'; end if;
  for d in select x::int from jsonb_array_elements_text(coalesce(p_value->'rent_days', '[]') || coalesce(p_value->'lease_days', '[]')) x loop
    if d < 0 or d > 400 then raise exception 'Reminder days must be between 0 and 400.' using errcode = '22023'; end if;
  end loop;
  if coalesce((p_value->>'overdue_every')::int, 7) not between 0 and 90 then
    raise exception 'Repeat overdue alerts every 0 to 90 days.' using errcode = '22023';
  end if;
  insert into public.app_settings (key, value, updated_by) values ('land', p_value, auth.uid())
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = auth.uid();
  perform app.write_audit('land.settings', 'land.settings', 'app_settings', 'land', 'Land settings changed', p_value);
end;
$$;
grant execute on function public.land_save_settings(jsonb) to authenticated;

-- ------------------------------------------------------------------ encryption
-- The key lives in a table no client can read (Supabase Vault can hold it
-- instead: a vault secret named 'land_data_key' wins when present).
create table if not exists app.land_secret (id int primary key default 1 check (id = 1), k text not null);
revoke all on app.land_secret from public, anon, authenticated;
do $$
begin
  insert into app.land_secret (k) values (encode(extensions.gen_random_bytes(32), 'hex')) on conflict do nothing;
exception when others then
  insert into app.land_secret (k) values (md5(random()::text || clock_timestamp()::text) || md5(random()::text)) on conflict do nothing;
end $$;

create or replace function app.land_key()
returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v text;
begin
  begin
    execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1' into v using 'land_data_key';
  exception when others then v := null;
  end;
  return coalesce(v, (select k from app.land_secret where id = 1));
end;
$$;
revoke all on function app.land_key() from public, anon, authenticated;

create or replace function app.land_encrypt(p text)
returns bytea
language sql stable security definer
set search_path = ''
as $$
  select case when nullif(btrim(coalesce(p, '')), '') is null then null
              else extensions.pgp_sym_encrypt(btrim(p), app.land_key()) end;
$$;
create or replace function app.land_decrypt(p bytea)
returns text
language sql stable security definer
set search_path = ''
as $$
  select case when p is null then null else extensions.pgp_sym_decrypt(p, app.land_key()) end;
$$;
revoke all on function app.land_encrypt(text) from public, anon, authenticated;
revoke all on function app.land_decrypt(bytea) from public, anon, authenticated;

-- ------------------------------------------------------------------ parcels
create sequence if not exists public.land_parcel_seq;
grant usage, select on sequence public.land_parcel_seq to authenticated;

create table public.land_parcels (
  id              uuid primary key default gen_random_uuid(),
  site_id         uuid not null references public.sites(id) on delete restrict,
  parcel_code     text not null default ('LP-' || lpad(nextval('public.land_parcel_seq')::text, 4, '0')),
  title           text check (title is null or length(btrim(title)) <= 120),
  address         text,
  village         text,
  tehsil          text,
  district        text,
  state           text default 'Rajasthan',
  khasra_no       text,
  khatauni_no     text,
  area            numeric(14,4) check (area is null or area > 0),
  area_unit       text not null default 'bigha' check (area_unit in ('bigha', 'acre', 'hectare', 'sq_m', 'sq_ft', 'biswa')),
  ownership_type  text check (ownership_type is null or ownership_type in
                   ('private_khatedari', 'agricultural', 'converted', 'government', 'panchayat', 'company_owned', 'other')),
  latitude        numeric(9,6),
  longitude       numeric(9,6),
  remarks         text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid default auth.uid(),
  updated_by      uuid,
  deleted_at      timestamptz
);
create unique index land_parcels_code_idx on public.land_parcels(parcel_code);
create index land_parcels_site_idx on public.land_parcels(site_id) where deleted_at is null;

-- ------------------------------------------------------------------ owners
create table public.land_owners (
  id                uuid primary key default gen_random_uuid(),
  site_id           uuid not null references public.sites(id) on delete restrict,
  name              text not null check (length(btrim(name)) between 2 and 200),
  father_name       text,
  phone             text,
  alt_phone         text,
  email             text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  address           text,
  id_type           text check (id_type is null or id_type in ('aadhaar', 'pan', 'voter_id', 'passport', 'driving_licence', 'other')),
  id_last4          text,
  account_holder    text,
  bank_name         text,
  bank_branch       text,
  account_last4     text,
  ifsc              text check (ifsc is null or ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  account_type      text check (account_type is null or account_type in ('savings', 'current', 'joint', 'other')),
  upi_id            text,
  bank_status       text not null default 'not_verified' check (bank_status in ('not_verified', 'verified', 'rejected')),
  bank_verified_by  uuid references public.profiles(id) on delete set null,
  bank_verified_at  timestamptz,
  remarks           text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  created_by        uuid default auth.uid(),
  updated_by        uuid,
  deleted_at        timestamptz
);
create index land_owners_site_idx on public.land_owners(site_id) where deleted_at is null;

-- The full ID and account numbers, encrypted, in a table no client can reach
-- (only the definer functions below read or write it).
create table app.land_owner_secrets (
  owner_id        uuid primary key references public.land_owners(id) on delete cascade,
  id_number_enc   bytea,
  account_no_enc  bytea,
  updated_at      timestamptz not null default now(),
  updated_by      uuid
);
revoke all on app.land_owner_secrets from public, anon, authenticated;

-- ------------------------------------------------------------------ leases
create table public.land_leases (
  id                       uuid primary key default gen_random_uuid(),
  site_id                  uuid not null references public.sites(id) on delete restrict,
  parcel_id                uuid not null references public.land_parcels(id) on delete restrict,
  owner_id                 uuid not null references public.land_owners(id) on delete restrict,
  agreement_no             text,
  registration_no          text,
  registration_date        date,
  start_date               date not null,
  end_date                 date,
  rent_amount              numeric(14,2) not null default 0 check (rent_amount >= 0),
  rent_frequency           text not null default 'yearly' check (rent_frequency in ('monthly', 'quarterly', 'half_yearly', 'yearly', 'custom')),
  custom_months            int check (custom_months is null or custom_months between 1 and 120),
  first_due_date           date,
  escalation_pct           numeric(6,2) not null default 0 check (escalation_pct >= 0 and escalation_pct <= 100),
  escalation_every         int not null default 1 check (escalation_every between 1 and 30),
  escalation_effective     date,
  responsible_id           uuid references public.profiles(id) on delete set null,
  status                   text not null default 'active' check (status in ('active', 'expired', 'renewed', 'terminated')),
  previous_lease_id        uuid references public.land_leases(id) on delete set null,
  remarks                  text,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  created_by               uuid default auth.uid(),
  updated_by               uuid,
  deleted_at               timestamptz,
  check (end_date is null or end_date > start_date),
  check (rent_frequency <> 'custom' or custom_months is not null)
);
create index land_leases_site_idx on public.land_leases(site_id) where deleted_at is null;
create index land_leases_parcel_idx on public.land_leases(parcel_id);
create index land_leases_owner_idx on public.land_leases(owner_id);

-- ------------------------------------------------------------------ schedule
create table public.land_rent_installments (
  id              uuid primary key default gen_random_uuid(),
  lease_id        uuid not null references public.land_leases(id) on delete cascade,
  site_id         uuid not null references public.sites(id) on delete restrict,
  seq             int not null,
  period_start    date not null,
  period_end      date not null,
  due_date        date not null,
  amount          numeric(14,2) not null check (amount >= 0),
  escalation_step int not null default 0,
  cancelled       boolean not null default false,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (lease_id, due_date)
);
create index land_inst_due_idx on public.land_rent_installments(due_date) where not cancelled;
create index land_inst_site_idx on public.land_rent_installments(site_id);

create table public.land_rent_payments (
  id               uuid primary key default gen_random_uuid(),
  installment_id   uuid not null references public.land_rent_installments(id) on delete restrict,
  lease_id         uuid not null references public.land_leases(id) on delete restrict,
  site_id          uuid not null references public.sites(id) on delete restrict,
  amount           numeric(14,2) not null check (amount > 0),
  paid_on          date not null,
  mode             text not null default 'bank_transfer' check (mode in ('bank_transfer', 'upi', 'cash', 'cheque', 'dd', 'other')),
  reference        text,
  remarks          text,
  receipt_doc_id   uuid references public.documents(id) on delete set null,
  approval_status  text not null default 'approved' check (approval_status in ('pending', 'approved', 'rejected')),
  approved_by      uuid references public.profiles(id) on delete set null,
  approved_at      timestamptz,
  approval_note    text,
  void_reason      text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  created_by       uuid default auth.uid(),
  updated_by       uuid,
  deleted_at       timestamptz
);
create index land_pay_inst_idx on public.land_rent_payments(installment_id) where deleted_at is null;
create index land_pay_lease_idx on public.land_rent_payments(lease_id, paid_on desc);

-- A record's plant comes from what it belongs to, never from the client.
create or replace function app.land_fill_site()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'land_leases' then
    select site_id into new.site_id from public.land_parcels where id = new.parcel_id;
    if not exists (select 1 from public.land_owners o where o.id = new.owner_id and o.site_id = new.site_id) then
      raise exception 'The landowner must belong to the same plant as the land.' using errcode = '22023';
    end if;
  elsif tg_table_name = 'land_rent_payments' then
    select i.site_id, i.lease_id into new.site_id, new.lease_id from public.land_rent_installments i where i.id = new.installment_id;
  end if;
  if new.site_id is null then
    raise exception 'The record it belongs to was not found.' using errcode = 'P0002';
  end if;
  return new;
end;
$$;
create trigger land_fill_site before insert or update of parcel_id, owner_id on public.land_leases
  for each row execute function app.land_fill_site();
create trigger land_fill_site before insert or update of installment_id on public.land_rent_payments
  for each row execute function app.land_fill_site();

select app.apply_standard_policies('land_parcels', 'land.records', 'site_id', array['created_by']);
select app.apply_standard_policies('land_owners', 'land.owners', 'site_id', array['created_by']);
select app.apply_standard_policies('land_leases', 'land.leases', 'site_id', array['created_by', 'responsible_id']);
select app.apply_standard_policies('land_rent_payments', 'land.rent', 'site_id', array['created_by']);

-- Last-4 digits are set only by land_set_owner_secrets().
create or replace function app.land_owner_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_setting('app.land_secrets', true) is distinct from 'on' then
    if tg_op = 'INSERT' then new.id_last4 := null; new.account_last4 := null; new.bank_status := 'not_verified'; new.bank_verified_by := null; new.bank_verified_at := null;
    else new.id_last4 := old.id_last4; new.account_last4 := old.account_last4; new.bank_status := old.bank_status;
         new.bank_verified_by := old.bank_verified_by; new.bank_verified_at := old.bank_verified_at;
    end if;
  end if;
  return new;
end;
$$;
create trigger land_owner_guard before insert or update on public.land_owners
  for each row execute function app.land_owner_guard();

-- Installments: readable with Rent VIEW on the plant; written only by the schedule.
alter table public.land_rent_installments enable row level security;
grant select on public.land_rent_installments to authenticated;
create policy land_inst_select on public.land_rent_installments for select to authenticated
  using ((select app.has_perm('land.rent', 'view')) and site_id = any ((select app.my_site_ids())::uuid[]));

-- Payments: the approval fields only through land_approve_payment().
create or replace function app.land_payment_guard()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then return new; end if;
  if tg_op = 'INSERT' then
    new.approval_status := case when coalesce((app.land_setting('payment_approval'))::boolean, false) then 'pending' else 'approved' end;
    new.approved_by := null; new.approved_at := null; new.approval_note := null;
    new.created_by := auth.uid();
  elsif (new.approval_status, new.approved_by, new.approved_at, new.approval_note)
        is distinct from (old.approval_status, old.approved_by, old.approved_at, old.approval_note)
        and current_setting('app.land_approving', true) is distinct from 'on' then
    raise exception 'Use Approve / Reject to change the approval of a payment.' using errcode = '42501';
  elsif tg_op = 'UPDATE' and old.approval_status = 'approved' and coalesce((app.land_setting('payment_approval'))::boolean, false)
        and (new.amount, new.installment_id) is distinct from (old.amount, old.installment_id) then
    -- A corrected amount goes back for approval.
    new.approval_status := 'pending'; new.approved_by := null; new.approved_at := null;
  end if;
  if new.paid_on > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'The payment date cannot be in the future.' using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger land_payment_guard before insert or update on public.land_rent_payments
  for each row execute function app.land_payment_guard();

-- ------------------------------------------------------------------ rent maths
/** Months in one rent period. */
create or replace function app.land_period_months(p_frequency text, p_custom int)
returns int
language sql immutable
set search_path = ''
as $$
  select case p_frequency when 'monthly' then 1 when 'quarterly' then 3 when 'half_yearly' then 6
                          when 'custom' then greatest(coalesce(p_custom, 12), 1) else 12 end;
$$;

/** Escalation steps reached on a date: 0 before the effective date, then 1, 2 ... every N years. */
create or replace function app.land_escalation_step(p_due date, p_effective date, p_every int)
returns int
language sql immutable
set search_path = ''
as $$
  select case when p_effective is null or p_due < p_effective then 0
              else 1 + (extract(year from age(p_due, p_effective))::int / greatest(coalesce(p_every, 1), 1)) end;
$$;

/** What has been paid against an installment (rejected and voided payments do not count). */
create or replace function app.land_inst_paid(p_inst uuid)
returns numeric
language sql stable security definer
set search_path = ''
as $$
  select coalesce(sum(amount), 0) from public.land_rent_payments
  where installment_id = p_inst and deleted_at is null and approval_status <> 'rejected';
$$;
grant execute on function app.land_inst_paid(uuid) to authenticated;

/**
 * (Re)builds a lease's rent schedule: every period from the first due date
 * up to the lease expiry (open-ended: two years ahead), with the escalated
 * amount. Installments with payments are kept as they are; the others are
 * replaced. A lease that is not active keeps what it has and gets no more.
 */
create or replace function app.land_build_schedule(p_lease uuid)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  l public.land_leases;
  v_months int;
  v_due date;
  v_until date;
  v_seq int := 0;
  v_step int;
  v_n int := 0;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select * into l from public.land_leases where id = p_lease;
  if not found then return 0; end if;
  if l.deleted_at is not null or l.status = 'terminated' then
    update public.land_rent_installments i set cancelled = true, updated_at = now()
     where i.lease_id = l.id and not i.cancelled and app.land_inst_paid(i.id) = 0;
    return 0;
  end if;
  -- Unpaid installments go; paid ones stay.
  delete from public.land_rent_installments i
   where i.lease_id = l.id and not exists (select 1 from public.land_rent_payments p where p.installment_id = i.id);
  if l.rent_amount <= 0 or l.status not in ('active', 'renewed', 'expired') then return 0; end if;

  v_months := app.land_period_months(l.rent_frequency, l.custom_months);
  v_due := coalesce(l.first_due_date, l.start_date);
  v_until := coalesce(l.end_date - 1, (greatest(v_today, l.start_date) + interval '2 years')::date);
  while v_due <= v_until and v_seq < 1200 loop
    v_seq := v_seq + 1;
    v_step := app.land_escalation_step(v_due, coalesce(l.escalation_effective, (l.start_date + interval '1 year')::date), l.escalation_every);
    if l.escalation_pct = 0 then v_step := 0; end if;
    insert into public.land_rent_installments (lease_id, site_id, seq, period_start, period_end, due_date, amount, escalation_step)
    values (l.id, l.site_id, v_seq, v_due,
            least((v_due + make_interval(months => v_months))::date - 1, coalesce(l.end_date, 'infinity'::date)),
            v_due, round(l.rent_amount * power(1 + l.escalation_pct / 100, v_step), 0), v_step)
    on conflict (lease_id, due_date) do update set seq = excluded.seq;
    v_n := v_n + 1;
    v_due := (coalesce(l.first_due_date, l.start_date) + make_interval(months => v_months * v_seq))::date;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.land_build_schedule(uuid) from public, anon, authenticated;

create or replace function app.land_lease_schedule_trigger()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT'
     or (new.start_date, new.end_date, new.rent_amount, new.rent_frequency, new.custom_months, new.first_due_date,
         new.escalation_pct, new.escalation_every, new.escalation_effective, new.status, new.deleted_at)
        is distinct from
        (old.start_date, old.end_date, old.rent_amount, old.rent_frequency, old.custom_months, old.first_due_date,
         old.escalation_pct, old.escalation_every, old.escalation_effective, old.status, old.deleted_at) then
    perform app.land_build_schedule(new.id);
  end if;
  return null;
end;
$$;
create trigger land_lease_schedule after insert or update on public.land_leases
  for each row execute function app.land_lease_schedule_trigger();

/**
 * The state of an installment (PostgREST computed field):
 * { paid, balance, days, status, overdue, part_paid }
 * status: paid | upcoming | due_soon | due_today | overdue | partially_paid | cancelled
 * overdue is also true for a partly paid installment past its due date.
 */
create or replace function public.land_inst_state(i public.land_rent_installments)
returns jsonb
language sql stable
set search_path = ''
as $$
  with x as (select app.land_inst_paid(i.id) paid, i.due_date - (now() at time zone 'Asia/Kolkata')::date days,
                    coalesce((app.land_setting('due_soon_days'))::int, 30) soon)
  select jsonb_build_object(
    'paid', x.paid, 'balance', greatest(i.amount - x.paid, 0), 'days', x.days,
    'overdue', not i.cancelled and x.paid < i.amount and x.days < 0,
    'part_paid', x.paid > 0 and x.paid < i.amount,
    'status', case
      when i.cancelled then 'cancelled'
      when x.paid >= i.amount then 'paid'
      when x.paid > 0 then 'partially_paid'
      when x.days < 0 then 'overdue'
      when x.days = 0 then 'due_today'
      when x.days <= x.soon then 'due_soon'
      else 'upcoming' end)
  from x;
$$;
grant execute on function public.land_inst_state(public.land_rent_installments) to authenticated;

-- ------------------------------------------------------------------ owners: sensitive
/** Saves the ID number and / or account number (encrypted); needs Land Sensitive Data EDIT. */
create or replace function public.land_set_owner_secrets(p_owner uuid, p_id_number text default null, p_account_no text default null,
                                                         p_clear_id boolean default false, p_clear_account boolean default false)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  o public.land_owners;
begin
  if not app.has_perm('land.sensitive', 'edit') then
    raise exception 'You do not have permission to change bank or ID details.' using errcode = '42501';
  end if;
  select * into o from public.land_owners where id = p_owner and deleted_at is null;
  if not found or not app.can_access_site(o.site_id) then
    raise exception 'Landowner not found or not permitted.' using errcode = 'P0002';
  end if;
  perform set_config('app.land_secrets', 'on', true);
  insert into app.land_owner_secrets (owner_id) values (o.id) on conflict do nothing;
  if p_clear_id or nullif(btrim(coalesce(p_id_number, '')), '') is not null then
    update app.land_owner_secrets set id_number_enc = app.land_encrypt(p_id_number), updated_at = now(), updated_by = auth.uid() where owner_id = o.id;
    update public.land_owners set id_last4 = nullif(right(regexp_replace(coalesce(p_id_number, ''), '\s', '', 'g'), 4), '') where id = o.id;
  end if;
  if p_clear_account or nullif(btrim(coalesce(p_account_no, '')), '') is not null then
    if p_account_no is not null and regexp_replace(p_account_no, '\s', '', 'g') !~ '^[0-9A-Za-z]{6,20}$' then
      raise exception 'The account number should be 6 to 20 letters or digits.' using errcode = '22023';
    end if;
    update app.land_owner_secrets set account_no_enc = app.land_encrypt(regexp_replace(p_account_no, '\s', '', 'g')), updated_at = now(), updated_by = auth.uid() where owner_id = o.id;
    update public.land_owners set account_last4 = nullif(right(regexp_replace(coalesce(p_account_no, ''), '\s', '', 'g'), 4), ''),
      bank_status = 'not_verified', bank_verified_by = null, bank_verified_at = null where id = o.id;
  end if;
  perform set_config('app.land_secrets', 'off', true);
  perform app.write_audit('land.secret_changed', 'land.sensitive', 'land_owners', o.id::text,
    'Bank / ID details changed for ' || o.name,
    jsonb_build_object('id_number', p_clear_id or p_id_number is not null, 'account_no', p_clear_account or p_account_no is not null));
end;
$$;
grant execute on function public.land_set_owner_secrets(uuid, text, text, boolean, boolean) to authenticated;

/** The full ID and account numbers of a landowner. Every call is in the audit log. */
create or replace function public.land_reveal_owner(p_owner uuid)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  o public.land_owners;
begin
  if not app.has_perm('land.sensitive', 'view') then
    raise exception 'You do not have permission to see full bank or ID details.' using errcode = '42501';
  end if;
  select * into o from public.land_owners where id = p_owner and deleted_at is null;
  if not found or not app.can_access_site(o.site_id) then
    raise exception 'Landowner not found or not permitted.' using errcode = 'P0002';
  end if;
  perform app.write_audit('land.secret_viewed', 'land.sensitive', 'land_owners', o.id::text,
    'Full bank / ID details viewed for ' || o.name, null);
  return (select jsonb_build_object('id_number', app.land_decrypt(x.id_number_enc), 'account_no', app.land_decrypt(x.account_no_enc))
          from (select 1) d left join app.land_owner_secrets x on x.owner_id = o.id);
end;
$$;
grant execute on function public.land_reveal_owner(uuid) to authenticated;

create or replace function public.land_verify_bank(p_owner uuid, p_status text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  o public.land_owners;
begin
  if not app.has_perm('land.sensitive', 'edit') then
    raise exception 'You do not have permission to verify bank details.' using errcode = '42501';
  end if;
  if p_status not in ('not_verified', 'verified', 'rejected') then raise exception 'Unknown status.' using errcode = '22023'; end if;
  select * into o from public.land_owners where id = p_owner and deleted_at is null;
  if not found or not app.can_access_site(o.site_id) then
    raise exception 'Landowner not found or not permitted.' using errcode = 'P0002';
  end if;
  perform set_config('app.land_secrets', 'on', true);
  update public.land_owners set bank_status = p_status,
    bank_verified_by = case when p_status = 'not_verified' then null else auth.uid() end,
    bank_verified_at = case when p_status = 'not_verified' then null else now() end where id = o.id;
  perform set_config('app.land_secrets', 'off', true);
end;
$$;
grant execute on function public.land_verify_bank(uuid, text) to authenticated;

-- ------------------------------------------------------------------ payments
/**
 * Records a rent payment against an installment of a lease (default: the
 * oldest unpaid). An amount above the installment's balance is split over
 * the following installments. Returns the payment ids.
 */
create or replace function public.land_record_payment(
  p_lease uuid, p_amount numeric, p_paid_on date, p_mode text default 'bank_transfer',
  p_reference text default null, p_remarks text default null, p_installment uuid default null,
  p_receipt_doc uuid default null)
returns uuid[]
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_left numeric := round(coalesce(p_amount, 0), 2);
  i record;
  v_bal numeric;
  v_part numeric;
  v_ids uuid[] := '{}';
  v_id uuid;
  v_started boolean := p_installment is null;
begin
  if not app.has_perm('land.rent', 'create') then
    raise exception 'You do not have permission to record rent payments.' using errcode = '42501';
  end if;
  if v_left <= 0 then raise exception 'Enter the amount paid.' using errcode = '22023'; end if;
  if not exists (select 1 from public.land_leases where id = p_lease) then
    raise exception 'Lease not found or not permitted.' using errcode = 'P0002';
  end if;
  for i in
    select * from public.land_rent_installments
    where lease_id = p_lease and not cancelled order by due_date
  loop
    if not v_started then
      continue when i.id <> p_installment;
      v_started := true;
    end if;
    v_bal := i.amount - app.land_inst_paid(i.id);
    continue when v_bal <= 0;
    v_part := least(v_bal, v_left);
    insert into public.land_rent_payments (installment_id, amount, paid_on, mode, reference, remarks, receipt_doc_id)
    values (i.id, v_part, coalesce(p_paid_on, (now() at time zone 'Asia/Kolkata')::date), coalesce(nullif(p_mode, ''), 'bank_transfer'),
            nullif(btrim(coalesce(p_reference, '')), ''),
            nullif(btrim(concat_ws(' ', p_remarks, case when array_length(v_ids, 1) > 0 then '(split from one payment)' end)), ''),
            p_receipt_doc)
    returning id into v_id;
    v_ids := v_ids || v_id;
    v_left := v_left - v_part;
    exit when v_left <= 0;
  end loop;
  if not v_started then raise exception 'Installment not found.' using errcode = 'P0002'; end if;
  if array_length(v_ids, 1) is null then raise exception 'Nothing is due on this lease.' using errcode = '22023'; end if;
  if v_left > 0 then
    raise exception 'The amount is more than everything due on this lease (₹% more).', v_left using errcode = '22023';
  end if;
  return v_ids;
end;
$$;
grant execute on function public.land_record_payment(uuid, numeric, date, text, text, text, uuid, uuid) to authenticated;

create or replace function public.land_approve_payment(p_payment uuid, p_approve boolean, p_note text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if not app.has_perm('land.rent', 'approve') then
    raise exception 'You do not have permission to approve rent payments.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.land_rent_payments where id = p_payment and deleted_at is null and app.can_access_site(site_id)) then
    raise exception 'Payment not found or not permitted.' using errcode = 'P0002';
  end if;
  perform set_config('app.land_approving', 'on', true);
  update public.land_rent_payments
     set approval_status = case when p_approve then 'approved' else 'rejected' end,
         approved_by = auth.uid(), approved_at = now(), approval_note = nullif(btrim(coalesce(p_note, '')), '')
   where id = p_payment;
  perform set_config('app.land_approving', 'off', true);
end;
$$;
grant execute on function public.land_approve_payment(uuid, boolean, text) to authenticated;

/** Voids a payment entered by mistake (kept, with the reason, in the history and the audit log). */
create or replace function public.land_void_payment(p_payment uuid, p_reason text)
returns void
language plpgsql security invoker
set search_path = ''
as $$
begin
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'Give the reason for voiding the payment.' using errcode = '22023';
  end if;
  update public.land_rent_payments set void_reason = btrim(p_reason) where id = p_payment and deleted_at is null;
  if not found then raise exception 'Payment not found or not permitted.' using errcode = 'P0002'; end if;
  perform public.soft_delete_record('land_rent_payments', p_payment);
end;
$$;
grant execute on function public.land_void_payment(uuid, text) to authenticated;

-- Voided payments stay readable in the history (marked) for Rent viewers.
create policy land_pay_voided_select on public.land_rent_payments for select to authenticated
  using (deleted_at is not null and (select app.has_perm('land.rent', 'view'))
         and site_id = any ((select app.my_site_ids())::uuid[]));

-- ------------------------------------------------------------------ leases: renewal, expiry
/** Renews a lease: a new agreement from p_start with the revised terms; the old one is marked renewed. */
create or replace function public.land_renew_lease(
  p_lease uuid, p_start date, p_end date, p_rent numeric, p_frequency text default null, p_custom_months int default null,
  p_escalation_pct numeric default null, p_escalation_every int default null, p_agreement_no text default null,
  p_registration_no text default null, p_registration_date date default null, p_remarks text default null)
returns uuid
language plpgsql security invoker
set search_path = ''
as $$
declare
  l public.land_leases;
  v_id uuid;
begin
  if not (app.has_perm('land.leases', 'create') and app.has_perm('land.leases', 'edit')) then
    raise exception 'You do not have permission to renew leases.' using errcode = '42501';
  end if;
  select * into l from public.land_leases where id = p_lease;
  if not found then raise exception 'Lease not found or not permitted.' using errcode = 'P0002'; end if;
  if l.status in ('renewed', 'terminated') then raise exception 'This lease has already been renewed or ended.' using errcode = '22023'; end if;
  if p_start is null or (l.end_date is not null and p_start < l.start_date) then
    raise exception 'Give the start date of the renewed lease.' using errcode = '22023';
  end if;
  -- The old lease ends the day before the new one starts.
  update public.land_leases set status = 'renewed', end_date = least(coalesce(end_date, p_start), p_start)
   where id = l.id;
  insert into public.land_leases (parcel_id, owner_id, agreement_no, registration_no, registration_date, start_date, end_date,
                                  rent_amount, rent_frequency, custom_months, first_due_date, escalation_pct, escalation_every,
                                  escalation_effective, responsible_id, status, previous_lease_id, remarks)
  values (l.parcel_id, l.owner_id, coalesce(p_agreement_no, l.agreement_no), p_registration_no, p_registration_date, p_start, p_end,
          coalesce(p_rent, l.rent_amount), coalesce(p_frequency, l.rent_frequency),
          case when coalesce(p_frequency, l.rent_frequency) = 'custom' then coalesce(p_custom_months, l.custom_months) end,
          p_start, coalesce(p_escalation_pct, l.escalation_pct), coalesce(p_escalation_every, l.escalation_every),
          (p_start + interval '1 year')::date, l.responsible_id, 'active', l.id, p_remarks)
  returning id into v_id;
  return v_id;
end;
$$;
grant execute on function public.land_renew_lease(uuid, date, date, numeric, text, int, numeric, int, text, text, date, text) to authenticated;

/** Daily: leases past their expiry become expired; open-ended schedules are kept two years ahead. */
create or replace function app.land_daily_upkeep()
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  l record;
begin
  update public.land_leases set status = 'expired'
   where deleted_at is null and status = 'active' and end_date is not null and end_date < v_today;
  for l in select id from public.land_leases
           where deleted_at is null and status = 'active' and end_date is null
             and coalesce((select max(due_date) from public.land_rent_installments i where i.lease_id = land_leases.id), v_today)
                 < v_today + interval '23 months'
  loop
    perform app.land_build_schedule(l.id);
  end loop;
end;
$$;
revoke all on function app.land_daily_upkeep() from public, anon, authenticated;

-- ------------------------------------------------------------------ documents
-- Land papers: PDF, JPG, JPEG, PNG or DOCX only.
create or replace function app.land_doc_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.module_key in ('land.documents', 'land.sensitive') and lower(new.file_name) !~ '\.(pdf|jpe?g|png|docx)$' then
    raise exception 'Land documents must be PDF, JPG, JPEG, PNG or DOCX.' using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger land_doc_guard before insert or update of file_name, module_key on public.documents
  for each row execute function app.land_doc_guard();

/** Sensitive document categories (stored under module 'land.sensitive'). */
create or replace function app.land_doc_is_sensitive(p_category text)
returns boolean
language sql immutable
set search_path = ''
as $$ select p_category in ('owner_id', 'bank_details', 'cancelled_cheque'); $$;

/**
 * Which papers each land record has (without the files): one row per entity
 * and category with the number of current documents and the nearest expiry.
 * Counts sensitive papers too, so a person who may not open an ID proof
 * still sees that it is there.
 */
create or replace function public.land_doc_presence()
returns table (entity_type text, entity_id uuid, category text, docs int, expires date)
language sql stable security definer
set search_path = ''
as $$
  select d.entity_type, d.entity_id, d.category, count(*)::int, min(d.valid_until)
  from public.documents d
  where d.module_key in ('land.documents', 'land.sensitive') and d.deleted_at is null
    and coalesce(d.details->>'replaced_by', '') = ''
    and app.has_perm('land.documents', 'view')
    and (d.site_id is null or d.site_id = any (app.my_site_ids()))
  group by 1, 2, 3;
$$;
grant execute on function public.land_doc_presence() to authenticated;

/**
 * The papers missing per lease (lease deed on the lease, mauka muwana and
 * survey report on the land, ID proof and bank details on the landowner,
 * or whatever the settings require): lease id, plant, category, entity.
 */
create or replace function public.land_missing_documents()
returns table (lease_id uuid, site_id uuid, category text, entity_type text, entity_id uuid)
language sql stable security definer
set search_path = ''
as $$
  with req as (select jsonb_array_elements_text(coalesce(app.land_setting('required_docs'), '[]'::jsonb)) as category),
  have as (select * from public.land_doc_presence()),
  leases as (select l.* from public.land_leases l
             where l.deleted_at is null and l.status = 'active' and app.has_perm('land.documents', 'view')
               and l.site_id = any (app.my_site_ids()))
  select l.id, l.site_id, r.category,
         case when r.category in ('mauka_muwana', 'surveyor_report', 'khasra_khatauni', 'site_map', 'ownership') then 'land_parcel'
              when r.category in ('owner_id', 'bank_details', 'cancelled_cheque') then 'land_owner' else 'land_lease' end,
         case when r.category in ('mauka_muwana', 'surveyor_report', 'khasra_khatauni', 'site_map', 'ownership') then l.parcel_id
              when r.category in ('owner_id', 'bank_details', 'cancelled_cheque') then l.owner_id else l.id end
  from leases l cross join req r
  where not exists (
    select 1 from have h where h.category = r.category
      and h.entity_id = case when r.category in ('mauka_muwana', 'surveyor_report', 'khasra_khatauni', 'site_map', 'ownership') then l.parcel_id
                             when r.category in ('owner_id', 'bank_details', 'cancelled_cheque') then l.owner_id else l.id end);
$$;
grant execute on function public.land_missing_documents() to authenticated;

-- ------------------------------------------------------------------ reminders
alter table public.notifications add column if not exists priority text
  check (priority is null or priority in ('normal', 'medium', 'high', 'critical'));

create table public.land_reminder_log (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('rent', 'lease')),
  ref_id      uuid not null,                       -- the installment (rent) or the lease (lease)
  lease_id    uuid references public.land_leases(id) on delete cascade,
  site_id     uuid references public.sites(id) on delete cascade,
  due_date    date not null,
  mark        int not null,                        -- days before (>= 0) or days overdue (< 0)
  priority    text not null check (priority in ('normal', 'medium', 'high', 'critical')),
  title       text not null,
  body        text,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  channel     text not null check (channel in ('in_app', 'email')),
  status      text not null default 'sent' check (status in ('sent', 'queued', 'failed', 'skipped')),
  email       text,
  error       text,
  attempts    int not null default 0,
  manual      boolean not null default false,
  sent_by     uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  sent_at     timestamptz
);
-- One automatic reminder per due, step, person and channel.
create unique index land_reminder_once on public.land_reminder_log(kind, ref_id, due_date, mark, user_id, channel) where not manual;
create index land_reminder_site_idx on public.land_reminder_log(site_id, created_at desc);
create index land_reminder_queue_idx on public.land_reminder_log(created_at) where status = 'queued';
alter table public.land_reminder_log enable row level security;
grant select on public.land_reminder_log to authenticated;
create policy land_reminder_select on public.land_reminder_log for select to authenticated
  using ((select app.has_perm('land.reminders', 'view')) and (site_id is null or site_id = any ((select app.my_site_ids())::uuid[])));

/** Who gets the reminders of a lease, per the settings. */
create or replace function app.land_recipients(p_lease uuid)
returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  with s as (select app.land_setting('recipients') r), l as (select * from public.land_leases where id = p_lease)
  select distinct u.id from (
    -- people with the chosen roles who can reach the plant
    select ur.user_id as id
    from s, l, public.user_roles ur
    join public.roles r on r.id = ur.role_id and r.is_active
    join public.profiles pr on pr.id = ur.user_id
    where r.key in (select jsonb_array_elements_text(coalesce(s.r->'roles', '[]'::jsonb)))
      and (pr.all_sites or exists (select 1 from public.user_sites us where us.user_id = ur.user_id and us.site_id = l.site_id))
    union all
    select (x)::uuid from s, jsonb_array_elements_text(coalesce(s.r->'users', '[]'::jsonb)) x
    union all
    select l.responsible_id from s, l where coalesce((s.r->>'responsible')::boolean, true)
    union all
    select ur.user_id from s, public.user_roles ur join public.roles r on r.id = ur.role_id and r.is_system and r.is_active
    where coalesce((s.r->>'super_admins')::boolean, true)
  ) u
  join public.profiles p on p.id = u.id and p.status = 'active';
$$;
revoke all on function app.land_recipients(uuid) from public, anon, authenticated;

/** Puts one reminder in the bell and the email queue of every recipient (once per step unless manual). */
create or replace function app.land_notify(p_kind text, p_ref uuid, p_lease uuid, p_due date, p_mark int, p_priority text,
                                           p_title text, p_body text, p_manual boolean default false, p_users uuid[] default null)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  ch jsonb := app.land_setting('channels');
  v_site uuid := (select site_id from public.land_leases where id = p_lease);
  u record;
  v_n int := 0;
  v_ins int;
begin
  for u in
    select p.id, p.email from public.profiles p
    where p.id in (select x from unnest(coalesce(p_users, array(select app.land_recipients(p_lease)))) x) and p.status = 'active'
  loop
    if coalesce((ch->>'in_app')::boolean, true) then
      insert into public.land_reminder_log (kind, ref_id, lease_id, site_id, due_date, mark, priority, title, body, user_id, channel,
                                            status, manual, sent_by, sent_at)
      values (p_kind, p_ref, p_lease, v_site, p_due, p_mark, p_priority, p_title, p_body, u.id, 'in_app', 'sent', p_manual,
              case when p_manual then auth.uid() end, now())
      on conflict do nothing;
      get diagnostics v_ins = row_count;
      if v_ins > 0 then
        insert into public.notifications (user_id, kind, title, body, link, entity_type, entity_id, priority)
        values (u.id, 'land.' || p_kind || case when p_mark < 0 then '_overdue' else '_due' end, p_title, p_body,
                case when p_kind = 'rent' then '/land/rent?lease=' || p_lease else '/land/leases?lease=' || p_lease end,
                'land_lease', p_lease, p_priority);
        v_n := v_n + 1;
      end if;
    end if;
    if coalesce((ch->>'email')::boolean, true) and u.email is not null then
      insert into public.land_reminder_log (kind, ref_id, lease_id, site_id, due_date, mark, priority, title, body, user_id, channel,
                                            status, email, manual, sent_by)
      values (p_kind, p_ref, p_lease, v_site, p_due, p_mark, p_priority, p_title, p_body, u.id, 'email', 'queued', u.email, p_manual,
              case when p_manual then auth.uid() end)
      on conflict do nothing;
    end if;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.land_notify(text, uuid, uuid, date, int, text, text, text, boolean, uuid[]) from public, anon, authenticated;

create or replace function app.land_rent_text(p_inst uuid, out title text, out body text, out priority text, out mark int)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  r record;
  v_days int;
begin
  select i.*, l.agreement_no, o.name owner, p.title ptitle, p.khasra_no, s.name site, s.code site_code,
         app.land_inst_paid(i.id) paid
    into r
    from public.land_rent_installments i
    join public.land_leases l on l.id = i.lease_id
    join public.land_owners o on o.id = l.owner_id
    join public.land_parcels p on p.id = l.parcel_id
    join public.sites s on s.id = i.site_id
   where i.id = p_inst;
  v_days := r.due_date - (now() at time zone 'Asia/Kolkata')::date;
  mark := v_days;
  priority := case when v_days < 0 then 'critical' when v_days <= 7 then 'high' when v_days <= 15 then 'medium' else 'normal' end;
  title := case
    when v_days < 0 and v_days >= -1 then 'Overdue rent alert'
    when v_days < 0 then 'Outstanding rent: overdue ' || (-v_days) || ' days'
    when v_days = 0 then 'Rent due today'
    when v_days <= 7 then 'Urgent rent reminder: due in ' || v_days || ' days'
    when v_days <= 15 then 'Rent reminder: due in ' || v_days || ' days'
    else 'Upcoming rent: due in ' || v_days || ' days' end;
  body := concat_ws(' · ', r.site, r.owner, nullif(r.ptitle, ''), 'Khasra ' || nullif(r.khasra_no, ''),
                    'Agreement ' || nullif(r.agreement_no, ''))
          || ' — ' || app.land_inr(r.amount - r.paid)
          || case when r.paid > 0 then ' outstanding (part paid ' || app.land_inr(r.paid) || ')' else '' end
          || ', due ' || to_char(r.due_date, 'DD-MM-YYYY');
end;
$$;
revoke all on function app.land_rent_text(uuid) from public, anon, authenticated;

/** ₹1,50,000 (Indian grouping). */
create or replace function app.land_inr(p numeric)
returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  n bigint := round(abs(coalesce(p, 0)));
  s text := n::text;
  head text; tail text;
begin
  if length(s) > 3 then
    tail := right(s, 3); head := left(s, length(s) - 3);
    head := regexp_replace(reverse(regexp_replace(reverse(head), '(\d{2})(?=\d)', '\1,', 'g')), '^,', '');
    s := head || ',' || tail;
  end if;
  return case when p < 0 then '-' else '' end || '₹' || s;
end;
$$;

/** Every morning: rent and lease reminders per the settings. Returns the number of in-app reminders sent. */
create or replace function app.send_land_reminders()
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  rent_days int[] := array(select x::int from jsonb_array_elements_text(coalesce(app.land_setting('rent_days'), '[]'::jsonb)) x);
  lease_days int[] := array(select x::int from jsonb_array_elements_text(coalesce(app.land_setting('lease_days'), '[]'::jsonb)) x);
  od_first int := coalesce((app.land_setting('overdue_first'))::int, 1);
  od_every int := coalesce((app.land_setting('overdue_every'))::int, 7);
  i record;
  t record;
  v_days int;
  v_n int := 0;
begin
  perform app.land_daily_upkeep();
  -- Rent: every installment not paid in full (a partly paid one keeps being reminded).
  for i in
    select ri.id, ri.lease_id, ri.due_date
    from public.land_rent_installments ri
    join public.land_leases l on l.id = ri.lease_id and l.deleted_at is null and l.status <> 'terminated'
    where not ri.cancelled and ri.due_date <= v_today + 400
      and app.land_inst_paid(ri.id) < ri.amount
  loop
    v_days := i.due_date - v_today;
    continue when not (v_days = any (rent_days)
                       or (v_days < 0 and -v_days >= od_first
                           and (-v_days = od_first or (od_every > 0 and (-v_days - od_first) % od_every = 0))));
    select * into t from app.land_rent_text(i.id);
    v_n := v_n + app.land_notify('rent', i.id, i.lease_id, i.due_date, v_days, t.priority, t.title, t.body);
  end loop;
  -- Lease expiry.
  for i in
    select l.id, l.end_date, l.agreement_no, o.name owner, s.name site, p.title ptitle, p.khasra_no
    from public.land_leases l
    join public.land_owners o on o.id = l.owner_id
    join public.land_parcels p on p.id = l.parcel_id
    join public.sites s on s.id = l.site_id
    where l.deleted_at is null and l.status = 'active' and l.end_date is not null
      and (l.end_date - v_today) = any (lease_days)
  loop
    v_days := i.end_date - v_today;
    v_n := v_n + app.land_notify('lease', i.id, i.id, i.end_date, v_days,
      case when v_days <= 7 then 'high' when v_days <= 30 then 'medium' else 'normal' end,
      case when v_days = 0 then 'Lease expires today' else 'Lease expires in ' || v_days || ' days' end,
      concat_ws(' · ', i.site, i.owner, nullif(i.ptitle, ''), 'Khasra ' || nullif(i.khasra_no, ''), 'Agreement ' || nullif(i.agreement_no, ''))
        || ' — ends ' || to_char(i.end_date, 'DD-MM-YYYY') || '. Renew it to keep the rent schedule going.');
  end loop;
  return v_n;
end;
$$;
revoke all on function app.send_land_reminders() from public, anon, authenticated;

/** A reminder sent by hand for one installment (to the usual recipients, or the people given). */
create or replace function public.land_send_reminder(p_installment uuid, p_users uuid[] default null)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  ri public.land_rent_installments;
  t record;
begin
  if not app.has_perm('land.reminders', 'create') then
    raise exception 'You do not have permission to send reminders.' using errcode = '42501';
  end if;
  select * into ri from public.land_rent_installments where id = p_installment;
  if not found or not app.can_access_site(ri.site_id) then
    raise exception 'Installment not found or not permitted.' using errcode = 'P0002';
  end if;
  if app.land_inst_paid(ri.id) >= ri.amount then raise exception 'This rent is already paid.' using errcode = '22023'; end if;
  select * into t from app.land_rent_text(ri.id);
  return app.land_notify('rent', ri.id, ri.lease_id, ri.due_date, t.mark, t.priority, t.title || ' (sent by hand)', t.body, true, p_users);
end;
$$;
grant execute on function public.land_send_reminder(uuid, uuid[]) to authenticated;

/** For the land-reminders Edge Function (service role): the queued emails, and marking them. */
create or replace function public.land_email_queue(p_limit int default 50)
returns setof public.land_reminder_log
language sql security definer
set search_path = ''
as $$
  update public.land_reminder_log set attempts = attempts + 1
   where id in (select id from public.land_reminder_log where status = 'queued' and attempts < 5
                order by created_at limit least(greatest(coalesce(p_limit, 50), 1), 200) for update skip locked)
  returning *;
$$;
revoke all on function public.land_email_queue(int) from public, anon, authenticated;

create or replace function public.land_email_done(p_id uuid, p_ok boolean, p_error text default null)
returns void
language sql security definer
set search_path = ''
as $$
  update public.land_reminder_log
     set status = case when p_ok then 'sent' when attempts >= 5 then 'failed' else 'queued' end,
         sent_at = case when p_ok then now() end, error = left(p_error, 500)
   where id = p_id;
$$;
revoke all on function public.land_email_done(uuid, boolean, text) from public, anon, authenticated;
do $$
begin
  grant execute on function public.land_email_queue(int) to service_role;
  grant execute on function public.land_email_done(uuid, boolean, text) to service_role;
exception when undefined_object then null;
end $$;

-- ------------------------------------------------------------------ activity
/** The audit trail of a plant's land records (who changed what, when). */
create or replace function public.land_activity(p_site uuid default null, p_limit int default 200)
returns table (occurred_at timestamptz, actor_name text, action text, entity_table text, entity_id text, summary text, changes jsonb)
language sql stable security definer
set search_path = ''
as $$
  select a.occurred_at, a.actor_name, a.action, a.entity_table, a.entity_id, a.summary, a.changes
  from public.audit_logs a
  where app.has_perm('land.dashboard', 'view')
    and a.module_key like 'land.%'
    and (p_site is null or coalesce(a.changes->>'site_id', a.changes->'new'->>'site_id', a.changes->'old'->>'site_id') = p_site::text
         or a.entity_id in (select id::text from public.land_parcels where site_id = p_site
                            union all select id::text from public.land_owners where site_id = p_site
                            union all select id::text from public.land_leases where site_id = p_site
                            union all select id::text from public.land_rent_payments where site_id = p_site))
    and (a.entity_table not in ('land_parcels', 'land_owners', 'land_leases', 'land_rent_payments')
         or a.entity_id in (select id::text from public.land_parcels where site_id = any (app.my_site_ids())
                            union all select id::text from public.land_owners where site_id = any (app.my_site_ids())
                            union all select id::text from public.land_leases where site_id = any (app.my_site_ids())
                            union all select id::text from public.land_rent_payments where site_id = any (app.my_site_ids())))
  order by a.occurred_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 1000);
$$;
grant execute on function public.land_activity(uuid, int) to authenticated;

-- ------------------------------------------------------------------ dashboard card
alter function public.get_company_today() set schema app;
alter function app.get_company_today() rename to company_today_v3;
revoke all on function app.company_today_v3() from public, anon, authenticated;

create or replace function public.get_company_today()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v jsonb := app.company_today_v3();
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_od int; v_od_amt numeric; v_soon int; v_soon_amt numeric; v_exp int;
begin
  if app.has_perm('land.dashboard', 'view') and app.has_perm('land.rent', 'view') then
    select count(*) filter (where i.due_date < v_today), coalesce(sum(i.amount - app.land_inst_paid(i.id)) filter (where i.due_date < v_today), 0),
           count(*) filter (where i.due_date between v_today and v_today + 30),
           coalesce(sum(i.amount - app.land_inst_paid(i.id)) filter (where i.due_date between v_today and v_today + 30), 0)
      into v_od, v_od_amt, v_soon, v_soon_amt
      from public.land_rent_installments i
      join public.land_leases l on l.id = i.lease_id and l.deleted_at is null
     where not i.cancelled and i.site_id = any (app.my_site_ids()) and app.land_inst_paid(i.id) < i.amount and i.due_date <= v_today + 30;
    select count(*) into v_exp from public.land_leases
     where deleted_at is null and status = 'active' and end_date between v_today and v_today + 90 and site_id = any (app.my_site_ids());
    if exists (select 1 from public.land_leases where deleted_at is null and site_id = any (app.my_site_ids())) then
      v := jsonb_set(v, '{sections}', coalesce(v->'sections', '[]'::jsonb) || jsonb_build_object(
        'key', 'land', 'title', 'Land & Rent', 'route', '/land',
        'status', case when v_od > 0 then 'bad' when v_soon > 0 or v_exp > 0 then 'ok' else 'good' end,
        'headline', case when v_od > 0 then format('%s rent payment(s) overdue', v_od) else format('%s rent due in 30 days', v_soon) end,
        'facts', jsonb_build_array(
          format('Overdue: %s', app.land_inr(v_od_amt)),
          format('Due in 30 days: %s on %s installment(s)', app.land_inr(v_soon_amt), v_soon),
          format('%s lease(s) expire in the next 90 days', v_exp))));
    end if;
  end if;
  return v;
end;
$$;
grant execute on function public.get_company_today() to authenticated;

-- ------------------------------------------------------------------ schedule
-- Every day at 03:30 UTC = 9:00 am IST (the app's timezone).
do $$
begin
  perform cron.unschedule('land-reminders') where exists (select 1 from cron.job where jobname = 'land-reminders');
  perform cron.schedule('land-reminders', '30 3 * * *', 'select app.send_land_reminders()');
exception when others then
  raise notice 'pg_cron not available; land reminders not scheduled';
end $$;
