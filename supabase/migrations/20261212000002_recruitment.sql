-- =====================================================================
-- RECRUITMENT: CANDIDATES FROM THE HR MAILBOX
--
-- Resumes arrive by e-mail at hr_admin@diwakarsolar.com. A Google Apps
-- Script inside that mailbox (integrations/gmail-recruitment) sends each
-- new e-mail with a CV, and each candidate's reply, to the Suite's worker
-- (/api/recruitment/intake). The worker uses Gemini to tell a resume / CV
-- from other attachments and to read the CV and the reply; these
-- functions save the candidate and say whether the Candidate Information
-- Form should be sent (once per candidate). HR sees the candidates on
-- HR -> Recruitment, like a sheet, and exports them to Excel.
--
--   * A candidate is one e-mail address. A second CV from the same address
--     updates the row; the form is never sent twice.
--   * What the candidate writes in the form wins over what was read from
--     the CV; the CV fills what the form left blank. Both are kept.
--   * Every e-mail handled is logged once (gmail_message_id), so a message
--     is never read, charged or answered twice.
--   * The worker calls these with the Suite integration key (the same key
--     as the Connect forms, integration_keys 'connect').
-- =====================================================================

insert into public.modules
  (group_id, key, label, description, route, icon, sort_order, supported_actions,
   supports_scope, is_site_scoped, show_in_nav, is_enabled, phase)
select g.id, 'hr.recruitment', 'Recruitment',
       'Candidates from the HR mailbox: CVs read automatically, the information form sent and its answers filled in',
       '/hr/recruitment', 'Contact', 37, '{view,edit,delete,export}', false, false, true, true, 5
from public.module_groups g where g.key = 'hr'
on conflict (key) do update
  set group_id = excluded.group_id, label = excluded.label, description = excluded.description,
      route = excluded.route, icon = excluded.icon, sort_order = excluded.sort_order,
      supported_actions = excluded.supported_actions, show_in_nav = true, is_enabled = true, updated_at = now();

insert into public.role_permissions (role_id, module_id, action, scope)
select r.id, m.id, a.action::public.perm_action, 'all'
from public.roles r
cross join public.modules m
cross join (values ('view'), ('edit'), ('delete'), ('export')) as a(action)
where m.key = 'hr.recruitment' and r.key in ('hr_admin', 'admin')
on conflict (role_id, module_id, action) do update set scope = 'all';
insert into public.role_permissions (role_id, module_id, action, scope)
select r.id, m.id, a.action::public.perm_action, 'all'
from public.roles r
cross join public.modules m
cross join (values ('view'), ('export')) as a(action)
where m.key = 'hr.recruitment' and r.key = 'management'
on conflict (role_id, module_id, action) do update set scope = 'all';

-- ------------------------------------------------------------- tables
create table public.candidates (
  id                    uuid primary key default gen_random_uuid(),
  email                 text not null unique check (email = lower(btrim(email)) and email like '%@%'),
  name                  text,
  phone                 text,
  position_applied      text,
  total_experience      text,
  solar_om_experience   text,
  current_company       text,
  current_location      text,
  currently_working     text,
  current_position      text,
  current_department    text,
  notice_period         text,
  current_ctc           text,
  current_in_hand       text,
  expected_ctc          text,
  hometown              text,
  preferred_location    text,
  education             text,
  skills                text,
  cv_summary            text,
  status                text not null default 'new'
                        check (status in ('new', 'form_sent', 'form_received', 'shortlisted', 'interview', 'rejected', 'hired', 'on_hold')),
  cv_file_name          text,
  cv_url                text,
  cv_data               jsonb not null default '{}'::jsonb,
  form_data             jsonb not null default '{}'::jsonb,
  gmail_thread_ids      text[] not null default '{}',
  first_mail_at         timestamptz,
  form_sent_at          timestamptz,
  form_received_at      timestamptz,
  last_mail_at          timestamptz,
  hr_notes              text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  created_by            uuid default auth.uid(),
  updated_by            uuid,
  deleted_at            timestamptz
);
create index candidates_recent_idx on public.candidates(last_mail_at desc nulls last);
comment on table public.candidates is 'Job candidates from the HR mailbox: CV details, Candidate Information Form answers and HR status.';

create table public.candidate_messages (
  id                uuid primary key default gen_random_uuid(),
  gmail_message_id  text not null unique,
  gmail_thread_id   text,
  candidate_id      uuid references public.candidates(id) on delete cascade,
  kind              text not null check (kind in ('resume', 'reply', 'ignored')),
  from_email        text,
  subject           text,
  received_at       timestamptz,
  attachments       jsonb not null default '[]'::jsonb,
  extracted         jsonb,
  note              text,
  created_at        timestamptz not null default now()
);
create index candidate_messages_candidate_idx on public.candidate_messages(candidate_id, received_at);

alter table public.candidates enable row level security;
alter table public.candidate_messages enable row level security;
grant select, update on public.candidates to authenticated;
grant select on public.candidate_messages to authenticated;
create policy cand_select on public.candidates for select to authenticated
  using (deleted_at is null and (select app.has_perm('hr.recruitment', 'view')));
create policy cand_update on public.candidates for update to authenticated
  using (deleted_at is null and ((select app.has_perm('hr.recruitment', 'edit')) or (select app.has_perm('hr.recruitment', 'delete'))))
  with check (true);
create policy cmsg_select on public.candidate_messages for select to authenticated
  using ((select app.has_perm('hr.recruitment', 'view')));

-- HR may change the status, the notes and correct the details; deleting is
-- a soft delete (deleted_at) and needs DELETE.
create or replace function app.guard_candidate_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    if new.deleted_at is distinct from old.deleted_at and not app.has_perm('hr.recruitment', 'delete') then
      raise exception 'Access denied: Recruitment DELETE permission required.' using errcode = '42501';
    end if;
    if new.deleted_at is not distinct from old.deleted_at and not app.has_perm('hr.recruitment', 'edit') then
      raise exception 'Access denied: Recruitment EDIT permission required.' using errcode = '42501';
    end if;
    -- What came from the mailbox stays as it came.
    new.email := old.email; new.cv_data := old.cv_data; new.form_data := old.form_data;
    new.gmail_thread_ids := old.gmail_thread_ids; new.first_mail_at := old.first_mail_at;
    new.form_sent_at := old.form_sent_at; new.form_received_at := old.form_received_at;
    new.cv_url := old.cv_url; new.cv_file_name := old.cv_file_name;
  end if;
  return new;
end;
$$;
create trigger guard_update before update on public.candidates for each row execute function app.guard_candidate_update();
create trigger touch_row before update on public.candidates for each row execute function app.touch_row();
create trigger audit_row after insert or update or delete on public.candidates
  for each row execute function app.audit_row_change('hr.recruitment');

-- =========================================================== worker API
create or replace function app.recruitment_require_key(p_key text)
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
revoke execute on function app.recruitment_require_key(text) from public, anon, authenticated;

/** Before reading a message: whether it was already handled, and the sender's candidate row if any. */
create or replace function public.recruitment_lookup(p_key text, p_message_id text, p_email text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  c public.candidates;
begin
  perform app.recruitment_require_key(p_key);
  select * into c from public.candidates where email = lower(btrim(coalesce(p_email, ''))) and deleted_at is null;
  return jsonb_build_object(
    'seen', exists (select 1 from public.candidate_messages where gmail_message_id = p_message_id),
    'candidate', case when c.id is null then null else jsonb_build_object(
      'id', c.id, 'status', c.status, 'form_sent_at', c.form_sent_at, 'form_received_at', c.form_received_at,
      'thread_ids', to_jsonb(c.gmail_thread_ids)) end);
end;
$$;

-- Text field from a jsonb object: trimmed, null when blank or "N/A"-like.
create or replace function app.rtext(p jsonb, k text)
returns text
language sql immutable
set search_path = ''
as $$
  select case when lower(btrim(coalesce(p->>k, ''))) in ('', 'na', 'n/a', 'nil', 'none', 'null', '-', '--', 'not mentioned', 'not available')
              then null else left(btrim(p->>k), 500) end;
$$;

/**
 * Saves what the worker read from one e-mail and logs the message.
 * p: { message_id, thread_id, email, received_at, subject, kind: 'resume'|'reply'|'ignored',
 *      attachments: [{name, mime}], cv: {...fields} (resume), form: {...fields} (reply),
 *      cv_file_name, cv_url, note }
 * Returns { candidate_id, send_form } -- send_form is true once, for a new candidate's resume.
 */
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

/** The script sent the Candidate Information Form. */
create or replace function public.recruitment_form_sent(p_key text, p_candidate uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.recruitment_require_key(p_key);
  update public.candidates set form_sent_at = coalesce(form_sent_at, now()),
         status = case when status = 'new' then 'form_sent' else status end
  where id = p_candidate;
end;
$$;

/** The script saved the CV in the mailbox's Google Drive: the link to open it. */
create or replace function public.recruitment_cv_link(p_key text, p_candidate uuid, p_url text, p_file_name text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.recruitment_require_key(p_key);
  if p_url !~ '^https://(drive|docs)\.google\.com/' then
    raise exception 'Only Google Drive links are kept.' using errcode = '22023';
  end if;
  update public.candidates set cv_url = p_url, cv_file_name = coalesce(nullif(p_file_name, ''), cv_file_name) where id = p_candidate;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['public.recruitment_lookup(text, text, text)', 'public.recruitment_save(text, jsonb)',
                           'public.recruitment_form_sent(text, uuid)', 'public.recruitment_cv_link(text, uuid, text, text)']
  loop
    execute format('revoke execute on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;
