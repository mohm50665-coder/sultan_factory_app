import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { ensureOperationsSchema, getOperationsSnapshot, runOperationsCommand, type OperationsDatabase } from "../server/operations-repository";
import { operationsCommandSchema } from "../server/operations-router";
import { orderReceiptIsCurrent } from "../shared/operations-order-receipt";
import { isSalesApprovalManager, productionOrderApprovalIsCurrent } from "../shared/operations-order-approval";
import type { OpActor, OpCommand, OpData, OpRecord } from "../shared/operations-model";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "أدمن معزول", role: "admin", isActive: 1 };
const owner: OpActor = { id: 2, name: "مرسل معزول", role: "user", department: "sales", isActive: 1 };
const reviewer: OpActor = { id: 3, name: "مراجع معزول", role: "manager", department: "marketing", isActive: 1 };
const production: OpActor = { id: 4, name: "إنتاج معزول", role: "manager", department: "production", isActive: 1 };
const reviewer2: OpActor = { ...reviewer, id: 5, name: "مراجع ثان", role: "supervisor", isActive: 0 };
const actors = [admin, owner, reviewer, production, reviewer2];
const design = { key: "private/operations/2/approval-design.pdf", name: "تصميم.pdf", mime: "application/pdf" };
const basics = { name: "جورب اعتماد", size: "M", color: "أبيض", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] };
const isolated = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" && Boolean(process.env.DATABASE_URL);
const dialect = new MySqlDialect();

describe.skipIf(!isolated)("production order approval repository in isolated MySQL", () => {
  let pool: Pool, raw: OperationsDatabase, db: OperationsDatabase, sequence = 0;
  let originalUsers: unknown, originalProducts: unknown;
  const log: string[] = [];
  function guarded(source: OperationsDatabase, failEvent = false): OperationsDatabase {
    return {
      execute(query) {
        const statement = dialect.sqlToQuery(query).sql;
        log.push(statement);
        if (!/^(?:SELECT\b|INSERT INTO `?op_|UPDATE `?op_)/i.test(statement)) throw new Error(`Non-operation write refused: ${statement}`);
        if (failEvent && /^INSERT INTO op_events/i.test(statement)) throw new Error("isolated approval persistence failure");
        return source.execute(query);
      },
      transaction: (callback, options) => source.transaction(tx => callback(guarded(tx, failEvent)), options),
    };
  }
  beforeAll(async () => {
    if (!isolated) throw new Error("Isolation is required");
    const uri = new URL(process.env.DATABASE_URL!);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(uri.hostname)) throw new Error("Factory DB refused");
    const bootstrap = createPool(uri.toString());
    const name = `order_approval_${process.pid}_${Date.now()}`;
    await bootstrap.query(`CREATE DATABASE ${name}`); await bootstrap.end();
    uri.pathname = `/${name}`;
    pool = createPool({ uri: uri.toString(), timezone: "Z", connectionLimit: 10 });
    for (const statement of readFileSync(new URL("../scripts/operations-test-schema.sql", import.meta.url), "utf8").split(";").filter(s => s.trim())) await pool.query(statement);
    for (const actor of actors) await pool.query("INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (?,?,?,?,?,?,?,?,?)", [actor.id, `approval-only-${actor.id}`, actor.name, `approval-only-${actor.id}`, `approval-${actor.id}@example.invalid`, "ISOLATED_APPROVAL_SECRET", actor.role, actor.department ?? null, actor.isActive]);
    raw = drizzle(pool) as unknown as OperationsDatabase;
    await ensureOperationsSchema(raw);
    await pool.query("CREATE TABLE op_files (file_key VARCHAR(255) PRIMARY KEY,owner_id INT NOT NULL,name VARCHAR(255) NOT NULL,mime VARCHAR(60) NOT NULL,byte_count INT NOT NULL)");
    await pool.query("INSERT INTO op_files VALUES (?,?,?,?,1)", [design.key, owner.id, design.name, design.mime]);
    db = guarded(raw);
    originalUsers = (await pool.query("SELECT * FROM users ORDER BY id"))[0];
    originalProducts = (await pool.query("SELECT * FROM products ORDER BY id"))[0];
  }, 60_000);
  beforeEach(async () => {
    sequence = 0; log.length = 0;
    for (const table of ["op_documents", "op_events", "op_movements"]) await pool.query(`DELETE FROM ${table}`);
    await pool.query("UPDATE op_meta SET revision=0");
  });
  afterEach(async () => {
    expect((await pool.query("SELECT * FROM users ORDER BY id"))[0]).toEqual(originalUsers);
    expect((await pool.query("SELECT * FROM products ORDER BY id"))[0]).toEqual(originalProducts);
    expect(log.every(s => /^(?:SELECT\b|INSERT INTO `?op_|UPDATE `?op_)/i.test(s))).toBe(true);
  });
  afterAll(async () => { await pool?.end(); });
  const snapshot = (actor = admin) => getOperationsSnapshot(actor, db);
  const current = async (id: string) => (await snapshot()).records.find(r => r.id === id)!;
  async function payload(action: string, data: OpData, record?: OpRecord): Promise<OpCommand> {
    const row = record ? await current(record.id) : undefined;
    return operationsCommandSchema.parse({ key: `approval-sql-${++sequence}`, action, data, ...(row ? { id: row.id, version: row.version } : {}) }) as OpCommand;
  }
  async function run(action: string, data: OpData = {}, record?: OpRecord, actor = owner, database = db) {
    return runOperationsCommand(await payload(action, data, record), actor, database);
  }
  async function prepare() {
    return (await run("product.save", { ...basics, signature }, undefined, admin)).record!;
  }
  async function submit(extra: OpData = {}, action = "order.submit") {
    const master = await prepare();
    return (await run(action, { ...basics, productId: master.id, productVersion: master.version, pairs: 36, source: "warehouse", customer: { name: "عميل", phone: "0500000000" }, dueAt: "2026-12-22T10:00:00Z", attachments: [design], signature, ...extra })).record!;
  }
  async function persisted() {
    const result: Record<string, unknown> = {};
    for (const table of ["op_meta", "op_documents", "op_events", "op_movements", "op_files"]) result[table] = (await pool.query(`SELECT * FROM ${table} ORDER BY 1,2`))[0];
    return result;
  }
  async function patchUser(id: number, patch: string, work: () => Promise<void>) {
    const original = ((await pool.query("SELECT * FROM users WHERE id=?", [id]))[0] as any[])[0];
    try { await pool.query(`UPDATE users SET ${patch} WHERE id=?`, [id]); await work(); }
    finally { await pool.query("UPDATE users SET role=?,department=?,isActive=?,toolPermissions=?,updatedAt=? WHERE id=?", [original.role, original.department, original.isActive, original.toolPermissions, original.updatedAt, id]); }
  }

  it("returns authoritative full eligibility directory and read-only filtered pending snapshots", async () => {
    const order = await submit({ assigneeId: production.id });
    expect(order).toMatchObject({ status: "pending_approval", assigneeId: reviewer.id, data: { approvalWorkflowVersion: 1, approvalCycle: 1, productionAssigneeId: production.id } });
    const before = await persisted(); log.length = 0;
    const pending = await snapshot(reviewer);
    expect(pending.orderApprovalManagers).toEqual([expect.objectContaining({ id: reviewer.id, isActive: 1, allowedSections: null, toolPermissions: null })]);
    expect(pending.orderApprovalManagers!.every(isSalesApprovalManager)).toBe(true);
    expect(pending.records.some(r => r.id === order.id)).toBe(true);
    expect((await snapshot(production)).records.some(r => r.id === order.id)).toBe(false);
    expect(JSON.stringify(pending)).not.toContain("ISOLATED_APPROVAL_SECRET");
    expect(log.every(s => /^SELECT\b/i.test(s))).toBe(true);
    expect(await persisted()).toEqual(before);
  });
  it("resolves explicit/current/unique reviewers, requires choice when ambiguous and never falls back to admin", async () => {
    const order = await submit();
    await patchUser(reviewer2.id, "isActive=1", async () => {
      const master = (await snapshot()).records.find(row => row.kind === "product")!; const before = await persisted();
      await expect(run("order.submit", { ...basics, productId: master.id, productVersion: master.version, signature })).rejects.toThrow("اختر مدير الاعتماد");
      expect(await persisted()).toEqual(before);
      const resent = await run("order.send", { signature }, order);
      expect(resent.record!.data.approvalManagerId).toBe(reviewer.id);
      const changed = await run("order.send", { signature, approvalManagerId: reviewer2.id }, order);
      expect(changed.record!.assigneeId).toBe(reviewer2.id);
    });
    await patchUser(reviewer.id, "isActive=0", async () => {
      const before = await persisted();
      await expect(run("order.send", { signature }, order)).rejects.toThrow("مدير تسويق ومبيعات");
      await expect(run("order.send", { signature, approvalManagerId: admin.id }, order)).rejects.toThrow();
      expect(await persisted()).toEqual(before);
    });
  });
  it("rejects missing reviewer on an entirely new save without any product/order/event writes", async () => {
    await patchUser(reviewer.id, "isActive=0", async () => {
      const before = await persisted();
      await expect(run("order.save", { ...basics, pairs: 12, source: "warehouse", customer: { name: "عميل", phone: "0500" }, dueAt: "2026-12-22T10:00:00Z", signature, attachments: [design] }, undefined, admin)).rejects.toThrow("مدير تسويق ومبيعات");
      expect(await persisted()).toEqual(before);
    });
  });
  it("approves pre-decision version, dispatches independently from receipt and preserves approval across progress", async () => {
    const order = await submit({ productionAssigneeId: production.id });
    const approved = (await run("order.approve", { signature, notes: "مراجعة كاملة" }, order, reviewer)).record!;
    expect(approved).toMatchObject({ status: "sent", assigneeId: production.id, data: { approvedVersion: order.version, approvedCycle: 1, approvedBy: reviewer.id, sendCount: 1, approvalNotes: "مراجعة كاملة" } });
    expect(approved.data).not.toHaveProperty("receivedAt");
    expect(productionOrderApprovalIsCurrent(approved)).toBe(true);
    expect((await snapshot(production)).records.some(r => r.id === order.id)).toBe(true);
    const received = (await run("order.receive", { signature }, order, production)).record!;
    expect(orderReceiptIsCurrent(received)).toBe(true);
    const progressed = { ...received, version: received.version + 2, data: { ...received.data, storedPairs: 12 } };
    expect(productionOrderApprovalIsCurrent(progressed)).toBe(true);
    expect((await snapshot()).movements).toEqual([]);
  });
  it("revalidates reviewer eligibility from SQL rather than supplied role claims", async () => {
    const order = await submit();
    for (const patch of ["isActive=0", "role='user'", "department='production'", 'toolPermissions=\'{"operations_configured":true,"orders":false}\''])
      await patchUser(reviewer.id, patch, async () => {
        const before = await persisted();
        for (const action of ["order.approve", "order.reject"]) await expect(run(action, { signature, reason: "رفض" }, order, reviewer)).rejects.toThrow();
        expect(await persisted()).toEqual(before);
      });
    const before = await persisted();
    for (const actor of [admin, owner, production, { ...owner, ...reviewer, id: owner.id }]) await expect(run("order.approve", { signature }, order, actor)).rejects.toThrow();
    expect(await persisted()).toEqual(before);
  });
  it("rejects unqualified/disabled intended production receivers and never dispatches to the sales assignee", async () => {
    const order = await submit();
    await patchUser(production.id, "isActive=0", async () => {
      const before = await persisted();
      await expect(run("order.approve", { signature }, order, reviewer)).rejects.toThrow("مدير إنتاج مفعّل");
      expect(await persisted()).toEqual(before);
    });
    const before = await persisted();
    await expect(run("order.send", { signature, productionAssigneeId: owner.id }, order)).rejects.toThrow();
    expect(await persisted()).toEqual(before);
  });
  it("checks persisted attachment existence and actual specifications again before approving", async () => {
    const order = await submit();
    await pool.query("DELETE FROM op_files WHERE file_key=?", [design.key]);
    try {
      const before = await persisted();
      await expect(run("order.approve", { signature }, order, reviewer)).rejects.toThrow("المرفق الخاص غير موجود");
      expect(await persisted()).toEqual(before);
    } finally { await pool.query("INSERT INTO op_files VALUES (?,?,?,?,1)", [design.key, owner.id, design.name, design.mime]); }
    const original = await current(order.id);
    const incomplete = { ...original, data: { ...original.data, yarnComposition: [{ name: "قطن ممشط", percentage: 99 }] } };
    await pool.query("UPDATE op_documents SET document=? WHERE id=?", [JSON.stringify(incomplete), order.id]);
    const before = await persisted();
    await expect(run("order.approve", { signature }, order, reviewer)).rejects.toThrow("100%");
    expect(await persisted()).toEqual(before);
  });
  it("serializes approve versus reject at the expected version and retries without targets or duplicate events", async () => {
    const order = await submit();
    const approve = await payload("order.approve", { signature }, order);
    const reject = await payload("order.reject", { signature, reason: "رفض متزامن" }, order);
    const results = await Promise.allSettled([runOperationsCommand(approve, reviewer, db), runOperationsCommand(reject, reviewer, db)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
    const won = results[0].status === "fulfilled" ? approve : reject;
    const before = await persisted();
    const replay = await runOperationsCommand(won, reviewer, db);
    expect(replay.idempotent).toBe(true);
    expect(await persisted()).toEqual(before);
    expect((await snapshot()).events.filter(e => ["order.approve", "order.reject"].includes(e.action))).toHaveLength(1);
  });
  it("persists rejection, signed resolution, reapproval and production return with full history", async () => {
    const order = await submit();
    const rejected = (await run("order.reject", { signature, reason: "سبب الرفض", notes: "ملاحظات" }, order, reviewer)).record!;
    expect(rejected).toMatchObject({ status: "approval_returned", assigneeId: owner.id, data: { approvalReturnedBy: reviewer.id, approvalReturnedCycle: 1, approvalReturnSignature: signature } });
    const before = await persisted();
    await expect(run("order.save", { signature }, order)).rejects.toThrow("بيان معالجة");
    expect(await persisted()).toEqual(before);
    const edited = (await run("order.save", { signature, instructions: "تعديل", resolutionNotes: "عولج" }, order)).record!;
    expect(edited).toMatchObject({ status: "pending_approval", assigneeId: reviewer.id, data: { approvalCycle: 2, resolvedBy: owner.id } });
    await run("order.approve", { signature }, order, reviewer);
    await run("order.return", { signature, reason: "إعادة الإنتاج" }, order, production);
    const resent = (await run("order.send", { signature, resolutionNotes: "تصحيح الإنتاج" }, order)).record!;
    expect(resent).toMatchObject({ status: "pending_approval", assigneeId: reviewer.id, data: { approvalCycle: 3, sendCount: 1 } });
    expect(productionOrderApprovalIsCurrent(resent)).toBe(false);
    const events = (await snapshot()).events.filter(e => e.recordId === order.id);
    expect(events.find(e => e.action === "order.reject")!.snapshot.approvalReturnReason).toBe("سبب الرفض");
    expect((await snapshot()).movements).toEqual([]);
  });
  it("files approval rejection without effects and makes it terminal for owner/admin", async () => {
    const order = await submit();
    await run("order.reject", { signature, reason: "رفض" }, order, reviewer);
    await expect(run("order.file", { signature, reason: "حفظ" }, order, reviewer)).rejects.toThrow();
    const filed = (await run("order.file", { signature, reason: "للاطلاع" }, order)).record!;
    expect(filed).toMatchObject({ status: "filed", data: { filingStage: "approval", filingReason: "للاطلاع", filedBy: owner.id } });
    const before = await persisted();
    for (const action of ["order.save", "order.send", "order.approve", "order.receive"]) await expect(run(action, { signature }, order, admin)).rejects.toThrow();
    expect(await persisted()).toEqual(before);
    expect((await snapshot()).movements).toEqual([]);
  });
  it("rolls back approval and rejection entirely when persistence fails", async () => {
    const order = await submit(); const before = await persisted();
    for (const [action, data] of [["order.approve", { signature }], ["order.reject", { signature, reason: "سبب" }]] as const) {
      await expect(run(action, data, order, reviewer, guarded(raw, true))).rejects.toThrow("isolated approval persistence failure");
      expect(await persisted()).toEqual(before);
    }
  });
  it("never stamps legacy orders during reads, receiving or existing resends", async () => {
    const order = await submit();
    const legacy = await current(order.id);
    legacy.status = "sent"; legacy.assigneeId = production.id;
    for (const field of Object.keys(legacy.data).filter(k => /^(approval|approved|productionAssignee)/.test(k))) delete legacy.data[field];
    Object.assign(legacy.data, { sendCount: 1, sentAt: legacy.createdAt });
    await pool.query("UPDATE op_documents SET assignee_id=?,document=? WHERE id=?", [production.id, JSON.stringify(legacy), legacy.id]);
    const before = await persisted(); await snapshot(); expect(await persisted()).toEqual(before);
    await run("order.receive", { signature }, legacy, production);
    const resent = (await run("order.send", { signature }, legacy)).record!;
    expect(resent.status).toBe("sent");
    expect(resent.data).not.toHaveProperty("approvalWorkflowVersion");
  });
});
