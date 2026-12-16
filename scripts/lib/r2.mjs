// Minimal Cloudflare R2 client (S3 API, AWS Signature V4) for the scripts:
// no extra packages. Environment: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
// R2_SECRET_ACCESS_KEY, R2_BUCKET (default diwakar-suite-files).
import { createHash, createHmac } from 'node:crypto';

const need = (k, d) => {
  const v = process.env[k] ?? d;
  if (!v) { console.error(`Missing ${k}. See docs/R2_STORAGE.md.`); process.exit(1); }
  return v;
};
const sha = (d) => createHash('sha256').update(d).digest('hex');
const hm = (k, d) => createHmac('sha256', k).update(d).digest();
/** Encode each path segment as S3 expects (RFC 3986). */
export const encPath = (p) => p.split('/').map((s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');

export function r2Client() {
  const ACCOUNT = need('R2_ACCOUNT_ID');
  const AK = need('R2_ACCESS_KEY_ID');
  const SK = need('R2_SECRET_ACCESS_KEY');
  const BUCKET = need('R2_BUCKET', 'diwakar-suite-files');
  const HOST = `${ACCOUNT}.r2.cloudflarestorage.com`;
  /** A signed request for one object: r2('PUT', 'documents/a/b.pdf', body, { 'content-type': 'application/pdf' }). */
  return function r2(method, key, body, extra = {}) {
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
    const day = amzDate.slice(0, 8);
    const payload = sha(body ?? '');
    const headers = { host: HOST, 'x-amz-content-sha256': payload, 'x-amz-date': amzDate, ...extra };
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
    const names = Object.keys(lower).sort();
    const uri = `/${BUCKET}/${encPath(key)}`;
    const canonical = [method, uri, '', names.map((h) => `${h}:${lower[h]}\n`).join(''), names.join(';'), payload].join('\n');
    const scope = `${day}/auto/s3/aws4_request`;
    const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha(canonical)].join('\n');
    const kSig = hm(hm(hm(hm(`AWS4${SK}`, day), 'auto'), 's3'), 'aws4_request');
    const sig = createHmac('sha256', kSig).update(toSign).digest('hex');
    return fetch(`https://${HOST}${uri}`, {
      method, body,
      headers: { ...lower, Authorization: `AWS4-HMAC-SHA256 Credential=${AK}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}` },
    });
  };
}
