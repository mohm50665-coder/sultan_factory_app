import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Request } from "express";
import { SignJWT } from "jose";

const fixtures = vi.hoisted(() => ({
  storage: {} as Record<string, string>,
  env: {
    cookieSecret: "isolated-auth-test-key-not-a-production-secret",
    appId: "test-app",
    oAuthServerUrl: "https://oauth.invalid",
  },
  getUserById: vi.fn(),
  getUserByOpenId: vi.fn(),
  getDb: vi.fn(),
  upsertUser: vi.fn(),
}));

// All DB entry points are replaced: no SQL connection or schema writes occur.
vi.mock("../server/db", () => ({
  getUserById: fixtures.getUserById,
  getUserByOpenId: fixtures.getUserByOpenId,
  getDb: fixtures.getDb,
  upsertUser: fixtures.upsertUser,
}));
vi.mock("../server/_core/env", () => ({ ENV: fixtures.env }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => fixtures.storage[key] ?? null),
    setItem: vi.fn(async (key: string, value: string) => { fixtures.storage[key] = value; }),
    multiRemove: vi.fn(async (keys: string[]) => {
      keys.forEach((key) => delete fixtures.storage[key]);
    }),
  },
}));

import { hashPassword, isPasswordHash, verifyPassword } from "../server/password-security";
import {
  issueLocalSession,
  verifyLocalSession,
  readLocalSessionUser,
  LOCAL_SESSION_TTL_SECONDS,
} from "../server/session-security";
import {
  getLocalSessionId,
  persistLocalSessionForUser,
  clearLocalSession,
  SESSION_STORAGE_KEY,
  USER_STORAGE_KEY,
} from "../lib/local-session";
import { sdk } from "../server/_core/sdk";

const TEST_SECRET = "isolated-auth-test-key-not-a-production-secret";
const employee = { id: 27, role: "user", isActive: 1, name: "Test employee", openId: "local-27" };
function request(headers: Record<string, string | string[] | undefined>): Request {
  return { headers } as unknown as Request;
}

beforeEach(() => {
  vi.clearAllMocks();
  fixtures.env.cookieSecret = TEST_SECRET;
  Object.keys(fixtures.storage).forEach((key) => delete fixtures.storage[key]);
  fixtures.getUserById.mockResolvedValue(employee);
  fixtures.getUserByOpenId.mockResolvedValue(undefined);
  fixtures.getDb.mockResolvedValue(null);
  fixtures.upsertUser.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("password preservation without database writes", () => {
  it("verifies the exact existing plaintext before and after a scrypt migration", async () => {
    const password = "  Existing-كلمة-مرور-27  ";
    await expect(verifyPassword(password, password)).resolves.toBe(true);
    await expect(verifyPassword(password.trim(), password)).resolves.toBe(false);
    await expect(verifyPassword("incorrect", password)).resolves.toBe(false);
    const hash = await hashPassword(password);
    expect(isPasswordHash(hash)).toBe(true);
    expect(hash).not.toContain(password);
    expect(hash.length).toBeLessThanOrEqual(255);
    await expect(verifyPassword(password, hash)).resolves.toBe(true);
    await expect(verifyPassword("incorrect", hash)).resolves.toBe(false);
    expect(fixtures.getDb).not.toHaveBeenCalled();
  });

  it("uses independent salts, rejects missing/empty credentials and malformed hashes", async () => {
    const first = await hashPassword("existing-password");
    const second = await hashPassword("existing-password");
    expect(first).not.toBe(second);
    await expect(verifyPassword("existing-password", first)).resolves.toBe(true);
    await expect(verifyPassword("existing-password", second)).resolves.toBe(true);
    await expect(verifyPassword("", "")).resolves.toBe(false);
    await expect(verifyPassword("password", null)).resolves.toBe(false);
    await expect(verifyPassword("scrypt$v1$broken", "scrypt$v1$broken")).resolves.toBe(false);
    await expect(verifyPassword("password", first.replace("32768", "999999999"))).resolves.toBe(false);
  });
});

describe("signed employee sessions", () => {
  it("issues a signed token with a numeric userId claim, not a numeric credential", async () => {
    const token = await issueLocalSession(27);
    expect(token).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    await expect(verifyLocalSession(token)).resolves.toEqual({ userId: 27 });
    await expect(readLocalSessionUser(token)).resolves.toEqual(employee);
    expect(fixtures.getUserById).toHaveBeenCalledWith(27);
    expect(fixtures.upsertUser).not.toHaveBeenCalled();
  });

  it("rejects numeric ids, forged signatures, empty values and malformed input before DB lookup", async () => {
    const token = await issueLocalSession(27);
    const [header, , signature] = token.split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ userId: 1 })).toString("base64url");
    for (const candidate of ["27", 27, null, "", "not-a-token", `${header}.${forgedPayload}.${signature}`]) {
      await expect(verifyLocalSession(candidate)).resolves.toBeNull();
      await expect(readLocalSessionUser(candidate)).resolves.toBeNull();
    }
    expect(fixtures.getUserById).not.toHaveBeenCalled();
  });

  it("rejects a wrong signing key, an unset secret, and expired tokens", async () => {
    vi.useFakeTimers();
    const start = new Date("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(start);
    const token = await issueLocalSession(27);
    fixtures.env.cookieSecret = "a-different-isolated-test-signing-key";
    await expect(verifyLocalSession(token)).resolves.toBeNull();
    fixtures.env.cookieSecret = "";
    await expect(verifyLocalSession(token)).resolves.toBeNull();
    await expect(issueLocalSession(27)).rejects.toThrow("JWT_SECRET");
    fixtures.env.cookieSecret = TEST_SECRET;
    vi.setSystemTime(new Date(start.getTime() + (LOCAL_SESSION_TTL_SECONDS + 1) * 1000));
    await expect(verifyLocalSession(token)).resolves.toBeNull();
  });

  it("rejects wrong token purpose even if signed with the same secret", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ userId: 27, sessionKind: "employee", issuedAtMs: now * 1000 })
      .setProtectedHeader({ alg: "HS256", typ: "sultan-local-session+jwt" })
      .setIssuer("sultan-factory").setAudience("another-application")
      .setSubject("27").setJti("test-token").setIssuedAt(now).setExpirationTime(now + 60)
      .sign(new TextEncoder().encode(TEST_SECRET));
    await expect(verifyLocalSession(token)).resolves.toBeNull();
  });

  it("resolves current DB activity, removal and permissions on every protected request", async () => {
    const token = await issueLocalSession(27);
    fixtures.getUserById.mockResolvedValueOnce({ ...employee, isActive: 0 });
    await expect(readLocalSessionUser(token)).resolves.toBeNull();
    fixtures.getUserById.mockResolvedValueOnce(undefined);
    await expect(readLocalSessionUser(token)).resolves.toBeNull();
    fixtures.getUserById.mockResolvedValueOnce({ ...employee, allowedSections: ["production"] });
    await expect(readLocalSessionUser(token)).resolves.toMatchObject({ allowedSections: ["production"] });
  });

  it("does not reactivate a revoked admin token when another login updates lastSignedIn", async () => {
    vi.useFakeTimers();
    const issuedAt = new Date("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(issuedAt);
    const token = await issueLocalSession(27);
    fixtures.getUserById.mockResolvedValue({ ...employee, role: "admin", lastSignedIn: new Date(issuedAt.getTime() + 5000) });
    fixtures.getDb.mockResolvedValue({
      select: () => ({ from: () => ({ where: () => ({
        limit: async () => [{ value: new Date(issuedAt.getTime() + 1000).toISOString() }],
      }) }) }),
    });
    vi.setSystemTime(new Date(issuedAt.getTime() + 5000));
    await expect(readLocalSessionUser(token)).resolves.toBeNull();
  });

  it("rejects invalid employee ids when issuing credentials", async () => {
    for (const id of [0, -1, 2.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(issueLocalSession(id)).rejects.toThrow("employee id");
    }
  });
});

describe("SDK authentication compatibility", () => {
  it("authenticates the same active DB user from local cookie or mobile header", async () => {
    const token = await issueLocalSession(27);
    await expect(sdk.authenticateRequest(request({ cookie: `session_id=${token}` }))).resolves.toEqual(employee);
    await expect(sdk.authenticateRequest(request({ "x-session-id": token }))).resolves.toEqual(employee);
  });

  it("does not accept a numeric header, session_id or historical app_session_id cookie", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const headers of [{ "x-session-id": "27" }, { cookie: "session_id=27" }, { cookie: "app_session_id=27" }]) {
      await expect(sdk.authenticateRequest(request(headers))).rejects.toThrow();
    }
    expect(fixtures.getUserById).not.toHaveBeenCalled();
    warnings.mockRestore();
  });

  it("preserves OAuth bearer and app_session_id cookie auth with an invalid numeric local header", async () => {
    const oauthUser = { ...employee, openId: "oauth-user" };
    fixtures.getUserByOpenId.mockResolvedValue(oauthUser);
    const oauthToken = await sdk.createSessionToken("oauth-user", { name: "OAuth employee" });
    await expect(sdk.authenticateRequest(request({ authorization: `Bearer ${oauthToken}`, "x-session-id": "27" }))).resolves.toEqual(oauthUser);
    await expect(sdk.authenticateRequest(request({ cookie: `app_session_id=${oauthToken}` }))).resolves.toEqual(oauthUser);
    expect(fixtures.getUserById).not.toHaveBeenCalled();
  });
});

describe("local token persistence and logout", () => {
  it("does not manufacture a session from an older cached profile or numeric storage", async () => {
    fixtures.storage[USER_STORAGE_KEY] = JSON.stringify(employee);
    await expect(getLocalSessionId()).resolves.toBeNull();
    await expect(persistLocalSessionForUser(employee)).resolves.toBeNull();
    fixtures.storage[SESSION_STORAGE_KEY] = "27";
    await expect(getLocalSessionId()).resolves.toBeNull();
    expect(fixtures.storage[SESSION_STORAGE_KEY]).toBeUndefined();
  });

  it("persists only the signed token returned by login and clears profile plus token on logout", async () => {
    const token = await issueLocalSession(27);
    await expect(persistLocalSessionForUser(employee, token)).resolves.toBe(token);
    await expect(getLocalSessionId()).resolves.toBe(token);
    fixtures.storage[USER_STORAGE_KEY] = JSON.stringify(employee);
    await clearLocalSession();
    expect(fixtures.storage[USER_STORAGE_KEY]).toBeUndefined();
    expect(fixtures.storage[SESSION_STORAGE_KEY]).toBeUndefined();
    await expect(getLocalSessionId()).resolves.toBeNull();
  });

  it("accepts the optional sessionId property but rejects explicitly inactive profiles", async () => {
    const token = await issueLocalSession(27);
    await expect(persistLocalSessionForUser({ ...employee, sessionId: token })).resolves.toBe(token);
    await expect(persistLocalSessionForUser({ ...employee, isActive: 0 }, token)).resolves.toBeNull();
    expect(fixtures.storage[SESSION_STORAGE_KEY]).toBeUndefined();
  });

  it("keeps cookie logout, local cleanup and delayed-refresh generation guards", () => {
    const source = readFileSync(resolve(process.cwd(), "lib/auth-context.tsx"), "utf8");
    expect(source).toContain('await apiCall("auth.logout", undefined)');
    expect(source).toContain("await clearLocalSession()");
    expect(source).toContain("sessionGeneration.current += 1");
    expect(source).toContain("generationAtRequest === sessionGeneration.current");
    expect(source).toContain("persistLocalSessionForUser(result.user, result.sessionId)");
    expect(source).not.toContain("persistLocalSessionForUser(parsed)");
    expect(source).not.toContain("setUser(JSON.parse(storedUser))");
  });
});
