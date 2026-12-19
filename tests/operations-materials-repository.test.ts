import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  ensureOperationsSchema,
  getOperationsSnapshot,
  runOperationsCommand,
  type OperationsDatabase,
} from "../server/operations-repository";
import { operationsCommandSchema } from "../server/operations-router";
import { materialsDeadline } from "../shared/operations-materials";
import type {
  OpActor,
  OpCommand,
  OpData,
  OpRecord,
} from "../shared/operations-model";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = {
  id: 1,
  name: "أدمن مواد معزول",
  role: "admin",
  isActive: 1,
};
const production: OpActor = {
  id: 2,
  name: "مدير الإنتاج المعتمد",
  role: "manager",
  department: "production",
  isActive: 1,
};
const warehouse: OpActor = {
  id: 3,
  name: "مدير المستودعات المعتمد",
  role: "supervisor",
  department: "المستودعات",
  isActive: 1,
};
const otherWarehouse: OpActor = { ...warehouse, id: 4, name: "مستودعات آخر" };
const worker: OpActor = {
  ...warehouse,
  id: 5,
  role: "user",
  name: "عامل مستودع",
};
const otherProduction: OpActor = {
  ...production,
  id: 6,
  name: "مدير إنتاج آخر",
};
const disabled: OpActor = { ...warehouse, id: 7, isActive: 0, name: "معطل" };
const actors = [
  admin,
  production,
  warehouse,
  otherWarehouse,
  worker,
  otherProduction,
  disabled,
];
const notes = "الملاحظات والإجراءات المنفذة";
const design = {
  key: "private/operations/1/materials-design.pdf",
  name: "تصميم.pdf",
  mime: "application/pdf",
};
const basics = {
  name: "منتج مواد معزول",
  size: "M",
  color: "أبيض",
  colorNumber: "0012",
  type: "رياضي",
  yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
};
const yarn = {
  name: "خيط",
  number: "001A",
  color: "أبيض",
  colorNumber: "00Y",
  grams: 0.3,
};
const rawLine = {
  name: "عبوة",
  number: "002B",
  quantity: 0.3,
  unit: "أخرى",
  otherUnit: "متر",
};
const shortageDueAt = "2090-01-02T11:00:00+03:00";
const isolated =
  process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" &&
  Boolean(process.env.DATABASE_URL);

describe.skipIf(!isolated)(
  "materials workflow real transactions on isolated MySQL only",
  () => {
    let pool: Pool,
      raw: OperationsDatabase,
      db: OperationsDatabase,
      sequence = 0;
    let originalUsers: unknown, originalProducts: unknown;
    const dialect = new MySqlDialect(),
      statements: string[] = [];
    function guarded(
      source: OperationsDatabase,
      fail?: string,
    ): OperationsDatabase {
      return {
        execute: (query) => {
          const statement = dialect.sqlToQuery(query).sql;
          statements.push(statement);
          if (!/^(?:SELECT\b|INSERT INTO `?op_|UPDATE `?op_)/i.test(statement))
            throw new Error(`Refusing non-operation SQL: ${statement}`);
          if (fail && statement.startsWith(fail))
            throw new Error("isolated materials persistence failure");
          return source.execute(query);
        },
        transaction: (callback, options) =>
          source.transaction((tx) => callback(guarded(tx, fail)), options),
      };
    }
    beforeAll(async () => {
      if (!isolated)
        throw new Error("Refusing database writes outside manus-webdev-test");
      const uri = new URL(process.env.DATABASE_URL!);
      if (!["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname))
        throw new Error("Refusing factory database");
      const database = `materials_${process.pid}_${Date.now()}`;
      const bootstrap = createPool(uri.toString());
      try {
        await bootstrap.query(`CREATE DATABASE ${database}`);
      } finally {
        await bootstrap.end();
      }
      uri.pathname = `/${database}`;
      pool = createPool({
        uri: uri.toString(),
        connectionLimit: 10,
        timezone: "Z",
      });
      for (const statement of readFileSync(
        new URL("../scripts/operations-test-schema.sql", import.meta.url),
        "utf8",
      )
        .split(";")
        .filter((part) => part.trim()))
        await pool.query(statement);
      for (const actor of actors)
        await pool.query(
          "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (?,?,?,?,?,?,?,?,?)",
          [
            actor.id,
            `materials-${actor.id}`,
            actor.name,
            `materials-${actor.id}`,
            `materials-${actor.id}@example.invalid`,
            "ISOLATED_MATERIALS_ONLY",
            actor.role,
            actor.department ?? null,
            actor.isActive,
          ],
        );
      await pool.query(
        "INSERT INTO products(id,barcode,name,size,color,weightGrams,isActive,createdBy) VALUES (1,'MATERIALS-ARCHIVE','مرجع لا يتغير','M','أبيض',0,1,1)",
      );
      raw = drizzle(pool) as unknown as OperationsDatabase;
      await ensureOperationsSchema(raw);
      await pool.query(
        "CREATE TABLE op_files (file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255), mime VARCHAR(60), byte_count INT NOT NULL)",
      );
      await pool.query("INSERT INTO op_files VALUES (?,?,?,?,0)", [
        design.key,
        admin.id,
        design.name,
        design.mime,
      ]);
      originalUsers = (await pool.query("SELECT * FROM users ORDER BY id"))[0];
      originalProducts = (
        await pool.query("SELECT * FROM products ORDER BY id")
      )[0];
      db = guarded(raw);
    }, 60_000);
    beforeEach(async () => {
      sequence = 0;
      statements.length = 0;
      for (const table of ["op_documents", "op_events", "op_movements"])
        await pool.query(`DELETE FROM ${table}`);
      await pool.query("UPDATE op_meta SET revision=0");
    });
    afterEach(async () => {
      expect((await pool.query("SELECT * FROM users ORDER BY id"))[0]).toEqual(
        originalUsers,
      );
      expect(
        (await pool.query("SELECT * FROM products ORDER BY id"))[0],
      ).toEqual(originalProducts);
      expect(
        statements.every((statement) =>
          /^(?:SELECT\b|INSERT INTO `?op_|UPDATE `?op_)/i.test(statement),
        ),
      ).toBe(true);
    });
    afterAll(async () => {
      await pool?.end();
    });
    const snapshot = () => getOperationsSnapshot(admin, db);
    const current = async (id: string) =>
      (await snapshot()).records.find((row) => row.id === id)!;
    async function payload(
      action: string,
      data: OpData = {},
      id?: string,
    ): Promise<OpCommand> {
      const row = id ? await current(id) : undefined;
      return operationsCommandSchema.parse({
        key: `materials-db-${++sequence}`,
        action,
        data,
        ...(row ? { id, version: row.version } : {}),
      }) as OpCommand;
    }
    async function run(
      action: string,
      data: OpData = {},
      id?: string,
      actor = production,
      database = db,
    ) {
      return runOperationsCommand(
        await payload(action, data, id),
        actor,
        database,
      );
    }
    async function order(receiverId = 2) {
      const row = (
        await run(
          "order.submit",
          {
            ...basics,
            pairs: 36,
            source: "warehouse",
            customer: { name: "عميل", phone: "0500000000" },
            dueAt: "2090-01-02T10:00:00+03:00",
            attachments: [design],
            assigneeId: receiverId,
            signature,
          },
          undefined,
          admin,
        )
      ).record!;
      await run(
        "order.receive",
        { signature },
        row.id,
        actors.find((a) => a.id === receiverId)!,
      );
      return current(row.id);
    }
    const requestData = (id: string, data: OpData = {}) => ({
      productionOrderId: id,
      warehouseManagerId: warehouse.id,
      lines: [yarn],
      materials: [rawLine],
      notes,
      signature,
      ...data,
    });
    async function request(data: OpData = {}) {
      const parent = await order();
      return (await run("yarn.submit", requestData(parent.id, data))).record!;
    }
    async function ready(data: OpData = {}) {
      const row = await request(data);
      return (
        await run(
          "yarn.warehouseReceive",
          { notes, signature },
          row.id,
          warehouse,
        )
      ).record!;
    }
    const partial = (quantity = 0) => ({
      mode: "partial",
      lines: [{ index: 0, issuedGrams: quantity }],
      materials: [{ index: 0, issuedQuantity: quantity }],
      notes,
      signature,
      shortageDueAt,
    });
    async function persisted() {
      const result: Record<string, unknown> = {};
      for (const table of [
        "op_meta",
        "op_documents",
        "op_events",
        "op_movements",
        "op_files",
      ])
        result[table] = (
          await pool.query(`SELECT * FROM ${table} ORDER BY 1,2`)
        )[0];
      return result;
    }

    it("records atomic submit with server identity/names/time/deadline and zero stock movement", async () => {
      const parent = await order(),
        start = Date.now();
      const row = (
        await run(
          "yarn.submit",
          requestData(parent.id, {
            orderNumber: "fake",
            orderDate: "fake",
            name: "fake",
            warehouseManagerName: "fake",
            productionManagerName: "fake",
            supplyDeadlineAt: "fake",
          }),
        )
      ).record!;
      expect(Date.parse(row.data.sentAt)).toBeGreaterThanOrEqual(start);
      expect(Date.parse(row.data.sentAt)).toBeLessThanOrEqual(Date.now());
      expect(row.data.supplyDeadlineAt).toBe(
        materialsDeadline(row.data.sentAt),
      );
      expect(row).toMatchObject({
        status: "sent",
        version: 1,
        assigneeId: 3,
        data: {
          materialsWorkflowVersion: 2,
          orderNumber: parent.reference,
          orderDate: parent.createdAt,
          name: basics.name,
          productionManagerId: 2,
          productionManagerName: production.name,
          warehouseManagerName: warehouse.name,
          responseCount: 0,
          receivedResponseCount: 0,
          lines: [{ colorNumber: "00Y", issuedGrams: 0 }],
          materials: [{ otherUnit: "متر", issuedQuantity: 0 }],
        },
      });
      const before = await persisted();
      await snapshot();
      expect(await persisted()).toEqual(before);
      expect((await snapshot()).movements).toEqual([]);
      expect(
        JSON.stringify(await getOperationsSnapshot(warehouse, db)),
      ).not.toContain("ISOLATED_MATERIALS_ONLY");
    });
    it("rejects notes/link/15/units/signatures/new private files without leaving a draft", async () => {
      const parent = await order(),
        before = await persisted();
      for (const data of [
        { notes: "" },
        { notes: "أ".repeat(4001) },
        { productionOrderId: null },
        { warehouseManagerId: undefined },
        { signature: "unsafe" },
        { lines: Array.from({ length: 15 }, () => yarn) },
        { materials: [{ ...rawLine, unit: "أخرى", otherUnit: "" }] },
        { attachments: [{ key: "private/operations/missing.pdf" }] },
        { lines: [], materials: [] },
      ])
        await expect(
          run("yarn.submit", requestData(parent.id, data)),
        ).rejects.toThrow();
      expect(await persisted()).toEqual(before);
    });
    it("uses authoritative active roles/permissions and rejects unassigned admin or impersonating claims", async () => {
      const parent = await order(),
        before = await persisted();
      for (const actor of [
        admin,
        otherProduction,
        { ...worker, role: "admin", department: "production" },
      ])
        await expect(
          run("yarn.submit", requestData(parent.id), undefined, actor),
        ).rejects.toThrow();
      for (const id of [worker.id, disabled.id, 9999])
        await expect(
          run(
            "yarn.submit",
            requestData(parent.id, { warehouseManagerId: id }),
          ),
        ).rejects.toThrow();
      expect(await persisted()).toEqual(before);
      const row = (await run("yarn.submit", requestData(parent.id))).record!;
      for (const actor of [
        admin,
        otherWarehouse,
        worker,
        { ...worker, role: "admin" },
      ])
        await expect(
          run("yarn.warehouseReceive", { notes, signature }, row.id, actor),
        ).rejects.toThrow();
      const [originals] = await pool.query<any[]>(
        "SELECT * FROM users WHERE id=3",
      );
      const original = originals[0];
      try {
        for (const statement of [
          "UPDATE users SET role='user' WHERE id=3",
          "UPDATE users SET role='supervisor',isActive=0 WHERE id=3",
          'UPDATE users SET isActive=1,toolPermissions=\'{"operations_configured":true,"orders":false}\' WHERE id=3',
        ]) {
          await pool.query(statement);
          await expect(
            run(
              "yarn.warehouseReceive",
              { notes, signature },
              row.id,
              warehouse,
            ),
          ).rejects.toThrow();
        }
      } finally {
        await pool.query(
          "UPDATE users SET role=?,isActive=?,toolPermissions=?,updatedAt=? WHERE id=3",
          [
            original.role,
            original.isActive,
            original.toolPermissions,
            original.updatedAt,
          ],
        );
      }
      await run(
        "yarn.warehouseReceive",
        { notes, signature },
        row.id,
        warehouse,
      );
    });
    it("permits only explicitly assigned admin recipients, not a general admin acting for someone else", async () => {
      const parent = await order(1);
      const row = (
        await run(
          "yarn.submit",
          requestData(parent.id, { warehouseManagerId: 1 }),
          undefined,
          admin,
        )
      ).record!;
      expect(row.data.productionManagerName).toBe(admin.name);
      await run("yarn.warehouseReceive", { notes, signature }, row.id, admin);
      await run(
        "yarn.issue",
        { mode: "full", notes, signature },
        row.id,
        admin,
      );
      await run("yarn.receive", { notes, signature }, row.id, admin);
      expect((await current(row.id)).status).toBe("received");
    });
    it.each([
      "yarn.submit",
      "yarn.warehouseReceive",
      "yarn.issue",
      "yarn.receive",
    ])(
      "rolls back every write when %s event persistence fails",
      async (action) => {
        const parent = await order();
        let row =
          action === "yarn.submit"
            ? undefined
            : (await run("yarn.submit", requestData(parent.id))).record!;
        if (["yarn.issue", "yarn.receive"].includes(action))
          row = (
            await run(
              "yarn.warehouseReceive",
              { notes, signature },
              row!.id,
              warehouse,
            )
          ).record!;
        if (action === "yarn.receive")
          row = (await run("yarn.issue", partial(), row!.id, warehouse))
            .record!;
        const data =
          action === "yarn.submit"
            ? requestData(parent.id)
            : action === "yarn.issue"
              ? partial()
              : { notes, signature };
        const actor = ["yarn.warehouseReceive", "yarn.issue"].includes(action)
          ? warehouse
          : production;
        const command = await payload(action, data, row?.id),
          before = await persisted();
        await expect(
          runOperationsCommand(
            command,
            actor,
            guarded(raw, "INSERT INTO op_events"),
          ),
        ).rejects.toThrow("persistence failure");
        expect(await persisted()).toEqual(before);
        const result = await runOperationsCommand(command, actor, db);
        expect(result.idempotent).toBe(false);
      },
    );
    it("serializes concurrent submit and issue/receipt retries and rejects stale competing keys", async () => {
      const parent = await order(),
        submit = await payload("yarn.submit", requestData(parent.id));
      const submitted = await Promise.all([
        runOperationsCommand(submit, production, db),
        runOperationsCommand(submit, production, db),
      ]);
      expect(submitted.map((r) => r.idempotent).sort()).toEqual([false, true]);
      const row = submitted[0].record!;
      await run(
        "yarn.warehouseReceive",
        { notes, signature },
        row.id,
        warehouse,
      );
      const issue = await payload("yarn.issue", partial(), row.id);
      const issues = await Promise.all([
        runOperationsCommand(issue, warehouse, db),
        runOperationsCommand(issue, warehouse, db),
      ]);
      expect(issues.map((r) => r.idempotent).sort()).toEqual([false, true]);
      await expect(
        runOperationsCommand(
          { ...issue, key: "stale-materials-issue" },
          warehouse,
          db,
        ),
      ).rejects.toThrow("تم تعديل السجل");
      const receive = await payload(
        "yarn.receive",
        { notes, signature },
        row.id,
      );
      const receipts = await Promise.allSettled([
        runOperationsCommand(receive, production, db),
        runOperationsCommand(
          { ...receive, key: "competing-receipt" },
          production,
          db,
        ),
      ]);
      expect(receipts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(receipts.filter((r) => r.status === "rejected")).toHaveLength(1);
      expect((await current(row.id)).data).toMatchObject({
        responseCount: 1,
        receivedResponseCount: 1,
        receivedGrams: 0,
      });
      expect(
        (await snapshot()).records.filter((r) => r.kind === "purchase_request"),
      ).toHaveLength(1);
    });
    it("preserves zero and partial rounds, one pending purchase and true item snapshots, then completes exactly", async () => {
      const row = await ready(),
        first = structuredClone(row.data);
      for (const delta of [0, 0.1, 0.1]) {
        await run("yarn.issue", partial(delta), row.id, warehouse);
        await expect(
          run("yarn.issue", partial(delta), row.id, warehouse),
        ).rejects.toThrow("للرد السابق");
        await run(
          "yarn.receive",
          { notes: `تم استلام رد ${delta}`, signature },
          row.id,
        );
        await expect(
          run("yarn.receive", { notes, signature }, row.id),
        ).rejects.toThrow("تم استلام الرد");
      }
      const purchases = (await snapshot()).records.filter(
        (r) => r.kind === "purchase_request",
      );
      expect(purchases).toHaveLength(1);
      expect(purchases[0]).toMatchObject({
        status: "pending",
        data: {
          lines: [{ missingGrams: 0.1 }],
          materials: [{ missingQuantity: 0.1, otherUnit: "متر" }],
          preparedBy: 3,
          signature,
        },
      });
      await run(
        "yarn.issue",
        { mode: "full", notes, signature },
        row.id,
        warehouse,
      );
      expect((await current(row.id)).status).toBe("issued");
      const complete = (await run("yarn.receive", { notes, signature }, row.id))
        .record!;
      expect(complete).toMatchObject({
        status: "received",
        data: {
          receivedGrams: 0.3,
          responseCount: 4,
          receivedResponseCount: 4,
          lines: [{ issuedGrams: 0.3, receivedGrams: 0.3 }],
          materials: [{ issuedQuantity: 0.3, receivedQuantity: 0.3 }],
        },
      });
      for (const key of [
        "requestNotes",
        "sentAt",
        "sentBy",
        "sendCount",
        "supplyDeadlineAt",
      ])
        expect(complete.data[key]).toEqual(first[key]);
      const state = await snapshot(),
        events = state.events
          .filter((e) => e.recordId === row.id && e.action === "yarn.issue")
          .sort((a, b) => a.snapshot.responseCount - b.snapshot.responseCount);
      expect(
        events.map((e) => e.snapshot.lastResponse.lines[0].issuedGrams),
      ).toEqual([0, 0.1, 0.1, 0.1]);
      expect(
        events.every(
          (e) =>
            e.signature === signature &&
            e.actorId === 3 &&
            e.snapshot.warehouseNotes === notes &&
            e.at === e.snapshot.respondedAt,
        ),
      ).toBe(true);
      expect(state.movements).toEqual([]);
      expect(state.records.find((r) => r.id === purchases[0].id)!.status).toBe(
        "fulfilled",
      );
    });
    it("allows deleting receipt-only work but blocks zero issue/purchase, correction and disabled ancestors", async () => {
      const receiptOnly = await ready();
      await run(
        "record.delete",
        { reason: "عمل غير منفذ", signature },
        receiptOnly.id,
        admin,
      );
      expect((await current(receiptOnly.id)).data.adminLifecycle.state).toBe(
        "deleted",
      );
      const row = await ready();
      await run("yarn.issue", partial(), row.id, warehouse);
      const before = await persisted();
      await expect(
        run(
          "record.delete",
          { reason: "لا يمحو الأثر", signature },
          row.id,
          admin,
        ),
      ).rejects.toThrow();
      await expect(
        run(
          "record.correct",
          {
            mode: "replace",
            reason: "لا يمحو المواد",
            replacement: { lines: [yarn] },
            signature,
          },
          row.id,
          admin,
        ),
      ).rejects.toThrow();
      expect(await persisted()).toEqual(before);
      await run(
        "record.disable",
        { reason: "إيقاف الأصل", signature },
        row.data.productionOrderId,
        admin,
      );
      await expect(
        run("yarn.receive", { notes, signature }, row.id),
      ).rejects.toThrow();
      expect((await current(row.id)).data.responseCount).toBe(1);
    });
    it("starts production from a raw-only confirmed response without grams and keeps the same order", async () => {
      const row = await ready({ lines: [], materials: [rawLine] });
      await run(
        "yarn.issue",
        { mode: "full", notes, signature },
        row.id,
        warehouse,
      );
      const machine = (await run("machine.save", { name: "مواد M" })).record!,
        shift = (await run("shift.save", { name: "مواد S" })).record!;
      const data = {
        machineId: machine.id,
        shiftId: shift.id,
        orderId: row.data.productionOrderId,
        yarnRequestId: row.id,
        signature,
      };
      await expect(run("batch.start", data)).rejects.toThrow();
      await run("yarn.receive", { notes, signature }, row.id);
      const batch = (await run("batch.start", data)).record!;
      expect(batch.data.orderId).toBe(row.data.productionOrderId);
      expect((await current(row.id)).data.receivedGrams).toBe(0);
    });
  },
);
