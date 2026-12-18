import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { sql, type SQL } from "drizzle-orm";
import * as engine from "../shared/operations-engine";
import { EMPTY_OP_STATE, type OpActor, type OpRecord, type OpState } from "../shared/operations-model";
import {
  canReadOperationProductCatalog,
  ensureOperationsSchema,
  getOperationsSnapshot,
  mapLegacyOperationProduct,
  operationProductCatalog,
  runOperationsCommand,
  type LegacyOperationProduct,
  type OperationsDatabase,
} from "../server/operations-repository";
import { operationsCommandSchema } from "../server/operations-router";

const at = "2026-12-15T08:00:00.000Z";
const admin: OpActor = { id: 1, name: "مدير اختبار", role: "admin", isActive: 1 };
const production: OpActor = { id: 2, name: "مدير إنتاج اختبار", role: "manager", department: "production", isActive: 1 };
const worker: OpActor = { id: 3, name: "عامل روسو اختبار", role: "user", department: "rosso", isActive: 1 };
const sales: OpActor = { id: 4, name: "مندوب اختبار", role: "user", department: "sales", isActive: 1 };
const board: OpActor = { id: 5, name: "تقارير إدارة عليا", role: "manager", department: "upper_management", isActive: 1 };
const legacy = (id = 1, extra: Partial<LegacyOperationProduct> = {}): LegacyOperationProduct => ({
  id, barcode: `OLD-${id}`, name: `جورب ${id}`, size: "L", color: "أبيض",
  weightGrams: "0.00", yarnDetails: null, imageUrl: null, attachments: null,
  isActive: 1, createdBy: 8, createdAt: at, updatedAt: at, ...extra,
});
const product = (id: string, status = "active", legacyProductId?: number | string): OpRecord => ({
  id, kind: "product", reference: `CATALOG-${id}`, status, version: 2,
  ownerId: admin.id, assigneeId: null, createdAt: at, updatedAt: at,
  data: { name: "مرجع حديث", size: "M", color: "أزرق", ...(legacyProductId === undefined ? {} : { legacyProductId }) },
});
const order = (assigneeId: number | null): OpRecord => ({
  id: "op-10-1", kind: "production_order", reference: "ORDER-TEST", status: "sent", version: 1,
  ownerId: sales.id, assigneeId, createdAt: at, updatedAt: at,
  data: { name: "جورب", size: "L", color: "أبيض", type: "رياضي", pairs: 12, orderKind: "product" },
});
const dialect = new MySqlDialect();

/** An explicit SQL test double: unknown queries fail instead of hiding unexpected reads/writes. */
function fakeDatabase(options: {
  state?: OpState;
  staff?: OpActor[];
  products?: LegacyOperationProduct[];
  productError?: Error;
  productResponse?: unknown;
} = {}) {
  const queries: string[] = [];
  const state = options.state ?? EMPTY_OP_STATE();
  let insideTransaction = false;
  const db: OperationsDatabase = {
    execute: async (query: SQL) => {
      expect(insideTransaction).toBe(true);
      const text = dialect.sqlToQuery(query).sql;
      queries.push(text);
      if (text.startsWith("SELECT revision FROM op_meta")) return [[{ revision: state.revision }], []];
      if (text.startsWith("SELECT document FROM op_documents")) return [state.records.map(document => ({ document })), []];
      if (text.startsWith("SELECT event FROM op_events")) return [state.events.map(event => ({ event })), []];
      if (text.startsWith("SELECT movement FROM op_movements")) return [state.movements.map(movement => ({ movement })), []];
      if (text.startsWith("SELECT id,name,role,department,position,isActive,allowedSections,toolPermissions FROM users"))
        return [(options.staff ?? [admin, production, worker, sales, board]).filter(person => person.isActive !== 0), []];
      if (text.includes(" FROM products ")) {
        if (options.productError) throw options.productError;
        if (options.productResponse !== undefined) return options.productResponse;
        return [options.products ?? [legacy()], []];
      }
      if (text.startsWith("UPDATE op_meta SET revision=")) return [{ affectedRows: 1 }, []];
      throw new Error(`Unexpected test query: ${text}`);
    },
    transaction: async (fn) => {
      insideTransaction = true;
      try { return await fn(db); }
      finally { insideTransaction = false; }
    },
  };
  return { db, queries };
}
const productQueries = (queries: string[]) => queries.filter(query => query.includes(" FROM products "));
afterEach(() => vi.restoreAllMocks());

describe("legacy product reference mapping", () => {
  it("uses virtual identity and saved fields without inventing type, percentages, prices or stock", () => {
    const record = mapLegacyOperationProduct(legacy(71, { size: null, color: null }));
    expect(record).toMatchObject({ id: "legacy-product-71", kind: "product", reference: "OLD-71", status: "active", version: 1, ownerId: 8 });
    expect(record.data).toEqual({ legacyProductId: 71, legacyBarcode: "OLD-71", name: "جورب 71", size: null, color: null, weightGrams: 0, yarnDetails: null, imageUrl: null, attachments: [], technicalProfile: null });
    for (const field of ["type", "price", "salePrice", "cost", "ratios", "yarnComposition", "pairs", "stock"]) expect(record.data).not.toHaveProperty(field);
  });

  it.each(["object", "string", "buffer"])("preserves old gram details from %s JSON without inferring percentages", (encoding) => {
    const details = { yarnWeightPerPair: 20, yarnCotton: 16, yarnRubber: 4, yarnSpandex: 0 };
    const encoded = encoding === "object" ? details : encoding === "string" ? JSON.stringify(details) : Buffer.from(JSON.stringify(details));
    const record = mapLegacyOperationProduct(legacy(1, { weightGrams: "20.00", yarnDetails: encoded, imageUrl: "https://example.invalid/old.png", attachments: '["https://example.invalid/design.pdf"]', createdAt: new Date(at) }));
    expect(record.data.yarnDetails).toEqual(details);
    expect(record.data.weightGrams).toBe(20);
    expect(record.data.imageUrl).toBe("https://example.invalid/old.png");
    expect(record.data.attachments).toEqual(["https://example.invalid/design.pdf"]);
    expect(record.data.technicalProfile).toMatchObject({
      components: [{ name: "مطاط", grams: 4, unitPricePerKg: null }, { name: "إسباندكس", grams: 0, unitPricePerKg: null }, { name: "قطن", grams: 16, unitPricePerKg: null }],
      pairWeightGrams: 20, manufacturingCostPerPair: null, yarnCostPerPair: null, totalCostPerPair: null,
    });
    expect(record.data.legacyDeclaredPairWeightGrams).toBe(20);
    expect(record.data).not.toHaveProperty("legacyTechnicalProfileNeedsReview");
    expect(record.data).not.toHaveProperty("yarnComposition");
    expect(JSON.stringify(record.data)).not.toContain("percentage");
  });

  it("does not discard explicitly saved percentages or unknown historical metadata", () => {
    const details = { yarns: [{ name: "قطن ممشط", percentage: 100 }], legacyNote: "saved explicitly" };
    const data = mapLegacyOperationProduct(legacy(1, { yarnDetails: details })).data;
    expect(data.yarnDetails).toEqual(details);
    expect(data.yarnComposition).toEqual(details.yarns);
    expect(data.technicalProfile).toBeNull();
  });

  it("preserves all exact old labels and computes only known gram sum", () => {
    const details = { yarnWeightPerPair: 22, yarnRubber: 1, yarnSpandex: 2, yarnNylon: 3, yarnCotton: 4, yarnBamboo: 5, yarnSpan: 6 };
    const data = mapLegacyOperationProduct(legacy(1, { yarnDetails: details })).data;
    expect(data.technicalProfile.components.map((component: { name: string }) => component.name)).toEqual(["مطاط", "إسباندكس", "نايلون", "قطن", "بامبو", "إسبان"]);
    expect(data.technicalProfile.pairWeightGrams).toBe(21);
    expect(data.legacyDeclaredPairWeightGrams).toBe(22);
    expect(data.legacyTechnicalProfileNeedsReview).toBe(true);
    expect(data).not.toHaveProperty("yarnComposition");
    expect(JSON.stringify(data)).not.toContain("70/40");
  });

  it.each([
    [{ name: "قطن ممشط", grams: 16 }, { name: "مطاط 110", grams: 4 }],
    { components: [{ name: "قطن ممشط", grams: 16 }, { name: "مطاط 110", grams: 4 }] },
  ])("recognizes explicit named gram arrays without guessing ratios or prices", details => {
    const data = mapLegacyOperationProduct(legacy(1, { yarnDetails: details })).data;
    expect(data.technicalProfile).toMatchObject({ components: [{ name: "قطن ممشط", grams: 16, unitPricePerKg: null }, { name: "مطاط 110", grams: 4, unitPricePerKg: null }], pairWeightGrams: 20, yarnCostPerPair: null, totalCostPerPair: null });
    expect(data).not.toHaveProperty("yarnComposition");
  });

  it("keeps valid gram entries only and flags invalid or duplicated weights for review", () => {
    const details = [{ name: "قطن", grams: "16" }, { name: "قطن", grams: 1 }, { name: "مطاط", grams: -2 }, { name: "نايلون", grams: "not known" }, { name: "بامبو", grams: null }, { grams: 9 }];
    const data = mapLegacyOperationProduct(legacy(1, { yarnDetails: details })).data;
    expect(data.technicalProfile.components).toEqual([{ name: "قطن", grams: 16, unitPricePerKg: null }]);
    expect(data.technicalProfile.pairWeightGrams).toBe(16);
    expect(data.legacyTechnicalProfileNeedsReview).toBe(true);
    expect(data.yarnDetails).toEqual(details);
  });

  it("does not treat unknown structures or saved weights alone as a full technical profile", () => {
    const data = mapLegacyOperationProduct(legacy(1, { weightGrams: 40, yarnDetails: { yarnWeightPerPair: 40, uncertain: { cotton: 30 } } })).data;
    expect(data.technicalProfile).toBeNull();
    expect(data.legacyDeclaredPairWeightGrams).toBe(40);
    expect(data.legacyTechnicalProfileNeedsReview).toBe(true);
    expect(data).not.toHaveProperty("yarnComposition");
  });

  it("rejects corrupt JSON and invalid catalog identity/weight/dates", () => {
    expect(() => mapLegacyOperationProduct(legacy(1, { yarnDetails: "{" }))).toThrow();
    expect(() => mapLegacyOperationProduct(legacy(1, { attachments: "{" }))).toThrow();
    expect(() => mapLegacyOperationProduct(legacy(0))).toThrow();
    expect(() => mapLegacyOperationProduct(legacy(1, { weightGrams: "NaN" }))).toThrow();
    expect(() => mapLegacyOperationProduct(legacy(1, { createdAt: "not a date" }))).toThrow();
  });

  it("includes every active zero-stock product beyond fifty without creating operational records", () => {
    const catalog = operationProductCatalog(Array.from({ length: 73 }, (_, index) => legacy(index + 1)), []);
    expect(catalog).toHaveLength(73);
    expect(catalog.at(-1)?.id).toBe("legacy-product-73");
    expect(catalog.every(record => record.data.weightGrams === 0 && record.status === "active")).toBe(true);
  });

  it("unions current active records and suppresses matched legacy rows even for tombstones/inactive overlays", () => {
    const rows = [legacy(1), legacy(2), legacy(3), legacy(4), legacy(5, { isActive: 0 })];
    const current = [product("op-1-1", "active", 1), product("op-2-1", "deleted", 2), product("op-3-1", "inactive", "3"), product("op-4-1"), product("op-5-1", "deleted")];
    expect(operationProductCatalog(rows, current).map(record => record.id)).toEqual(["legacy-product-4", "op-1-1", "op-4-1"]);
    expect(rows[0].name).toBe("جورب 1");
    expect(current[1].status).toBe("deleted");
  });
});

describe("catalog snapshot access and failure safety without a live DB", () => {
  it.each([admin, production, sales, board])("loads a complete SELECT-only catalog for $name", async actor => {
    const { db, queries } = fakeDatabase({ products: Array.from({ length: 73 }, (_, index) => legacy(index + 1)) });
    const snapshot = await getOperationsSnapshot(actor, db);
    expect(snapshot.productCatalog).toHaveLength(73);
    expect(snapshot.records).toEqual([]);
    expect(snapshot.events).toEqual([]);
    expect(snapshot.movements).toEqual([]);
    expect(snapshot.revision).toBe(0);
    expect(productQueries(queries)).toHaveLength(1);
    expect(productQueries(queries)[0]).toContain("WHERE isActive=1 ORDER BY id");
    expect(productQueries(queries)[0]).not.toMatch(/LIMIT|JOIN|stock|productionPairs/i);
    expect(queries.every(query => query.startsWith("SELECT "))).toBe(true);
  });

  it("omits the catalog and never reads legacy for unrelated users, including forged admin context", async () => {
    const { db, queries } = fakeDatabase({ productError: new Error("must not query legacy") });
    const snapshot = await getOperationsSnapshot({ ...worker, role: "admin" }, db);
    expect(snapshot).not.toHaveProperty("productCatalog");
    expect(productQueries(queries)).toEqual([]);
  });

  it("uses authoritative current permissions and excludes generic reports-only staff", async () => {
    const restricted = { ...production, toolPermissions: { operations_configured: true, reports: true } };
    expect(canReadOperationProductCatalog(restricted)).toBe(false);
    expect(canReadOperationProductCatalog({ ...admin, isActive: 0 })).toBe(false);
    const { db, queries } = fakeDatabase({ staff: [restricted], productError: new Error("must not query legacy") });
    expect(await getOperationsSnapshot(production, db)).not.toHaveProperty("productCatalog");
    expect(productQueries(queries)).toHaveLength(0);
  });

  it("rejects inactive/missing staff without reading products", async () => {
    const { db, queries } = fakeDatabase({ staff: [{ ...production, isActive: 0 }] });
    await expect(getOperationsSnapshot(production, db)).rejects.toThrow("غير مفعّل");
    expect(productQueries(queries)).toEqual([]);
  });

  it.each(["catalog database offline", "Table 'products' doesn't exist", "SELECT permission denied"])("propagates %s instead of manufacturing an empty catalog", async message => {
    const { db } = fakeDatabase({ productError: new Error(message) });
    await expect(getOperationsSnapshot(admin, db)).rejects.toThrow(message);
  });

  it("propagates malformed catalog SQL responses and corrupt rows", async () => {
    await expect(getOperationsSnapshot(admin, fakeDatabase({ productResponse: {} }).db)).rejects.toThrow("استجابة قاعدة البيانات غير صالحة");
    await expect(getOperationsSnapshot(admin, fakeDatabase({ products: [legacy(1, { yarnDetails: "{" })] }).db)).rejects.toThrow();
  });

  it("overlays tombstones from authoritative state without leaking them as active catalog entries", async () => {
    const state = { ...EMPTY_OP_STATE(), records: [product("op-1-1", "deleted", 1), product("op-2-1")] };
    const { db } = fakeDatabase({ state, products: [legacy(1), legacy(2)] });
    expect((await getOperationsSnapshot(admin, db)).productCatalog?.map(record => record.id)).toEqual(["legacy-product-2", "op-2-1"]);
  });
});

describe("catalog command transaction boundary", () => {
  it.each(["order.save", "order.submit", "product.save"])("passes the catalog to %s after the v2 lock within the same transaction", async action => {
    const { db, queries } = fakeDatabase();
    const reducer = vi.spyOn(engine, "applyCommand").mockImplementation(state => ({ state, idempotent: false }));
    const result = await runOperationsCommand({ key: `catalog-${action}`, action, data: {} }, admin, db);
    expect(reducer).toHaveBeenCalledOnce();
    expect(reducer.mock.calls[0][4]?.productCatalog?.[0].id).toBe("legacy-product-1");
    expect(queries[0]).toContain("FOR UPDATE");
    expect(productQueries(queries)).toHaveLength(1);
    expect(result.snapshot.productCatalog?.[0].id).toBe("legacy-product-1");
  });

  it("returns a complete reference catalog after a successful non-order command", async () => {
    const { db, queries } = fakeDatabase({ products: [legacy(1)] });
    const reducer = vi.spyOn(engine, "applyCommand").mockImplementation(state => ({ state, idempotent: false }));
    const result = await runOperationsCommand({ key: "unrelated", action: "machine.save", data: { name: "M" } }, admin, db);
    expect(reducer.mock.calls[0][4]?.productCatalog).toBeUndefined();
    expect(result.snapshot.productCatalog).toHaveLength(1);
    expect(productQueries(queries)).toHaveLength(1);
  });

  it("propagates catalog errors before reducer/persistence for a relevant new command", async () => {
    const { db, queries } = fakeDatabase({ productError: new Error("catalog read failed") });
    const reducer = vi.spyOn(engine, "applyCommand");
    await expect(runOperationsCommand({ key: "fail-catalog", action: "product.save", data: {} }, admin, db)).rejects.toThrow("catalog read failed");
    expect(reducer).not.toHaveBeenCalled();
    expect(queries.every(query => query.startsWith("SELECT "))).toBe(true);
  });

  it("does not reread legacy on an existing key even if legacy is unavailable", async () => {
    const command = { key: "catalog-retry", action: "order.save", data: {} };
    const state = { ...EMPTY_OP_STATE(), events: [{ id: "op-event-1", key: command.key, action: command.action, recordId: "op-1-1", recordKind: "production_order" as const, at, actorId: admin.id, actorName: admin.name, version: 1, snapshot: { _command: command } }] };
    const { db, queries } = fakeDatabase({ state, productError: new Error("must not reread legacy") });
    const reducer = vi.spyOn(engine, "applyCommand").mockImplementation(input => ({ state: input, idempotent: true }));
    expect((await runOperationsCommand(command, admin, db)).idempotent).toBe(true);
    expect(reducer.mock.calls[0][4]?.productCatalog).toBeUndefined();
    expect(productQueries(queries)).toHaveLength(0);
    expect(queries.every(query => query.startsWith("SELECT "))).toBe(true);
  });

  it("uses the actual reducer for product retries and key collisions without legacy connectivity", async () => {
    const command = { key: "real-catalog-retry", action: "product.save", data: { name: "saved product" } };
    const record = product("op-1-1");
    const state = { ...EMPTY_OP_STATE(), records: [record], events: [{ id: "op-event-1", key: command.key,
      action: command.action, recordId: record.id, recordKind: "product" as const, at,
      actorId: admin.id, actorName: admin.name, version: record.version, snapshot: { _command: command } }] };
    const { db, queries } = fakeDatabase({ state, productError: new Error("legacy unavailable on retry") });
    const result = await runOperationsCommand(command, admin, db);
    expect(result.idempotent).toBe(true);
    expect(result.record?.id).toBe(record.id);
    expect(result.snapshot).not.toHaveProperty("productCatalog");
    await expect(runOperationsCommand({ ...command, data: { name: "collision" } }, admin, db)).rejects.toThrow("مفتاح الإجراء مستخدم");
    expect(productQueries(queries)).toHaveLength(0);
    expect(queries.every(query => query.startsWith("SELECT "))).toBe(true);
  });

  it("re-overlays new/deleted v2 references in the response without another legacy read", async () => {
    const { db, queries } = fakeDatabase({ products: [legacy(1), legacy(2)] });
    vi.spyOn(engine, "applyCommand").mockImplementation(state => ({ state: { ...state, records: [product("op-1-1", "deleted", 1), product("op-2-1", "active", 2)] }, idempotent: true }));
    const result = await runOperationsCommand({ key: "overlay-response", action: "product.save", data: {} }, admin, db);
    expect(result.snapshot.productCatalog?.map(record => record.id)).toEqual(["op-2-1"]);
    expect(productQueries(queries)).toHaveLength(1);
  });
});

describe("authoritative order receipt validation", () => {
  const receipt = { key: "receive-test", action: "order.receive", id: "op-10-1", version: 1, data: {} };
  it.each([
    { assigneeId: worker.id, staff: [admin, production, worker], actor: admin },
    { assigneeId: 9999, staff: [admin, production], actor: admin },
    { assigneeId: production.id, staff: [admin, { ...production, isActive: 0 }], actor: admin },
    { assigneeId: production.id, staff: [admin, { ...production, toolPermissions: { operations_configured: true, reports: true } }], actor: admin },
    { assigneeId: production.id, staff: [admin, production, sales], actor: { ...sales, role: "admin", department: "production" } },
  ])("rejects invalid, inactive, permission-revoked, or forged receipt $assigneeId", async ({ assigneeId, staff, actor }) => {
    const { db, queries } = fakeDatabase({ state: { ...EMPTY_OP_STATE(), records: [order(assigneeId)] }, staff });
    const reducer = vi.spyOn(engine, "applyCommand");
    await expect(runOperationsCommand(receipt, actor, db)).rejects.toThrow();
    expect(reducer).not.toHaveBeenCalled();
    expect(productQueries(queries)).toHaveLength(0);
  });

  it.each([production, admin])("allows assigned active production director or admin to reach reducer: $name", async actor => {
    const { db, queries } = fakeDatabase({ state: { ...EMPTY_OP_STATE(), records: [order(production.id)] } });
    const reducer = vi.spyOn(engine, "applyCommand").mockImplementation(state => ({ state, idempotent: false }));
    await runOperationsCommand(receipt, actor, db);
    expect(reducer).toHaveBeenCalledOnce();
    expect(productQueries(queries)).toHaveLength(1);
  });
});

describe("catalog action RPC input contract", () => {
  it.each(["product.save", "product.delete", "order.receive"])("accepts %s while retaining normal operational IDs", action => {
    expect(operationsCommandSchema.safeParse({ key: "schema", action, id: "op-1-1", version: 1, data: { productId: "legacy-product-73" } }).success).toBe(true);
    expect(operationsCommandSchema.safeParse({ key: "schema", action, id: "legacy-product-73", version: 1, data: {} }).success).toBe(false);
  });
});

const isolated = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" && Boolean(process.env.DATABASE_URL);
describe.skipIf(!isolated)("product catalog isolated database acceptance", () => {
  let pool: Pool;
  let db: OperationsDatabase;
  beforeAll(async () => {
    if (!isolated) throw new Error("Refusing database writes outside manus-webdev-test");
    const uri = new URL(process.env.DATABASE_URL!);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname)) throw new Error("Catalog tests require a local isolated database");
    const database = `product_catalog_${process.pid}_${Date.now()}`;
    const bootstrap = createPool(uri.toString());
    try { await bootstrap.query(`CREATE DATABASE ${database}`); }
    finally { await bootstrap.end(); }
    uri.pathname = `/${database}`;
    pool = createPool({ uri: uri.toString(), timezone: "Z" });
    const schema = readFileSync(new URL("../scripts/operations-test-schema.sql", import.meta.url), "utf8");
    for (const statement of schema.split(";").filter(statement => statement.trim())) await pool.query(statement);
    db = drizzle(pool) as unknown as OperationsDatabase;
    for (const actor of [admin, production, worker, sales, board]) {
      await db.execute(sql`INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (${actor.id},${`catalog-${actor.id}`},${actor.name},${`catalog-${actor.id}`},${`catalog-${actor.id}@example.invalid`},'ISOLATED_ONLY_PASSWORD',${actor.role},${actor.department ?? null},1)`);
    }
    for (let id = 1; id <= 74; id++) {
      await db.execute(sql`INSERT INTO products(id,barcode,name,size,color,weightGrams,yarnDetails,isActive,createdBy) VALUES (${id},${`OLD-${id}`},${`جورب ${id}`},'L','أبيض',0,${JSON.stringify({ yarnCotton: 16, yarnRubber: 4 })},${id === 74 ? 0 : 1},1)`);
    }
    await ensureOperationsSchema(db);
  }, 60_000);
  afterAll(async () => { await pool?.end(); });

  it("reads every active product with zero movements and leaves products/users/op namespace unchanged", async () => {
    const [productsBefore] = await pool.query("SELECT * FROM products ORDER BY id");
    const [usersBefore] = await pool.query("SELECT * FROM users ORDER BY id");
    const snapshot = await getOperationsSnapshot(production, db);
    expect(snapshot.productCatalog).toHaveLength(73);
    expect(snapshot.productCatalog?.at(-1)?.id).toBe("legacy-product-73");
    expect(snapshot.productCatalog?.every(record => record.data.weightGrams === 0)).toBe(true);
    expect(snapshot.productCatalog?.[0].data.yarnDetails).toEqual({ yarnCotton: 16, yarnRubber: 4 });
    expect(snapshot.records).toEqual([]);
    expect(snapshot.events).toEqual([]);
    expect(snapshot.movements).toEqual([]);
    expect(snapshot.revision).toBe(0);
    expect((await pool.query("SELECT * FROM products ORDER BY id"))[0]).toEqual(productsBefore);
    expect((await pool.query("SELECT * FROM users ORDER BY id"))[0]).toEqual(usersBefore);
  });

  it("does not expose the catalog to a stage worker even with forged context claims", async () => {
    expect(await getOperationsSnapshot({ ...worker, role: "admin" }, db)).not.toHaveProperty("productCatalog");
  });

  it("unions durable v2 products and never resurrects a deleted legacy-backed reference", async () => {
    for (const record of [product("op-1-1", "active", 1), product("op-2-1", "deleted", 2), product("op-3-1")]) {
      await db.execute(sql`INSERT INTO op_documents(namespace,id,kind,reference,owner_id,assignee_id,version,document) VALUES ('v2',${record.id},${record.kind},${record.reference},${record.ownerId},NULL,${record.version},${JSON.stringify(record)})`);
    }
    const snapshot = await getOperationsSnapshot(admin, db);
    expect(snapshot.productCatalog).toHaveLength(73);
    expect(snapshot.productCatalog?.some(record => ["legacy-product-1", "legacy-product-2", "op-2-1"].includes(record.id))).toBe(false);
    expect(snapshot.productCatalog?.filter(record => record.id.startsWith("op-")).map(record => record.id)).toEqual(["op-1-1", "op-3-1"]);
    const [legacyRows] = await pool.query("SELECT id,isActive FROM products WHERE id IN (1,2)");
    expect(legacyRows).toEqual([{ id: 1, isActive: 1 }, { id: 2, isActive: 1 }]);
  });
});
