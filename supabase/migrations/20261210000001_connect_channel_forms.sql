-- =====================================================================
-- DIWAKAR CONNECT CHANNEL FORMS (daily generation, insolation) AND THE
-- ALL-SITES DAILY REPORT
--
-- Technicians fill the daily generation form inside Connect (the company
-- chat) instead of the Google Form. Connect only shows the form and posts
-- the result; the Suite stores the entry and does every calculation. The
-- contract is docs/CHANNEL-FORMS.md in the Connect repository.
--
-- The Cloudflare worker that serves the Suite answers Connect at
-- /api/connect/forms/*: it checks Connect's signature, then calls the
-- functions below. They are callable without a login but only with the
-- integration key (its SHA-256 is kept in integration_keys, the key itself
-- is a Cloudflare secret), so the worker never holds the database's
-- service key.
--
--   * A generation entry is saved by the existing save_field_entry, run
--     AS THE MEMBER (matched by e-mail): their site access and Daily Entry
--     permissions apply exactly as on the Daily Entry page.
--   * Insolation is kept per site per day in daily_insolation, and copied
--     to the day's generation record (irradiation_kwh_m2), which is what
--     PR uses everywhere in the Suite.
--   * connect_report_queue remembers which report days changed since they
--     were last posted, so the worker posts the all-sites report again
--     (same key: Connect updates the card) whenever an entry is saved --
--     from Connect, the Daily Entry page or the Google Sheet sync.
-- =====================================================================

-- ------------------------------------------------------------ the key
create table public.integration_keys (
  name        text primary key,
  key_sha256  text not null check (key_sha256 ~ '^[0-9a-f]{64}$'),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
comment on table public.integration_keys is
  'SHA-256 of the keys server integrations use (the keys themselves are secrets elsewhere). Set with SQL; never readable by the app.';
alter table public.integration_keys enable row level security;
revoke all on public.integration_keys from anon, authenticated;

/** Whether p_key is the Connect integration key. */
create or replace function app.connect_key_ok(p_key text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(length(p_key) >= 32, false) and exists (
    select 1 from public.integration_keys k
    where k.name = 'connect' and k.key_sha256 = encode(sha256(convert_to(p_key, 'UTF8')), 'hex'));
$$;
revoke execute on function app.connect_key_ok(text) from public, anon, authenticated;

create or replace function app.connect_require_key(p_key text)
returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not app.connect_key_ok(p_key) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
end;
$$;
revoke execute on function app.connect_require_key(text) from public, anon, authenticated;

/**
 * Acts as the active Suite user with this e-mail for the rest of the call:
 * auth.uid() becomes theirs, so permission and site checks are theirs.
 * Returns their profile id, or null when no active user has the e-mail.
 */
create or replace function app.connect_act_as(p_email text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select p.id into v_id from public.profiles p
  where lower(p.email::text) = lower(btrim(coalesce(p_email, ''))) and p.status = 'active';
  if v_id is null then
    return null;
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_id::text, true);
  return v_id;
end;
$$;
revoke execute on function app.connect_act_as(text) from public, anon, authenticated;

-- ------------------------------------------------------- site master
-- Bhojusar's district is Bikaner (the Daily Report says so; the seed left it blank).
update public.sites set district = 'Bikaner' where name = 'Bhojusar' and district is null;

/** The plants of the Daily Report, in its order, with their fixed values. */
create or replace function app.connect_sites()
returns table (id uuid, name text, district text, label text, dc_kwp numeric, ac_kw numeric, tilt numeric, ord int)
language sql stable security definer
set search_path = ''
as $$
  select s.id, s.name, s.district,
         s.name || coalesce(' - ' || nullif(s.district, ''), ''),
         ss.capacity_dc_kwp, ss.capacity_ac_kw, ss.tilt_degrees,
         coalesce(array_position(array['Sadas','Suaap','Bassi','Budsu','Jerthi','Niwai','Indo Ka Bas',
                                       'Ganeshgarh','Budhwara','Kadel','Thikariya','Bhojusar'], s.name), 100)
  from public.sites s
  join public.solar_sites ss on ss.site_id = s.id
  where s.status = 'active'
    -- The Daily Report's twelve plants (Bhojusar is listed, as Pending, while
    -- still under installation), and any other plant once commissioned.
    and (ss.stage = 'commissioned'
         or s.name = any (array['Sadas','Suaap','Bassi','Budsu','Jerthi','Niwai','Indo Ka Bas',
                                'Ganeshgarh','Budhwara','Kadel','Thikariya','Bhojusar']))
  order by 8, s.name;
$$;
revoke execute on function app.connect_sites() from public, anon, authenticated;

/** E-mails of a site's engineer(s): team members titled engineer (or the lead), else the O&M lead. */
create or replace function app.site_engineer_emails(p_site uuid)
returns text[]
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    (select array_agg(distinct x.email) from (
       select lower(coalesce(nullif(m.email, ''), p.email::text)) as email
       from public.om_team_members m
       left join public.profiles p on p.id = m.user_id
       where m.site_id = p_site and m.is_active and m.deleted_at is null
         and (m.role_title ilike '%engineer%' or m.is_lead)) x
     where x.email is not null),
    (select array[lower(p.email::text)] from public.solar_sites ss join public.profiles p on p.id = ss.om_lead_id
     where ss.site_id = p_site),
    '{}'::text[]);
$$;
revoke execute on function app.site_engineer_emails(uuid) from public, anon, authenticated;

-- --------------------------------------------------------- insolation
create table public.daily_insolation (
  site_id      uuid not null references public.sites(id) on delete cascade,
  reading_date date not null,
  kwh_m2       numeric(6,2) not null check (kwh_m2 >= 0 and kwh_m2 <= 12),
  source       text not null default 'connect',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid default auth.uid(),
  updated_by   uuid,
  primary key (site_id, reading_date)
);
comment on table public.daily_insolation is 'Insolation (kWh/m²) per site per day, entered through the Connect insolation form.';
alter table public.daily_insolation enable row level security;
grant select on public.daily_insolation to authenticated;
create policy ins_select on public.daily_insolation for select to authenticated
  using ((select app.has_any_perm(array['om.daily_entry','om.generation','om.monitor'], 'view'))
         and site_id = any ((select app.my_site_ids())::uuid[]));
create trigger touch_row before update on public.daily_insolation for each row execute function app.touch_row();
create trigger audit_row after insert or update or delete on public.daily_insolation
  for each row execute function app.audit_row_change('om.daily_entry');

-- A generation record saved without insolation takes the day's reading.
create or replace function app.fill_insolation()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.irradiation_kwh_m2 is null then
    select i.kwh_m2 into new.irradiation_kwh_m2
    from public.daily_insolation i where i.site_id = new.site_id and i.reading_date = new.gen_date;
  end if;
  return new;
end;
$$;
create trigger fill_insolation before insert or update on public.generation_records
  for each row execute function app.fill_insolation();

-- ------------------------------------------------------ report queue
create table public.connect_report_queue (
  report_date  date primary key,
  dirty_at     timestamptz,
  posted_at    timestamptz,
  post_count   int not null default 0,
  last_error   text,
  updated_at   timestamptz not null default now()
);
comment on table public.connect_report_queue is
  'Report days whose all-sites report must be (re)posted to Connect: dirty_at = changed since posted_at.';
alter table public.connect_report_queue enable row level security;
revoke all on public.connect_report_queue from anon, authenticated;

create or replace function app.mark_report_dirty()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  -- generation_records has gen_date, daily_insolation reading_date.
  v_row jsonb := to_jsonb(coalesce(new, old));
  v_date date := coalesce(v_row->>'gen_date', v_row->>'reading_date')::date;
begin
  -- Only recent days: an old import never re-posts a report from weeks ago.
  if v_date >= (now() at time zone 'Asia/Kolkata')::date - 7 then
    insert into public.connect_report_queue (report_date, dirty_at) values (v_date, now())
    on conflict (report_date) do update set dirty_at = now(), updated_at = now();
  end if;
  return coalesce(new, old);
end;
$$;
create trigger connect_report_dirty after insert or update or delete on public.generation_records
  for each row execute function app.mark_report_dirty();
create trigger connect_report_dirty after insert or update or delete on public.daily_insolation
  for each row execute function app.mark_report_dirty();

-- ============================================================ the API
/** The day's entry of a site, as the forms need it. */
create or replace function app.connect_entry(p_site uuid, p_date date)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'generation_kwh', g.generation_kwh, 'readings', g.inverter_readings, 'windows', g.outage_windows,
    'weather', g.weather, 'had_failure', g.had_failure, 'failure_side', g.failure_side,
    'failure_reason', g.failure_reason, 'remarks', g.remarks, 'source', g.source,
    'insolation', coalesce((select i.kwh_m2 from public.daily_insolation i where i.site_id = g.site_id and i.reading_date = g.gen_date),
                           g.irradiation_kwh_m2),
    'updated_at', g.updated_at)
  from public.generation_records g
  where g.site_id = p_site and g.gen_date = p_date and g.deleted_at is null;
$$;
revoke execute on function app.connect_entry(uuid, date) from public, anon, authenticated;

create or replace function app.connect_site_json(p_site uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', s.id, 'name', s.name, 'district', s.district, 'label', s.label,
    'dc_kwp', s.dc_kwp, 'ac_kw', s.ac_kw, 'tilt', s.tilt,
    'inverters', coalesce((select jsonb_agg(jsonb_build_object('seq', i.seq, 'label', i.label, 'kw', i.dc_kwp) order by i.seq)
                           from public.site_inverters i where i.site_id = s.id and i.is_active), '[]'::jsonb),
    'engineers', to_jsonb(app.site_engineer_emails(s.id)))
  from app.connect_sites() s where s.id = p_site;
$$;
revoke execute on function app.connect_site_json(uuid) from public, anon, authenticated;

/**
 * Everything the daily generation form needs for one member: who they are,
 * the plants they may report, and -- once a site is chosen -- its inverters
 * and the entry already saved for that day.
 */
create or replace function public.connect_generation_form(p_key text, p_email text, p_date date default null, p_site uuid default null)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_sites jsonb;
begin
  perform app.connect_require_key(p_key);
  v_user := app.connect_act_as(p_email);
  if v_user is null then
    return jsonb_build_object('user', null);
  end if;
  if not (app.has_perm('om.daily_entry', 'create') or app.has_perm('om.generation', 'create')) then
    return jsonb_build_object('user', jsonb_build_object('id', v_user, 'name', app.user_name(v_user)), 'can_report', false, 'today', v_today);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'label', s.label) order by s.ord, s.name), '[]'::jsonb)
    into v_sites
  from app.connect_sites() s where app.can_access_site(s.id);
  return jsonb_build_object(
    'user', jsonb_build_object('id', v_user, 'name', app.user_name(v_user)),
    'can_report', true,
    'today', v_today,
    'sites', v_sites,
    'site', case when p_site is not null and app.can_access_site(p_site) then app.connect_site_json(p_site) end,
    'entry', case when p_site is not null and p_date is not null and app.can_access_site(p_site) then app.connect_entry(p_site, p_date) end);
end;
$$;

/**
 * Saves a daily generation entry through save_field_entry, as the member.
 * p: { site_id, date, readings: [{label, kwh}], weather, had_failure,
 *      failure_side: 'gss'|'plant', windows: [{kind, from, to}], reason, remarks }
 * Returns { ok, message?, site, entry } -- site with its inverters and engineers.
 */
create or replace function public.connect_save_generation(p_key text, p_email text, p jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_site uuid := nullif(p->>'site_id', '')::uuid;
  v_date date := nullif(p->>'date', '')::date;
  v_ins numeric;
begin
  perform app.connect_require_key(p_key);
  v_user := app.connect_act_as(p_email);
  if v_user is null then
    return jsonb_build_object('ok', false, 'message', 'Your Connect e-mail does not match an active Diwakar Suite user. Ask the administrator to link it.');
  end if;
  if v_site is null or app.connect_site_json(v_site) is null then
    return jsonb_build_object('ok', false, 'message', 'Choose a commissioned site.', 'errors', jsonb_build_object('site', 'Choose a site'));
  end if;
  -- Keep the day's insolation: this form does not ask for it.
  v_ins := coalesce((select i.kwh_m2 from public.daily_insolation i where i.site_id = v_site and i.reading_date = v_date),
                    (select g.irradiation_kwh_m2 from public.generation_records g
                     where g.site_id = v_site and g.gen_date = v_date and g.deleted_at is null));
  begin
    perform public.save_field_entry(
      v_site, v_date, coalesce(p->'readings', '[]'::jsonb), v_ins, 0, 0,
      nullif(btrim(coalesce(p->>'remarks', '')), ''),
      coalesce(p->'windows', '[]'::jsonb),
      nullif(btrim(coalesce(p->>'weather', '')), ''),
      coalesce((p->>'had_failure')::boolean, false),
      nullif(p->>'failure_side', ''),
      nullif(btrim(coalesce(p->>'reason', '')), ''));
  exception when sqlstate '22023' or sqlstate '42501' or sqlstate '23514' then
    return jsonb_build_object('ok', false, 'message', sqlerrm);
  end;
  return jsonb_build_object('ok', true, 'site', app.connect_site_json(v_site), 'entry', app.connect_entry(v_site, v_date));
end;
$$;

/** The insolation form: the plants the member may enter, and that day's saved readings. */
create or replace function public.connect_insolation_form(p_key text, p_email text, p_date date default null)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_date date := coalesce(p_date, v_today);
begin
  perform app.connect_require_key(p_key);
  v_user := app.connect_act_as(p_email);
  if v_user is null then
    return jsonb_build_object('user', null);
  end if;
  return jsonb_build_object(
    'user', jsonb_build_object('id', v_user, 'name', app.user_name(v_user)),
    'can_report', app.has_perm('om.daily_entry', 'create') or app.has_perm('om.generation', 'create'),
    'today', v_today,
    'date', v_date,
    'sites', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', s.id, 'name', s.name, 'label', s.label,
               'kwh_m2', coalesce((select i.kwh_m2 from public.daily_insolation i where i.site_id = s.id and i.reading_date = v_date),
                                  (select g.irradiation_kwh_m2 from public.generation_records g
                                   where g.site_id = s.id and g.gen_date = v_date and g.deleted_at is null)))
             order by s.ord, s.name)
      from app.connect_sites() s where app.can_access_site(s.id)), '[]'::jsonb));
end;
$$;

/**
 * Saves the day's insolation, as the member. p_values: { "<site id>": number|null };
 * null clears that site's reading. Sites the member may not enter are refused.
 */
create or replace function public.connect_save_insolation(p_key text, p_email text, p_date date, p_values jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  r record;
  v_site uuid;
  v_val numeric;
  v_saved int := 0;
  v_cleared int := 0;
begin
  perform app.connect_require_key(p_key);
  v_user := app.connect_act_as(p_email);
  if v_user is null then
    return jsonb_build_object('ok', false, 'message', 'Your Connect e-mail does not match an active Diwakar Suite user. Ask the administrator to link it.');
  end if;
  if not (app.has_perm('om.daily_entry', 'create') or app.has_perm('om.generation', 'create')) then
    return jsonb_build_object('ok', false, 'message', 'You do not have permission to record readings.');
  end if;
  if p_date is null or p_date > v_today then
    return jsonb_build_object('ok', false, 'message', 'Choose today or an earlier day.', 'errors', jsonb_build_object('date', 'Not a future date'));
  end if;
  for r in select key, value from jsonb_each(coalesce(p_values, '{}'::jsonb)) loop
    begin
      v_site := r.key::uuid;
    exception when others then
      continue;
    end;
    if not exists (select 1 from app.connect_sites() s where s.id = v_site) or not app.can_access_site(v_site) then
      return jsonb_build_object('ok', false, 'message', 'You are not assigned to one of these sites.');
    end if;
    if r.value is null or jsonb_typeof(r.value) = 'null' or btrim(r.value #>> '{}') = '' then
      delete from public.daily_insolation where site_id = v_site and reading_date = p_date;
      if found then v_cleared := v_cleared + 1; end if;
      update public.generation_records set irradiation_kwh_m2 = null
      where site_id = v_site and gen_date = p_date and deleted_at is null and irradiation_kwh_m2 is not null;
      continue;
    end if;
    begin
      v_val := (r.value #>> '{}')::numeric;
    exception when others then
      return jsonb_build_object('ok', false, 'message', 'Insolation must be a number.', 'errors', jsonb_build_object(r.key, 'A number from 0 to 12'));
    end;
    if v_val < 0 or v_val > 12 then
      return jsonb_build_object('ok', false, 'message', 'Insolation is between 0 and 12 kWh/m².', 'errors', jsonb_build_object(r.key, 'A number from 0 to 12'));
    end if;
    insert into public.daily_insolation (site_id, reading_date, kwh_m2, created_by, updated_by)
    values (v_site, p_date, round(v_val, 2), v_user, v_user)
    on conflict (site_id, reading_date) do update set kwh_m2 = excluded.kwh_m2, updated_by = v_user;
    update public.generation_records set irradiation_kwh_m2 = round(v_val, 2)
    where site_id = v_site and gen_date = p_date and deleted_at is null;
    v_saved := v_saved + 1;
  end loop;
  return jsonb_build_object('ok', true, 'saved', v_saved, 'cleared', v_cleared);
end;
$$;

/** One day of every commissioned plant, for the all-sites report. */
create or replace function public.connect_report_day(p_key text, p_date date)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.connect_require_key(p_key);
  return jsonb_build_object(
    'date', p_date,
    'sites', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', s.name, 'label', s.label, 'dc_kwp', s.dc_kwp, 'ac_kw', s.ac_kw, 'tilt', s.tilt,
               'entry', app.connect_entry(s.id, p_date),
               'insolation', coalesce((select i.kwh_m2 from public.daily_insolation i where i.site_id = s.id and i.reading_date = p_date),
                                      (select g.irradiation_kwh_m2 from public.generation_records g
                                       where g.site_id = s.id and g.gen_date = p_date and g.deleted_at is null)))
             order by s.ord, s.name)
      from app.connect_sites() s), '[]'::jsonb));
end;
$$;

/** Whether every commissioned plant has the day's generation and insolation. */
create or replace function app.report_day_complete(p_date date)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select not exists (
    select 1 from app.connect_sites() s
    left join public.generation_records g on g.site_id = s.id and g.gen_date = p_date and g.deleted_at is null
    where g.id is null
       or coalesce((select i.kwh_m2 from public.daily_insolation i where i.site_id = s.id and i.reading_date = p_date),
                   g.irradiation_kwh_m2) is null);
$$;
revoke execute on function app.report_day_complete(date) from public, anon, authenticated;

/**
 * The report days to post now: changed days already posted once or now
 * complete (last 7 days), and -- from 11:00 IST -- yesterday's report if
 * it has never been posted (the cut-off: whatever is in).
 */
create or replace function public.connect_report_due(p_key text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_now timestamp := now() at time zone 'Asia/Kolkata';
  v_today date := v_now::date;
begin
  perform app.connect_require_key(p_key);
  return coalesce((
    select jsonb_agg(jsonb_build_object('date', d.report_date, 'dirty_at', d.dirty_at, 'reason', d.reason) order by d.report_date)
    from (
      select q.report_date, q.dirty_at,
             case when q.posted_at is not null then 'changed' else 'complete' end as reason
      from public.connect_report_queue q
      where q.report_date >= v_today - 7 and q.report_date <= v_today
        and q.dirty_at is not null and (q.posted_at is null or q.dirty_at > q.posted_at)
        and (q.posted_at is not null or app.report_day_complete(q.report_date))
      union
      select v_today - 1, null::timestamptz, 'cutoff'
      where v_now::time >= time '11:00'
        and not exists (select 1 from public.connect_report_queue q where q.report_date = v_today - 1 and q.posted_at is not null)
    ) d), '[]'::jsonb);
end;
$$;

/** Records a post (or a failed attempt) of a report day. */
create or replace function public.connect_report_posted(p_key text, p_date date, p_dirty_at timestamptz default null, p_error text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.connect_require_key(p_key);
  insert into public.connect_report_queue (report_date, posted_at, post_count, last_error)
  values (p_date, case when p_error is null then now() end, case when p_error is null then 1 else 0 end, left(p_error, 500))
  on conflict (report_date) do update set
    posted_at = case when p_error is null then now() else public.connect_report_queue.posted_at end,
    post_count = public.connect_report_queue.post_count + case when p_error is null then 1 else 0 end,
    -- A change saved while this post was being made stays due.
    dirty_at = case when p_error is null and (public.connect_report_queue.dirty_at is null
                                              or p_dirty_at is null or public.connect_report_queue.dirty_at <= p_dirty_at)
                    then null else public.connect_report_queue.dirty_at end,
    last_error = left(p_error, 500),
    updated_at = now();
end;
$$;

/** Whether the report of a day should be posted after a save: already posted once, or complete. */
create or replace function public.connect_report_should_post(p_key text, p_date date)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.connect_require_key(p_key);
  return p_date >= (now() at time zone 'Asia/Kolkata')::date - 7
     and (exists (select 1 from public.connect_report_queue q where q.report_date = p_date and q.posted_at is not null)
          or app.report_day_complete(p_date));
end;
$$;

-- The worker calls these with the anon key + integration key.
do $$
declare f text;
begin
  foreach f in array array[
    'public.connect_generation_form(text, text, date, uuid)', 'public.connect_save_generation(text, text, jsonb)',
    'public.connect_insolation_form(text, text, date)', 'public.connect_save_insolation(text, text, date, jsonb)',
    'public.connect_report_day(text, date)', 'public.connect_report_due(text)',
    'public.connect_report_posted(text, date, timestamptz, text)', 'public.connect_report_should_post(text, date)']
  loop
    execute format('revoke execute on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;
