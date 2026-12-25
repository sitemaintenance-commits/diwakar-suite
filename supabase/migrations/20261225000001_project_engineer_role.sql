-- =====================================================================
-- The Project Engineer role.
--
-- "Project Engineer" was only a designation on the employee record, which
-- grants nothing. This role opens the Projects section: every project's
-- details, tasks, approvals, materials, day-wise site updates and filed
-- DPRs, with the day-to-day work (tasks, updates, approvals, materials,
-- vendor bills) but not creating or deleting projects, approving bills or
-- client payments. Give it alongside Employee, which keeps the person's
-- Daily Work sheet, scorecard, attendance and leave.
-- Admins can change it later in Administration -> Roles.
-- =====================================================================

insert into public.roles (key, name, description, is_system)
values ('project_engineer', 'Project Engineer',
        'Works on every project: tasks, approvals, materials, site updates and DPRs; raises vendor bills. Cannot create or delete projects or approve payments.',
        false)
on conflict (key) do nothing;

insert into public.role_permissions (role_id, module_id, action, scope)
select r.id, m.id, g.action::public.perm_action, 'all'
from public.roles r
cross join (values
  ('dashboard', 'view'),
  ('documents', 'view'), ('documents', 'export'),
  ('projects.projects', 'view'), ('projects.projects', 'export'),
  ('projects.milestones', 'view'), ('projects.milestones', 'create'), ('projects.milestones', 'edit'),
  ('projects.updates', 'view'), ('projects.updates', 'create'), ('projects.updates', 'edit'), ('projects.updates', 'export'),
  ('projects.dpr_filed', 'view'), ('projects.dpr_filed', 'export'),
  ('projects.approvals', 'view'), ('projects.approvals', 'create'), ('projects.approvals', 'edit'), ('projects.approvals', 'export'),
  ('projects.materials', 'view'), ('projects.materials', 'create'), ('projects.materials', 'edit'), ('projects.materials', 'export'),
  ('projects.vendors', 'view'),
  ('projects.bills', 'view'), ('projects.bills', 'create'), ('projects.bills', 'edit'),
  ('reports.projects', 'view'), ('reports.projects', 'export')
) as g(module, action)
join public.modules m on m.key = g.module and g.action::public.perm_action = any (m.supported_actions)
where r.key = 'project_engineer'
on conflict (role_id, module_id, action) do nothing;

-- Approval requests: their own, like every staff member.
insert into public.role_permissions (role_id, module_id, action, scope)
select r.id, m.id, g.action::public.perm_action, 'own'
from public.roles r
cross join (values ('approvals', 'view'), ('approvals', 'create')) as g(module, action)
join public.modules m on m.key = g.module and g.action::public.perm_action = any (m.supported_actions)
where r.key = 'project_engineer'
on conflict (role_id, module_id, action) do nothing;
