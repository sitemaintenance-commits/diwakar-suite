// Connect signs every request: X-Connect-Signature = "v1=" + hex
// HMAC-SHA256 of "<X-Connect-Timestamp>.<raw body>" with the form's
// signing secret. Checked on the raw body text, before it is parsed.
// crypto.subtle.verify compares in constant time.

const enc = new TextEncoder();
const MAX_AGE_SECONDS = 300;

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function hmacKey(secret: string, usage: 'sign' | 'verify') {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

/** True when the request carries a valid, fresh signature for this secret. */
export async function verifyConnect(rawBody: string, headers: Headers, secret: string | undefined, nowSeconds = Date.now() / 1000): Promise<boolean> {
  if (!secret) return false;
  const ts = headers.get('x-connect-timestamp') ?? '';
  const sig = hexToBytes((headers.get('x-connect-signature') ?? '').replace(/^v1=/, '').trim().toLowerCase());
  if (!/^\d+$/.test(ts) || Math.abs(nowSeconds - Number(ts)) > MAX_AGE_SECONDS || !sig) return false;
  return crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'), sig, enc.encode(`${ts}.${rawBody}`));
}

/** The signature Connect would send (used by the tests). */
export async function signConnect(rawBody: string, secret: string, timestamp: number): Promise<string> {
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), enc.encode(`${timestamp}.${rawBody}`)));
  return `v1=${Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
