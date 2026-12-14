const te = new TextEncoder();
const td = new TextDecoder();

export const b64 = (input: ArrayBuffer | Uint8Array): string => {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
};
export const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toUrl = (s: string) => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromUrl = (s: string) => {
  let t = s.replace(/-/g, '+').replace(/_/g, '/');
  while (t.length % 4) t += '=';
  return t;
};
export const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));
export const randomToken = (n = 32) => toUrl(b64(randomBytes(n)));

// ---- Key derivation (HKDF from SESSION_SECRET, separate keys per purpose) ----
const keyCache = new Map<string, Promise<CryptoKey>>();
type DeriveAlgo = Parameters<SubtleCrypto['deriveKey']>[2];
type DeriveUsages = Parameters<SubtleCrypto['deriveKey']>[4];
function derive(secret: string, info: string, algo: DeriveAlgo, usages: DeriveUsages) {
  const id = `${info}\0${secret}`;
  let p = keyCache.get(id);
  if (!p) {
    p = crypto.subtle.importKey('raw', te.encode(secret), 'HKDF', false, ['deriveKey']).then((base) =>
      crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: te.encode('cloudnotes-v1'), info: te.encode(info) },
        base,
        algo,
        false,
        usages,
      ),
    );
    keyCache.set(id, p);
  }
  return p;
}
const aesKey = (s: string) => derive(s, 'aes-gcm-profiles', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']);
const hmacKey = (s: string) => derive(s, 'hmac-sha256-signing', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign', 'verify']);

// ---- HMAC-SHA256 signing ----
export async function hmac(secret: string, data: string): Promise<string> {
  return toUrl(b64(await crypto.subtle.sign('HMAC', await hmacKey(secret), te.encode(data))));
}
export async function verifyHmac(secret: string, data: string, sig: string): Promise<boolean> {
  try {
    return await crypto.subtle.verify('HMAC', await hmacKey(secret), unb64(fromUrl(sig)), te.encode(data));
  } catch {
    return false;
  }
}

// ---- AES-GCM (iv || ciphertext, base64) ----
export async function encryptJson(secret: string, value: unknown): Promise<string> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), te.encode(JSON.stringify(value))),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return b64(out);
}
export async function decryptJson<T>(secret: string, payload: string): Promise<T> {
  const raw = unb64(payload);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, await aesKey(secret), raw.slice(12));
  return JSON.parse(td.decode(pt)) as T;
}

// ---- Constant-time string comparison (hash first so lengths always match) ----
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', te.encode(a)),
    crypto.subtle.digest('SHA-256', te.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(x, y);
}

// ---- Password hashing (PBKDF2-SHA256; 100k is the Workers maximum) ----
export interface PasswordRecord {
  v: 1;
  iter: number;
  salt: string;
  hash: string;
}
const ITER = 100_000;
async function pbkdf2(pw: string, salt: Uint8Array, iter: number): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, 256),
  );
}
export async function hashPassword(pw: string): Promise<PasswordRecord> {
  const salt = randomBytes(16);
  return { v: 1, iter: ITER, salt: b64(salt), hash: b64(await pbkdf2(pw, salt, ITER)) };
}
export async function verifyPassword(pw: string, rec: PasswordRecord): Promise<boolean> {
  try {
    const got = await pbkdf2(pw, unb64(rec.salt), rec.iter);
    return crypto.subtle.timingSafeEqual(got, unb64(rec.hash));
  } catch {
    return false;
  }
}
