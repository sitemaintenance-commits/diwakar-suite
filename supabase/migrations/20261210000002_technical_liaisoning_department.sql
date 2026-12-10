-- =====================================================================
-- TECHNICAL & LIAISONING BECOMES A DEPARTMENT OF THE DAILY REVIEW
--
-- It was a separate page under Department Review. It is now a department
-- card on Department Reports like Admin or HR, with the same CCM and
-- Founder remarks, Excel, snapshot and print. Its report form is its own:
-- up to ten work items (work item, key activities, status, remarks,
-- timeline), saved as the report's rows like every other department's
-- numbers. Head: Pranshu Rai.
--
-- The separate page leaves the menu; reports already filed there are kept.
-- =====================================================================

insert into public.departments (name, code, color, status, in_daily_review)
values ('Technical & Liaisoning', 'TL', '#0E7490', 'active', true)
on conflict (name) do update set status = 'active', in_daily_review = true, updated_at = now();

-- The head, when the employee master has him (also used by "Department Head" approval levels).
update public.departments d set head_employee_id = e.id
from public.employees e
where d.name = 'Technical & Liaisoning' and d.head_employee_id is null
  and e.deleted_at is null and lower(e.full_name) = 'pranshu rai';

update public.modules set show_in_nav = false, updated_at = now() where key = 'daily.liaison';
