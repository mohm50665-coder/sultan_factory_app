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
const actors = [admin, planner, producer, outsider, rosso];
const basics = { name: "خطة SQL", size: "M", color: "أبيض", colorNumber: "0003", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] };
const actual = { key: "private/operations/3/plan-actual.png", mime: "image/png" };
const dialect = new MySqlDialect();
describe.skipIf(!isolated)("production plan source isolated SQL", () => {
  let pool: Pool, raw: OperationsDatabase, db: OperationsDatabase, seq = 0;
  function guarded(source: OperationsDatabase, fail = false): OperationsDatabase {
    return { execute(query) { const statement = dialect.sqlToQuery(query).sql;
      if (!/^(?:SELECT\b|INSERT INTO `?op_|UPDATE `?op_)/i.test(statement)) throw new Error("Non-operation SQL refused");
      if (fail && /^INSERT INTO op_events/i.test(statement)) throw new Error("isolated plan event failure");
      return source.execute(query); }, transaction: (fn, options) => source.transaction(tx => fn(guarded(tx, fail)), options) };
  }
  beforeAll(async () => {
    const uri = new URL(process.env.DATABASE_URL!); if (!["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname)) throw new Error("Factory DB refused");
    const bootstrap = createPool(uri.toString()), name = `production_source_${process.pid}_${Date.now()}`;
    try { await bootstrap.query(`CREATE DATABASE ${name}`); } finally { await bootstrap.end(); }
    uri.pathname = `/${name}`; pool = createPool({ uri: uri.toString(), timezone: "Z", connectionLimit: 10 });
    for (const statement of readFileSync(new URL("../scripts/operations-test-schema.sql", import.meta.url), "utf8").split(";").filter(s => s.trim())) await pool.query(statement);
    for (const actor of actors) await pool.query("INSERT INTO users(id,openId,name,username,email,password,role,department,isActive,toolPermissions) VALUES (?,?,?,?,?,?,?,?,?,?)", [actor.id, `plan-sql-${actor.id}`, actor.name, `plan-sql-${actor.id}`, `plan-${actor.id}@example.invalid`, "ISOLATED_ONLY", actor.role, actor.department ?? null, 1, actor.toolPermissions ? JSON.stringify(actor.toolPermissions) : null]);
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
  async function fixture(approved = true) {
    const product = (await run("product.save", { ...basics, signature })).record!;
    const plan = (await run("goal.save", { ...basics, productId: product.id, productVersion: product.version, goalType: "production", target: 24,
      assigneeId: producer.id, startDate: "2026-12-19", endDate: "2026-12-31", signature }, undefined, planner)).record!;
    if (approved) await run("goal.signManager", { signature }, plan);
    const machines = []; for (const name of ["RS1", "RS2"]) machines.push((await run("machine.save", { name })).record!);
    const shift = (await run("shift.save", { name: "صباحية" })).record!;
    const data = { sourceKind: "plan", products: [{ planId: plan.id }], machineIds: machines.map(row => row.id),
      machineAllocations: [{ machineId: machines[0].id, plannedPairs: 13 }, { machineId: machines[1].id, plannedPairs: 11 }], shiftId: shift.id,
      productionEntryVersion: 3, attachments: [], signature };
    return { plan, product, data, machines, shift };
  }
  async function persisted() { const values: Record<string, unknown> = {}; for (const table of ["op_meta", "op_documents", "op_events", "op_movements"]) values[table] = (await pool.query(`SELECT * FROM ${table} ORDER BY 1,2`))[0]; return values; }
  it("allows marketing to bind a production plan explicitly and assigned production to read without planning", async () => {
    const f = await fixture(); const scoped = await snapshot(producer);
    expect(scoped.permissions).toEqual(["production"]); expect(scoped.records.some(row => row.id === f.plan.id)).toBe(true);
    expect((await snapshot(outsider)).records.some(row => row.id === f.plan.id)).toBe(false);
    expect((await snapshot(planner)).productCatalog?.some(row => row.id === f.product.id)).toBe(true);
    const started = await run("batch.startGroup", f.data, undefined, producer);
    expect(started.records).toHaveLength(2); expect(started.records?.map(row => row.data.plannedPairs)).toEqual([13, 11]);
    expect(started.records?.every(row => row.data.planId === f.plan.id && !row.data.orderId)).toBe(true);
    expect((await snapshot()).records.filter(row => row.kind === "production_order")).toHaveLength(0);
    const after = await persisted(); expect((await runOperationsCommand(await command("batch.startGroup", { ...f.data, signature: "invalid" }), producer, db).catch(() => null))).toBeNull(); expect(await persisted()).toEqual(after);
  });
  it("serializes two competing group starts and idempotent retries under the existing SQL lock", async () => {
    const f = await fixture(); const a = await command("batch.startGroup", f.data), b = await command("batch.startGroup", f.data);
    const results = await Promise.allSettled([runOperationsCommand(a, producer, db), runOperationsCommand(b, producer, db)]);
    expect(results.filter(row => row.status === "fulfilled")).toHaveLength(1); expect(results.filter(row => row.status === "rejected")).toHaveLength(1);
    const successful = results[0].status === "fulfilled" ? a : b, before = await persisted();
    expect((await runOperationsCommand(successful, producer, db)).idempotent).toBe(true); expect(await persisted()).toEqual(before);
    expect((await snapshot()).records.filter(row => row.kind === "batch")).toHaveLength(2);
  });
  it("rolls back every group allocation and event on a persistence failure", async () => {
    const f = await fixture(), before = await persisted();
    await expect(run("batch.startGroup", f.data, undefined, producer, guarded(raw, true))).rejects.toThrow("isolated plan event failure");
    expect(await persisted()).toEqual(before); expect((await snapshot()).records.filter(row => row.kind === "batch")).toHaveLength(0);
  });
  it("refuses unapproved, conflicting, source-free, over-allocated and unauthorized commands atomically", async () => {
    const f = await fixture(false); const before = await persisted();
    await expect(run("batch.startGroup", f.data, undefined, producer)).rejects.toThrow(); expect(await persisted()).toEqual(before);
    await run("goal.signManager", { signature }, f.plan); const approved = await persisted();
    const bad = [{ ...f.data, orderId: "op-999-1" }, { ...f.data, products: [{}] },
      { ...f.data, machineAllocations: [{ machineId: f.machines[0].id, plannedPairs: 13 }, { machineId: f.machines[1].id, plannedPairs: 12 }] }];
    for (const data of bad) { await expect(run("batch.startGroup", data, undefined, producer)).rejects.toThrow(); expect(await persisted()).toEqual(approved); }
    await expect(run("batch.startGroup", f.data, undefined, { ...outsider, role: "admin" })).rejects.toThrow(); expect(await persisted()).toEqual(approved);
  });
  it("finishes a source-only batch with an actual private photo and blocks source changes after effects", async () => {
    const f = await fixture(); const batch = (await run("batch.start", { sourceKind: "plan", planId: f.plan.id,
      machineId: f.machines[0].id, shiftId: f.shift.id, signature, productionEntryVersion: 3 }, undefined, producer)).record!;
    const done = await run("batch.finishAndSend", { firstPairs: 24, secondPairs: 0, components: [{ name: "قطن ممشط", grams: 10 }], needles: 0,
      wasteGrams: 0, receiverId: rosso.id, signature, image: actual.key, attachments: [actual], reviewedTechnicalProductVersion: f.product.version }, batch, producer);
    expect(done.record?.status).toBe("sent"); expect((await snapshot()).records.some(row => row.kind === "stage" && row.data.planId === f.plan.id)).toBe(true);
    const before = await persisted(); await expect(run("goal.save", { ...basics, target: 48, correctionReason: "تجاوز", signature }, f.plan, planner)).rejects.toThrow("آثار");
    expect(await persisted()).toEqual(before);
  });
});
