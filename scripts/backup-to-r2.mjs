// Nightly database backup into the R2 bucket (the Supabase free plan keeps
// no backups). Run by .github/workflows/db-backup.yml; see docs/R2_STORAGE.md.
//
//   SUPABASE_DB_URL=postgresql://... node scripts/backup-to-r2.mjs
//
// Dumps the schemas the Suite uses (public, app, auth: the users and their
// logins) with pg_dump, gzips it and stores it as
// backups/db/diwakar-suite-<date>.sql.gz. The worker never serves backups/.
// Restore: gunzip, then  psql "<connection string>" -f <file>.sql
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { r2Client } from './lib/r2.mjs';

const url = process.env.SUPABASE_DB_URL;
if (!url) { console.error('Missing SUPABASE_DB_URL (Supabase → Connect → Session pooler).'); process.exit(1); }
const r2 = r2Client();

console.log('Dumping the database…');
const sql = execFileSync('pg_dump', [url, '--no-owner', '--no-privileges', '--schema=public', '--schema=app', '--schema=auth'],
  { maxBuffer: 2 * 1024 * 1024 * 1024 });
const gz = gzipSync(sql, { level: 9 });
const key = `backups/db/diwakar-suite-${new Date().toISOString().slice(0, 10)}.sql.gz`;
const res = await r2('PUT', key, gz, { 'content-type': 'application/gzip' });
if (!res.ok) { console.error(`R2 PUT ${res.status} ${await res.text()}`); process.exit(1); }
console.log(`Saved ${key}: ${(sql.length / 1048576).toFixed(1)} MB, ${(gz.length / 1048576).toFixed(1)} MB gzipped.`);
