import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { sql } from "drizzle-orm";
import { applyCommand } from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpCommand,
} from "../shared/operations-model";
import {
  ensureOperationsSchema,
  getOperationsSnapshot,
  runOperationsCommand,
  type OperationsDatabase,
} from "../server/operations-repository";
import { operationsCommandSchema } from "../server/operations-router";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = {
  id: 1,
  name: "أدمن مستقل",
  role: "admin",
  isActive: 1,
};
const production: OpActor = {
  id: 2,
  name: "مدير إنتاج مستقل",
  role: "manager",
  department: "production",
  isActive: 1,
};
const now = new Date("2026-12-17T13:00:00.000Z");
const command = (overrides = {}): OpCommand => ({
  key: "submit-order-test",
  action: "order.submit",
  data: {
    name: "عينة جورب",
    size: "M",
    color: "أبيض",
    pairs: 36,
    type: "رياضي",
    source: "warehouse",
    customer: { name: "عميل اختبار", phone: "0500000000" },
    yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
    orderKind: "sample",
    instructions: "اختبار العينة وفق المقاس واللون المحددين",
    dueAt: "2026-12-22T11:30:00.000Z",
    signature,
    attachments: [
      {
        key: "private/operations/1/order-design.pdf",
        name: "تصميم اختبار.pdf",
        mime: "application/pdf",
      },
    ],
    planId: null,
    ...overrides,
  },
});

describe("production order save and handoff", () => {
  it("accepts the protected submit API contract", () => {
    expect(operationsCommandSchema.parse(command()).action).toBe(
      "order.submit",
    );
  });
  it("saves and sends one signed version with no invented yarn or movements", () => {
    const result = applyCommand(EMPTY_OP_STATE(), command(), admin, now, {
      productionReceiverId: 2,
    });
    expect(result.record).toMatchObject({
      ownerId: 1,
      assigneeId: 2,
      status: "sent",
      version: 1,
      data: { orderKind: "sample", sendCount: 1, sentAt: now.toISOString() },
    });
    expect(
      result.state.records.filter((r) => r.kind === "production_order"),
    ).toHaveLength(1);
    expect(
      result.state.records.filter((r) => r.kind === "product"),
    ).toHaveLength(1);
    expect(
      result.state.events.filter((e) => e.recordKind === "production_order"),
    ).toHaveLength(1);
    expect(result.state.events[0].signature).toBe(signature);
    expect(result.state.movements).toEqual([]);
  });
  it("does not duplicate a save when the same request is retried", () => {
    const first = applyCommand(EMPTY_OP_STATE(), command(), admin, now, {
      productionReceiverId: 2,
    });
    const retry = applyCommand(first.state, command(), admin);
    expect(retry.idempotent).toBe(true);
    expect(retry.state).toEqual(first.state);
  });
  it("amends and resends the same order in one new version", () => {
    const first = applyCommand(EMPTY_OP_STATE(), command(), admin, now, {
      productionReceiverId: 2,
    });
    const edit = {
      ...command({ pairs: 48 }),
      key: "submit-order-edit",
      id: first.record!.id,
      version: 1,
    };
    const result = applyCommand(first.state, edit, admin, now, {
      productionReceiverId: 2,
    });
    expect(result.record).toMatchObject({
      id: first.record!.id,
      version: 2,
      status: "sent",
      data: { pairs: 48, sendCount: 2 },
    });
    expect(
      result.state.records.filter((r) => r.kind === "production_order"),
    ).toHaveLength(1);
    expect(
      result.state.records.filter((r) => r.kind === "product"),
    ).toHaveLength(1);
  });
  it("rejects invalid type, missing signature or recipient without modifying the input", () => {
    const state = EMPTY_OP_STATE();
    expect(() =>
      applyCommand(state, command({ orderKind: "invalid" }), admin, now, {
        productionReceiverId: 2,
      }),
    ).toThrow("نوع أمر الإنتاج");
    expect(() =>
      applyCommand(state, command({ signature: "" }), admin, now, {
        productionReceiverId: 2,
      }),
    ).toThrow();
    expect(() => applyCommand(state, command(), admin, now)).toThrow();
    expect(state).toEqual(EMPTY_OP_STATE());
  });
});

const isolated =
  process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" &&
  Boolean(process.env.DATABASE_URL);
describe.skipIf(!isolated)("order handoff on private isolated MySQL", () => {
  let pool: Pool, db: OperationsDatabase;
  beforeAll(async () => {
    const uri = new URL(process.env.DATABASE_URL!);
    if (
      !isolated ||
      !["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname)
    )
      throw new Error("Refusing factory database");
    const bootstrap = createPool(uri.toString());
    const database = `order_handoff_${process.pid}_${Date.now()}`;
    try {
      await bootstrap.query(`CREATE DATABASE ${database}`);
    } finally {
      await bootstrap.end();
    }
    uri.pathname = `/${database}`;
    pool = createPool({ uri: uri.toString(), timezone: "Z" });
    for (const statement of readFileSync(
      new URL("../scripts/operations-test-schema.sql", import.meta.url),
      "utf8",
    )
      .split(";")
      .filter((s) => s.trim()))
      await pool.query(statement);
    await pool.query(
      "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (1,'handoff-admin','أدمن مستقل','handoff-admin','admin@example.invalid','TEST_ONLY','admin',NULL,1),(2,'handoff-director','مدير إنتاج مستقل','handoff-director','director@example.invalid','TEST_ONLY','manager','production',1),(3,'handoff-store','مستودع مستقل','handoff-store','store@example.invalid','TEST_ONLY','user','warehouse',1),(4,'handoff-sales','مندوب مستقل','handoff-sales','sales@example.invalid','TEST_ONLY','user','sales',1),(5,'handoff-disabled','مدير معطل','handoff-disabled','disabled@example.invalid','TEST_ONLY','manager','production',0)",
    );
    db = drizzle(pool) as unknown as OperationsDatabase;
    await ensureOperationsSchema(db);
    await pool.query(
      "CREATE TABLE IF NOT EXISTS op_files (file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255) NOT NULL, mime VARCHAR(60) NOT NULL, byte_count INT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX (owner_id))",
    );
    const file = command().data.attachments[0];
    await pool.query(
      "INSERT INTO op_files (file_key,owner_id,name,mime,byte_count) VALUES (?,?,?,?,0)",
      [file.key, admin.id, file.name, file.mime],
    );
  }, 60000);
  beforeEach(async () => {
    for (const table of ["op_documents", "op_events", "op_movements"])
      await pool.query(`DELETE FROM ${table}`);
    await pool.query("UPDATE op_meta SET revision=0");
    await pool.query("UPDATE users SET isActive=IF(id=5,0,1)");
  });
  afterAll(async () => {
    await pool?.end();
  });
  it("assigns the real active production director and appears in his inbox", async () => {
    const [accounts] = await pool.query("SELECT * FROM users ORDER BY id");
    const saved = await runOperationsCommand(command(), admin, db);
    expect(saved.record).toMatchObject({
      assigneeId: 2,
      status: "sent",
      version: 1,
    });
    const inbox = await getOperationsSnapshot(production, db);
    expect(
      inbox.records.filter((r) => r.kind === "production_order"),
    ).toHaveLength(1);
    expect(
      inbox.records.find((r) => r.kind === "production_order")!.data
        .instructions,
    ).toBe(command().data.instructions);
    expect(inbox.movements).toEqual([]);
    const [after] = await pool.query("SELECT * FROM users ORDER BY id");
    expect(after).toEqual(accounts);
  });
  it("rolls back the saved document if writing its dispatch event fails", async () => {
    const dialect = new MySqlDialect();
    const failing: OperationsDatabase = {
      execute: (query) => db.execute(query),
      transaction: (fn, config) =>
        db.transaction(
          (tx) =>
            fn({
              execute: (query) => {
                if (
                  dialect
                    .sqlToQuery(query)
                    .sql.startsWith("INSERT INTO op_events")
                )
                  throw new Error("isolated dispatch event failure");
                return tx.execute(query);
              },
              transaction: (callback, options) =>
                tx.transaction(callback, options),
            }),
          config,
        ),
    };
    await expect(
      runOperationsCommand(command(), admin, failing),
    ).rejects.toThrow("isolated dispatch event failure");
    const after = await getOperationsSnapshot(admin, db);
    expect(after.records).toEqual([]);
    expect(after.events).toEqual([]);
    expect(after.revision).toBe(0);
  });
  it("rejects a wrong or disabled recipient and absence of a director with no draft left", async () => {
    await expect(
      runOperationsCommand(command({ assigneeId: 3 }), admin, db),
    ).rejects.toThrow("مدير الإنتاج");
    await expect(
      runOperationsCommand(command({ assigneeId: 5 }), admin, db),
    ).rejects.toThrow("غير مفعّل");
    await pool.query("UPDATE users SET isActive=0 WHERE id=2");
    await expect(runOperationsCommand(command(), admin, db)).rejects.toThrow(
      "لا يوجد مدير إنتاج",
    );
    expect((await getOperationsSnapshot(admin, db)).records).toEqual([]);
  });
  it("keeps an automatic-target retry globally idempotent even after director deactivation", async () => {
    const first = await runOperationsCommand(command(), admin, db);
    await pool.query("UPDATE users SET isActive=0 WHERE id=2");
    const retry = await runOperationsCommand(command(), admin, db);
    expect(retry.idempotent).toBe(true);
    expect(retry.record).toEqual(first.record);
    expect(
      retry.snapshot.events.filter((e) => e.recordKind === "production_order"),
    ).toHaveLength(1);
  });
  it("starts the sample directly without a yarn request and preserves its order details", async () => {
    const order = (await runOperationsCommand(command(), admin, db)).record!;
    const machine = (
      await runOperationsCommand(
        {
          key: "handoff-machine",
          action: "machine.save",
          data: { name: "RB1" },
        },
        admin,
        db,
      )
    ).record!;
    const shift = (
      await runOperationsCommand(
        {
          key: "handoff-shift",
          action: "shift.save",
          data: { name: "صباحية" },
        },
        admin,
        db,
      )
    ).record!;
    await runOperationsCommand(
      {
        key: "handoff-receive",
        action: "order.receive",
        id: order.id,
        version: order.version,
        data: { signature },
      },
      production,
      db,
    );
    const result = await runOperationsCommand(
      {
        key: "handoff-start",
        action: "batch.start",
        data: {
          orderId: order.id,
          machineId: machine.id,
          shiftId: shift.id,
          name: order.data.name,
          size: order.data.size,
          color: order.data.color,
          type: order.data.type,
          signature,
        },
      },
      production,
      db,
    );
    expect(result.record).toMatchObject({
      status: "running",
      data: {
        orderId: order.id,
        orderKind: "sample",
        instructions: order.data.instructions,
      },
    });
    expect(result.snapshot.records.some((r) => r.kind === "yarn_request")).toBe(
      false,
    );
    expect(result.snapshot.movements).toEqual([]);
    await expect(
      runOperationsCommand(
        {
          ...command(),
          key: "handoff-edit-after-start",
          id: order.id,
          version: (await getOperationsSnapshot(admin, db)).records.find(
            (r) => r.id === order.id,
          )!.version,
        },
        admin,
        db,
      ),
    ).rejects.toThrow("آثار إنتاج أو صرف");
  });
  it("lets the director request materials only when needed, linked to the same order", async () => {
    const order = (
      await runOperationsCommand(command({ orderKind: "product" }), admin, db)
    ).record!;
    await runOperationsCommand(
      {
        key: "handoff-yarn-order-receive",
        action: "order.receive",
        id: order.id,
        version: order.version,
        data: { signature },
      },
      production,
      db,
    );
    const request = await runOperationsCommand(
      {
        key: "handoff-yarn",
        action: "yarn.save",
        data: {
          productionOrderId: order.id,
          warehouseManagerId: admin.id,
          notes: "طلب",
          lines: [{ name: "قطن", number: "20", color: "أبيض", grams: 500 }],
          signature,
          attachments: [],
        },
      },
      production,
      db,
    );
    expect(request.record).toMatchObject({
      ownerId: 2,
      status: "draft",
      data: {
        productionOrderId: order.id,
        warehouseManagerId: admin.id,
        requestNotes: "طلب",
        lines: [{ issuedGrams: 0 }],
      },
    });
    expect(request.snapshot.movements).toEqual([]);
  });
});
