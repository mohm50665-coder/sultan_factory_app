import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { ensureOperationsSchema, getOperationsSnapshot, runOperationsCommand, type OperationsDatabase } from "../server/operations-repository";
import { operationsCommandSchema } from "../server/operations-router";
import { normalizeTechnicalProfile } from "../shared/operations-products";
import type { OpActor, OpCommand, OpData, OpRecord } from "../shared/operations-model";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "أدمن كوستن معزول", role: "admin", isActive: 1 };
const store: OpActor = { id: 2, name: "مستودع كوستن معزول", role: "user", department: "warehouse", isActive: 1 };
const director: OpActor = { id: 3, name: "إنتاج كوستن معزول", role: "manager", department: "production", isActive: 1 };
const reviewer: OpActor = { id: 4, name: "تسويق كوستن معزول", role: "manager", department: "sales", isActive: 1 };
const salesman: OpActor = { id: 5, name: "مندوب كوستن معزول", role: "user", department: "sales", isActive: 1 };
const denied: OpActor = { ...store, id: 6, name: "مستودع غير مخول", toolPermissions: { operations_configured: true, sales: true, orders: true, warehouse: false } };
const storeOnly: OpActor = { ...store, id: 7, name: "مستودع بلا أوامر", department: "المستودعات", toolPermissions: { operations_configured: true, sales: true, orders: false } };
const inactive: OpActor = { ...store, id: 8, isActive: 0 };
const actors = [admin, store, director, reviewer, salesman, denied, storeOnly, inactive];
const basics = { name: "جورب كوستن SQL", size: "M", color: "أبيض", colorNumber: "001", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 70 }, { name: "نايلون", percentage: 30 }] };
const components = [{ name: "قطن ممشط", grams: 12, unitPricePerKg: 25 }, { name: "نايلون", grams: 8, unitPricePerKg: 50 }];
const cost = () => ({ components: structuredClone(components), manufacturingCostPerPair: 0.3, signature });
const design = { key: "private/operations/2/cost-design.pdf", name: "تصميم معزول.pdf", mime: "application/pdf" };
const isolated = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" && Boolean(process.env.DATABASE_URL);
const dialect = new MySqlDialect();

describe.skipIf(!isolated)("product.cost isolated SQL persistence", () => {
  let pool: Pool, raw: OperationsDatabase, db: OperationsDatabase, sequence = 0;
  let originalUsers: unknown, originalProducts: unknown;
  const log: string[] = [];
  function guarded(source: OperationsDatabase, failEvents = false): OperationsDatabase {
    return {
      execute(query) {
        const statement = dialect.sqlToQuery(query).sql;
        log.push(statement);
        if (!/^(?:SELECT\b|INSERT INTO `?op_|UPDATE `?op_)/i.test(statement)) throw new Error("Non-operation SQL refused");
        if (failEvents && /^INSERT INTO op_events/i.test(statement)) throw new Error("isolated cost event persistence failure");
        return source.execute(query);
      },
      transaction: (fn, options) => source.transaction(tx => fn(guarded(tx, failEvents)), options),
    };
  }
  beforeAll(async () => {
    if (!isolated) throw new Error("Isolation required");
    const uri = new URL(process.env.DATABASE_URL!);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(uri.hostname)) throw new Error("Factory DB refused");
    const bootstrap = createPool(uri.toString()), name = `product_cost_${process.pid}_${Date.now()}`;
    try { await bootstrap.query(`CREATE DATABASE ${name}`); } finally { await bootstrap.end(); }
    uri.pathname = `/${name}`;
    pool = createPool({ uri: uri.toString(), timezone: "Z", connectionLimit: 10 });
    for (const statement of readFileSync(new URL("../scripts/operations-test-schema.sql", import.meta.url), "utf8").split(";").filter(s => s.trim())) await pool.query(statement);
    for (const actor of actors) await pool.query("INSERT INTO users(id,openId,name,username,email,password,role,department,isActive,toolPermissions) VALUES (?,?,?,?,?,?,?,?,?,?)", [actor.id, `cost-only-${actor.id}`, actor.name, `cost-only-${actor.id}`, `cost-only-${actor.id}@example.invalid`, "ISOLATED_COST_ONLY", actor.role, actor.department ?? null, actor.isActive, actor.toolPermissions ? JSON.stringify(actor.toolPermissions) : null]);
    await pool.query("INSERT INTO products(id,barcode,name,size,color,yarnDetails,isActive,createdBy) VALUES (1,'COST-OLD-1','مرجع قديم','M','أبيض',?,1,1)", [JSON.stringify({ components: components.map(row => ({ name: row.name, grams: row.grams })) })]);
    raw = drizzle(pool) as unknown as OperationsDatabase;
    await ensureOperationsSchema(raw);
    await pool.query("CREATE TABLE op_files(file_key VARCHAR(255) PRIMARY KEY,owner_id INT NOT NULL,name VARCHAR(255) NOT NULL,mime VARCHAR(60) NOT NULL,byte_count INT NOT NULL)");
    await pool.query("INSERT INTO op_files VALUES (?,?,?,?,1)", [design.key, store.id, design.name, design.mime]);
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
  const snapshot = (actor = store) => getOperationsSnapshot(actor, db);
  const current = async (id: string) => (await snapshot(admin)).records.find(row => row.id === id)!;
  async function command(action: string, data: OpData, record?: OpRecord): Promise<OpCommand> {
    const row = record ? await current(record.id) : undefined;
    return operationsCommandSchema.parse({ key: `cost-sql-${++sequence}`, action, data, ...(row ? { id: row.id, version: row.version } : {}) }) as OpCommand;
  }
  async function run(action: string, data: OpData, record?: OpRecord, actor = store, database = db) {
    return runOperationsCommand(await command(action, data, record), actor, database);
  }
  const product = (actor = store) => run("product.save", { ...basics, signature }, undefined, actor).then(result => result.record!);
  async function persisted() {
    const result: Record<string, unknown> = {};
    for (const table of ["op_meta", "op_documents", "op_events", "op_movements", "op_files"]) result[table] = (await pool.query(`SELECT * FROM ${table} ORDER BY 1,2`))[0];
    return result;
  }

  it("persists computed cost, current catalog/event/version and actor metadata without changing history or stock", async () => {
    const master = await product(storeOnly);
    const before = await snapshot(), cmd = await command("product.cost", cost(), master);
    const result = await runOperationsCommand(cmd, storeOnly, db);
    expect(result.record).toMatchObject({ id: master.id, kind: "product", version: master.version + 1, data: { costUpdatedBy: storeOnly.id, costUpdatedByName: storeOnly.name, costSignature: signature } });
    expect(result.record!.data.costUpdatedAt).toBe(result.record!.updatedAt);
    expect(result.record!.data.technicalProfile).toEqual(normalizeTechnicalProfile(components, 0.3));
    expect(result.snapshot.productCatalog?.find(row => row.id === master.id)).toEqual(result.record);
    expect(result.snapshot.events.find(event => event.key === cmd.key)).toMatchObject({ action: "product.cost", actorId: storeOnly.id, signature, version: master.version + 1 });
    const loaded = await snapshot(storeOnly);
    expect(loaded.records.find(row => row.id === master.id)).toEqual(result.record);
    expect(loaded.productCatalog?.find(row => row.id === master.id)).toEqual(result.record);
    expect(loaded.events.slice(0, before.events.length)).toEqual(before.events);
    expect(loaded.records).toHaveLength(1);
    expect(loaded.movements).toEqual([]);
    const after = await persisted();
    expect((await runOperationsCommand(cmd, storeOnly, db)).idempotent).toBe(true);
    expect(await persisted()).toEqual(after);
  });

  it("rechecks real SQL permissions instead of spoofed claims, including explicit warehouse:false and inactive accounts", async () => {
    const master = await product(), before = await persisted();
    for (const actor of [salesman, denied, inactive]) {
      const cmd = await command("product.cost", cost(), master);
      await expect(runOperationsCommand(cmd, { ...actor, role: "admin", isActive: 1, toolPermissions: undefined }, db)).rejects.toThrow();
      expect(await persisted()).toEqual(before);
    }
    for (const actor of [admin, director]) expect((await run("product.cost", cost(), master, actor)).record?.kind).toBe("product");
  });

  it("serializes competing versions and rejects changed weights, required types, stale versions and unsigned payloads atomically", async () => {
    const master = await product(), one = await command("product.cost", cost(), master), two = await command("product.cost", { ...cost(), manufacturingCostPerPair: 1 }, master);
    const outcomes = await Promise.allSettled([runOperationsCommand(one, store, db), runOperationsCommand(two, store, db)]);
    expect(outcomes.filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter(outcome => outcome.status === "rejected")).toHaveLength(1);
    const before = await persisted();
    const invalid = [
      { ...cost(), signature: "invalid" },
      { ...cost(), components: [{ ...components[0], grams: 13 }, components[1]] },
      { ...cost(), components: [components[0]] },
      { ...cost(), totalCostPerPair: 999 },
    ];
    for (const data of invalid) {
      // Call the repository directly as well: reducer guards do not depend on RPC parsing.
      await expect(runOperationsCommand({ ...(await command("product.cost", cost(), master)), data }, store, db)).rejects.toThrow();
      expect(await persisted()).toEqual(before);
    }
    await expect(runOperationsCommand({ ...one, key: "cost-sql-stale" }, store, db)).rejects.toThrow("تم تعديل السجل");
    expect(await persisted()).toEqual(before);
  });

  it("materializes legacy data.productId/productVersion exactly once, preserving legacy SQL rows", async () => {
    const cmd = await command("product.cost", { ...cost(), productId: "legacy-product-1", productVersion: 1 });
    const result = await runOperationsCommand(cmd, store, db);
    expect(result.record).toMatchObject({ kind: "product", data: { legacyProductId: 1, technicalProfile: normalizeTechnicalProfile(components, 0.3) } });
    expect(result.record!.id).toMatch(/^op-\d+-\d+$/);
    expect(result.snapshot.productCatalog?.map(row => row.id)).toEqual([result.record!.id]);
    const before = await persisted();
    expect((await runOperationsCommand(cmd, store, db)).idempotent).toBe(true);
    expect(await persisted()).toEqual(before);
    await expect(run("product.cost", cmd.data)).rejects.toThrow();
    expect(await persisted()).toEqual(before);
  });

  it.each(["record.disable", "record.delete"])("blocks cost writes after %s", async action => {
    const master = await product();
    await run(action, { reason: "إيقاف اختبار", signature }, master, admin);
    const before = await persisted();
    await expect(run("product.cost", cost(), master)).rejects.toThrow(/معطل|محذوف/);
    expect(await persisted()).toEqual(before);
    expect((await snapshot()).productCatalog?.some(row => row.id === master.id)).toBe(false);
  });

  it("rolls back both an existing profile and legacy materialization if event persistence fails", async () => {
    const master = await product(), before = await persisted();
    for (const cmd of [await command("product.cost", cost(), master), await command("product.cost", { ...cost(), productId: "legacy-product-1", productVersion: 1 })]) {
      await expect(runOperationsCommand(cmd, store, guarded(raw, true))).rejects.toThrow("isolated cost event persistence failure");
      expect(await persisted()).toEqual(before);
    }
  });

  it("exposes order-added products immediately and finished technical profiles to warehouse without rewriting snapshots", async () => {
    const order = (await run("order.submit", { ...basics, pairs: 24, source: "warehouse", customer: { name: "عميل معزول", phone: "0500000000" }, dueAt: "2026-12-22T10:00:00Z", attachments: [design], signature })).record!;
    const initial = await snapshot();
    expect(initial.productCatalog?.find(row => row.id === order.data.productId)?.data.yarnComposition).toEqual(basics.yarnComposition);
    expect(initial.records.some(row => row.id === order.data.productId)).toBe(true);
    await run("order.approve", { signature }, order, reviewer);
    await run("order.receive", { signature }, order, director);
    const machine = (await run("machine.save", { name: "SQL-COST-M" }, undefined, admin)).record!;
    const shift = (await run("shift.save", { name: "SQL-COST-S" }, undefined, admin)).record!;
    const batch = (await run("batch.start", { orderId: order.id, machineId: machine.id, shiftId: shift.id, signature }, undefined, director)).record!;
    const historicalOrder = structuredClone(await current(order.id)), historicalProductSnapshot = structuredClone(batch.data.productSnapshot);
    const finished = (await run("batch.finish", { ...cost(), firstPairs: 24, secondPairs: 0, needles: 0, yarnUsedGrams: 480, wasteGrams: 0 }, batch, director)).record!;
    const latest = (await snapshot()).productCatalog?.find(row => row.id === order.data.productId)!;
    expect(latest.data.technicalProfile).toEqual(finished.data.technicalProfile);
    expect((await snapshot()).records.find(row => row.id === latest.id)?.data.technicalProfile).toEqual(finished.data.technicalProfile);
    const repriced = await run("product.cost", { ...cost(), manufacturingCostPerPair: 0 }, latest);
    expect(repriced.record!.data.technicalProfile.totalCostPerPair).toBe(0.7);
    expect(await current(order.id)).toEqual(historicalOrder);
    expect(await current(batch.id)).toEqual(finished);
    expect((await current(batch.id)).data.productSnapshot).toEqual(historicalProductSnapshot);
    expect((await snapshot()).movements).toEqual([]);
  });
});
