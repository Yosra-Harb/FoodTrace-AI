import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// Versioned, fixed-cost encoding: never take KDF parameters from stored data.
// OWASP scrypt profile N=2^17, r=8, p=1. No external dependency.
const OPTIONS = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const PASSWORD_HASH = /^scrypt-v1\$([0-9a-f]{32})\$([0-9a-f]{128})$/;
const SESSION_TOKEN = /^[0-9a-f]{64}$/;

function validPassword(password: unknown): password is string {
  return typeof password === 'string' && Buffer.byteLength(password, 'utf8') <= 1024
    && Array.from(password).length >= 15
    // Reject unpaired surrogate code units rather than silently replacing them.
    && Buffer.from(password, 'utf8').toString('utf8') === password;
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, OPTIONS, (error, key) => {
      if (error) reject(new Error('Password derivation failed'));
      else resolve(key);
    });
  });
}

export async function hashPassword(password: unknown): Promise<string> {
  if (!validPassword(password)) throw new Error('Invalid password policy');
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt-v1$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: unknown, encoded: unknown): Promise<boolean> {
  if (!validPassword(password) || typeof encoded !== 'string') return false;
  const match = PASSWORD_HASH.exec(encoded);
  if (!match || match[0] !== encoded) return false;
  const expected = Buffer.from(match[2], 'hex');
  const actual = await derive(password, Buffer.from(match[1], 'hex'));
  return timingSafeEqual(actual, expected);
}

export function digestSessionToken(token: unknown): string | null {
  if (typeof token !== 'string' || token.length !== 64 || !SESSION_TOKEN.test(token)) return null;
  return createHash('sha256').update(token, 'ascii').digest('hex');
}

// Raw token may be returned only to the trusted caller; persist only digest.
export function createSessionSecret(): { token: string; digest: string } {
  const token = randomBytes(32).toString('hex');
  const digest = digestSessionToken(token);
  if (digest === null) throw new Error('Session secret generation failed');
  return { token, digest };
}
