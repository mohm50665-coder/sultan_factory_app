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
import { stockBalance } from "../shared/operations-engine";
import {
  adminLifecycleState,
  operationalSnapshot,
  recordAdminPolicy,
} from "../shared/operations-admin-lifecycle";
import type {
  OpActor,
  OpCommand,
  OpData,
  OpRecord,
  RecordKind,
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
  name: "أدمن دورة حياة معزول",
  role: "admin",
  isActive: 1,
};
const admin2: OpActor = { ...admin, id: 2, name: "أدمن ثان معزول" };
const director: OpActor = {
  id: 3,
  name: "مدير إنتاج",
  role: "manager",
  department: "production",
  isActive: 1,
};
const sales: OpActor = {
  id: 4,
  name: "مندوب",
  role: "user",
  department: "sales",
  isActive: 1,
};
const inactive: OpActor = {
  ...admin,
  id: 5,
  name: "أدمن غير نشط",
  isActive: 0,
};
const basics = {
  name: "جورب معزول",
  size: "M",
  color: "أبيض",
  colorNumber: "01",
  type: "رياضي",
  yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
};
const file = {
  key: "private/operations/1/lifecycle.pdf",
  name: "تصميم اختبار.pdf",
  mime: "application/pdf",
};
const isolated =
  process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" &&
  Boolean(process.env.DATABASE_URL);

describe.skipIf(!isolated)(
  "admin lifecycle real repository on isolated MySQL only",
  () => {
    let pool: Pool,
      raw: OperationsDatabase,
      db: OperationsDatabase,
      sequence = 0;
    let sentinels: unknown;
    const statements: string[] = [];
    const dialect = new MySqlDialect();
    function guarded(
      source: OperationsDatabase,
      failEvent = false,
    ): OperationsDatabase {
      return {
        execute: (query) => {
          const statement = dialect.sqlToQuery(query).sql;
          statements.push(statement);
          if (!/^(?:SELECT\b|INSERT INTO `?op_|UPDATE `?op_|DELETE FROM op_(?:documents|events|movements)\b)/i.test(statement))
            throw new Error(`Refusing non-operation SQL: ${statement}`);
          if (failEvent && /^INSERT INTO op_events/i.test(statement))
            throw new Error("isolated lifecycle event failure");
          return source.execute(query);
        },
        transaction: (callback, options) =>
          source.transaction((tx) => callback(guarded(tx, failEvent)), options),
      };
    }
    beforeAll(async () => {
      if (!isolated)
        throw new Error("Refusing database writes outside manus-webdev-test");
      const uri = new URL(process.env.DATABASE_URL!);
      if (!["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname))
        throw new Error(
          "Refusing factory database: isolated loopback required",
        );
      const database = `admin_lifecycle_${process.pid}_${Date.now()}`;
      const bootstrap = createPool(uri.toString());
      try {
        await bootstrap.query(`CREATE DATABASE ${database}`);
      } finally {
        await bootstrap.end();
      }
      uri.pathname = `/${database}`;
      pool = createPool({
        uri: uri.toString(),
        timezone: "Z",
        connectionLimit: 10,
      });
      for (const statement of readFileSync(
        new URL("../scripts/operations-test-schema.sql", import.meta.url),
        "utf8",
      )
        .split(";")
        .filter((part) => part.trim()))
        await pool.query(statement);
      for (const actor of [admin, admin2, director, sales, inactive])
        await pool.query(
          "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (?,?,?,?,?,?,?,?,?)",
          [
            actor.id,
            `lifecycle-only-${actor.id}`,
            actor.name,
            `lifecycle-only-${actor.id}`,
            `lifecycle-${actor.id}@example.invalid`,
            "ISOLATED_LIFECYCLE_ONLY",
            actor.role,
            actor.department ?? null,
            actor.isActive,
          ],
        );
      await pool.query(
        "INSERT INTO products(id,barcode,name,size,color,weightGrams,isActive,createdBy) VALUES (1,'LIFECYCLE-ARCHIVE','مرجع أرشيف لا يتغير','M','أبيض',0,1,1)",
      );
      raw = drizzle(pool) as unknown as OperationsDatabase;
      await ensureOperationsSchema(raw);
      await pool.query(
        "CREATE TABLE op_files (file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255) NOT NULL, mime VARCHAR(60) NOT NULL, byte_count INT NOT NULL)",
      );
      await pool.query(
        "INSERT INTO op_files(file_key,owner_id,name,mime,byte_count) VALUES (?,?,?,?,0)",
        [file.key, admin.id, file.name, file.mime],
      );
      await pool.query(
        "INSERT INTO op_files(file_key,owner_id,name,mime,byte_count) VALUES (?,?,?,?,0)",
        [
          "private/operations/3/lifecycle.pdf",
          director.id,
          file.name,
          file.mime,
        ],
      );
      sentinels = await archive();
      db = guarded(raw);
    }, 60_000);
    beforeEach(async () => {
      sequence = 0;
      statements.length = 0;
      // Fixture cleanup is confined to a new database created inside the isolation harness.
      for (const table of ["op_documents", "op_events", "op_movements"])
        await pool.query(`DELETE FROM ${table}`);
      await pool.query("UPDATE op_meta SET revision=0");
    });
    afterEach(async () => {
      expect(await archive()).toEqual(sentinels);
      expect(
        statements.every((statement) =>
          /^(?:SELECT\b|INSERT INTO `?op_|UPDATE `?op_|DELETE FROM op_(?:documents|events|movements)\b)/i.test(statement),
        ),
      ).toBe(true);
    });
    afterAll(async () => {
      await pool?.end();
    });
    async function archive() {
      return Promise.all(
        ["users", "products", "op_files"].map(
          async (table) =>
            (await pool.query(`SELECT * FROM ${table} ORDER BY 1`))[0],
        ),
      );
    }
    async function persisted() {
      return Promise.all(
        ["op_meta", "op_documents", "op_events", "op_movements"].map(
          async (table) =>
            (await pool.query(`SELECT * FROM ${table} ORDER BY 1,2`))[0],
        ),
      );
    }
    const snapshot = () => getOperationsSnapshot(admin, db);
    async function current(id: string): Promise<OpRecord> {
      return (await snapshot()).records.find((row) => row.id === id)!;
    }
    async function payload(
      action: string,
      data: OpData = {},
      id?: string,
    ): Promise<OpCommand> {
      const row = id ? await current(id) : undefined;
      return operationsCommandSchema.parse({
        key: `lifecycle-db-${++sequence}`,
        action,
        data: { ...(action === "record.delete" && row?.kind === "production_order"
          ? { confirmCascade: true, expectedRevision: (await snapshot()).revision } : {}), ...data },
        ...(row ? { id, version: row.version } : {}),
      }) as OpCommand;
    }
    async function run(
      action: string,
      data: OpData = {},
      id?: string,
      actor = admin,
      database = db,
    ) {
      return runOperationsCommand(
        await payload(action, data, id),
        actor,
        database,
      );
    }
    const manage = (
      action: string,
      id: string,
      actor = admin,
      data: OpData = {},
    ) =>
      run(
        action,
        { reason: "قرار اختبار موثق", signature, ...data },
        id,
        actor,
      );
    async function order() {
      return (
        await run("order.submit", {
          ...basics,
          pairs: 36,
          source: "warehouse",
          orderKind: "sample",
          customer: { name: "عميل معزول", phone: "0500000000" },
          dueAt: "2026-12-22T11:30:00Z",
          attachments: [file],
          receiverId: director.id,
          signature,
        })
      ).record!;
    }
    async function started() {
      const parent = await order();
      await run("order.receive", { signature }, parent.id, director);
      const machine = (await run("machine.save", { name: `M-${sequence}` }))
        .record!;
      const shift = (await run("shift.save", { name: `S-${sequence}` }))
        .record!;
      const batch = (
        await run(
          "batch.start",
          {
            orderId: parent.id,
            machineId: machine.id,
            shiftId: shift.id,
            signature,
          },
          undefined,
          director,
        )
      ).record!;
      return { parent, machine, shift, batch };
    }
    const finish = (id: string) =>
      run(
        "batch.finish",
        {
          firstPairs: 36,
          secondPairs: 0,
          needles: 0,
          yarnUsedGrams: 0,
          wasteGrams: 0,
          components: [],
          signature,
        },
        id,
        director,
      );
    async function stocked() {
      const setup = await started();
      await finish(setup.batch.id);
      await run(
        "batch.send",
        { receiverId: admin.id, signature },
        setup.batch.id,
      );
      const route = [
        "rosso",
        "qalb",
        "kawiya",
        "inspection",
        "packing",
        "storage",
      ];
      let storage: OpRecord | undefined;
      for (const name of route) {
        const row = (await snapshot()).records.find(
          (record) =>
            record.kind === "stage" &&
            record.data.batchId === setup.batch.id &&
            record.data.stage === name,
        )!;
        await run("stage.receive", { signature }, row.id);
        if (name === "storage") storage = await current(row.id);
        else
          await run(
            "stage.deliver",
            { firstPairs: 36, secondPairs: 0, receiverId: admin.id, signature },
            row.id,
          );
      }
      const label = (
        await run(
          "label.create",
          { packPairs: 12, grade: "first", price: 120, count: 3 },
          storage!.id,
        )
      ).record!;
      await run(
        "stock.transfer",
        { labelsAttached: true, signature },
        storage!.id,
      );
      return {
        ...setup,
        storage: await current(storage!.id),
        label,
        batch: await current(setup.batch.id),
      };
    }
    async function sold() {
      const setup = await stocked();
      const line = {
        barcode: setup.batch.data.barcode,
        name: basics.name,
        size: basics.size,
        color: basics.color,
        grade: "first",
        pairs: 12,
      };
      const sale = (
        await run("sales.save", {
          customer: { name: "عميل معزول", phone: "0500000000" },
          lines: [line],
          attachments: [file],
          signature,
        })
      ).record!;
      await run("sales.send", { signature }, sale.id);
      await run("sales.approve", { signature }, sale.id);
      await run(
        "sales.deliver",
        {
          mode: "full",
          invoiceNumber: "LIFE-INV",
          invoiceDate: "2026-12-16",
          amount: 120,
          lines: [{ index: 0, pairs: 12 }],
          signature,
        },
        sale.id,
      );
      const invoice = (await snapshot()).records.find(
        (row) => row.kind === "invoice" && row.data.saleId === sale.id,
      )!;
      return { ...setup, sale: await current(sale.id), invoice, line };
    }

    it("reads admin history without writes and cascade-deletes received/returned/filed orders with minimal witnesses", async () => {
      const received = await order();
      await run("order.receive", { signature }, received.id, director);
      const returned = await order();
      await run(
        "order.return",
        { reason: "مراجعة", signature },
        returned.id,
        director,
      );
      const filed = await order();
      await run(
        "order.return",
        { reason: "مراجعة", signature },
        filed.id,
        director,
      );
      await run("order.file", { reason: "لا تنفيذ", signature }, filed.id);
      for (const original of [received, returned, filed]) {
        const before = await snapshot();
        const row = before.records.find((item) => item.id === original.id)!;
        const result = await manage("record.delete", row.id);
        expect(result.record!.status).toBe("deleted");
        expect(adminLifecycleState(result.record!)).toBe("deleted");
        expect(result.snapshot.movements).toEqual(before.movements);
        expect(
          result.snapshot.records.filter((item) => item.id !== row.id),
        ).toEqual(before.records.filter((item) => item.id !== row.id));
        const beforeIds = new Set(before.events.map((event) => event.id));
        expect(
          result.snapshot.events.filter((event) => beforeIds.has(event.id)),
        ).toEqual(before.events.filter(event => event.recordId !== row.id));
        expect(
          result.snapshot.events.find(
            (event) =>
              event.action === "order.deleteCascade" && event.recordId === row.id,
          )!.snapshot.orderCascadeDeletion,
        ).toMatchObject({ schemaVersion: 1, orderId: row.id, revisionBefore: before.revision });
        expect(
          (await getOperationsSnapshot(director, db)).records.some(
            (item) => item.id === row.id,
          ),
        ).toBe(false);
        expect(
          operationalSnapshot(result.snapshot).records.some(
            (item) => item.id === row.id,
          ),
        ).toBe(false);
        await expect(manage("record.restore", row.id)).rejects.toThrow();
      }
      const persistedBefore = await persisted();
      statements.length = 0;
      await snapshot();
      expect(await persisted()).toEqual(persistedBefore);
      expect(statements.every((statement) => /^SELECT/i.test(statement))).toBe(
        true,
      );
    });

    it("cascades incoming draft material requests while preserving shared files", async () => {
      const parent = await order();
      await run("order.receive", { signature }, parent.id, director);
      const yarn = (
        await run(
          "yarn.save",
          {
            warehouseManagerId: admin.id,
            notes: "طلب",
            productionOrderId: parent.id,
            lines: [{ name: "قطن", number: "01", color: "أبيض", grams: 100 }],
            attachments: [file],
            signature,
          },
          undefined,
          director,
        )
      ).record!;
      await manage("record.delete", parent.id);
      expect((await snapshot()).records.some(row => row.id === yarn.id)).toBe(false);
      await expect(
        run("yarn.send", { notes: "إرسال", signature }, yarn.id, director),
      ).rejects.toThrow();
      expect(await archive()).toEqual(sentinels);
    });

    it("serializes two admins and prevents duplicate, stale, conflicting or revoked lifecycle retries", async () => {
      const row = (await run("machine.save", { name: "concurrent" })).record!;
      const command = await payload(
        "record.disable",
        { reason: "إيقاف", signature },
        row.id,
      );
      const before = await snapshot();
      const results = await Promise.all([
        runOperationsCommand(command, admin, db),
        runOperationsCommand(command, admin, db),
      ]);
      expect(results.map((result) => result.idempotent).sort()).toEqual([
        false,
        true,
      ]);
      expect((await snapshot()).events).toHaveLength(before.events.length + 1);
      await expect(runOperationsCommand(command, admin2, db)).rejects.toThrow();
      await expect(
        runOperationsCommand(command, { ...admin, role: "user" }, db),
      ).resolves.toMatchObject({ idempotent: true }); // authoritative directory, not caller claims
      const disabled = await current(row.id);
      const a = {
        ...command,
        key: "two-admin-a",
        action: "record.restore",
        version: disabled.version,
      };
      const b = { ...a, key: "two-admin-b" };
      const competing = await Promise.allSettled([
        runOperationsCommand(a, admin, db),
        runOperationsCommand(b, admin2, db),
      ]);
      expect(
        competing.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      expect(
        competing.filter((result) => result.status === "rejected"),
      ).toHaveLength(1);
      const persistedBefore = await persisted();
      await expect(
        runOperationsCommand({ ...command, key: "stale-command" }, admin2, db),
      ).rejects.toThrow("تم تعديل السجل");
      await expect(
        runOperationsCommand(
          { ...command, data: { reason: "مختلف", signature } },
          admin,
          db,
        ),
      ).rejects.toThrow();
      await expect(
        runOperationsCommand(command, director, db),
      ).rejects.toThrow();
      await expect(
        runOperationsCommand(command, inactive, db),
      ).rejects.toThrow();
      expect(await persisted()).toEqual(persistedBefore);
    });

    it("validates current directory role and activation, safe signatures and reasons inside transaction without writing", async () => {
      const row = await order(),
        command = await payload(
          "record.delete",
          { reason: "إلغاء غير منفذ", signature },
          row.id,
        );
      const before = await persisted();
      for (const actor of [
        director,
        sales,
        inactive,
        { ...director, role: "admin" },
      ])
        await expect(
          runOperationsCommand(command, actor, db),
        ).rejects.toThrow();
      for (const data of [
        { reason: undefined },
        { reason: " " },
        { reason: 12 },
        { reason: "أ".repeat(4001) },
        { signature: undefined },
        { signature: "invalid" },
        {
          signature:
            "data:image/svg+xml;charset=utf-8," +
            encodeURIComponent("<svg><script>x</script></svg>"),
        },
      ])
        await expect(
          runOperationsCommand(
            {
              ...command,
              key: `bad-${++sequence}`,
              data: { ...command.data, ...data },
            },
            admin,
            db,
          ),
        ).rejects.toThrow();
      expect(await persisted()).toEqual(before);
      await pool.query("UPDATE users SET role='user' WHERE id=2");
      try {
        await expect(
          runOperationsCommand(command, admin2, db),
        ).rejects.toThrow();
      } finally {
        await pool.query("UPDATE users SET role='admin' WHERE id=2");
      }
      // updatedAt can change during the explicit isolated permission fixture; restore the sentinel.
      await pool.query("UPDATE users SET updatedAt=? WHERE id=2", [
        (sentinels as any[])[0].find((user: any) => user.id === 2).updatedAt,
      ]);
      await manage("record.delete", row.id);
      const event = (await snapshot()).events.find(
        (event) => event.action === "order.deleteCascade",
      )!;
      await pool.query("UPDATE users SET isActive=0 WHERE id=1");
      try {
        await expect(
          runOperationsCommand(event.snapshot._command, admin, db),
        ).rejects.toThrow();
      } finally {
        await pool.query("UPDATE users SET isActive=1,updatedAt=? WHERE id=1", [
          (sentinels as any[])[0].find((user: any) => user.id === 1).updatedAt,
        ]);
      }
    });

    it("rolls back lifecycle document, revision and audit event on persistence failure", async () => {
      const row = await order(),
        before = await persisted();
      const command = await payload(
        "record.disable",
        { reason: "اختبار فشل ذري", signature },
        row.id,
      );
      await expect(
        runOperationsCommand(command, admin, guarded(raw, true)),
      ).rejects.toThrow("isolated lifecycle event failure");
      expect(await persisted()).toEqual(before);
      expect((await runOperationsCommand(command, admin, db)).idempotent).toBe(
        false,
      );
    });

    it("retires non-admin order creation retry after physical cascade without retaining its old snapshot", async () => {
      const product = (await run("product.save", { ...basics, signature }))
        .record!;
      const command = await payload("order.submit", {
        ...basics,
        productId: product.id,
        productVersion: product.version,
        pairs: 12,
        source: "warehouse",
        customer: { name: "عميل", phone: "0500000000" },
        dueAt: "2026-12-22T11:30:00Z",
        signature,
        attachments: [{ ...file, key: "private/operations/3/lifecycle.pdf" }],
        receiverId: director.id,
      });
      const result = await runOperationsCommand(command, director, db);
      await manage("record.delete", result.record!.id);
      const before = await persisted();
      await expect(runOperationsCommand(command, director, db)).rejects.toThrow("متقاعد");
      const retried = await getOperationsSnapshot(director, db);
      expect(
        retried.records.some((row) => row.id === result.record!.id),
      ).toBe(false);
      expect(
        retried.events.some(
          (event) => event.recordId === result.record!.id,
        ),
      ).toBe(false);
      expect(await persisted()).toEqual(before);
    });

    it("blocks production under disabled order/machine/shift/product ancestors, restoration order and old product.delete bypass", async () => {
      const { parent, machine, shift, batch } = await started();
      for (const row of [
        parent,
        machine,
        shift,
        await current(parent.data.productId),
      ]) {
        await manage("record.disable", row.id);
        await expect(finish(batch.id)).rejects.toThrow(row.reference);
        await manage("record.disable", batch.id);
        await expect(manage("record.restore", batch.id)).rejects.toThrow(
          row.reference,
        );
        await manage("record.restore", row.id);
        await manage("record.restore", batch.id, admin2);
      }
      const before = await snapshot();
      for (const row of [
        machine,
        shift,
        await current(parent.data.productId),
        batch,
      ])
        await expect(manage("record.delete", row.id)).rejects.toThrow(
          "التعطيل",
        );
      expect(await snapshot()).toMatchObject({ revision: before.revision });
      expect((await finish(batch.id)).record!.status).toBe("finished");
      await expect(
        run(
          "product.delete",
          { reason: "تجاوز", signature },
          parent.data.productId,
          director,
        ),
      ).rejects.toThrow();
    });

    it("retains stock and financial originals through disables, prevents live production/stock references, and allows separate correction", async () => {
      const setup = await sold();
      const collection = (
        await run("collection.save", {
          customer: { name: "عميل معزول", phone: "0500000000" },
          amount: 120,
          method: "receipt",
          attachments: [file],
          signature,
        })
      ).record!;
      const ret = (
        await run("return.save", {
          ...setup.line,
          pairs: 3,
          saleId: setup.sale.id,
          customer: { name: "عميل معزول", phone: "0500000000" },
          reason: "عيب",
          signature,
        })
      ).record!;
      await run("return.send", { signature }, ret.id);
      await run(
        "return.receive",
        {
          invoiceNumber: "LIFE-RET",
          invoiceDate: "2026-12-17",
          amount: 30,
          signature,
        },
        ret.id,
      );
      const before = await snapshot(),
        ledger = structuredClone(before.movements),
        balance = stockBalance(before, setup.line);
      for (const row of [
        setup.parent,
        setup.batch,
        setup.storage,
        setup.invoice,
        collection,
        ret,
      ]) {
        const currentRow = await current(row.id);
        if (row.kind !== "production_order")
          await expect(manage("record.delete", row.id)).rejects.toThrow("التعطيل");
        await manage("record.disable", row.id);
        const disabled = await current(row.id);
        expect(disabled.status).toBe(currentRow.status);
        const { adminLifecycle: _admin, ...preserved } = disabled.data;
        const { adminLifecycle: _previous, ...original } = currentRow.data;
        expect(preserved).toEqual(original);
      }
      const disabledState = await snapshot();
      expect(disabledState.movements).toEqual(ledger);
      expect(stockBalance(disabledState, setup.line)).toBe(balance);
      const beforeIds = new Set(before.events.map((event) => event.id));
      expect(
        disabledState.events.filter((event) => beforeIds.has(event.id)),
      ).toEqual(before.events);
      expect(
        disabledState.records.find((row) => row.id === setup.invoice.id)!.data
          .invoiceDate,
      ).toBe("2026-12-16");
      await expect(
        run("return.save", {
          ...setup.line,
          pairs: 1,
          reason: "محاولة معطل",
          customer: { name: "عميل", phone: "0500000000" },
          signature,
        }),
      ).rejects.toThrow("معطل");
      await manage("record.correct", collection.id);
      await manage("record.correct", ret.id);
      // Correcting a disabled invoice is independent and must not be blocked by its disabled ancestry.
      await manage("record.correct", setup.invoice.id);
      const corrected = await snapshot();
      expect(
        corrected.records.filter((row) => row.kind === "correction"),
      ).toHaveLength(3);
      const ledgerIds = new Set(ledger.map((movement) => movement.id));
      expect(
        corrected.movements.filter((movement) => ledgerIds.has(movement.id)),
      ).toEqual(ledger);
      expect(stockBalance(corrected, setup.line)).toBe(36);
      expect((await current(collection.id)).data.amount).toBe(120);
    });

    it("propagates stage disable through explicit sourceId without disabling ancestor batch or sibling label", async () => {
      const setup = await stocked();
      const before = await snapshot();
      const source = before.records.find(
        (row) =>
          row.kind === "stage" &&
          row.data.batchId === setup.batch.id &&
          row.data.stage === "qalb",
      )!;
      const child = before.records.find(
        (row) =>
          row.kind === "stage" &&
          row.data.batchId === setup.batch.id &&
          row.data.stage === "kawiya",
      )!;
      expect(child.data.sourceId).toBe(source.id);
      await manage("record.disable", source.id);
      await expect(run("label.print", {}, setup.label.id)).rejects.toThrow(
        source.reference,
      );
      const projected = operationalSnapshot(await snapshot());
      expect(projected.records.some((row) => row.id === setup.batch.id)).toBe(
        true,
      );
      expect(projected.records.some((row) => row.id === child.id)).toBe(false);
      expect(projected.movements).toEqual(before.movements);
    });

    it("supports delete for isolated reference kinds and blocks all executed/linked kinds using the same policy", async () => {
      const setup = await stocked();
      const materialsOrder = await order();
      await run("order.receive", { signature }, materialsOrder.id, director);
      const yarn = (
        await run(
          "yarn.save",
          {
            warehouseManagerId: admin.id,
            notes: "طلب",
            productionOrderId: materialsOrder.id,
            lines: [{ name: "قطن", number: "01", color: "أبيض", grams: 100 }],
            signature,
          },
          undefined,
          director,
        )
      ).record!;
      await run("yarn.send", { notes: "إرسال", signature }, yarn.id, director);
      await run(
        "yarn.warehouseReceive",
        { notes: "استلام", signature },
        yarn.id,
      );
      await run(
        "yarn.issue",
        {
          notes: "نقص",
          shortageDueAt: "2090-01-01T10:00:00Z",
          mode: "partial",
          lines: [{ index: 0, issuedGrams: 50 }],
          signature,
        },
        yarn.id,
      );
      await run("yarn.receive", { notes: "تم", signature }, yarn.id, director);
      const purchase = (await snapshot()).records.find(
        (row) => row.kind === "purchase_request",
      )!;
      for (const row of [yarn, purchase]) {
        await expect(manage("record.delete", row.id)).rejects.toThrow();
        await manage("record.disable", row.id);
      }
      for (const kind of ["machine", "shift", "product", "goal"] as const) {
        const data: Record<typeof kind, OpData> = {
          machine: { name: "isolated-delete-machine" },
          shift: { name: "isolated-delete-shift" },
          product: { ...basics, name: "صنف مستقل", signature },
          goal: {
            ...basics,
            goalType: "production",
            target: 12,
            assigneeId: director.id,
            startDate: "2026-12-01",
            endDate: "2026-12-31",
            signature,
          },
        };
        const row = (await run(`${kind}.save`, data[kind])).record!;
        expect(recordAdminPolicy(await snapshot(), row).canDelete).toBe(true);
        await manage("record.delete", row.id);
        expect(adminLifecycleState(await current(row.id))).toBe("deleted");
      }
      const kinds = new Set((await snapshot()).records.map((row) => row.kind));
      for (const kind of [
        "machine",
        "shift",
        "product",
        "goal",
        "production_order",
        "batch",
        "stage",
        "label",
        "yarn_request",
        "purchase_request",
      ] satisfies RecordKind[])
        expect(kinds.has(kind)).toBe(true);
    });
  },
);
