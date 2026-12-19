import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { ensureOperationsSchema, getOperationsSnapshot, runOperationsCommand, type OperationsDatabase } from "../server/operations-repository";
import { productionOrderDeletionPlan } from "../shared/operations-order-cascade";
import { stockBalance } from "../shared/operations-engine";
import { buildOperationsReport } from "../shared/operations-reports";
import type { OpActor, OpCommand, OpData, OpRecord } from "../shared/operations-model";

const isolated = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" && Boolean(process.env.DATABASE_URL);
const admin: OpActor = { id: 1, name: "أدمن اختبار حذف", role: "admin", isActive: 1 };
const director: OpActor = { id: 2, name: "مدير اختبار", role: "manager", department: "production", isActive: 1 };
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const basics = { name: "جورب معزول", size: "M", color: "أبيض", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] };
const file = { key: "private/operations/1/cascade-shared.pdf", name: "تصميم مشترك.pdf", mime: "application/pdf" };

describe.skipIf(!isolated)("production order cascade real isolated TiDB persistence", () => {
  let pool: Pool, raw: OperationsDatabase, db: OperationsDatabase, seq = 0, sentinels: unknown;
  const dialect = new MySqlDialect(), statements: string[] = [];
  function guarded(source: OperationsDatabase, failAt?: string): OperationsDatabase {
    return { execute: query => {
      const sql = dialect.sqlToQuery(query).sql; statements.push(sql);
      if (!/^(?:SELECT\b|INSERT INTO op_|UPDATE op_|DELETE FROM op_(?:documents|events|movements)\b)/i.test(sql))
        throw new Error(`refusing non-operation SQL ${sql}`);
      if (failAt && sql.startsWith(failAt)) throw new Error("isolated cascade injected failure");
      return source.execute(query);
    }, transaction: (fn, options) => source.transaction(tx => fn(guarded(tx, failAt)), options) };
  }
  beforeAll(async () => {
    if (!isolated) throw new Error("refusing non-isolated database");
    const uri = new URL(process.env.DATABASE_URL!);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname)) throw new Error("refusing factory DB");
    const database = `order_cascade_${process.pid}_${Date.now()}`, bootstrap = createPool(uri.toString());
    try { await bootstrap.query(`CREATE DATABASE ${database}`); } finally { await bootstrap.end(); }
    uri.pathname = `/${database}`;
    pool = createPool({ uri: uri.toString(), timezone: "Z", connectionLimit: 8 });
    for (const statement of readFileSync(new URL("../scripts/operations-test-schema.sql", import.meta.url), "utf8").split(";").filter(s => s.trim())) await pool.query(statement);
    for (const actor of [admin, director, { ...admin, id: 3, isActive: 0 }])
      await pool.query("INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES(?,?,?,?,?,?,?,?,?)", [actor.id, `cascade-${actor.id}`, actor.name, `cascade-${actor.id}`, `cascade-${actor.id}@example.invalid`, "ISOLATED_ONLY", actor.role, actor.department ?? null, actor.isActive]);
    raw = drizzle(pool) as unknown as OperationsDatabase;
    await ensureOperationsSchema(raw);
    await pool.query("CREATE TABLE op_files(file_key VARCHAR(255) PRIMARY KEY,owner_id INT NOT NULL,name VARCHAR(255) NOT NULL,mime VARCHAR(60) NOT NULL,byte_count INT NOT NULL)");
    await pool.query("INSERT INTO op_files VALUES(?,?,?,?,0)", [file.key, admin.id, file.name, file.mime]);
    await pool.query("INSERT INTO products(id,barcode,name,size,color,isActive,createdBy) VALUES(1,'CASCADE-ARCHIVE','أرشيف لا يحذف','M','أبيض',1,1)");
    db = guarded(raw); sentinels = await archives();
  }, 60_000);
  beforeEach(async () => {
    seq = 0; statements.length = 0;
    for (const table of ["op_documents", "op_events", "op_movements"]) await pool.query(`DELETE FROM ${table}`);
    await pool.query("UPDATE op_meta SET revision=0");
  });
  afterAll(async () => { await pool?.end(); });
  const archives = () => Promise.all(["users", "products", "op_files"].map(async table => (await pool.query(`SELECT * FROM ${table} ORDER BY 1`))[0]));
  const persisted = () => Promise.all(["op_meta", "op_documents", "op_events", "op_movements"].map(async table => (await pool.query(`SELECT * FROM ${table} ORDER BY 1,2`))[0]));
  const snapshot = () => getOperationsSnapshot(admin, db);
  async function run(action: string, data: OpData = {}, row?: OpRecord, actor = admin) {
    const current = row && (await snapshot()).records.find(r => r.id === row.id)!;
    return runOperationsCommand({ key: `cascade-db-${++seq}`, action, data, ...(current ? { id: current.id, version: current.version } : {}) }, actor, db);
  }
  async function order() {
    return (await run("order.submit", { ...basics, pairs: 12, source: "warehouse", customer: { name: "عميل", phone: "0500000000" }, dueAt: "2026-12-23T11:00:00Z", attachments: [file], signature, receiverId: director.id })).record!;
  }
  async function stocked() {
    const parent = await order(); await run("order.receive", { signature }, parent, director);
    const machine = (await run("machine.save", { name: `M${seq}` })).record!, shift = (await run("shift.save", { name: `S${seq}` })).record!;
    const group: OpCommand = { key: `group-${++seq}`, action: "batch.startGroup", data: { machineIds: [machine.id], shiftId: shift.id, products: [{ orderId: parent.id }], signature } };
    const batch = (await runOperationsCommand(group, director, db)).record!;
    await run("batch.finish", { firstPairs: 12, secondPairs: 0, needles: 0, yarnUsedGrams: 0, wasteGrams: 0, components: [], signature }, batch, director);
    await run("batch.send", { receiverId: admin.id, signature }, batch);
    let storage: OpRecord | undefined;
    for (const name of ["rosso", "qalb", "kawiya", "inspection", "packing", "storage"]) {
      const stage = (await snapshot()).records.find(r => r.kind === "stage" && r.data.batchId === batch.id && r.data.stage === name)!;
      await run("stage.receive", { signature }, stage);
      if (name === "storage") storage = stage;
      else await run("stage.deliver", { firstPairs: 12, secondPairs: 0, receiverId: admin.id, signature }, stage);
    }
    await run("label.create", { packPairs: 12, grade: "first", price: 120, count: 1 }, storage);
    await run("stock.transfer", { labelsAttached: true, signature }, storage);
    return { parent, batch, group, machine, shift };
  }
  async function deletion(row: OpRecord, key = `delete-${++seq}`): Promise<OpCommand> {
    const before = await snapshot(), current = before.records.find(r => r.id === row.id)!;
    return { key, action: "order.deleteCascade", id: row.id, version: current.version, data: { reason: "حذف كامل معزول", signature, confirmCascade: true, expectedRevision: before.revision } };
  }

  it("physically persists deletion through completed stock and all six stages, preserving other order/master/files/archive", async () => {
    const f = await stocked(), other = await order(), before = await snapshot(), plan = productionOrderDeletionPlan(before, f.parent.id);
    const otherData = before.records.find(r => r.id === other.id), command = await deletion(f.parent);
    const result = await runOperationsCommand(command, admin, db), after = await snapshot();
    expect(result.record).toMatchObject({ status: "deleted", data: { orderCascadeDeletion: { counts: plan.counts, revisionBefore: before.revision } } });
    expect(after.records.find(r => r.id === other.id)).toEqual(otherData);
    expect(after.records.some(r => r.id === f.batch.id)).toBe(false);
    expect(after.events.some(e => plan.eventIds.includes(e.id))).toBe(false);
    expect(after.movements.some(m => plan.movementIds.includes(m.id))).toBe(false);
    const [docs] = await pool.query("SELECT id FROM op_documents WHERE namespace='v2'");
    expect((docs as any[]).some(r => r.id === f.batch.id)).toBe(false);
    expect(after.movements).toHaveLength(0);
    expect(after.records.filter(r => r.kind === "stage" || r.kind === "label")).toHaveLength(0);
    expect(after.records.find(r => r.id === f.machine.id)).toBeDefined();
    expect(await archives()).toEqual(sentinels);
    expect(statements.some(sql => /^DELETE FROM op_documents/.test(sql))).toBe(true);
    expect(await runOperationsCommand(command, admin, db)).toMatchObject({ idempotent: true, record: result.record });
    await expect(runOperationsCommand(f.group, director, db)).rejects.toThrow("متقاعد");
    const newOrder = await order(); expect(newOrder.reference).not.toBe(f.parent.reference);
  }, 60_000);

  it.each(["DELETE FROM op_movements", "DELETE FROM op_documents", "INSERT INTO op_events", "UPDATE op_meta"])("rolls back all deletions, root/shared updates and revision when %s fails", async failAt => {
    const f = await stocked(), command = await deletion(f.parent), before = await persisted();
    await expect(runOperationsCommand(command, admin, guarded(raw, failAt))).rejects.toThrow("injected failure");
    expect(await persisted()).toEqual(before);
    expect((await runOperationsCommand(command, admin, db)).idempotent).toBe(false);
    expect(await archives()).toEqual(sentinels);
  }, 60_000);

  it("serializes identical delete retries and rejects competing/stale revisions, collision and current directory privilege", async () => {
    const f = await stocked(), command = await deletion(f.parent);
    const done = await Promise.all([runOperationsCommand(command, admin, db), runOperationsCommand(command, admin, db)]);
    expect(done.map(r => r.idempotent).sort()).toEqual([false, true]);
    const before = await persisted();
    await expect(runOperationsCommand({ ...command, data: { ...command.data, reason: "مختلف" } }, admin, db)).rejects.toThrow("مفتاح");
    await expect(runOperationsCommand(command, director, db)).rejects.toThrow();
    await expect(runOperationsCommand(command, { ...admin, id: 3 }, db)).rejects.toThrow();
    expect(await persisted()).toEqual(before);
    const a = await order(), b = await order(), ca = await deletion(a), cb = await deletion(b);
    const competing = await Promise.allSettled([runOperationsCommand(ca, admin, db), runOperationsCommand(cb, admin, db)]);
    expect(competing.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(competing.filter(r => r.status === "rejected")).toHaveLength(1);
    expect(await archives()).toEqual(sentinels);
  }, 60_000);

  it("removes actual invoice/return/correction stock and finance, retaining the source sales request and unrelated collections", async () => {
    const f = await stocked(), line = { ...basics, barcode: f.batch.data.barcode, grade: "first", pairs: 12 };
    const sale = (await run("sales.save", { customer: { name: "عميل", phone: "0500000000" }, lines: [line], signature })).record!;
    await run("sales.send", { signature }, sale); await run("sales.approve", { signature }, sale);
    await run("sales.deliver", { mode: "full", lines: [{ index: 0, pairs: 12 }], invoiceNumber: "CASCADE-INV", invoiceDate: "2026-12-18", amount: 120, signature }, sale);
    const invoice = (await snapshot()).records.find(r => r.kind === "invoice")!;
    const ret = (await run("return.save", { ...line, pairs: 3, saleId: sale.id, customer: { name: "عميل", phone: "0500000000" }, reason: "عيب", signature })).record!;
    await run("return.send", { signature }, ret);
    await run("return.receive", { invoiceNumber: "CASCADE-RET", invoiceDate: "2026-12-18", amount: 30, signature }, ret);
    await run("record.correct", { reason: "إلغاء المرتجع", signature }, ret);
    await run("record.correct", { reason: "إلغاء الفاتورة", signature }, invoice);
    const collection = (await run("collection.save", { customer: { name: "عميل", phone: "0500000000" }, amount: 120, method: "receipt", attachments: [file], signature })).record!;
    await runOperationsCommand(await deletion(f.parent), admin, db);
    const after = await snapshot();
    expect(after.records.filter(r => ["invoice", "return", "correction"].includes(r.kind))).toHaveLength(0);
    expect(after.records.find(r => r.id === sale.id)).toMatchObject({ status: "approved", data: { invoicedAmount: 0, lines: [{ deliveredPairs: 0 }] } });
    expect(after.records.find(r => r.id === collection.id)).toEqual(collection);
    expect(stockBalance(after, { ...line })).toBe(0);
    expect(after.movements).toHaveLength(0);
    expect(await archives()).toEqual(sentinels);
  }, 60_000);

  it("atomically rewrites a mixed invoice allocation and sales aggregates without erasing another order", async () => {
    const a = await stocked(), b = await stocked();
    const line = (batch: OpRecord) => ({ ...basics, barcode: batch.data.barcode, grade: "first", pairs: 12 });
    const sale = (await run("sales.save", { customer: { name: "عميل مشترك", phone: "0500000000" }, lines: [line(a.batch), line(b.batch)], signature })).record!;
    await run("sales.send", { signature }, sale); await run("sales.approve", { signature }, sale);
    await run("sales.deliver", { mode: "full", lines: [{ index: 0, pairs: 12 }, { index: 1, pairs: 12 }], invoiceNumber: "MIXED-450", invoiceDate: "2026-12-18", amount: 450, signature }, sale);
    const before = await snapshot(), invoice = before.records.find(r => r.kind === "invoice")!;
    const financialAdjustments = [{ recordId: invoice.id, amount: 120 }];
    const plan = productionOrderDeletionPlan(before, a.parent.id, { financialAdjustments }), command = await deletion(a.parent), persistedBefore = await persisted();
    command.data.financialAdjustments = financialAdjustments;
    expect(plan.recordIds).not.toContain(invoice.id);
    await expect(runOperationsCommand(command, admin, guarded(raw, "INSERT INTO op_events"))).rejects.toThrow("injected failure");
    expect(await persisted()).toEqual(persistedBefore);
    await runOperationsCommand(command, admin, db);
    const after = await snapshot(), retained = after.records.find(r => r.id === invoice.id)!;
    expect(retained.version).toBe(invoice.version + 1);
    expect(retained.data).toMatchObject({ pairs: 12, amount: 330, lines: [{ index: 1, pairs: 12 }] });
    expect(retained.data.lines).toEqual([invoice.data.lines[1]]);
    expect(retained.data.lines[0].allocations).toEqual(invoice.data.lines[1].allocations);
    expect(after.records.find(r => r.id === sale.id)).toMatchObject({ status: "partial", data: { invoicedAmount: 330, lines: [{ deliveredPairs: 0 }, { deliveredPairs: 12 }] } });
    expect(after.records.find(r => r.id === a.parent.id)!.data.orderCascadeDeletion.financialEffects).toEqual(plan.financialRequirements);
    expect(after.records.find(r => r.id === b.batch.id)).toEqual(before.records.find(r => r.id === b.batch.id));
    expect(after.events.some(e => plan.eventIds.includes(e.id))).toBe(false);
    expect(stockBalance(after, line(b.batch))).toBe(0);
    expect(await archives()).toEqual(sentinels);
  }, 60_000);

  it("persists explicit collection partial/full/zero plus corrections without inferring any customer link, and rolls back all finance", async () => {
    const parent = await order(), other = await order();
    const collect = async (amount: number, name = "الاسم نفسه ليس علاقة") => (await run("collection.save", {
      customer: { name, phone: "0500000000" }, amount, method: "receipt", attachments: [file], signature,
    })).record!;
    const partial = await collect(500), full = await collect(80.55, "رابط مثبت إداريًا باسم مختلف"), zero = await collect(30), unselected = await collect(250);
    await run("record.correct", { reason: "تصحيح التحصيل الأصلي", signature }, partial);
    const before = await snapshot(), command = await deletion(parent);
    command.data.financialAdjustments = [{ recordId: partial.id, amount: 120.11 }, { recordId: full.id, amount: 80.55 }, { recordId: zero.id, amount: 0 }];
    const plan = productionOrderDeletionPlan(before, parent.id, { financialAdjustments: command.data.financialAdjustments });
    const physical = await persisted();
    await expect(runOperationsCommand(command, admin, guarded(raw, "INSERT INTO op_events"))).rejects.toThrow("injected failure");
    expect(await persisted()).toEqual(physical);
    const result = await runOperationsCommand(command, admin, db), after = await snapshot();
    expect(result.record!.data.orderCascadeDeletion.financialEffects).toEqual(plan.financialRequirements);
    expect(after.records.find(r => r.id === partial.id)).toMatchObject({ version: partial.version + 1, data: { amount: 379.89 } });
    expect(after.records.some(r => r.id === full.id)).toBe(false);
    expect(after.records.find(r => r.id === zero.id)).toMatchObject({ version: zero.version + 1, data: { amount: 30 } });
    expect(after.records.find(r => r.id === unselected.id)).toEqual(unselected);
    expect(after.records.find(r => r.id === other.id)).toEqual(before.records.find(r => r.id === other.id));
    const correction = after.records.find(r => r.kind === "correction" && r.data.targetId === partial.id)!;
    expect(correction.data).toMatchObject({ collectionAmountDelta: -379.89, originalSnapshot: { data: { amount: 379.89 } }, financialEffects: [{ amount: -379.89 }] });
    expect(after.events.find(e => e.action === "record.correct" && e.recordId === correction.id)!.snapshot.collectionAmountDelta).toBe(-379.89);
    const day = new Date(partial.createdAt).toISOString().slice(0, 10);
    expect(buildOperationsReport(after, day, day).metrics.collectionAmount).toBeCloseTo(280, 2);
    expect(await runOperationsCommand(command, admin, db)).toMatchObject({ idempotent: true });
    const unchanged = await persisted();
    await expect(runOperationsCommand({ ...command, data: { ...command.data, financialAdjustments: [{ recordId: partial.id, amount: 120.12 }] } }, admin, db)).rejects.toThrow("مفتاح");
    expect(await persisted()).toEqual(unchanged);
    expect(await archives()).toEqual(sentinels);
  }, 60_000);

  it("rejects missing, invalid, duplicate, nonfinancial and extraneous amounts with zero SQL changes; stale review stays protected", async () => {
    const a = await stocked(), b = await stocked();
    const line = (batch: OpRecord) => ({ ...basics, barcode: batch.data.barcode, grade: "first", pairs: 12 });
    const sale = (await run("sales.save", { customer: { name: "عميل", phone: "0500000000" }, lines: [line(a.batch), line(b.batch)], signature })).record!;
    await run("sales.send", { signature }, sale); await run("sales.approve", { signature }, sale);
    await run("sales.deliver", { mode: "full", lines: [{ index: 0, pairs: 12 }, { index: 1, pairs: 12 }], invoiceNumber: "INVALID-MIXED", invoiceDate: "2026-12-18", amount: 450, signature }, sale);
    const before = await snapshot(), invoice = before.records.find(r => r.kind === "invoice")!, command = await deletion(a.parent), physical = await persisted();
    const invalid = [undefined, [{ recordId: invoice.id, amount: -1 }], [{ recordId: invoice.id, amount: NaN }],
      [{ recordId: invoice.id, amount: 0.001 }], [{ recordId: invoice.id, amount: 450.01 }],
      [{ recordId: invoice.id, amount: 120 }, { recordId: invoice.id, amount: 120 }], [{ recordId: a.batch.id, amount: 0 }],
      [{ recordId: "op-99999-1", amount: 0 }], [{ recordId: invoice.id, amount: 120, extra: true }]];
    for (const financialAdjustments of invalid) {
      const data = { ...command.data, ...(financialAdjustments === undefined ? {} : { financialAdjustments }) };
      await expect(runOperationsCommand({ ...command, data }, admin, db)).rejects.toThrow();
      expect(await persisted()).toEqual(physical);
    }
    command.data.financialAdjustments = [{ recordId: invoice.id, amount: 120 }];
    await order();
    const changed = await persisted();
    await expect(runOperationsCommand(command, admin, db)).rejects.toThrow("المراجعة");
    expect(await persisted()).toEqual(changed);
    expect(await archives()).toEqual(sentinels);
  }, 60_000);
});
