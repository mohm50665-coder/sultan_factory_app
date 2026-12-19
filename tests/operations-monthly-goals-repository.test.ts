import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { ensureOperationsSchema, getOperationsSnapshot, runOperationsCommand, type OperationsDatabase } from "../server/operations-repository";
import { operationsCommandSchema } from "../server/operations-router";
import type { OpActor, OpCommand, OpData, OpRecord } from "../shared/operations-model";
const isolated = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" && !!process.env.DATABASE_URL;
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "أدمن خطة SQL", role: "admin", isActive: 1 };
const planner: OpActor = { id: 2, name: "تسويق خطة SQL", role: "manager", department: "sales", isActive: 1 };
const producer: OpActor = { id: 3, name: "مسؤول خطة SQL", role: "manager", department: "production", isActive: 1, toolPermissions: { operations_configured: true, production: true } };
const outsider: OpActor = { ...producer, id: 4, name: "مسؤول آخر SQL" };
const rosso: OpActor = { id: 5, name: "روسو SQL", role: "user", department: "rosso", isActive: 1 };
const gm: OpActor = { id: 6, name: "مدير عام SQL", role: "manager", department: "management", position: "المدير العام", isActive: 1, toolPermissions: { operations_configured: true, planning: true, reports: true } };
const seller: OpActor = { id: 7, name: "مندوب SQL", role: "user", department: "sales", position: "مندوب", phone: "050000007", isActive: 1, toolPermissions: { operations_configured: true, sales: true } };
const actors = [admin, planner, producer, outsider, rosso, gm, seller];
const basics = { name: "خطة SQL", size: "M", color: "أبيض", colorNumber: "0003", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] };
const actual = { key: "private/operations/3/plan-actual.png", mime: "image/png" };
const dialect = new MySqlDialect();
describe.skipIf(!isolated)("monthly goals isolated SQL", () => {
  let pool: Pool, raw: OperationsDatabase, db: OperationsDatabase, seq = 0;
  function guarded(source: OperationsDatabase, fail = false): OperationsDatabase {
    return { execute(query) { const statement = dialect.sqlToQuery(query).sql;
      if (!/^(?:SELECT\b|INSERT INTO `?op_|UPDATE `?op_)/i.test(statement)) throw new Error("Non-operation SQL refused");
      if (fail && /^INSERT INTO op_events/i.test(statement)) throw new Error("isolated plan event failure");
      return source.execute(query); }, transaction: (fn, options) => source.transaction(tx => fn(guarded(tx, fail)), options) };
  }
  beforeAll(async () => {
    const uri = new URL(process.env.DATABASE_URL!); if (!["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname)) throw new Error("Factory DB refused");
    const bootstrap = createPool(uri.toString()), name = `monthly_goals_${process.pid}_${Date.now()}`;
    try { await bootstrap.query(`CREATE DATABASE ${name}`); } finally { await bootstrap.end(); }
    uri.pathname = `/${name}`; pool = createPool({ uri: uri.toString(), timezone: "Z", connectionLimit: 10 });
    for (const statement of readFileSync(new URL("../scripts/operations-test-schema.sql", import.meta.url), "utf8").split(";").filter(s => s.trim())) await pool.query(statement);
    for (const actor of actors) await pool.query("INSERT INTO users(id,openId,name,username,email,password,role,department,isActive,toolPermissions,position,phone) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", [actor.id, `plan-sql-${actor.id}`, actor.name, `plan-sql-${actor.id}`, `plan-${actor.id}@example.invalid`, "ISOLATED_ONLY", actor.role, actor.department ?? null, 1, actor.toolPermissions ? JSON.stringify(actor.toolPermissions) : null, actor.position ?? null, actor.phone ?? null]);
    raw = drizzle(pool) as unknown as OperationsDatabase; await ensureOperationsSchema(raw);
    await pool.query("CREATE TABLE op_files(file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255) NOT NULL, mime VARCHAR(60) NOT NULL, byte_count INT NOT NULL)");
    await pool.query("INSERT INTO op_files VALUES (?,?,?,?,1)", [actual.key, producer.id, "تنفيذ.png", actual.mime]); db = guarded(raw);
  }, 60_000);
  beforeEach(async () => { seq = 0; for (const table of ["op_documents", "op_events", "op_movements"]) await pool.query(`DELETE FROM ${table}`); await pool.query("UPDATE op_meta SET revision=0"); });
  afterAll(async () => { await pool?.end(); });
  const snapshot = (actor = admin) => getOperationsSnapshot(actor, db);
  const current = async (id: string) => (await snapshot()).records.find(row => row.id === id)!;
  async function command(action: string, data: OpData, row?: OpRecord): Promise<OpCommand> {
    const actual = row ? await current(row.id) : undefined;
    return operationsCommandSchema.parse({ key: `plan-sql-${++seq}`, action, data, ...(actual ? { id: actual.id, version: actual.version } : {}) }) as OpCommand;
  }
  const run = async (action: string, data: OpData, row?: OpRecord, actor = admin, database = db) => runOperationsCommand(await command(action, data, row), actor, database);
  async function fixture(approved = true, received = true, type = "production") {
    const product = (await run("product.save", { ...basics, name: `صنف SQL-${seq}`, signature })).record!;
    const otherProduct = (await run("product.save", { ...basics, name: `صنف ثان SQL-${seq}`, color: "أسود", signature })).record!;
    const data: OpData = { goalWorkflowVersion: 2, goalType: type, name: "هدف SQL شهري", preparerId: planner.id, generalManagerId: gm.id,
      assigneeId: ["sales", "collection"].includes(type) ? seller.id : producer.id, executionContact: { phone: "050000003", position: "مدير الإنتاج" },
      startAt: "2026-12-01T00:00:00+03:00", endAt: "2026-12-31T23:59:59+03:00", signature,
      ...(type === "production" ? { lines: [{ id: "first", kind: "regular", productId: product.id, productVersion: product.version, pairs: 24 },
        { id: "second", kind: "regular", productId: otherProduct.id, productVersion: otherProduct.version, pairs: 12 }] }
        : type === "custom" ? { lines: [{ id: "custom", name: "طلب خاص", type: "تصنيع خاص", pairs: 120 }] }
        : type === "sales" ? { targetPairs: 120, cashSalesAmount: 500, creditSalesAmount: 700, targetSalesAmount: 1200 }
        : { cashCollectionAmount: 500, transferCollectionAmount: 700, targetCollectionAmount: 1200 }) };
    const plan = (await run("goal.save", data, undefined, planner)).record!;
    if (approved) await run("goal.approve", { signature }, plan, gm);
    if (approved && received) await run("goal.receive", { signature }, plan, ["sales", "collection"].includes(type) ? seller : producer);
    const machines = []; for (const name of [`RS1-${seq}`, `RS2-${seq}`]) machines.push((await run("machine.save", { name })).record!);
    const shift = (await run("shift.save", { name: `صباحية-${seq}` })).record!;
    const startData = { sourceKind: "plan", products: [{ planId: plan.id, planLineId: "first" }], machineIds: machines.map(row => row.id),
      machineAllocations: [{ machineId: machines[0].id, plannedPairs: 13 }, { machineId: machines[1].id, plannedPairs: 11 }], shiftId: shift.id,
      productionEntryVersion: 3, attachments: [], signature };
    return { plan, product, otherProduct, data, startData, machines, shift };
  }
  async function persisted() { const values: Record<string, unknown> = {}; for (const table of ["op_meta", "op_documents", "op_events", "op_movements"]) values[table] = (await pool.query(`SELECT * FROM ${table} ORDER BY 1,2`))[0]; return values; }
  it.each(["production", "custom", "sales", "collection"])("persists strict preparation, GM and executor cycle for %s with server directory contacts", async type => {
    const f = await fixture(false, false, type), who = ["sales", "collection"].includes(type) ? seller : producer;
    expect((await current(f.plan.id)).status).toBe("pending_general_approval");
    const before = await persisted();
    await expect(run("goal.receive", { signature }, f.plan, who)).rejects.toThrow(); expect(await persisted()).toEqual(before);
    await expect(run("goal.approve", { signature }, f.plan, admin)).rejects.toThrow(); expect(await persisted()).toEqual(before);
    await run("goal.approve", { signature, notes: "رأي المدير العام" }, f.plan, gm);
    expect((await current(f.plan.id)).data.finalSavedAt).toBeNull();
    await run("goal.receive", { signature }, f.plan, who);
    const completed = await current(f.plan.id); expect(completed.status).toBe("received");
    expect(completed.data).toMatchObject({ contentVersion: 1, generalApprovedContentVersion: 1, receiptContentVersion: 1, receiptActorId: who.id });
    expect(completed.data.finalSavedAt).toBe(completed.updatedAt);
    const event = (await snapshot()).events.filter(e => e.recordId === f.plan.id); expect(event.map(e => e.actorId)).toEqual([planner.id, gm.id, who.id]);
    if (who.id === seller.id) expect(completed.data.executionContact).toEqual({ phone: seller.phone, position: seller.position });
  });
  it("exposes only assigned planning read access without granting write or disclosing unrelated records", async () => {
    const f = await fixture(false), assigned = await snapshot(producer), general = await snapshot(gm), other = await snapshot(outsider);
    expect(assigned.permissions).toEqual(["production", "planning"]); expect(assigned.goalWorkflowAccess).toEqual({ readPlanning: true, canPrepare: false });
    expect(assigned.records.some(row => row.id === f.plan.id)).toBe(true); expect(general.records.some(row => row.id === f.plan.id)).toBe(true);
    expect(other.records.some(row => row.id === f.plan.id)).toBe(false); expect(other.events.some(row => row.recordId === f.plan.id)).toBe(false);
    expect(other.permissions).toEqual(["production"]);
    expect(assigned.staff.some(person => Object.hasOwn(person, "email") || Object.hasOwn(person, "password"))).toBe(false);
    const before = await persisted(); await expect(run("goal.save", { ...f.data, preparerId: producer.id }, undefined, producer)).rejects.toThrow(); expect(await persisted()).toEqual(before);
    await expect(run("goal.approve", { signature }, f.plan, { ...outsider, role: "admin", position: "المدير العام" })).rejects.toThrow(); expect(await persisted()).toEqual(before);
  });
  it.each(["revise", "execute"])("persists return/dispute/GM %s and independent receipt", async decision => {
    const f = await fixture(true, false); await run("goal.return", { signature, notes: "ملاحظات التنفيذ" }, f.plan, producer);
    await run("goal.dispute", { signature, notes: "اعتراض التسويق" }, f.plan, planner);
    await run("goal.resolve", { signature, notes: "حسم المدير العام", decision }, f.plan, gm);
    if (decision === "execute") await run("goal.receive", { signature }, f.plan, producer);
    else { await run("goal.save", { ...f.data, lines: f.data.lines.map((line: OpData, i: number) => ({ ...line, pairs: i ? 24 : 24 })), correctionReason: "المعالجة" }, f.plan, planner);
      const revised = await current(f.plan.id); expect(revised.data.contentVersion).toBe(2); expect(revised.data.generalApprovedContentVersion).toBeNull();
      await run("goal.approve", { signature }, f.plan, gm); await run("goal.receive", { signature }, f.plan, producer); }
    const final = await current(f.plan.id); expect(final.status).toBe("received"); expect(final.data.receiptContentVersion).toBe(final.data.contentVersion);
    const events = (await snapshot()).events.filter(e => e.recordId === f.plan.id); expect(events.some(e => e.action === "goal.return" && e.snapshot.returnNotes === "ملاحظات التنفيذ")).toBe(true);
  });
  it("requires executor receipt and explicit approved line before reserving production", async () => {
    const f = await fixture(true, false), before = await persisted();
    await expect(run("batch.startGroup", f.startData, undefined, producer)).rejects.toThrow(); expect(await persisted()).toEqual(before);
    await run("goal.receive", { signature }, f.plan, producer); const accepted = await persisted();
    await expect(run("batch.startGroup", { ...f.startData, products: [{ planId: f.plan.id }] }, undefined, producer)).rejects.toThrow(); expect(await persisted()).toEqual(accepted);
    const started = await run("batch.startGroup", f.startData, undefined, producer);
    expect(started.records).toHaveLength(2); expect(started.records?.map(row => row.data.plannedPairs)).toEqual([13, 11]);
    expect(started.records?.every(row => row.data.planLineId === "first" && row.data.planReceiptContentVersion === 1 && !row.data.orderId)).toBe(true);
    const second = await run("batch.start", { sourceKind: "plan", planId: f.plan.id, planLineId: "second", machineId: f.machines[0].id, shiftId: f.shift.id, signature }, undefined, producer);
    expect(second.record?.data.plannedPairs).toBe(12); expect(second.record?.data.productId).toBe(f.otherProduct.id);
    expect((await snapshot()).records.filter(row => row.kind === "production_order")).toHaveLength(0);
  });
  it("serializes competing line starts and workflow decisions; retries write no extra events", async () => {
    const f = await fixture(), a = await command("batch.startGroup", f.startData), b = await command("batch.startGroup", f.startData);
    const results = await Promise.allSettled([runOperationsCommand(a, producer, db), runOperationsCommand(b, producer, db)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1); expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
    const success = results[0].status === "fulfilled" ? a : b, before = await persisted();
    expect((await runOperationsCommand(success, producer, db)).idempotent).toBe(true); expect(await persisted()).toEqual(before);
    const other = await fixture(false); const approve = await command("goal.approve", { signature }, other.plan), approve2 = await command("goal.approve", { signature }, other.plan);
    const decisions = await Promise.allSettled([runOperationsCommand(approve, gm, db), runOperationsCommand(approve2, gm, db)]);
    expect(decisions.filter(r => r.status === "fulfilled")).toHaveLength(1); expect(decisions.filter(r => r.status === "rejected")).toHaveLength(1);
  });
  it("rolls back workflow data, multi-machine line reservations and events together on SQL failure", async () => {
    const f = await fixture(false), before = await persisted();
    await expect(run("goal.approve", { signature }, f.plan, gm, guarded(raw, true))).rejects.toThrow("isolated plan event failure"); expect(await persisted()).toEqual(before);
    await run("goal.approve", { signature }, f.plan, gm); await run("goal.receive", { signature }, f.plan, producer); const received = await persisted();
    await expect(run("batch.startGroup", f.startData, undefined, producer, guarded(raw, true))).rejects.toThrow("isolated plan event failure"); expect(await persisted()).toEqual(received);
  });
  it("rejects invalid signatures, over/under allocation and edits after source effects with no SQL partial writes", async () => {
    const f = await fixture(), before = await persisted();
    const bad = [{ ...f.startData, signature: "invalid" }, { ...f.startData, planLineId: "second" },
      { ...f.startData, machineAllocations: [{ machineId: f.machines[0].id, plannedPairs: 13 }, { machineId: f.machines[1].id, plannedPairs: 12 }] },
      { ...f.startData, machineAllocations: [{ machineId: f.machines[0].id, plannedPairs: 12 }, { machineId: f.machines[1].id, plannedPairs: 11 }] }];
    for (const data of bad) { await expect(run("batch.startGroup", data, undefined, producer)).rejects.toThrow(); expect(await persisted()).toEqual(before); }
    await run("batch.startGroup", f.startData, undefined, producer); const started = await persisted();
    await expect(run("goal.save", { ...f.data, correctionReason: "تعديل مصدر منفذ" }, f.plan, planner)).rejects.toThrow("آثار"); expect(await persisted()).toEqual(started);
  });
  it("shows authoritative goal achievement to assigned GM and preparer without exposing unrelated production records", async () => {
    const f = await fixture();
    const started = await run("batch.startGroup", f.startData, undefined, producer);
    const batch = started.records![0];
    await run("batch.finishAndSend", { firstPairs: 13, secondPairs: 0, components: [{ name: "قطن ممشط", grams: 10 }], needles: 0,
      wasteGrams: 0, signature, image: actual.key, attachments: [], receiverId: rosso.id, reviewedTechnicalProductVersion: f.product.version }, batch, producer);
    for (const actor of [gm, planner]) {
      const scoped = await snapshot(actor);
      expect(scoped.records.some(row => row.id === batch.id)).toBe(false);
      const totals = scoped.goalProgressById![f.plan.id];
      expect(totals.progress.achieved).toBe(13);
      expect(totals.progress.items?.find(item => item.id === "first")?.achieved).toBe(13);
      expect(totals.progress.items?.find(item => item.id === "second")?.achieved).toBe(0);
      expect(totals.asOf).toBe(scoped.serverTime);
      expect(totals.version).toBe((await current(f.plan.id)).version);
      for (const item of [totals.progress, ...(totals.progress.metrics ?? []), ...(totals.progress.items ?? [])]) {
        expect(item.sourceIds).not.toContain(batch.id);
        expect(item.sources.every(source => scoped.records.some(row => row.id === source.recordId))).toBe(true);
      }
      expect(JSON.stringify(totals)).not.toContain(batch.reference);
    }
    expect((await snapshot(admin)).goalProgressById![f.plan.id].progress.sourceIds).toContain(batch.id);
    expect((await snapshot(outsider)).goalProgressById).not.toHaveProperty(f.plan.id);
  });
});
