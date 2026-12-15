import "dotenv/config";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import mysql from "mysql2/promise";

const mode = process.argv[2] || "run";
async function connect() {
  const uri = process.env.DATABASE_URL;
  if (!uri) throw new Error("قاعدة البيانات غير متاحة");
  const url = new URL(uri);
  return mysql.createConnection({ uri, ...(url.hostname.endsWith("tidbcloud.com") ? { ssl: { rejectUnauthorized: true } } : {}) });
}
function copyRows(): any[] {
  const bytes = readFileSync(process.env.OP_ACCOUNT_COPY_FILE!);
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(process.env.OP_ACCOUNT_COPY_KEY!, "hex"), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
}
async function rpc(endpoint: string, input: unknown, token?: string, query = false) {
  const base = process.env.MANUS_WEBDEV_TEST_BASE_URL;
  if (!base || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error("اختبار HTTP يرفض أي عنوان غير حلقي ومعزول");
  const url = `${base}/api/trpc/${endpoint}` + (query ? `?input=${encodeURIComponent(JSON.stringify({ json: input }))}` : "");
  const response = await fetch(url, { method: query ? "GET" : "POST", headers: { "Content-Type": "application/json", ...(token ? { "x-session-id": token } : {}) }, ...(query ? {} : { body: JSON.stringify({ json: input }) }) });
  const data = await response.json();
  return { status: response.status, data: data.result?.data?.json, error: Boolean(data.error), cookie: response.headers.get("set-cookie") };
}
async function main() {
  if (mode === "run") {
    const db = await connect();
    // Sole operation against source DB is a SELECT. No source credentials are logged or stored unencrypted.
    const [rows] = await db.query("SELECT * FROM users ORDER BY id");
    await db.end();
    const folder = mkdtempSync(join(tmpdir(), "sultan-account-test-"));
    const file = join(folder, "accounts.aesgcm"); const key = randomBytes(32); const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(rows)), cipher.final()]);
    writeFileSync(file, Buffer.concat([iv, cipher.getAuthTag(), encrypted]), { mode: 0o600 });
    try {
      const result = spawnSync("manus-webdev-test", ["run", "--no-redis", "--setup", "pnpm exec tsx scripts/operations-preserved-login.ts seed && pnpm exec tsx scripts/operations-setup.ts", "--server", "pnpm exec tsx server/_core/index.ts", "--", "pnpm", "exec", "tsx", "scripts/operations-preserved-login.ts", "verify"], { cwd: process.cwd(), env: { ...process.env, OP_ACCOUNT_COPY_FILE: file, OP_ACCOUNT_COPY_KEY: key.toString("hex") }, stdio: "inherit" });
      if (result.status !== 0) throw new Error("فشل اختبار الحسابات المعزول");
    } finally { rmSync(folder, { recursive: true, force: true }); }
    return;
  }
  if (!process.env.MANUS_WEBDEV_TEST_BASE_URL && mode !== "seed") throw new Error("يلزم الاختبار المعزول");
  const rows = copyRows();
  if (mode === "seed") {
    const db = await connect();
    const url = new URL(process.env.DATABASE_URL!);
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) throw new Error("استعادة الحسابات التجريبية ترفض قاعدة المصنع");
    const [count] = await db.query("SELECT COUNT(*) AS total FROM users");
    if (Number((count as any[])[0].total) !== 0) throw new Error("قاعدة اختبار الحسابات يجب أن تكون فارغة");
    for (const row of rows) {
      const entries = Object.entries(row);
      const cols = entries.map(([k]) => "`" + k.replace(/`/g, "") + "`").join(",");
      await db.query(`INSERT INTO users (${cols}) VALUES (${entries.map(() => "?").join(",")})`, entries.map(([,v]) => v && typeof v === "object" && !(v instanceof Date) && !Buffer.isBuffer(v) ? JSON.stringify(v) : v));
    }
    await db.end(); console.log(JSON.stringify({ isolatedCopiedAccounts: rows.length })); return;
  }
  let passed = 0, hashedSkipped = 0, inactiveRejected = 0; let adminToken = ""; let adminId = 0;
  for (const row of rows) {
    if (typeof row.password !== "string" || row.password.startsWith("scrypt$") || !row.password) { hashedSkipped++; continue; }
    const result = await rpc("auth.login", { username: row.username, password: row.password });
    if (!row.isActive) { if (!result.error) throw new Error("حساب معطّل استطاع الدخول"); inactiveRejected++; continue; }
    if (result.status !== 200 || result.data?.user?.id !== row.id || !result.data?.sessionId || result.data.sessionId === String(row.id)) throw new Error("لم يحافظ الدخول المعزول على هوية الحساب");
    const me = await rpc("auth.me", {}, result.data.sessionId, true);
    if (me.data?.id !== row.id || me.data?.password !== undefined) throw new Error("فشل توثيق الحساب أو تسربت بيانات كلمة المرور");
    const snapshot = await rpc("operations.snapshot", {}, result.data.sessionId, true);
    if (snapshot.status !== 200 || snapshot.data?.records?.length !== 0 || snapshot.data?.movements?.length !== 0) throw new Error("نطاق العمليات الجديد ليس فارغًا أو غير مخوّل");
    if (row.role === "admin") { adminToken = result.data.sessionId; adminId = row.id; }
    passed++;
  }
  const forged = await rpc("operations.snapshot", {}, "1", true);
  if (!forged.error) throw new Error("الخادم قبل معرف جلسة رقميًا");
  if (adminToken) {
    const active = await rpc("admin.toggleUserActive", { userId: adminId }, adminToken);
    if (!active.error) throw new Error("الأدمن استطاع تعطيل نفسه");
    const roles = await rpc("admin.changeUserRole", { userId: adminId, role: "user" }, adminToken);
    if (!roles.error) throw new Error("الأدمن استطاع سحب صلاحياته");
    const list = await rpc("admin.getAllUsers", {}, adminToken, true);
    if (!Array.isArray(list.data) || list.data.some((u: any) => u.password !== undefined)) throw new Error("قائمة الحسابات تسرب كلمة المرور");
    const legacy = await rpc("production.getAll", {}, adminToken, true);
    if (legacy.status !== 410) throw new Error("المسار التشغيلي القديم غير محجوب");
    const logout = await rpc("auth.logout", {}, adminToken);
    if (logout.status !== 200 || !logout.cookie?.includes("Max-Age=-1")) throw new Error("الخروج لم يمسح الكوكي");
  }
  console.log(JSON.stringify({ isolatedActualLoginPassed: passed, hashedCredentialsWithoutKnownPlaintext: hashedSkipped, inactiveRejected, numericForgeryRejected: true, emptyNewSnapshot: true, adminGuardsPassed: Boolean(adminToken), sourceDatabaseReadOnly: true }));
}
main().then(() => process.exit(0)).catch(() => { console.error("فشل تحقق الحسابات المعزول؛ لم تُعرض أسرار أو كلمات مرور"); process.exit(1); });
