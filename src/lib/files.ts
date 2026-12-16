// The Suite's files: Supabase Storage, or Cloudflare R2 through the Suite's
// worker (/api/files/*, docs/R2_STORAGE.md). Chosen when the app is built:
// VITE_FILE_STORAGE=r2 for R2, anything else (or unset) for Supabase Storage.
// The calls and answers are the same as supabase.storage.from(bucket).
import { supabase } from '@/lib/supabase';

export const FILE_STORAGE: 'r2' | 'supabase' = import.meta.env.VITE_FILE_STORAGE === 'r2' ? 'r2' : 'supabase';

type Result<T> = { data: T; error: null } | { data: null; error: Error };
const ok = <T,>(data: T): Result<T> => ({ data, error: null });
const failed = <T,>(e: unknown): Result<T> => ({ data: null, error: e instanceof Error ? e : new Error(String(e)) });

async function token() {
  const { data } = await supabase.auth.getSession();
  const t = data.session?.access_token;
  if (!t) throw new Error('Sign in first.');
  return t;
}
async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(`/api/files/${path}`, { ...init, headers: { Authorization: `Bearer ${await token()}`, ...(init.headers ?? {}) } });
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { message?: string } | null;
    throw new Error(body?.message || `File storage answered ${res.status}.`);
  }
  return res;
}
const q = (bucket: string, path: string) => `bucket=${encodeURIComponent(bucket)}&path=${encodeURIComponent(path)}`;

function r2(bucket: string) {
  return {
    async upload(path: string, file: Blob, opts?: { contentType?: string; upsert?: boolean }): Promise<Result<{ path: string }>> {
      try {
        const type = opts?.contentType || file.type || 'application/octet-stream';
        const res = await api(`upload?${q(bucket, path)}`, { method: 'POST', body: file, headers: { 'Content-Type': type } });
        return ok({ path: (await res.json()).path as string });
      } catch (e) { return failed(e); }
    },
    async download(path: string): Promise<Result<Blob>> {
      try { return ok(await (await api(`download?${q(bucket, path)}`)).blob()); } catch (e) { return failed(e); }
    },
    async remove(paths: string[]): Promise<Result<{ name: string }[]>> {
      try {
        const res = await api('remove', { method: 'POST', body: JSON.stringify({ bucket, paths }), headers: { 'Content-Type': 'application/json' } });
        return ok(((await res.json()).removed as string[]).map((name) => ({ name })));
      } catch (e) { return failed(e); }
    },
    async createSignedUrl(path: string, expiresIn: number, opts?: { download?: string | boolean }): Promise<Result<{ signedUrl: string }>> {
      try {
        const res = await api('sign', { method: 'POST', body: JSON.stringify({ bucket, path, expiresIn, download: opts?.download ?? null }), headers: { 'Content-Type': 'application/json' } });
        // On the address the user is on (suite.diwakarsolar.com or the workers.dev one).
        const signed = new URL((await res.json()).signedUrl as string, window.location.origin);
        return ok({ signedUrl: `${window.location.origin}${signed.pathname}${signed.search}` });
      } catch (e) { return failed(e); }
    },
  };
}

function supa(bucket: string) {
  const s = () => supabase.storage.from(bucket);
  return {
    async upload(path: string, file: Blob, opts?: { contentType?: string; upsert?: boolean }): Promise<Result<{ path: string }>> {
      const { data, error } = await s().upload(path, file, opts);
      return error ? failed(error) : ok({ path: data.path });
    },
    async download(path: string): Promise<Result<Blob>> {
      const { data, error } = await s().download(path);
      return error ? failed(error) : ok(data);
    },
    async remove(paths: string[]): Promise<Result<{ name: string }[]>> {
      const { data, error } = await s().remove(paths);
      return error ? failed(error) : ok((data ?? []).map((o) => ({ name: o.name })));
    },
    async createSignedUrl(path: string, expiresIn: number, opts?: { download?: string | boolean }): Promise<Result<{ signedUrl: string }>> {
      const { data, error } = await s().createSignedUrl(path, expiresIn, opts);
      return error ? failed(error) : ok({ signedUrl: data.signedUrl });
    },
  };
}

/** files.from('documents').upload(...) -- like supabase.storage.from(). */
export const files = { from: (bucket: string) => (FILE_STORAGE === 'r2' ? r2(bucket) : supa(bucket)) };
