import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { SignJWT, jwtVerify } from "jose";
import { appSettings, type User } from "../drizzle/schema";
import * as db from "./db";
import { ENV } from "./_core/env";

export const LOCAL_SESSION_COOKIE_NAME = "session_id";
export const LOCAL_SESSION_TTL_SECONDS = 12 * 60 * 60;
const ISSUER = "sultan-factory";
const AUDIENCE = "sultan-local-employee";
const TOKEN_TYPE = "sultan-local-session+jwt";
const MAX_TOKEN_LENGTH = 4096;

type VerifiedLocalSession = { userId: number; issuedAtMs: number };

function sessionKey(): Uint8Array {
  // Never sign with an empty/default key. Use the same JWT_SECRET as OAuth.
  if (!ENV.cookieSecret || !ENV.cookieSecret.trim()) {
    throw new Error("JWT_SECRET must be configured for employee sessions");
  }
  return new TextEncoder().encode(ENV.cookieSecret);
}

/** Only the password-login router should issue this credential. */
export async function issueLocalSession(userId: number): Promise<string> {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error("A valid employee id is required");
  }
  const issuedAtMs = Date.now();
  const issuedAt = Math.floor(issuedAtMs / 1000);
  return new SignJWT({ userId, issuedAtMs, sessionKind: "employee" })
    .setProtectedHeader({ alg: "HS256", typ: TOKEN_TYPE })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(String(userId))
    .setJti(randomUUID())
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + LOCAL_SESSION_TTL_SECONDS)
    .sign(sessionKey());
}

async function verifyClaims(token: unknown): Promise<VerifiedLocalSession | null> {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    return null;
  }
  try {
    const { payload, protectedHeader } = await jwtVerify(token, sessionKey(), {
      algorithms: ["HS256"],
      issuer: ISSUER,
      audience: AUDIENCE,
      requiredClaims: ["sub", "iat", "exp", "jti"],
    });
    const { userId, issuedAtMs, iat, exp } = payload;
    if (protectedHeader.typ !== TOKEN_TYPE || payload.sessionKind !== "employee" ||
        typeof userId !== "number" || !Number.isSafeInteger(userId) || userId <= 0 ||
        payload.sub !== String(userId) || typeof payload.jti !== "string" || !payload.jti ||
        typeof issuedAtMs !== "number" || !Number.isSafeInteger(issuedAtMs) ||
        typeof iat !== "number" || !Number.isSafeInteger(iat) ||
        typeof exp !== "number" || !Number.isSafeInteger(exp) ||
        Math.floor(issuedAtMs / 1000) !== iat || iat > Math.floor(Date.now() / 1000) ||
        exp <= iat || exp - iat > LOCAL_SESSION_TTL_SECONDS) {
      return null;
    }
    return { userId, issuedAtMs };
  } catch {
    // Do not log tokens, payloads, or verification exceptions containing them.
    return null;
  }
}

/** Verifies signature, purpose, expiry and claims; a numeric id is never valid. */
export async function verifyLocalSession(token: unknown): Promise<{ userId: number } | null> {
  const session = await verifyClaims(token);
  return session ? { userId: session.userId } : null;
}

/** Resolve current DB permissions/activity on every request; no DB writes. */
export async function readLocalSessionUser(token: unknown): Promise<User | null> {
  const session = await verifyClaims(token);
  if (!session) return null;
  const user = await db.getUserById(session.userId);
  if (!user || !user.isActive) return null;

  // Keep the existing global admin revocation marker, now compare against the
  // signed issuance time, not lastSignedIn (which another login can overwrite).
  if (user.role === "admin") {
    const database = await db.getDb();
    if (!database) return null;
    const revocation = await database.select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, "admin_sessions_revoked_at"))
      .limit(1);
    const revokedAt = revocation[0]?.value
      ? new Date(String(revocation[0].value)).getTime()
      : 0;
    if (Number.isFinite(revokedAt) && revokedAt > 0 && session.issuedAtMs <= revokedAt) {
      return null;
    }
  }
  return user;
}
