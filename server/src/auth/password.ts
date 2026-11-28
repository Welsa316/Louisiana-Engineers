import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

/**
 * Password hashing with node:crypto scrypt (section 5.1). A stored hash
 * names its own parameters, `scrypt$N$r$p$<salt>$<hash>` (base64), so the
 * cost can be raised later without breaking existing accounts. Passwords
 * are NFKC-normalized first, so the same characters typed on two keyboards
 * compare equal.
 */

const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 64;
const SALT_BYTES = 16;
/** scrypt needs about 128 * N * r bytes (32 MiB here); Node's default ceiling is exactly that, so it is raised. */
const MAXMEM = 64 * 1024 * 1024;

const STORED = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9+/]+={0,2})\$([A-Za-z0-9+/]+={0,2})$/;

function derive(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFKC"), salt, keylen, options, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

/** A fresh salted hash of `password`, as the self-describing string stored in users.password_hash. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

interface Parsed {
  n: number;
  r: number;
  p: number;
  salt: Buffer;
  key: Buffer;
}

function parse(stored: string): Parsed | null {
  const match = STORED.exec(stored);
  if (!match) return null;
  const [n, r, p] = [Number(match[1]), Number(match[2]), Number(match[3])];
  // Only parameters this module could have written: a power of two N, and
  // nothing that would make one check cost far more than ours.
  if (!(n >= 2 ** 10 && n <= 2 ** 20 && (n & (n - 1)) === 0 && r >= 1 && r <= 32 && p >= 1 && p <= 4)) return null;
  const salt = Buffer.from(match[4], "base64");
  const key = Buffer.from(match[5], "base64");
  if (salt.length < 8 || key.length < 32 || key.length > 128) return null;
  return { n, r, p, salt, key };
}

let dummy: Promise<string> | null = null;

/** A hash nobody's password matches, made once, so a missing account costs the same scrypt as a real one. */
function dummyHash(): Promise<string> {
  dummy ??= hashPassword(randomBytes(32).toString("base64"));
  return dummy;
}

/**
 * True when `password` matches `stored`. With no stored hash (an unknown
 * address, or an account that never set a password) or an unreadable one,
 * it still runs scrypt against a dummy hash and answers false, so the time
 * taken does not reveal which addresses have accounts.
 */
export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const parsed = stored ? parse(stored) : null;
  const target = parsed ?? parse(await dummyHash());
  if (!target) return false;
  const key = await derive(password, target.salt, target.key.length, {
    N: target.n,
    r: target.r,
    p: target.p,
    maxmem: Math.max(MAXMEM, 256 * target.n * target.r),
  });
  const same = key.length === target.key.length && timingSafeEqual(key, target.key);
  return parsed !== null && same;
}
