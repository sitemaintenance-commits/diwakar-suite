-- =====================================================================
-- FILES IN CLOUDFLARE R2: WHO MAY READ, UPLOAD OR DELETE WHICH FILE
--
-- The files (avatars, documents, tender-analysis PDFs) can live in a
-- Cloudflare R2 bucket in place of Supabase Storage (docs/R2_STORAGE.md).
-- The Suite's worker (/api/files/*) asks this function, AS THE SIGNED-IN
-- USER, before every read, upload or delete. It applies exactly the rules
-- of the storage.objects policies, which stay in place for Supabase Storage:
--
--   avatars          read: any active user · write/delete: own folder, or
--                    Users EDIT
--   documents        read: a document row the user can see, or an approval
--                    file of a request they can see
--                    upload: CREATE / EDIT of the folder's module, or VIEW
--                    for a section library; never a blocked file type
--                    delete: DELETE / EDIT of the module, Documents DELETE,
--                    the uploader, or a file no record points to any more
--   tender-analysis  own folder, with Tenders CREATE or EDIT (delete: own
--                    folder)
-- =====================================================================

/** The folders of a path, like storage.foldername(): 'a/b/c.pdf' -> {a,b}. */
create or replace function app.path_folders(p_path text)
returns text[]
language sql immutable
set search_path = ''
as $$
  select (string_to_array(p_path, '/'))[1:greatest(coalesce(array_length(string_to_array(p_path, '/'), 1), 0) - 1, 0)];
$$;

/** Whether any record still points to a file in the documents bucket. */
create or replace function app.file_is_referenced(p_path text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.documents where storage_path = p_path)
      or exists (select 1 from public.approval_document_versions where storage_path = p_path);
$$;
revoke execute on function app.file_is_referenced(text) from public, anon;
grant execute on function app.file_is_referenced(text) to authenticated;

/**
 * May the signed-in user do p_op ('read' | 'write' | 'delete') on the file
 * p_path of bucket p_bucket? p_owner: who uploaded it (the worker keeps it
 * with the file), for the uploader's own delete.
 */
create or replace function public.file_access(p_bucket text, p_path text, p_op text, p_owner uuid default null)
returns boolean
language plpgsql stable
set search_path = ''
as $$
declare
  f text[] := app.path_folders(p_path);
  me uuid := auth.uid();
begin
  if me is null or not app.is_active_user() then return false; end if;
  -- Plain relative paths only.
  if p_path is null or p_path = '' or length(p_path) > 1024 or p_path ~ '(^/|//|\\|(^|/)\.\.?(/|$)|[[:cntrl:]])' then
    return false;
  end if;
  if p_op not in ('read', 'write', 'delete') then return false; end if;

  if p_bucket = 'avatars' then
    if p_op = 'read' then return true; end if;
    return coalesce(f[1] = me::text, false) or app.has_perm('admin.users', 'edit');

  elsif p_bucket = 'documents' then
    if p_op = 'read' then
      -- The row is read under its own row-level security, as the user.
      return coalesce(exists (select 1 from public.documents d where d.storage_path = p_path)
          or app.can_read_approval_file(p_path), false);
    elsif p_op = 'write' then
      return coalesce(not app.is_blocked_file(p_path)
         and f[1] is not null
         and (app.has_perm(f[1], 'create') or app.has_perm(f[1], 'edit')
              or (coalesce(f[2] = 'section', false) and (app.has_perm(f[1], 'view') or app.has_perm('documents', 'view')))), false);
    else
      return coalesce((f[1] is not null and (app.has_perm(f[1], 'delete') or app.has_perm(f[1], 'edit'))), false)
          or app.has_perm('documents', 'delete')
          or coalesce(p_owner = me, false)
          -- A file left behind by a record that is already deleted (or a
          -- failed save): its path is a random id nobody else knows.
          or not app.file_is_referenced(p_path);
    end if;

  elsif p_bucket = 'tender-analysis' then
    if f[1] is distinct from me::text then return false; end if;
    if p_op = 'delete' then return true; end if;
    return coalesce(public.has_permission('crm.tenders', 'create') or public.has_permission('crm.tenders', 'edit'), false);
  end if;

  return false;
end;
$$;
revoke execute on function public.file_access(text, text, text, uuid) from public, anon;
grant execute on function public.file_access(text, text, text, uuid) to authenticated;
