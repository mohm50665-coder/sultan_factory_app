import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// Versioned, bounded parameters: OWASP's scrypt N=2^15, r=8, p=3 option.
// The complete encoding fits the existing users.password VARCHAR(255).
const PREFIX = "scrypt$v1$";
const COST = 32_768;
const BLOCK_SIZE = 8;
const PARALLELISM = 3;
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const HASH_PATTERN = /^scrypt\$v1\$32768\$8\$3\$([a-f0-9]{32})\$([a-f0-9]{128})$/;

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_BYTES, {
      N: COST,
      r: BLOCK_SIZE,
      p: PARALLELISM,
      maxmem: 64 * 1024 * 1024,
    }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/** Hash exactly the supplied password, without trimming or normalization. */
export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== "string" || password.length === 0) {
    throw new Error("A non-empty password is required");
  }
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(password, salt);
  return `${PREFIX}${COST}$${BLOCK_SIZE}$${PARALLELISM}$${salt.toString("hex")}$${key.toString("hex")}`;
}

/** True only for a well-formed, supported encoding; never trusts stored costs. */
export function isPasswordHash(storedPassword: unknown): storedPassword is string {
  return typeof storedPassword === "string" && HASH_PATTERN.test(storedPassword);
}

/**
 * Accepts existing plaintext credentials until their next successful login.
 * The caller, not this helper, performs any conditional database migration.
 * Null/empty OAuth password fields and malformed hash encodings are rejected.
 */
export async function verifyPassword(
  password: string,
  storedPassword: string | null | undefined,
): Promise<boolean> {
  if (typeof password !== "string" || password.length === 0 ||
      typeof storedPassword !== "string" || storedPassword.length === 0) {
    return false;
  }

  const match = HASH_PATTERN.exec(storedPassword);
  if (match) {
    try {
      const actual = await deriveKey(password, Buffer.from(match[1], "hex"));
      return timingSafeEqual(actual, Buffer.from(match[2], "hex"));
    } catch {
      return false;
    }
  }

  // Do not downgrade a damaged/unsupported hash into a plaintext credential.
  if (storedPassword.startsWith("scrypt$")) return false;

  // Fixed-size digests allow timingSafeEqual even for different input lengths.
  const actual = createHash("sha256").update(password, "utf8").digest();
  const expected = createHash("sha256").update(storedPassword, "utf8").digest();
  return timingSafeEqual(actual, expected);
}
