-- =====================================================================
-- DEPARTMENT HEADS FILE THEIR OWN DEPARTMENT'S DAILY REPORT
--
-- A department's head (departments.head_employee_id) sees and edits that
-- department's daily report, whoever filed it -- e.g. Pranshu Rai for
-- Technical & Liaisoning. The new Department Head role gives the menu
-- entry (Department Review -> Department Reports, own reports only); the
-- page then shows a head just the departments they head.
--
--   * Roles that see every report (Management, the Coordinator, Admin) are
--     unchanged, as are the roles that already file their own reports.
--   * Remarks (CCM / Founder), the Review Summary and Management Review
--     stay with the roles that have them.
-- =====================================================================

/** The departments whose head is the caller. */
create or replace function app.my_head_department_ids()
returns uuid[]
language sql stable security definer
set search_path = ''
as $$
  select coalesce(array_agg(d.id), '{}'::uuid[])
  from public.departments d
  where d.status = 'active' and d.head_employee_id is not null and d.head_employee_id = app.my_employee_id();
$$;
grant execute on function app.my_head_department_ids() to authenticated;

/** For the page: the departments the caller heads. */
create or replace function public.my_head_departments()
returns uuid[]
language sql stable security definer
set search_path = ''
as $$
  select app.my_head_department_ids();
$$;
revoke execute on function public.my_head_departments() from public, anon;
grant execute on function public.my_head_departments() to authenticated;

-- A head sees and edits their department's reports, whoever filed them.
drop policy std_select on public.daily_reports;
create policy std_select on public.daily_reports for select to authenticated
  using (deleted_at is null and (select app.has_perm('daily.reports', 'view'))
     and (site_id is null or site_id = any ((select app.my_site_ids())::uuid[]))
     and (app.in_scope((select app.perm_scope('daily.reports', 'view')), array[created_by, reporter_id]::uuid[],
                       (select auth.uid()), (select app.my_team_ids()))
          or department_id = any ((select app.my_head_department_ids())::uuid[])));

drop policy std_update on public.daily_reports;
create policy std_update on public.daily_reports for update to authenticated
  using (deleted_at is null
     and ((select app.has_perm('daily.reports', 'edit'))
          and (app.in_scope((select app.perm_scope('daily.reports', 'edit')), array[created_by, reporter_id]::uuid[],
                            (select auth.uid()), (select app.my_team_ids()))
               or department_id = any ((select app.my_head_department_ids())::uuid[]))
          -- management can add remarks / close reports it can see
          or (select app.has_perm('daily.review', 'approve'))))
  with check (site_id is null or site_id = any ((select app.my_site_ids())::uuid[]));

-- ------------------------------------------------------------- the role
insert into public.roles (key, name, description, is_system)
values ('department_head', 'Department Head',
        'Files and edits the daily report of the department they head (Department Review -> Department Reports).', false)
on conflict (key) do nothing;

insert into public.role_permissions (role_id, module_id, action, scope)
select r.id, m.id, a.action::public.perm_action, 'own'
from public.roles r
cross join public.modules m
cross join (values ('view'), ('create'), ('edit')) as a(action)
where r.key = 'department_head' and m.key = 'daily.reports'
on conflict (role_id, module_id, action) do nothing;

-- Technical & Liaisoning's head: link the department to Pranshu Rai's
-- employee record (through his login when the employee master has no
-- such name), and give his login the role.
update public.departments d set head_employee_id = p.employee_id
from public.profiles p
where d.name = 'Technical & Liaisoning' and d.head_employee_id is null
  and p.employee_id is not null and lower(btrim(p.full_name)) = 'pranshu rai';

insert into public.user_roles (user_id, role_id)
select p.id, r.id
from public.departments d
join public.profiles p on p.employee_id = d.head_employee_id
cross join public.roles r
where d.name = 'Technical & Liaisoning' and r.key = 'department_head'
on conflict do nothing;
