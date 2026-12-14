-- =====================================================================
-- RECRUITMENT: ATS SCORE BY ROLE, AND EDUCATION IN THE FORM
--
-- * recruitment_roles: the jobs HR hires for (Solar Technician, O&M
--   Engineer, ...). Each has the words that recognise it in "position
--   applied for", the skills / keywords it wants, the minimum experience,
--   the qualifications it wants, and whether solar experience counts.
--   HR edits them on HR -> Recruitment -> Roles & scoring.
-- * candidates.role_id: HR may set the role by hand; otherwise the role is
--   recognised from the position applied for (or the current position).
-- * public.candidate_ats(candidates): the ATS score 0-100, worked out on
--   read (never stored, so it follows every change to a role at once):
--     skills / keywords 40 · experience 30 · education 20 · solar 10.
-- * The Candidate Information Form now asks for the highest qualification;
--   the answer wins over what the CV says.
-- =====================================================================

create table public.recruitment_roles (
  id              uuid primary key default gen_random_uuid(),
  name            text not null unique check (btrim(name) <> ''),
  match_words     text[] not null default '{}',
  keywords        text[] not null default '{}',
  min_years       numeric(4,1) not null default 0 check (min_years >= 0 and min_years <= 50),
  education_words text[] not null default '{}',
  solar_required  boolean not null default true,
  sort_order      int not null default 100,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid default auth.uid(),
  updated_by      uuid
);
comment on table public.recruitment_roles is 'Jobs HR hires for, and what the ATS score of a candidate for each is measured against.';

alter table public.recruitment_roles enable row level security;
grant select, insert, update, delete on public.recruitment_roles to authenticated;
create policy rrole_select on public.recruitment_roles for select to authenticated
  using ((select app.has_perm('hr.recruitment', 'view')));
create policy rrole_insert on public.recruitment_roles for insert to authenticated
  with check ((select app.has_perm('hr.recruitment', 'edit')));
create policy rrole_update on public.recruitment_roles for update to authenticated
  using ((select app.has_perm('hr.recruitment', 'edit'))) with check ((select app.has_perm('hr.recruitment', 'edit')));
create policy rrole_delete on public.recruitment_roles for delete to authenticated
  using ((select app.has_perm('hr.recruitment', 'edit')));
create trigger touch_row before update on public.recruitment_roles for each row execute function app.touch_row();
create trigger audit_row after insert or update or delete on public.recruitment_roles
  for each row execute function app.audit_row_change('hr.recruitment');

insert into public.recruitment_roles (name, sort_order, min_years, solar_required, match_words, keywords, education_words) values
  ('Plant Manager / Site In-charge', 10, 5, true,
   '{plant manager,plant head,site in-charge,site incharge,site manager,o&m manager,cluster manager}',
   '{solar,o&m,plant,generation,pr,cuf,availability,inverter,transformer,switchyard,scada,team,client,dgr,preventive maintenance}',
   '{b.tech,b.e,diploma,electrical,eee,engineering}'),
  ('Project Engineer (EPC)', 20, 2, true,
   '{project engineer,project manager,execution,installation,epc,commissioning engineer,civil engineer,planning engineer}',
   '{solar,epc,installation,commissioning,module mounting,structure,piling,cable laying,autocad,boq,civil,quality,safety,hse}',
   '{b.tech,b.e,diploma,civil,electrical,mechanical,engineering}'),
  ('O&M Engineer', 30, 2, true,
   '{o&m engineer,om engineer,maintenance engineer,site engineer,plant engineer,electrical engineer,shift engineer,engineer,o&m supervisor}',
   '{solar,o&m,inverter,scada,transformer,ht,lt,switchyard,acdb,dcdb,generation,dgr,breakdown,preventive maintenance,pr,cuf}',
   '{b.tech,b.e,diploma,electrical,eee,electronics,engineering}'),
  ('Solar Technician', 40, 1, true,
   '{technician,electrician,fitter,operator,iti,helper,module cleaning,wireman}',
   '{solar,inverter,module,acdb,dcdb,ht,lt,transformer,earthing,multimeter,wiring,breakdown,preventive maintenance,cleaning,electrical}',
   '{iti,diploma,electrician,electrical,wireman,10th,12th}'),
  ('Security Guard / Patrolling', 50, 0, false,
   '{security,guard,patrol,patrolling,watchman,supervisor security}',
   '{security,guard,patrol,cctv,night duty,ex-serviceman,army,fire safety}',
   '{10th,12th,matric,secondary}'),
  ('Tender / Business Development', 60, 1, true,
   '{tender,bidding,business development,bd,sales,liaison,liaisoning,marketing}',
   '{tender,bid,gem,cppp,eprocurement,e-procurement,proposal,boq,emd,documentation,excel,solar,client,government}',
   '{mba,b.tech,b.e,graduate,bba,b.com}'),
  ('Accounts / Admin / HR', 70, 1, false,
   '{accountant,accounts,account,admin,administration,hr,human resource,office,executive,data entry,mis}',
   '{tally,gst,tds,excel,accounting,payroll,mis,invoice,reconciliation,attendance,recruitment,documentation}',
   '{b.com,m.com,mba,ca,bba,graduate,commerce}');

alter table public.candidates add column role_id uuid references public.recruitment_roles(id) on delete set null;

-- -------------------------------------------------------------- scoring
/** "4 years 6 months" -> 4.5 · "3+ yrs" -> 3 · "18 months" -> 1.5 · "Fresher" -> 0 · unknown -> null. */
create or replace function app.years_of(p text)
returns numeric
language plpgsql immutable
set search_path = ''
as $$
declare
  t text := lower(coalesce(p, ''));
  y numeric; m numeric;
begin
  if btrim(t) = '' then return null; end if;
  if t ~ '(fresher|no experience|\mnil\M|^\s*(0|zero)\s*$)' then return 0; end if;
  y := (regexp_match(t, '(\d+(?:\.\d+)?)\s*\+?\s*(?:years?|yrs?|y\M)'))[1]::numeric;
  m := (regexp_match(t, '(\d+)\s*(?:months?|mons?|mths?|m\M)'))[1]::numeric;
  if y is null and m is null then
    y := (regexp_match(t, '^\s*(\d+(?:\.\d+)?)\s*\+?\s*$'))[1]::numeric;   -- just a number: years
  end if;
  if y is null and m is null then return null; end if;
  return trim_scale(round(least(coalesce(y, 0) + coalesce(m, 0) / 12, 60), 1));
end;
$$;

/** Whether a whole word / phrase occurs in the text (case-insensitive, punctuation-safe, plural allowed). */
create or replace function app.has_word(p_text text, p_word text)
returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(p_text, '') ~* ('(^|[^a-z0-9])'
    || regexp_replace(btrim(p_word), '([.+*?^$(){}|\[\]\\])', '\\\1', 'g') || '(s|es)?($|[^a-z0-9])')
    and btrim(coalesce(p_word, '')) <> '';
$$;

/**
 * The ATS score of a candidate for their role (0-100), with its parts:
 * { score, role_id, role, auto, parts: {skills, experience, education, solar},
 *   matched: [...keywords found], missing: [...keywords not found], years }
 * score is null when no role is set or recognised.
 * PostgREST: select=*,candidate_ats
 */
create or replace function public.candidate_ats(c public.candidates)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  r public.recruitment_roles;
  v_auto boolean := false;
  v_text text;
  v_matched text[] := '{}';
  v_missing text[] := '{}';
  w text;
  v_need int;
  v_years numeric;
  v_solar numeric;
  s_skills numeric; s_exp numeric; s_edu numeric; s_solar numeric;
begin
  if c.role_id is not null then
    select * into r from public.recruitment_roles where id = c.role_id;
  end if;
  if r.id is null then
    v_auto := true;
    select x.* into r from public.recruitment_roles x
    where x.is_active and exists (select 1 from unnest(x.match_words) mw
                                  where app.has_word(c.position_applied, mw))
    order by x.sort_order, x.name limit 1;
    if r.id is null then
      select x.* into r from public.recruitment_roles x
      where x.is_active and exists (select 1 from unnest(x.match_words) mw
                                    where app.has_word(concat_ws(' ', c.current_position, c.current_department), mw))
      order by x.sort_order, x.name limit 1;
    end if;
  end if;
  if r.id is null then
    return jsonb_build_object('score', null, 'role_id', null, 'role', null, 'auto', true);
  end if;

  -- Everything known about the candidate, as one text (values only).
  v_text := concat_ws(' ', c.position_applied, c.current_position, c.current_department, c.current_company,
    c.skills, c.cv_summary, c.education, c.solar_om_experience,
    (select string_agg(value, ' ') from jsonb_each_text(c.cv_data)),
    (select string_agg(value, ' ') from jsonb_each_text(c.form_data)));

  foreach w in array r.keywords loop
    if app.has_word(v_text, w) then v_matched := v_matched || w; else v_missing := v_missing || w; end if;
  end loop;
  v_need := least(coalesce(array_length(r.keywords, 1), 0), 8);
  s_skills := case when v_need = 0 then 40 else 40 * least(1, coalesce(array_length(v_matched, 1), 0)::numeric / v_need) end;

  v_years := app.years_of(c.total_experience);
  s_exp := case when v_years is null then case when r.min_years = 0 then 15 else 0 end
                when r.min_years = 0 then 30
                else 30 * least(1, v_years / r.min_years) end;

  s_edu := case when nullif(btrim(coalesce(c.education, '')), '') is null then 0
                when coalesce(array_length(r.education_words, 1), 0) = 0 then 20
                when exists (select 1 from unnest(r.education_words) e where app.has_word(c.education, e)) then 20
                else 8 end;

  v_solar := app.years_of(c.solar_om_experience);
  s_solar := case when not r.solar_required then 10
                  when v_solar > 0 then 10
                  when app.has_word(v_text, 'solar') then 5
                  else 0 end;

  return jsonb_build_object(
    'score', round(s_skills + s_exp + s_edu + s_solar)::int,
    'role_id', r.id, 'role', r.name, 'auto', v_auto, 'years', v_years,
    'parts', jsonb_build_object('skills', round(s_skills)::int, 'experience', round(s_exp)::int,
                                'education', round(s_edu)::int, 'solar', round(s_solar)::int),
    'matched', to_jsonb(v_matched), 'missing', to_jsonb(v_missing));
end;
$$;
grant execute on function public.candidate_ats(public.candidates) to authenticated;
revoke execute on function public.candidate_ats(public.candidates) from anon;

-- ---------------------------------------- education from the form reply
create or replace function public.recruitment_save(p_key text, p jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p->>'email', '')));
  v_kind text := coalesce(p->>'kind', 'ignored');
  v_at timestamptz := coalesce(nullif(p->>'received_at', '')::timestamptz, now());
  v_cv jsonb := coalesce(p->'cv', '{}'::jsonb);
  v_form jsonb := coalesce(p->'form', '{}'::jsonb);
  c public.candidates;
  v_send boolean := false;
begin
  perform app.recruitment_require_key(p_key);
  if coalesce(p->>'message_id', '') = '' then
    raise exception 'message_id is required.' using errcode = '22023';
  end if;
  if exists (select 1 from public.candidate_messages where gmail_message_id = p->>'message_id') then
    return jsonb_build_object('candidate_id', (select candidate_id from public.candidate_messages where gmail_message_id = p->>'message_id'),
                              'send_form', false, 'duplicate', true);
  end if;

  if v_kind in ('resume', 'reply') and v_email like '%@%' then
    select * into c from public.candidates where email = v_email for update;
    if c.id is null then
      if v_kind = 'reply' then
        v_kind := 'ignored';             -- a reply from someone we never wrote to
      else
        insert into public.candidates (email, first_mail_at, last_mail_at, gmail_thread_ids)
        values (v_email, v_at, v_at, array_remove(array[nullif(p->>'thread_id', '')], null))
        returning * into c;
      end if;
    elsif c.deleted_at is not null then
      -- Deleted by HR: a new CV brings the candidate back as new.
      update public.candidates set deleted_at = null, status = 'new' where id = c.id returning * into c;
    end if;
  else
    v_kind := 'ignored';
  end if;

  if c.id is not null then
    -- A CV is read whenever one comes (a reply can carry a new CV too).
    if v_cv <> '{}'::jsonb then
      update public.candidates set
        cv_data = cv_data || v_cv,
        cv_file_name = coalesce(nullif(p->>'cv_file_name', ''), cv_file_name),
        cv_url = coalesce(nullif(p->>'cv_url', ''), cv_url),
        education = coalesce(app.rtext(v_cv, 'education'), education),
        skills = coalesce(app.rtext(v_cv, 'skills'), skills),
        cv_summary = coalesce(app.rtext(v_cv, 'summary'), cv_summary)
      where id = c.id;
    end if;
    if v_kind = 'resume' then
      v_send := c.form_sent_at is null;
    elsif v_kind = 'reply' then
      update public.candidates set
        form_data = form_data || v_form,
        form_received_at = coalesce(form_received_at, v_at),
        status = case when status in ('new', 'form_sent') then 'form_received' else status end
      where id = c.id;
    end if;

    -- The details: the form's answer, else what the CV says, else what was there.
    update public.candidates x set
      name               = coalesce(app.rtext(x.form_data, 'name'), app.rtext(x.cv_data, 'name'), x.name),
      phone              = coalesce(app.rtext(x.form_data, 'contact_no'), app.rtext(x.cv_data, 'phone'), x.phone),
      position_applied   = coalesce(app.rtext(x.form_data, 'position_applied'), app.rtext(x.cv_data, 'position_applied'), x.position_applied),
      total_experience   = coalesce(app.rtext(x.form_data, 'total_experience'), app.rtext(x.cv_data, 'total_experience'), x.total_experience),
      solar_om_experience = coalesce(app.rtext(x.form_data, 'solar_om_experience'), app.rtext(x.cv_data, 'solar_om_experience'), x.solar_om_experience),
      current_company    = coalesce(app.rtext(x.form_data, 'current_company'), app.rtext(x.cv_data, 'current_company'), x.current_company),
      current_location   = coalesce(app.rtext(x.form_data, 'current_location'), app.rtext(x.cv_data, 'current_location'), x.current_location),
      currently_working  = coalesce(app.rtext(x.form_data, 'currently_working'), x.currently_working),
      current_position   = coalesce(app.rtext(x.form_data, 'current_position'), app.rtext(x.cv_data, 'current_position'), x.current_position),
      current_department = coalesce(app.rtext(x.form_data, 'current_department'), x.current_department),
      notice_period      = coalesce(app.rtext(x.form_data, 'notice_period'), x.notice_period),
      current_ctc        = coalesce(app.rtext(x.form_data, 'current_ctc'), x.current_ctc),
      current_in_hand    = coalesce(app.rtext(x.form_data, 'current_in_hand'), x.current_in_hand),
      expected_ctc       = coalesce(app.rtext(x.form_data, 'expected_ctc'), x.expected_ctc),
      hometown           = coalesce(app.rtext(x.form_data, 'hometown'), app.rtext(x.cv_data, 'hometown'), x.hometown),
      preferred_location = coalesce(app.rtext(x.form_data, 'preferred_location'), x.preferred_location),
      education          = coalesce(app.rtext(x.form_data, 'education'), app.rtext(x.cv_data, 'education'), x.education),
      gmail_thread_ids   = case when nullif(p->>'thread_id', '') is null or (p->>'thread_id') = any (x.gmail_thread_ids)
                                then x.gmail_thread_ids else x.gmail_thread_ids || (p->>'thread_id') end,
      last_mail_at       = greatest(coalesce(x.last_mail_at, v_at), v_at)
    where x.id = c.id;
  end if;

  insert into public.candidate_messages (gmail_message_id, gmail_thread_id, candidate_id, kind, from_email, subject,
                                         received_at, attachments, extracted, note)
  values (p->>'message_id', nullif(p->>'thread_id', ''), c.id, v_kind, nullif(v_email, ''), left(p->>'subject', 300),
          v_at, coalesce(p->'attachments', '[]'::jsonb),
          case v_kind when 'resume' then v_cv when 'reply' then v_form end, left(p->>'note', 500));

  return jsonb_build_object('candidate_id', c.id, 'send_form', v_send, 'kind', v_kind);
end;
$$;
