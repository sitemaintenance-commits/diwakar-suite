// Copies every file from Supabase Storage (buckets avatars, documents,
// tender-analysis) into the Cloudflare R2 bucket the Suite's worker serves
// (/api/files/*). Safe to run again: a file already in R2 is skipped.
// Nothing is deleted from Supabase. See docs/R2_STORAGE.md.
//
//   node scripts/storage-to-r2.mjs            copy
//   node scripts/storage-to-r2.mjs --dry-run  only count what would be copied
//
// Environment:
//   SUPABASE_URL                 https://<project>.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY    Supabase → Settings → API keys (service_role / secret)
//   R2_ACCOUNT_ID                Cloudflare → R2 → Account details
//   R2_ACCESS_KEY_ID             an R2 API token with Object Read & Write on the bucket
//   R2_SECRET_ACCESS_KEY
//   R2_BUCKET                    default diwakar-suite-files
import { r2Client, encPath } from './lib/r2.mjs';

const BUCKETS = ['avatars', 'documents', 'tender-analysis'];
const DRY = process.argv.includes('--dry-run');
const env = (k, d) => {
  const v = process.env[k] ?? d;
  if (!v) { console.error(`Missing ${k}. See docs/R2_STORAGE.md.`); process.exit(1); }
  return v;
};
const SUPABASE_URL = env('SUPABASE_URL').replace(/\/$/, '');
const SERVICE_KEY = env('SUPABASE_SERVICE_ROLE_KEY');

// ------------------------------------------------------------ Supabase
const sb = (path, init = {}) => fetch(`${SUPABASE_URL}/storage/v1/${path}`, {
  ...init, headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, ...(init.headers ?? {}) },
});

/** Every file in a bucket (folders walked), with its type and uploader. */
async function listAll(bucket, prefix = '') {
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const res = await sb(`object/list/${bucket}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }),
    });
    if (!res.ok) throw new Error(`list ${bucket}/${prefix}: ${res.status} ${await res.text()}`);
    const items = await res.json();
    for (const it of items) {
      const path = prefix ? `${prefix}/${it.name}` : it.name;
      if (it.id === null) out.push(...await listAll(bucket, path));             // a folder
      else if (it.name !== '.emptyFolderPlaceholder') out.push({ path, type: it.metadata?.mimetype, size: it.metadata?.size, owner: it.owner_id ?? it.owner ?? '' });
    }
    if (items.length < 1000) return out;
  }
}

const signed = r2Client();

// ------------------------------------------------------------ copy
let copied = 0, skipped = 0, failed = 0, bytes = 0;
for (const bucket of BUCKETS) {
  let list;
  try { list = await listAll(bucket); }
  catch (e) { console.warn(`! ${bucket}: ${e.message}`); continue; }
  console.log(`\n${bucket}: ${list.length} files`);
  for (const f of list) {
    const key = `${bucket}/${f.path}`;
    try {
      const head = await signed('HEAD', key);
      if (head.status === 200) { skipped++; continue; }
      if (head.status !== 404) throw new Error(`R2 HEAD ${head.status}`);
      if (DRY) { copied++; bytes += Number(f.size ?? 0); console.log(`  would copy ${key}`); continue; }
      const dl = await sb(`object/${bucket}/${encPath(f.path)}`);
      if (!dl.ok) throw new Error(`download ${dl.status}`);
      const body = Buffer.from(await dl.arrayBuffer());
      const put = await signed('PUT', key, body, {
        'content-type': f.type || dl.headers.get('content-type') || 'application/octet-stream',
        ...(f.owner ? { 'x-amz-meta-owner': f.owner } : {}),
      });
      if (!put.ok) throw new Error(`R2 PUT ${put.status} ${(await put.text()).slice(0, 200)}`);
      copied++; bytes += body.length;
      console.log(`  copied ${key} (${(body.length / 1024).toFixed(0)} KB)`);
    } catch (e) {
      failed++;
      console.warn(`  ! ${key}: ${e.message}`);
    }
  }
}
console.log(`\n${DRY ? 'Would copy' : 'Copied'} ${copied} files (${(bytes / 1048576).toFixed(1)} MB), ${skipped} already in R2, ${failed} failed.`);
if (failed) process.exit(1);
