// node --test worker/files/files.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleFiles, type AccessCheck, type FilesEnv, type R2BucketLike, type R2ObjectLike } from './handler.ts';

function fakeR2() {
  const store = new Map<string, { data: ArrayBuffer; type?: string; meta?: Record<string, string> }>();
  const obj = (key: string): R2ObjectLike | null => {
    const o = store.get(key);
    return o ? { key, size: o.data.byteLength, httpMetadata: { contentType: o.type }, customMetadata: o.meta,
      body: new Response(o.data).body } : null;
  };
  const r2: R2BucketLike = {
    head: async (k) => obj(k),
    get: async (k) => obj(k),
    put: async (k, v, o) => { store.set(k, { data: v, type: o?.httpMetadata?.contentType, meta: o?.customMetadata }); },
    delete: async (k) => { for (const x of [k].flat()) store.delete(x); },
  };
  return { r2, store };
}
// A token whose payload says sub = u1 (the database would have checked it).
const TOKEN = `x.${Buffer.from(JSON.stringify({ sub: 'u1' })).toString('base64url')}.y`;
const BASE = 'https://suite.diwakarsolar.com/api/files/';

function setup(rules: (bucket: string, path: string, op: string, owner: string | null) => boolean | null = () => true) {
  const { r2, store } = fakeR2();
  const asked: string[] = [];
  const access: AccessCheck = async (_t, b, p, op, owner) => { asked.push(`${op} ${b}/${p}${owner ? ` by ${owner}` : ''}`); return rules(b, p, op, owner); };
  const env: FilesEnv = { FILES: r2, FILES_SIGNING_KEY: 'signing-key-0123456789abcdef0123456789', SUPABASE_URL: 'https://x.supabase.co' };
  let clock = Date.parse('2026-12-16T10:00:00Z');
  const call = (path: string, init: RequestInit = {}, token: string | null = TOKEN) =>
    handleFiles(new Request(BASE + path, { ...init, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } }), env,
      { access, now: () => clock });
  return { call, store, asked, env, tick: (ms: number) => { clock += ms; } };
}
const upload = (path: string, body: string, type = 'application/pdf', bucket = 'documents') =>
  ({ path: `upload?bucket=${bucket}&path=${encodeURIComponent(path)}`, init: { method: 'POST', body, headers: { 'Content-Type': type } } });

test('upload, download and remove, each checked as the user', async () => {
  const s = setup();
  const u = upload('crm.tenders/t1/abc-nit.pdf', '%PDF-1.4 hello');
  const r = await s.call(u.path, u.init);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).path, 'crm.tenders/t1/abc-nit.pdf');
  assert.equal(s.store.get('documents/crm.tenders/t1/abc-nit.pdf')?.meta?.owner, 'u1');   // the uploader is kept
  const d = await s.call('download?bucket=documents&path=crm.tenders/t1/abc-nit.pdf');
  assert.equal(d.status, 200);
  assert.equal(await d.text(), '%PDF-1.4 hello');
  assert.equal(d.headers.get('content-type'), 'application/pdf');
  const rm = await s.call('remove', { method: 'POST', body: JSON.stringify({ bucket: 'documents', paths: ['crm.tenders/t1/abc-nit.pdf'] }) });
  assert.deepEqual(await rm.json(), { removed: ['crm.tenders/t1/abc-nit.pdf'] });
  assert.equal(s.store.size, 0);
  assert.deepEqual(s.asked, ['write documents/crm.tenders/t1/abc-nit.pdf', 'read documents/crm.tenders/t1/abc-nit.pdf', 'delete documents/crm.tenders/t1/abc-nit.pdf by u1']);
});

test('no token, refused token, refused by the rules', async () => {
  const s = setup((_b, _p, op) => (op === 'read' ? null : false));
  assert.equal((await s.call('download?bucket=documents&path=a/b.pdf', {}, null)).status, 401);
  assert.equal((await s.call('download?bucket=documents&path=a/b.pdf')).status, 401);    // the database refused the token
  const u = upload('a/b.pdf', 'x');
  assert.equal((await s.call(u.path, u.init)).status, 403);
  assert.equal(s.store.size, 0);
});

test('a file the user may not read looks like a missing one', async () => {
  const s = setup((_b, _p, op) => op === 'write');
  const u = upload('a/secret.pdf', 'x');
  await s.call(u.path, u.init);
  assert.equal((await s.call('download?bucket=documents&path=a/secret.pdf')).status, 404);
  const sig = await s.call('sign', { method: 'POST', body: JSON.stringify({ bucket: 'documents', path: 'a/secret.pdf', expiresIn: 60 }) });
  assert.equal(sig.status, 404);
});

test('bucket rules: size, type, no overwrite, safe paths', async () => {
  const s = setup();
  const png = upload('u1/me.png', 'x', 'image/png', 'avatars');
  assert.equal((await s.call(png.path, png.init)).status, 200);
  assert.equal((await s.call(png.path, png.init)).status, 409);   // never overwritten
  const gif = upload('u1/me.gif', 'x', 'image/gif', 'avatars');
  assert.equal((await s.call(gif.path, gif.init)).status, 415);
  const big = upload('u1/big.png', 'x'.repeat(2 * 1024 * 1024 + 1), 'image/png', 'avatars');
  assert.equal((await s.call(big.path, big.init)).status, 413);
  const word = upload('u1/x/rfs.docx', 'x', 'application/msword', 'tender-analysis');
  assert.equal((await s.call(word.path, word.init)).status, 415);
  for (const bad of ['../x.pdf', 'a/../b.pdf', '/a.pdf', 'a//b.pdf', 'a\\b.pdf']) {
    const u = upload(bad, 'x');
    assert.equal((await s.call(u.path, u.init)).status, 400, bad);
  }
  const other = upload('a/b.pdf', 'x', 'application/pdf', 'secrets');
  assert.equal((await s.call(other.path, other.init)).status, 400);
  assert.equal(s.asked.length, 3);    // wrong type, path or bucket never reach the database
});

test('signed links: open without a token, expire, cannot be altered', async () => {
  const s = setup();
  const u = upload('crm.tenders/t1/nit.pdf', '%PDF');
  await s.call(u.path, u.init);
  const res = await s.call('sign', { method: 'POST', body: JSON.stringify({ bucket: 'documents', path: 'crm.tenders/t1/nit.pdf', expiresIn: 120, download: 'NIT 114.pdf' }) });
  const { signedUrl } = await res.json();
  assert.match(signedUrl, /^https:\/\/suite\.diwakarsolar\.com\/api\/files\/get\?/);
  const link = signedUrl.replace(BASE, '');
  const open = await s.call(link, {}, null);
  assert.equal(open.status, 200);
  assert.match(open.headers.get('content-disposition')!, /^attachment; filename="NIT 114.pdf"/);
  assert.equal((await s.call(link.replace('nit.pdf', 'other.pdf'), {}, null)).status, 403);   // another file, same signature
  assert.equal((await s.call(link.replace(/e=\d+/, 'e=9999999999'), {}, null)).status, 403);  // longer life
  s.tick(121_000);
  assert.equal((await s.call(link, {}, null)).status, 410);
});

test('signed links last at most 7 days; a preview opens inline, HTML never does', async () => {
  const s = setup();
  const u = upload('documents/section/page.html', '<script>alert(1)</script>', 'text/html');
  await s.call(u.path, u.init);
  const res = await s.call('sign', { method: 'POST', body: JSON.stringify({ bucket: 'documents', path: 'documents/section/page.html', expiresIn: 90 * 24 * 3600 }) });
  const url = new URL((await res.json()).signedUrl);
  assert.equal(Number(url.searchParams.get('e')) - Date.parse('2026-12-16T10:00:00Z') / 1000, 7 * 24 * 3600);
  const open = await s.call(url.href.replace(BASE, ''), {}, null);
  assert.match(open.headers.get('content-disposition')!, /^attachment/);
  assert.equal(open.headers.get('content-type'), 'application/octet-stream');
  const pdf = upload('a/view.pdf', '%PDF');
  await s.call(pdf.path, pdf.init);
  const v = await s.call('sign', { method: 'POST', body: JSON.stringify({ bucket: 'documents', path: 'a/view.pdf', expiresIn: 60 }) });
  const shown = await s.call((await v.json()).signedUrl.replace(BASE, ''), {}, null);
  assert.match(shown.headers.get('content-disposition')!, /^inline/);
});

test('remove only deletes what the rules allow, and passes the uploader', async () => {
  const s = setup((_b, p, op, owner) => op !== 'delete' || p.startsWith('mine/') || owner === 'u1');
  for (const p of ['mine/a.pdf', 'theirs/b.pdf']) { const u = upload(p, 'x'); await s.call(u.path, u.init); }
  s.store.get('documents/theirs/b.pdf')!.meta = { owner: 'u2' };
  const rm = await s.call('remove', { method: 'POST', body: JSON.stringify({ bucket: 'documents', paths: ['mine/a.pdf', 'theirs/b.pdf', 'gone/c.pdf'] }) });
  assert.deepEqual((await rm.json()).removed, ['mine/a.pdf']);
  assert.ok(s.store.has('documents/theirs/b.pdf'));
});

test('without the R2 binding or the signing key, a clear message', async () => {
  const s = setup();
  delete s.env.FILES_SIGNING_KEY;
  const u = upload('a/x.pdf', 'x');
  await s.call(u.path, u.init);
  assert.equal((await s.call('sign', { method: 'POST', body: JSON.stringify({ bucket: 'documents', path: 'a/x.pdf' }) })).status, 503);
  delete s.env.FILES;
  assert.equal((await s.call('download?bucket=documents&path=a/x.pdf')).status, 503);
});
