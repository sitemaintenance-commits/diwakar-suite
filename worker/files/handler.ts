// /api/files/* -- the Suite's files in a Cloudflare R2 bucket, in place of
// Supabase Storage (docs/R2_STORAGE.md). Every call carries the signed-in
// user's Supabase token; before each read, upload or delete the worker asks
// the database, as that user, public.file_access(bucket, path, op) -- the
// same rules as the storage policies. Short-lived signed links (for opening
// a file in a tab, an <img>, or a 7-day "send by link") are signed here with
// FILES_SIGNING_KEY and need no token.
//
//   POST /api/files/upload?bucket=&path=     body = the file  → { path }
//   GET  /api/files/download?bucket=&path=                    → the file
//   POST /api/files/remove   { bucket, paths: [] }            → { removed: [] }
//   POST /api/files/sign     { bucket, path, expiresIn, download? } → { signedUrl }
//   GET  /api/files/get?b=&p=&e=&d=&s=       (a signed link)  → the file

export interface R2ObjectLike {
  key: string;
  size: number;
  httpMetadata?: { contentType?: string };
  customMetadata?: Record<string, string>;
  body?: ReadableStream | null;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}
export interface R2BucketLike {
  head(key: string): Promise<R2ObjectLike | null>;
  get(key: string): Promise<R2ObjectLike | null>;
  put(key: string, value: ArrayBuffer, options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}
export interface FilesEnv {
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  FILES?: R2BucketLike;
  FILES_SIGNING_KEY?: string;
}
type Op = 'read' | 'write' | 'delete';
/** Asks public.file_access as the user. null: the token was refused. */
export type AccessCheck = (token: string, bucket: string, path: string, op: Op, owner: string | null) => Promise<boolean | null>;

/** Each bucket's size limit and allowed types (as the Supabase buckets had). */
export const BUCKETS: Record<string, { maxBytes: number; types: RegExp | null }> = {
  avatars: { maxBytes: 2 * 1024 * 1024, types: /^image\/(png|jpeg|webp)$/ },
  documents: { maxBytes: 50 * 1024 * 1024, types: null },
  'tender-analysis': { maxBytes: 50_000_000, types: /^application\/pdf$/ },
};
const MAX_SIGN_SECONDS = 7 * 24 * 3600;
/** Never shown in the browser, always saved: types that could run script. */
const RISKY_TYPES = /^(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml|application\/javascript|text\/javascript)/i;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const fail = (status: number, message: string) => json({ error: message, message, statusCode: String(status) }, status);

const validPath = (p: unknown): p is string =>
  typeof p === 'string' && p.length > 0 && p.length <= 1024 && !/(^\/|\/\/|\\|(^|\/)\.\.?(\/|$)|[\u0000-\u001f])/.test(p);

function bearer(request: Request) {
  const m = (request.headers.get('authorization') ?? '').match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}
/** The user id inside a token the database has just accepted. */
function userOf(token: string): string | null {
  try {
    const part = token.split('.')[1];
    const pad = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4);
    return (JSON.parse(atob(pad)) as { sub?: string }).sub ?? null;
  } catch {
    return null;
  }
}

/** The real check: PostgREST, with the user's own token, so row-level security applies. */
export function makeAccessCheck(env: FilesEnv, fetchFn: typeof fetch = fetch): AccessCheck {
  return async (token, bucket, path, op, owner) => {
    const res = await fetchFn(`${env.SUPABASE_URL}/rest/v1/rpc/file_access`, {
      method: 'POST',
      headers: { apikey: env.SUPABASE_ANON_KEY ?? '', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_bucket: bucket, p_path: path, p_op: op, p_owner: owner }),
    });
    if (res.status === 401 || res.status === 403) return null;
    if (!res.ok) throw new Error(`file_access: ${res.status} ${(await res.text()).slice(0, 200)}`);
    return (await res.json()) === true;
  };
}

// ------------------------------------------------------------ signing
const enc = new TextEncoder();
async function hmac(key: string, data: string) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const signed = (b: string, p: string, e: number, d: string) => `${b}\n${p}\n${e}\n${d}`;
function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function fileResponse(obj: R2ObjectLike, downloadName: string | null, cache: string) {
  const type = obj.httpMetadata?.contentType || 'application/octet-stream';
  const name = downloadName || obj.key.split('/').pop() || 'file';
  const attach = downloadName !== null || RISKY_TYPES.test(type);
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return new Response(obj.body ?? null, {
    headers: {
      'Content-Type': attach && RISKY_TYPES.test(type) ? 'application/octet-stream' : type,
      'Content-Length': String(obj.size),
      'Content-Disposition': `${attach ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': cache,
      'Referrer-Policy': 'no-referrer',
    },
  });
}

// ------------------------------------------------------------ handler
export async function handleFiles(request: Request, env: FilesEnv, deps: { access: AccessCheck; now?: () => number }): Promise<Response> {
  const url = new URL(request.url);
  const action = url.pathname.replace(/^\/api\/files\/?/, '');
  const now = () => (deps.now ? deps.now() : Date.now());
  if (!env.FILES) return fail(503, 'File storage (R2) is not connected to the worker.');
  const R2 = env.FILES;

  try {
    // A signed link: no token, the signature is the permission.
    if (action === 'get' && request.method === 'GET') {
      const b = url.searchParams.get('b') ?? '';
      const p = url.searchParams.get('p') ?? '';
      const e = Number(url.searchParams.get('e'));
      const d = url.searchParams.get('d') ?? '';
      const s = url.searchParams.get('s') ?? '';
      if (!env.FILES_SIGNING_KEY) return fail(503, 'FILES_SIGNING_KEY is not set on the worker.');
      if (!BUCKETS[b] || !validPath(p) || !Number.isFinite(e) || !s) return fail(400, 'Invalid link.');
      if (!sameText(s, await hmac(env.FILES_SIGNING_KEY, signed(b, p, e, d)))) return fail(403, 'Invalid link.');
      if (e * 1000 < now()) return fail(410, 'This link has expired.');
      const obj = await R2.get(`${b}/${p}`);
      if (!obj) return fail(404, 'Object not found');
      return fileResponse(obj, d || null, 'private, max-age=300');
    }

    const token = bearer(request);
    if (!token) return fail(401, 'Sign in first.');

    if (action === 'upload' && request.method === 'POST') {
      const bucket = url.searchParams.get('bucket') ?? '';
      const path = url.searchParams.get('path') ?? '';
      const rules = BUCKETS[bucket];
      if (!rules || !validPath(path)) return fail(400, 'Invalid bucket or path.');
      const type = (request.headers.get('content-type') ?? 'application/octet-stream').split(';')[0].trim().toLowerCase();
      if (rules.types && !rules.types.test(type)) return fail(415, `This file type (${type}) is not allowed here.`);
      const declared = Number(request.headers.get('content-length') ?? 0);
      if (declared > rules.maxBytes) return fail(413, 'The file is too large.');
      const allowed = await deps.access(token, bucket, path, 'write', null);
      if (allowed === null) return fail(401, 'Your session has ended. Sign in again.');
      if (!allowed) return fail(403, 'new row violates row-level security policy: you may not upload here.');
      if (await R2.head(`${bucket}/${path}`)) return fail(409, 'The resource already exists');
      const body = await request.arrayBuffer();
      if (body.byteLength > rules.maxBytes) return fail(413, 'The file is too large.');
      await R2.put(`${bucket}/${path}`, body, { httpMetadata: { contentType: type }, customMetadata: { owner: userOf(token) ?? '' } });
      return json({ path, fullPath: `${bucket}/${path}` });
    }

    if (action === 'download' && request.method === 'GET') {
      const bucket = url.searchParams.get('bucket') ?? '';
      const path = url.searchParams.get('path') ?? '';
      if (!BUCKETS[bucket] || !validPath(path)) return fail(400, 'Invalid bucket or path.');
      const allowed = await deps.access(token, bucket, path, 'read', null);
      if (allowed === null) return fail(401, 'Your session has ended. Sign in again.');
      if (!allowed) return fail(404, 'Object not found');   // like Storage: no hint that it exists
      const obj = await R2.get(`${bucket}/${path}`);
      if (!obj) return fail(404, 'Object not found');
      return fileResponse(obj, null, 'no-store');
    }

    if (request.method !== 'POST') return fail(405, 'Use POST.');
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) return fail(400, 'The request is not JSON.');
    const bucket = typeof body.bucket === 'string' ? body.bucket : '';
    if (!BUCKETS[bucket]) return fail(400, 'Invalid bucket.');

    if (action === 'remove') {
      const paths = Array.isArray(body.paths) ? body.paths.filter(validPath).slice(0, 100) : [];
      const removed: string[] = [];
      for (const path of paths) {
        const head = await R2.head(`${bucket}/${path}`);
        if (!head) continue;
        const owner = head.customMetadata?.owner || null;
        const allowed = await deps.access(token, bucket, path, 'delete', owner);
        if (allowed === null) return fail(401, 'Your session has ended. Sign in again.');
        if (allowed) { await R2.delete(`${bucket}/${path}`); removed.push(path); }
      }
      return json({ removed });
    }

    if (action === 'sign') {
      const path = body.path;
      if (!validPath(path)) return fail(400, 'Invalid path.');
      if (!env.FILES_SIGNING_KEY) return fail(503, 'FILES_SIGNING_KEY is not set on the worker.');
      const seconds = Math.min(Math.max(Math.floor(Number(body.expiresIn) || 60), 10), MAX_SIGN_SECONDS);
      const allowed = await deps.access(token, bucket, path, 'read', null);
      if (allowed === null) return fail(401, 'Your session has ended. Sign in again.');
      if (!allowed) return fail(404, 'Object not found');
      if (!(await R2.head(`${bucket}/${path}`))) return fail(404, 'Object not found');
      const d = body.download === true ? (path.split('/').pop() ?? 'file') : typeof body.download === 'string' ? body.download.slice(0, 200) : '';
      const e = Math.floor(now() / 1000) + seconds;
      const s = await hmac(env.FILES_SIGNING_KEY, signed(bucket, path, e, d));
      const q = new URLSearchParams({ b: bucket, p: path, e: String(e), ...(d ? { d } : {}), s });
      return json({ signedUrl: `${url.origin}/api/files/get?${q}` });
    }

    return fail(404, 'Not found.');
  } catch (e) {
    console.error('files', e);
    return fail(500, String(e instanceof Error ? e.message : e).slice(0, 300));
  }
}
