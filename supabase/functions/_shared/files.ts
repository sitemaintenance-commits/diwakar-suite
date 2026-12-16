// The Suite's files from an Edge Function: Supabase Storage, or Cloudflare R2
// through the Suite's worker (/api/files/*, docs/R2_STORAGE.md), always as
// the signed-in caller so the same file rules apply.
//
// Secrets: FILE_STORAGE = "r2" to use R2, and SUITE_FILES_URL = the Suite's
// address, e.g. https://suite.diwakarsolar.com. Without them: Supabase Storage.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

type Result<T> = { data: T; error: null } | { data: null; error: Error };
interface Store {
  upload(path: string, body: Blob | ArrayBuffer | Uint8Array, opts?: { contentType?: string }): Promise<Result<{ path: string }>>;
  download(path: string): Promise<Result<Blob>>;
}

const auth = new WeakMap<SupabaseClient, string>();
/** Remember the caller's Authorization header with their client. */
export function bindFiles(caller: SupabaseClient, authHeader: string) {
  auth.set(caller, authHeader);
  return caller;
}

function r2(base: string, authHeader: string, bucket: string): Store {
  const q = (path: string) => `bucket=${encodeURIComponent(bucket)}&path=${encodeURIComponent(path)}`;
  const call = async (url: string, init: RequestInit = {}) => {
    const res = await fetch(`${base.replace(/\/$/, '')}/api/files/${url}`, { ...init, headers: { Authorization: authHeader, ...(init.headers ?? {}) } });
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { message?: string } | null;
      throw new Error(body?.message || `File storage answered ${res.status}.`);
    }
    return res;
  };
  return {
    async upload(path, body, opts) {
      try {
        const res = await call(`upload?${q(path)}`, { method: 'POST', body: body as BodyInit, headers: { 'Content-Type': opts?.contentType || 'application/octet-stream' } });
        return { data: { path: (await res.json()).path }, error: null };
      } catch (e) { return { data: null, error: e instanceof Error ? e : new Error(String(e)) }; }
    },
    async download(path) {
      try { return { data: await (await call(`download?${q(path)}`)).blob(), error: null }; }
      catch (e) { return { data: null, error: e instanceof Error ? e : new Error(String(e)) }; }
    },
  };
}

/** filesFor(caller).from('documents').download(path) -- like caller.storage.from(). */
export function filesFor(caller: SupabaseClient) {
  const base = Deno.env.get('SUITE_FILES_URL');
  const header = auth.get(caller);
  return {
    from(bucket: string): Store {
      if (Deno.env.get('FILE_STORAGE') === 'r2') {
        if (!base || !header) throw new Error('File storage is set to R2, but SUITE_FILES_URL is not set on the function.');
        return r2(base, header, bucket);
      }
      return caller.storage.from(bucket) as unknown as Store;
    },
  };
}
