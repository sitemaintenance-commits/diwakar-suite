-- =====================================================================
-- RECRUITMENT: MORE ROLES
--
-- Adds the jobs HR also hires for: MIS Executive, HR Recruiter, O&M Manager,
-- Procurement (Technical), CBG Engineer, Site Technician, Cluster Engineer,
-- and renames "Project Engineer (EPC)" to "Project Engineer".
--
-- A candidate's role is the first active role (by sort_order) with a
-- match word in "position applied for", so a specific role sorts before
-- the general one that would also match it:
--   CBG Engineer (5) before every engineer / manager role;
--   O&M Manager (15) now owns "o&m manager" (taken off Plant Manager);
--   Procurement (25), Cluster Engineer (28) before O&M Engineer's "engineer";
--   Site Technician (38) before Solar Technician's "technician";
--   MIS Executive (65), HR Recruiter (68) before Accounts / Admin / HR,
--   which no longer claims "mis".
-- HR can change all of it on HR -> Recruitment -> Roles & scoring.
-- Re-runnable: existing roles of the same name are left as they are.
-- =====================================================================

update public.recruitment_roles set name = 'Project Engineer'
 where name = 'Project Engineer (EPC)'
   and not exists (select 1 from public.recruitment_roles where name = 'Project Engineer');

update public.recruitment_roles set match_words = array_remove(match_words, 'o&m manager')
 where name = 'Plant Manager / Site In-charge';
update public.recruitment_roles set match_words = array_remove(match_words, 'mis')
 where name = 'Accounts / Admin / HR';

insert into public.recruitment_roles (name, sort_order, min_years, solar_required, match_words, keywords, education_words) values
  ('CBG Engineer', 5, 2, false,
   '{cbg engineer,cbg,compressed biogas,biogas,bio gas,bio-cng,bio cng,biomethane,anaerobic digester}',
   '{cbg,biogas,digester,anaerobic,compressor,purification,vpsa,upgrading,feedstock,press mud,slurry,gas,plant operation,commissioning,safety,peso}',
   '{b.tech,b.e,diploma,chemical,mechanical,biotechnology,engineering}'),
  ('O&M Manager', 15, 6, true,
   '{o&m manager,om manager,o & m manager,o&m head,om head,operations manager,maintenance manager}',
   '{solar,o&m,plant,generation,pr,cuf,availability,team,client,scada,spares,amc,budget,preventive maintenance,dgr,inverter,transformer}',
   '{b.tech,b.e,diploma,electrical,eee,engineering}'),
  ('Procurement (Technical)', 25, 2, true,
   '{procurement,purchase,purchasing,buyer,procurement engineer,purchase engineer,vendor development}',
   '{procurement,purchase order,po,vendor,rfq,quotation,negotiation,boq,technical evaluation,comparative statement,sap,erp,module,inverter,cable,structure,solar}',
   '{b.tech,b.e,diploma,electrical,mechanical,mba,engineering}'),
  ('Cluster Engineer', 28, 3, true,
   '{cluster engineer,cluster in-charge,cluster incharge,cluster head}',
   '{solar,o&m,multiple sites,cluster,plant,inverter,scada,generation,pr,dgr,breakdown,preventive maintenance,team,travel,transformer}',
   '{b.tech,b.e,diploma,electrical,eee,engineering}'),
  ('Site Technician', 38, 1, true,
   '{site technician,field technician,site tech,plant technician}',
   '{solar,inverter,module,acdb,dcdb,ht,lt,transformer,earthing,multimeter,wiring,breakdown,preventive maintenance,cleaning,electrical}',
   '{iti,diploma,electrician,electrical,wireman,10th,12th}'),
  ('MIS Executive', 65, 1, false,
   '{mis executive,mis,mis analyst,data analyst,reporting executive,mis coordinator}',
   '{mis,excel,advanced excel,vlookup,pivot,dashboard,power bi,google sheets,report,dgr,generation report,data entry,data analysis}',
   '{b.com,bca,b.sc,graduate,mba,b.tech}'),
  ('HR Recruiter', 68, 1, false,
   '{hr recruiter,recruiter,talent acquisition,recruitment executive,recruitment,hiring executive}',
   '{recruitment,sourcing,screening,naukri,linkedin,job portal,interview,onboarding,joining,hr,excel,bulk hiring}',
   '{mba,bba,graduate,hr,human resource}')
on conflict (name) do nothing;
