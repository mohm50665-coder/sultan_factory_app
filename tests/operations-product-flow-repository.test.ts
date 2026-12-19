import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { OpActor, OpCommand, OpData, OpRecord } from "../shared/operations-model";
import { ensureOperationsSchema, getOperationsSnapshot, runOperationsCommand, type OperationsDatabase } from "../server/operations-repository";
import { operationsCommandSchema } from "../server/operations-router";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "إدارة اختبار معزول", role: "admin", isActive: 1 };
const director: OpActor = { id: 2, name: "مدير الإنتاج المعين للاختبار", role: "manager", department: "production", isActive: 1 };
const otherDirector: OpActor = { id: 3, name: "مدير إنتاج آخر للاختبار", role: "manager", department: "production", isActive: 1 };
const sales: OpActor = { id: 4, name: "مندوب اختبار معزول", role: "user", department: "sales", isActive: 1 };
const composition = [{ name: "قطن ممشط", percentage: 75 }, { name: "نايلون", percentage: 25 }];
const design = { key: "private/operations/1/product-flow-design.pdf", name: "تصميم اختبار.pdf", mime: "application/pdf" };
const salesDesign = { ...design, key: "private/operations/4/product-flow-design.pdf" };
const basics = (): OpData => ({ name: "جورب تدفق معزول", size: "M", color: "أبيض", colorNumber: "001", type: "رياضي", yarnComposition: structuredClone(composition) });
const orderData = (): OpData => ({ ...basics(), pairs: 100, source: "warehouse", orderKind: "product", customer: { name: "عميل اختبار فقط", phone: "0500000000" }, dueAt: "2026-12-22T11:30:00.000Z", signature, attachments: [design] });
const finishData = (): OpData => ({ firstPairs: 10, secondPairs: 0, needles: 0, yarnUsedGrams: 150, wasteGrams: 0, components: [{ name: "قطن ممشط", grams: 10, unitPricePerKg: 15 }, { name: "نايلون", grams: 5, unitPricePerKg: 15 }], manufacturingCostPerPair: 0.3, signature });

const isolated = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" && Boolean(process.env.DATABASE_URL);
describe.skipIf(!isolated)("product flow through real repository and protected RPC schema on private MySQL", () => {
  let pool: Pool;
  let db: OperationsDatabase;
  let sequence = 0;
  let originalProducts: unknown;
  let originalUsers: unknown;

  beforeAll(async () => {
    if (!isolated) throw new Error("Refusing database writes outside manus-webdev-test");
    const uri = new URL(process.env.DATABASE_URL!);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname)) throw new Error("Refusing factory database: local isolated MySQL required");
    const database = `product_flow_${process.pid}_${Date.now()}`;
    const bootstrap = createPool(uri.toString());
    try { await bootstrap.query(`CREATE DATABASE ${database}`); }
    finally { await bootstrap.end(); }
    uri.pathname = `/${database}`;
    pool = createPool({ uri: uri.toString(), timezone: "Z" });
    const schema = readFileSync(new URL("../scripts/operations-test-schema.sql", import.meta.url), "utf8");
    for (const statement of schema.split(";").filter(part => part.trim())) await pool.query(statement);
    for (const actor of [admin, director, otherDirector, sales]) {
      await pool.query("INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (?,?,?,?,?,?,?,?,1)", [actor.id, `product-flow-only-${actor.id}`, actor.name, `product-flow-only-${actor.id}`, `product-flow-only-${actor.id}@example.invalid`, "ISOLATED_TEST_ONLY", actor.role, actor.department ?? null]);
    }
    for (let id = 1; id <= 74; id++) {
      await pool.query("INSERT INTO products(id,barcode,name,size,color,weightGrams,yarnDetails,isActive,createdBy) VALUES (?,?,?,?,?,0,?,?,1)", [id, `FLOW-OLD-${id}`, id === 1 ? basics().name : `جورب تاريخي اختبار ${id}`, "M", "أبيض", id === 2 ? JSON.stringify({ yarnCotton: 10, yarnNylon: 5 }) : null, id === 74 ? 0 : 1]);
    }
    db = drizzle(pool) as unknown as OperationsDatabase;
    await ensureOperationsSchema(db);
    await pool.query("CREATE TABLE IF NOT EXISTS op_files (file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255) NOT NULL, mime VARCHAR(60) NOT NULL, byte_count INT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX (owner_id))");
    await pool.query("INSERT INTO op_files(file_key,owner_id,name,mime,byte_count) VALUES (?,?,?,?,0)", [design.key, admin.id, design.name, design.mime]);
    await pool.query("INSERT INTO op_files(file_key,owner_id,name,mime,byte_count) VALUES (?,?,?,?,0)", [salesDesign.key, sales.id, salesDesign.name, salesDesign.mime]);
    originalProducts = (await pool.query("SELECT * FROM products ORDER BY id"))[0];
    originalUsers = (await pool.query("SELECT * FROM users ORDER BY id"))[0];
  }, 60_000);

  beforeEach(async () => {
    sequence = 0;
    for (const table of ["op_documents", "op_events", "op_movements"]) await pool.query(`DELETE FROM ${table}`);
    await pool.query("UPDATE op_meta SET revision=0");
  });
  afterAll(async () => { await pool?.end(); });

  const snapshot = () => getOperationsSnapshot(admin, db);
  async function current(id: string): Promise<OpRecord> {
    const state = await snapshot();
    const found = [...state.records, ...(state.productCatalog ?? [])].find(row => row.id === id);
    expect(found, `Current authoritative record ${id}`).toBeDefined();
    return found!;
  }
  async function selected(id: string): Promise<OpData> {
    const product = await current(id);
    return { productId: product.id, productVersion: product.version };
  }
  // Resolve every operational version from the actual repository snapshot, never stale setup objects.
  async function payload(action: string, data: OpData, id?: string): Promise<OpCommand> {
    const row = id ? await current(id) : undefined;
    return operationsCommandSchema.parse({ key: `product-flow-${++sequence}`, action, data, ...(row ? { id: row.id, version: row.version } : {}) }) as OpCommand;
  }
  async function run(action: string, data: OpData = {}, id?: string, actor = admin, database = db) {
    return runOperationsCommand(await payload(action, data, id), actor, database);
  }
  async function submit(data: OpData = {}, actor = admin) {
    return (await run("order.submit", { ...orderData(), attachments: [actor.id === sales.id ? salesDesign : design], ...data }, undefined, actor)).record!;
  }
  async function setup(existing?: OpRecord, receive = true) {
    const order = existing ?? await submit();
    const machine = (await run("machine.save", { name: `FLOW-M-${sequence}` })).record!;
    const shift = (await run("shift.save", { name: `FLOW-S-${sequence}` })).record!;
    if (receive) await run("order.receive", { signature }, order.id, director);
    const startData = { orderId: order.id, machineId: machine.id, shiftId: shift.id, signature };
    return { order, startData, start: async () => (await run("batch.start", startData, undefined, director)).record! };
  }
  async function unchangedLegacy() {
    expect((await pool.query("SELECT * FROM products ORDER BY id"))[0]).toEqual(originalProducts);
    expect((await pool.query("SELECT * FROM users ORDER BY id"))[0]).toEqual(originalUsers);
  }
  async function persistedState() {
    const tables: Record<string, unknown> = {};
    for (const table of ["op_documents", "op_events", "op_movements", "op_meta", "op_files"]) tables[table] = (await pool.query(`SELECT * FROM ${table} ORDER BY 1,2`))[0];
    return tables;
  }
  function failingEvents(): OperationsDatabase {
    const dialect = new MySqlDialect();
    // A real transaction with one injected persistence failure; the reducer and all other SQL are real.
    return { execute: query => db.execute(query), transaction: (fn, config) => db.transaction(tx => fn({
      execute: query => {
        if (dialect.sqlToQuery(query).sql.startsWith("INSERT INTO op_events")) throw new Error("isolated product flow event failure");
        return tx.execute(query);
      },
      transaction: (callback, options) => tx.transaction(callback, options),
    }), config) };
  }

  it("reads every active zero-stock legacy name and selection with no database writes or copied-source changes", async () => {
    const before = await persistedState();
    for (const actor of [admin, director, sales]) {
      const state = await getOperationsSnapshot(actor, db);
      expect(state.productCatalog).toHaveLength(73);
      expect(state.productCatalog?.at(-1)?.id).toBe("legacy-product-73");
      expect(state.productCatalog?.every(row => row.data.weightGrams === 0 && row.status === "active")).toBe(true);
      expect(state.productCatalog?.filter(row => row.data.name === basics().name).map(row => row.id)).toEqual(["legacy-product-1"]);
      expect(state.records).toEqual([]);
      expect(state.events).toEqual([]);
      expect(state.movements).toEqual([]);
      expect(state.revision).toBe(0);
    }
    expect(await selected("legacy-product-73")).toEqual({ productId: "legacy-product-73", productVersion: 1 });
    expect(await persistedState()).toEqual(before);
    await unchangedLegacy();
  });

  it("requires signed receipt by assigned director 2 before starting, with no admin or wrong-director bypass", async () => {
    const order = await submit();
    expect(order.assigneeId).toBe(2);
    const flow = await setup(order, false);
    const before = await snapshot();
    for (const actor of [director, admin]) await expect(run("batch.start", flow.startData, undefined, actor)).rejects.toThrow("استلام أمر الإنتاج");
    for (const actor of [admin, otherDirector, sales]) await expect(run("order.receive", { signature }, order.id, actor)).rejects.toThrow();
    await expect(run("order.receive", {}, order.id, director)).rejects.toThrow("التوقيع");
    expect(await snapshot()).toEqual(expect.objectContaining({ records: before.records, events: before.events, movements: before.movements, revision: before.revision }));
    const receiptCommand = await payload("order.receive", { signature }, order.id);
    const received = await runOperationsCommand(receiptCommand, director, db);
    expect(received.record).toMatchObject({ status: "sent", data: { receivedBy: 2, receiveSignature: signature, receivedSendCount: 1, receivedVersion: received.record!.version } });
    expect(received.snapshot.events.find(event => event.action === "order.receive")).toMatchObject({ actorId: 2, signature });
    expect((await runOperationsCommand(receiptCommand, director, db)).idempotent).toBe(true);
    expect((await flow.start()).status).toBe("running");
    await unchangedLegacy();
  });

  it("saves actual weights and 0.225 yarn plus 0.3 manufacturing costs and reuses the profile without rewriting first-order history", async () => {
    const flow = await setup();
    const batch = await flow.start();
    const firstOrder = structuredClone(await current(flow.order.id));
    const firstBatchSnapshot = structuredClone(batch.data.productSnapshot);
    const priorEvents = structuredClone((await snapshot()).events);
    const finished = (await run("batch.finish", finishData(), batch.id, director)).record!;
    expect(finished.data.pairWeightGrams).toBe(15);
    expect(finished.data.technicalProfile).toMatchObject({ pairWeightGrams: 15, manufacturingCostPerPair: 0.3, currency: "SAR" });
    expect(finished.data.technicalProfile.yarnCostPerPair).toBeCloseTo(0.225, 10);
    expect(finished.data.technicalProfile.totalCostPerPair).toBeCloseTo(0.525, 10);
    expect(finished.data.costing.yarnCostPerPair).toBeCloseTo(0.225, 10);
    expect(finished.data.costing.totalCostPerPair).toBeCloseTo(0.525, 10);
    expect(finished.data.components[0].percentage).toBeCloseTo(200 / 3);
    expect(finished.data.productSnapshot).toEqual(firstBatchSnapshot);
    expect(await current(flow.order.id)).toEqual(firstOrder);
    const master = await current(firstOrder.data.productId);
    expect(master.data.technicalRevision).toBe(1);
    const nextOrder = await submit(await selected(master.id));
    expect(nextOrder.data.productSnapshot.technicalProfile).toEqual(finished.data.technicalProfile);
    const nextBatch = await (await setup(nextOrder)).start();
    expect(nextBatch.data.technicalProfile).toEqual(finished.data.technicalProfile);
    expect(nextBatch.data.technicalProductVersion).toBe((await current(master.id)).version);
    expect(await current(flow.order.id)).toEqual(firstOrder);
    expect((await current(batch.id)).data.productSnapshot).toEqual(firstBatchSnapshot);
    const state = await snapshot();
    for (const event of priorEvents) expect(state.events.find(row => row.id === event.id)).toEqual(event);
    expect(state.movements).toEqual([]);
    await unchangedLegacy();
  });

  it("rejects old idless product deletion and uses admin lifecycle on a materialized reference without touching legacy", async () => {
    const choice = await selected("legacy-product-1");
    expect(operationsCommandSchema.safeParse({ key: "virtual-id-rejected", action: "product.delete", id: choice.productId, version: choice.productVersion, data: { signature, reason: "مكرر" } }).success).toBe(false);
    const before = await persistedState();
    await expect(run("product.delete", { ...choice, signature })).rejects.toThrow();
    await expect(run("product.delete", { ...choice, reason: "مكرر" })).rejects.toThrow();
    await expect(run("product.delete", { ...choice, productVersion: choice.productVersion + 1, reason: "مكرر", signature })).rejects.toThrow();
    await expect(run("product.delete", { ...choice, reason: "مكرر", signature }, undefined, sales)).rejects.toThrow();
    expect(await persistedState()).toEqual(before);
    await expect(run("product.delete", { ...choice, reason: "مكرر", signature })).rejects.toThrow("الإدارة الموحدة");
    const materialized = (await run("product.save", { ...basics(), ...choice, signature })).record!;
    const command = await payload("record.delete", { reason: "مكرر", signature }, materialized.id);
    expect(command.id).toBe(materialized.id);
    const result = await runOperationsCommand(command, admin, db);
    expect(result.record).toMatchObject({ kind: "product", status: "active", data: { legacyProductId: 1, adminLifecycle: { state: "deleted", reason: "مكرر", signature } } });
    expect(result.record!.id).toMatch(/^op-\d+-\d+$/);
    const after = await persistedState();
    const retry = await runOperationsCommand(command, admin, db);
    expect(retry.idempotent).toBe(true);
    expect(retry.record).toEqual(result.record);
    expect(await persistedState()).toEqual(after);
    const state = await snapshot();
    expect(state.productCatalog?.some(row => row.id === "legacy-product-1" || row.id === result.record!.id)).toBe(false);
    expect(state.records.filter(row => row.kind === "product")).toHaveLength(1);
    expect(state.events.filter(event => event.action === "record.delete")).toHaveLength(1);
    expect(state.movements).toEqual([]);
    await unchangedLegacy();
  });

  it("materializes idless legacy product.save exactly once through the actual RPC schema and preserves legacy gram labels", async () => {
    const choice = await selected("legacy-product-2");
    const command = await payload("product.save", { ...basics(), name: "جورب تاريخي اختبار 2", ...choice, signature });
    expect(command).not.toHaveProperty("id");
    const saved = await runOperationsCommand(command, admin, db);
    expect(saved.record!.id).toMatch(/^op-\d+-\d+$/);
    expect(saved.record).toMatchObject({ status: "active", data: { legacyProductId: 2, technicalProfile: { pairWeightGrams: 15, yarnCostPerPair: null } } });
    expect(saved.record!.data.technicalProfile.components).toEqual(expect.arrayContaining([{ name: "قطن", grams: 10, unitPricePerKg: null }, { name: "نايلون", grams: 5, unitPricePerKg: null }]));
    const beforeRetry = await persistedState();
    expect((await runOperationsCommand(command, admin, db)).idempotent).toBe(true);
    expect(await persistedState()).toEqual(beforeRetry);
    await expect(run("product.save", command.data)).rejects.toThrow();
    const state = await snapshot();
    expect(state.records.filter(row => row.kind === "product" && row.data.legacyProductId === 2)).toHaveLength(1);
    expect(state.productCatalog?.some(row => row.id === "legacy-product-2")).toBe(false);
    expect(state.productCatalog?.filter(row => row.data.legacyProductId === 2).map(row => row.id)).toEqual([saved.record!.id]);
    await unchangedLegacy();
  });

  it("rejects ordinary sales composition tampering on an existing complete product atomically while allowing unchanged selection", async () => {
    const product = (await run("product.save", { ...basics(), signature })).record!;
    const choice = await selected(product.id);
    const before = await persistedState();
    await expect(run("order.submit", { ...orderData(), attachments: [salesDesign], ...choice, yarnComposition: [{ name: "بامبو", percentage: 100 }] }, undefined, sales)).rejects.toThrow("تغيير تركيبة منتج محفوظ");
    expect(await persistedState()).toEqual(before);
    expect((await current(product.id)).data.yarnComposition).toEqual(composition);
    const order = await submit(await selected(product.id), sales);
    expect(order.data.productId).toBe(product.id);
    expect(order.data.productSnapshot.yarnComposition).toEqual(composition);
    await unchangedLegacy();
  });

  it("rejects concurrent technical finishes without review or with wrong review, accepts signed current-version review, and preserves first snapshots", async () => {
    const flow = await setup();
    const first = await flow.start();
    const concurrent = await flow.start();
    const historicalOrder = structuredClone(await current(flow.order.id));
    const historicalFirstSnapshot = structuredClone(first.data.productSnapshot);
    const historicalConcurrentSnapshot = structuredClone(concurrent.data.productSnapshot);
    await run("batch.finish", finishData(), first.id, director);
    const firstFinished = structuredClone(await current(first.id));
    const before = await persistedState();
    await expect(run("batch.finish", finishData(), concurrent.id, director)).rejects.toThrow("المواصفات الفنية");
    const master = await current(first.data.productId);
    expect(master.version).not.toBe(concurrent.data.technicalProductVersion);
    await expect(run("batch.finish", { ...finishData(), reviewedTechnicalProductVersion: master.version + 1 }, concurrent.id, director)).rejects.toThrow();
    await expect(run("batch.finish", { ...finishData(), reviewedTechnicalProductVersion: master.version, signature: "" }, concurrent.id, director)).rejects.toThrow("التوقيع");
    expect(await persistedState()).toEqual(before);
    const reviewedMaster = await current(master.id);
    const finished = (await run("batch.finish", { ...finishData(), components: [{ name: "قطن ممشط", grams: 12, unitPricePerKg: 15 }, { name: "نايلون", grams: 6, unitPricePerKg: 15 }], reviewedTechnicalProductVersion: reviewedMaster.version }, concurrent.id, director)).record!;
    expect(finished.status).toBe("finished");
    expect((await current(master.id)).version).toBe(reviewedMaster.version + 1);
    expect(finished.data.technicalProductVersion).toBe((await current(master.id)).version);
    expect(finished.data.pairWeightGrams).toBe(18);
    expect(await current(first.id)).toEqual(firstFinished);
    expect((await current(first.id)).data.productSnapshot).toEqual(historicalFirstSnapshot);
    expect(finished.data.productSnapshot).toEqual(historicalConcurrentSnapshot);
    expect(await current(flow.order.id)).toEqual(historicalOrder);
    expect((await snapshot()).movements).toEqual([]);
    await unchangedLegacy();
  });

  it("rolls back product/order creation and then all batch technical writes when inserting op_events fails", async () => {
    const empty = await persistedState();
    await expect(run("order.submit", orderData(), undefined, admin, failingEvents())).rejects.toThrow("isolated product flow event failure");
    expect(await persistedState()).toEqual(empty);
    expect((await snapshot()).records).toEqual([]);
    const flow = await setup();
    const batch = await flow.start();
    const before = await persistedState();
    const prior = await snapshot();
    const product = structuredClone(await current(batch.data.productId));
    const order = structuredClone(await current(flow.order.id));
    await expect(run("batch.finish", finishData(), batch.id, director, failingEvents())).rejects.toThrow("isolated product flow event failure");
    expect(await persistedState()).toEqual(before);
    expect(await current(product.id)).toEqual(product);
    expect(await current(order.id)).toEqual(order);
    expect(await current(batch.id)).toEqual(batch);
    const after = await snapshot();
    expect(after.records).toEqual(prior.records);
    expect(after.events).toEqual(prior.events);
    expect(after.movements).toEqual(prior.movements);
    expect(after.revision).toBe(prior.revision);
    await unchangedLegacy();
  });
});
