import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { sql } from "drizzle-orm";
import { stockBalance } from "../shared/operations-engine";
import {
  ensureOperationsSchema,
  getOperationsSnapshot,
  runOperationsCommand,
  type OperationsDatabase,
} from "../server/operations-repository";
import {
  type OpActor,
  type OpCommand,
  type OpData,
  type OpRecord,
} from "../shared/operations-model";

const sig = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const actors: OpActor[] = [
  { id: 1, name: "مدير اختبار", role: "admin", isActive: 1 },
  {
    id: 2,
    name: "مدير إنتاج",
    role: "manager",
    department: "production",
    isActive: 1,
  },
  { id: 3, name: "مستودع", role: "user", department: "warehouse", isActive: 1 },
  { id: 4, name: "مندوب", role: "user", department: "sales", isActive: 1 },
  { id: 5, name: "تسويق", role: "manager", department: "sales", isActive: 1 },
  { id: 10, name: "روسو", role: "user", department: "rosso", isActive: 1 },
  { id: 11, name: "قلب", role: "user", department: "qalb", isActive: 1 },
  {
    id: 12,
    name: "مانع انزلاق",
    role: "user",
    department: "antislip",
    isActive: 1,
  },
  { id: 13, name: "كاوية", role: "user", department: "kawiya", isActive: 1 },
  { id: 14, name: "فحص", role: "user", department: "inspection", isActive: 1 },
  { id: 15, name: "تغليف", role: "user", department: "packing", isActive: 1 },
  { id: 16, name: "تخزين", role: "user", department: "storage", isActive: 1 },
];
const admin = actors[0],
  production = actors[1],
  store = actors[2],
  salesman = actors[3],
  marketing = actors[4];
const orderAttachment = {
  key: "private/operations/2/order-design.pdf",
  name: "تصميم اختبار.pdf",
  mime: "application/pdf",
};
const salesAttachment = {
  key: "private/operations/4/sales-order-design.pdf",
  name: "تصميم اختبار.pdf",
  mime: "application/pdf",
};
const isolated =
  process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" &&
  Boolean(process.env.DATABASE_URL);
// Never connect to DATABASE_URL in an ordinary test run. Integration is opt-in through the isolation harness.
describe.skipIf(!isolated)(
  "operations repository isolated persistent acceptance",
  () => {
    let pool: Pool,
      db: OperationsDatabase,
      index = 0;
    const run = async (
      action: string,
      data: OpData = {},
      record?: OpRecord,
      actor = admin,
    ) => {
      const snapshot = record
        ? await getOperationsSnapshot(admin, db)
        : undefined;
      const current = record
        ? snapshot!.records.find((r) => r.id === record.id)!
        : undefined;
      return runOperationsCommand(
        {
          key: `persist-${++index}`,
          action,
          data,
          ...(current ? { id: current.id, version: current.version } : {}),
        },
        actor,
        db,
      );
    };
    beforeAll(async () => {
      if (!isolated)
        throw new Error("Refusing database writes outside manus-webdev-test");
      pool = createPool({
        uri: process.env.DATABASE_URL!,
        connectionLimit: 10,
        timezone: "Z",
      });
      db = drizzle(pool) as unknown as OperationsDatabase;
      // Deliberately minimal users table in empty ephemeral DB: this does not run the production getDb helper.
      await db.execute(
        sql.raw(
          "CREATE TABLE users (id INT PRIMARY KEY, name VARCHAR(255) NOT NULL, role VARCHAR(30) NOT NULL, department VARCHAR(100) NULL, position VARCHAR(255) NULL, isActive INT NOT NULL, allowedSections JSON NULL, toolPermissions JSON NULL, password VARCHAR(255) NOT NULL)",
        ),
      );
      for (const a of actors)
        await db.execute(
          sql`INSERT INTO users (id,name,role,department,position,isActive,password) VALUES (${a.id},${a.name},${a.role},${a.department ?? null},NULL,1,'TEST_ONLY_SECRET_NEVER_RETURNED')`,
        );
      await db.execute(
        sql.raw(
          "CREATE TABLE legacy_archive_sentinel (id INT PRIMARY KEY, content VARCHAR(60) NOT NULL)",
        ),
      );
      await db.execute(
        sql.raw(
          "INSERT INTO legacy_archive_sentinel VALUES (1,'must remain untouched')",
        ),
      );
      await db.execute(
        sql.raw(
          "CREATE TABLE products (id INT AUTO_INCREMENT PRIMARY KEY, barcode VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(255) NOT NULL, size VARCHAR(100), color VARCHAR(100), weightGrams DECIMAL(10,2) DEFAULT 0, yarnDetails JSON, imageUrl TEXT, attachments JSON, isActive INT NOT NULL DEFAULT 1, createdBy INT, createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)",
        ),
      );
      await ensureOperationsSchema(db);
      await db.execute(
        sql.raw(
          "CREATE TABLE IF NOT EXISTS op_files (file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255) NOT NULL, mime VARCHAR(60) NOT NULL, byte_count INT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX (owner_id))",
        ),
      );
      for (const [file, ownerId] of [
        [orderAttachment, production.id],
        [salesAttachment, salesman.id],
      ] as const)
        await db.execute(
          sql`INSERT INTO op_files (file_key,owner_id,name,mime,byte_count) VALUES (${file.key},${ownerId},${file.name},${file.mime},0)`,
        );
    }, 60_000);
    afterAll(async () => {
      await pool?.end();
    });
    async function path(
      type: string,
      first = 29,
      second = 6,
      suppliedOrder?: OpRecord,
    ) {
      const machine = (await run("machine.save", { name: `M-${++index}` }))
          .record!,
        shift = (await run("shift.save", { name: `S-${++index}` })).record!;
      const order =
        suppliedOrder ??
        (
          await run(
            "order.save",
            {
              name: "جورب",
              size: "L",
              color: "أبيض",
              type,
              source: "warehouse",
              pairs: 1000,
              yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
              customer: { name: "عميل اختبار", phone: "0500000000" },
              dueAt: "2026-12-20T11:30:00.000Z",
              durationHours: 48,
              signature: sig,
              attachments: [orderAttachment],
            },
            undefined,
            production,
          )
        ).record!;
      if (!suppliedOrder)
        await run("order.send", { signature: sig }, order, production);
      await run("order.receive", { signature: sig }, order, production);
      const sentOrder = (
        await getOperationsSnapshot(production, db)
      ).records.find((r) => r.id === order.id)!;
      if (!suppliedOrder) expect(sentOrder.assigneeId).toBe(production.id);
      const batch = (
        await run(
          "batch.start",
          {
            machineId: machine.id,
            shiftId: shift.id,
            orderId: order.id,
            name: "جورب",
            size: "L",
            color: "أبيض",
            type,
            signature: sig,
          },
          undefined,
          production,
        )
      ).record!;
      await run(
        "batch.finish",
        {
          firstPairs: first,
          secondPairs: second,
          needles: 0,
          yarnUsedGrams: 100,
          wasteGrams: 7,
          components: [{ name: "قطن", grams: 1 }],
          signature: sig,
        },
        batch,
        production,
      );
      await run(
        "batch.send",
        { receiverId: 10, signature: sig },
        batch,
        production,
      );
      const route =
        type === "مانع انزلاق"
          ? [10, 11, 12, 13, 14, 15, 16]
          : [10, 11, 13, 14, 15, 16];
      let stage: OpRecord | undefined;
      for (const [i, id] of route.entries()) {
        const worker = actors.find((a) => a.id === id)!;
        stage = (await getOperationsSnapshot(worker, db)).records
          .filter(
            (r) =>
              r.kind === "stage" &&
              r.data.batchId === batch.id &&
              r.assigneeId === id &&
              r.status === "pending",
          )
          .at(-1)!;
        expect(stage).toBeTruthy();
        expect(stage.data.barcode).toBe(batch.data.barcode);
        await run("stage.receive", { signature: sig }, stage, worker);
        if (id !== 16)
          await run(
            "stage.deliver",
            {
              firstPairs: first,
              secondPairs: second,
              receiverId: route[i + 1],
              signature: sig,
            },
            stage,
            worker,
          );
      }
      const storageWorker = actors.find((a) => a.id === 16)!;
      const labels: OpRecord[] = [];
      for (const [packPairs, grade] of (
        [
          [12, "first"],
          [12, "first"],
          [3, "first"],
          [6, "second"],
        ] as const
      ).filter(
        ([count, grade]) =>
          first === 29 || (second >= count && grade === "second"),
      ))
        labels.push(
          (
            await run(
              "label.create",
              { packPairs, grade, price: 20 },
              stage,
              storageWorker,
            )
          ).record!,
        );
      if (first === 6 && second === 0) {
        labels.length = 0;
        labels.push(
          (
            await run(
              "label.create",
              { packPairs: 6, grade: "first", price: 20 },
              stage,
              storageWorker,
            )
          ).record!,
        );
      }
      const before = await getOperationsSnapshot(admin, db);
      expect(
        before.movements.filter((m) => m.batchId === batch.id),
      ).toHaveLength(0);
      await run("label.print", {}, labels[0], storageWorker);
      await run("label.print", {}, labels[0], storageWorker);
      await run(
        "stock.transfer",
        {
          labelsAttached: true,
          labelIds: labels.map((l) => l.id),
          signature: sig,
        },
        stage,
        storageWorker,
      );
      const after = await getOperationsSnapshot(admin, db);
      expect(
        after.movements
          .filter((m) => m.batchId === batch.id)
          .reduce((sum, m) => sum + m.pairs, 0),
      ).toBe(first === 29 ? 33 : first + second);
      expect(
        after.records.find((r) => r.id === stage!.id)?.data.remainingFirstPairs,
      ).toBe(first === 29 ? 2 : 0);
      return { batch, stage: stage!, labels };
    }
    async function sale(batch: OpRecord, pairs = 40) {
      const record = (
        await run(
          "sales.save",
          {
            customer: { name: "عميل", phone: "0500000000" },
            lines: [
              {
                name: batch.data.name,
                size: batch.data.size,
                color: batch.data.color,
                barcode: batch.data.barcode,
                grade: "first",
                pairs,
              },
            ],
            signature: sig,
          },
          undefined,
          salesman,
        )
      ).record!;
      await run("sales.send", { signature: sig }, record, salesman);
      await run("sales.approve", { signature: sig }, record, marketing);
      return record;
    }
    it("starts new namespace empty and schema initialization is repeatable without legacy writes", async () => {
      const empty = await getOperationsSnapshot(admin, db);
      expect(empty.records).toEqual([]);
      expect(empty.movements).toEqual([]);
      expect(empty.revision).toBe(0);
      await ensureOperationsSchema(db);
      const [legacy] = await db.execute(
        sql.raw("SELECT content FROM legacy_archive_sentinel WHERE id=1"),
      );
      expect(legacy[0].content).toBe("must remain untouched");
      expect(JSON.stringify(empty)).not.toContain("SECRET");
      expect(empty.staff).toHaveLength(actors.length);
    });
    it.each(["رياضي", "مانع انزلاق"])(
      "persists full %s workflow across fresh snapshots",
      async (type) => {
        await path(type);
      },
      60_000,
    );
    it("persists yarn shortages, a single purchase and partial/full receipt", async () => {
      const order = (
        await run(
          "order.submit",
          {
            name: "جورب مواد",
            size: "M",
            color: "أبيض",
            type: "رياضي",
            source: "warehouse",
            pairs: 36,
            yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
            customer: { name: "عميل", phone: "0500000000" },
            dueAt: "2090-01-01T10:00:00Z",
            signature: sig,
            attachments: [orderAttachment],
            receiverId: production.id,
          },
          undefined,
          production,
        )
      ).record!;
      await run("order.receive", { signature: sig }, order, production);
      const yarn = (
        await run(
          "yarn.save",
          {
            productionOrderId: order.id,
            warehouseManagerId: admin.id,
            notes: "طلب",
            lines: [{ name: "قطن", number: "1", color: "أبيض", grams: 100 }],
            signature: sig,
          },
          undefined,
          production,
        )
      ).record!;
      await run(
        "yarn.send",
        { notes: "إرسال", signature: sig },
        yarn,
        production,
      );
      await run(
        "yarn.warehouseReceive",
        { notes: "استلام", signature: sig },
        yarn,
        admin,
      );
      await run(
        "yarn.issue",
        {
          lines: [{ index: 0, issuedGrams: 25 }],
          mode: "partial",
          notes: "نقص",
          shortageDueAt: "2090-01-01T10:00:00Z",
          signature: sig,
        },
        yarn,
        admin,
      );
      await run(
        "yarn.receive",
        { notes: "تم", signature: sig },
        yarn,
        production,
      );
      let state = await getOperationsSnapshot(admin, db);
      expect(
        state.records.find((r) => r.id === yarn.id)?.data.receivedGrams,
      ).toBe(25);
      expect(
        state.records.filter(
          (r) =>
            r.kind === "purchase_request" && r.data.yarnRequestId === yarn.id,
        ),
      ).toHaveLength(1);
      await run(
        "yarn.issue",
        {
          lines: [{ index: 0, issuedGrams: 75 }],
          mode: "full",
          notes: "كامل",
          signature: sig,
        },
        yarn,
        admin,
      );
      await run(
        "yarn.receive",
        { notes: "تم", signature: sig },
        yarn,
        production,
      );
      state = await getOperationsSnapshot(admin, db);
      expect(
        state.records.find((r) => r.id === yarn.id)?.data.receivedGrams,
      ).toBe(100);
      expect(
        state.records.find(
          (r) =>
            r.kind === "purchase_request" && r.data.yarnRequestId === yarn.id,
        )?.status,
      ).toBe("fulfilled");
    }, 60_000);
    it("persists invoice-only partial sales, linked shortage production and one received return", async () => {
      const { batch } = await path("رياضي");
      const record = await sale(batch);
      const dispatched = await run(
        "sales.deliver",
        {
          lines: [{ index: 0, pairs: 12 }],
          mode: "partial",
          invoiceNumber: "PARTIAL-I",
          invoiceDate: "2026-12-15",
          amount: 120,
          signature: sig,
        },
        record,
        store,
      );
      expect(dispatched.record!.status).toBe("partial");
      expect(dispatched.record!.data.invoicedAmount).toBe(120);
      await run(
        "sales.toProduction",
        {
          index: 0,
          pairs: 13,
          type: "رياضي",
          dueAt: "2026-12-20T11:30:00.000Z",
          attachments: [salesAttachment],
        },
        record,
        salesman,
      );
      const ret = (
        await run(
          "return.save",
          {
            customer: { name: "عميل", phone: "0500000000" },
            name: batch.data.name,
            size: batch.data.size,
            color: batch.data.color,
            barcode: batch.data.barcode,
            grade: "first",
            pairs: 3,
            reason: "إرجاع",
            saleId: record.id,
            signature: sig,
          },
          undefined,
          salesman,
        )
      ).record!;
      await run("return.send", { signature: sig }, ret, salesman);
      await run(
        "return.receive",
        {
          invoiceNumber: "RETURN-I",
          invoiceDate: "2026-12-15",
          amount: 30,
          signature: sig,
        },
        ret,
        store,
      );
      await expect(
        run(
          "return.receive",
          {
            invoiceNumber: "RETURN-I2",
            invoiceDate: "2026-12-15",
            amount: 30,
            signature: sig,
          },
          ret,
          store,
        ),
      ).rejects.toThrow();
      const snapshot = await getOperationsSnapshot(admin, db);
      expect(
        snapshot.movements.filter((m) => m.recordId === ret.id),
      ).toHaveLength(1);
      const invoiceTotal = snapshot.records
          .filter((r) => r.kind === "invoice" && r.data.saleId === record.id)
          .reduce((sum, r) => sum + r.data.amount, 0),
        returnTotal = snapshot.records
          .filter(
            (r) =>
              r.kind === "return" &&
              r.data.saleId === record.id &&
              r.status === "received",
          )
          .reduce((sum, r) => sum + r.data.amount, 0);
      expect(invoiceTotal - returnTotal).toBe(90);
    }, 60_000);
    it("serializes simultaneous stock deductions and rolls back rejected invoice/document effects", async () => {
      const { batch } = await path("رياضي");
      const s1 = await sale(batch, 20),
        s2 = await sale(batch, 20);
      const results = await Promise.allSettled([
        run(
          "sales.deliver",
          {
            lines: [{ index: 0, pairs: 20 }],
            mode: "full",
            invoiceNumber: "CONCURRENT-I1",
            invoiceDate: "2026-12-15",
            amount: 200,
            signature: sig,
          },
          s1,
          store,
        ),
        run(
          "sales.deliver",
          {
            lines: [{ index: 0, pairs: 20 }],
            mode: "full",
            invoiceNumber: "CONCURRENT-I2",
            invoiceDate: "2026-12-15",
            amount: 200,
            signature: sig,
          },
          s2,
          store,
        ),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
      const state = await getOperationsSnapshot(admin, db);
      expect(
        state.movements
          .filter(
            (m) => m.barcode === batch.data.barcode && m.grade === "first",
          )
          .reduce(
            (sum, m) => sum + (m.type === "sale" ? -m.pairs : m.pairs),
            0,
          ),
      ).toBe(7);
      expect(
        state.records.filter(
          (r) => r.kind === "invoice" && [s1.id, s2.id].includes(r.data.saleId),
        ),
      ).toHaveLength(1);
      expect(
        state.records.filter(
          (r) => [s1.id, s2.id].includes(r.id) && r.status === "approved",
        ),
      ).toHaveLength(1);
    }, 60_000);
    it("global idempotency keys serialize retries and reject collisions/stale versions", async () => {
      const command: OpCommand = {
        key: "GLOBAL-RETRY",
        action: "machine.save",
        data: { name: "IDEMPOTENT-MACHINE" },
      };
      const results = await Promise.all([
        runOperationsCommand(command, admin, db),
        runOperationsCommand(command, admin, db),
      ]);
      expect(results.filter((r) => r.idempotent)).toHaveLength(1);
      expect(results[0].record!.id).toBe(results[1].record!.id);
      await expect(
        runOperationsCommand(
          { ...command, data: { name: "COLLISION" } },
          admin,
          db,
        ),
      ).rejects.toThrow();
      const record = results[0].record!;
      await expect(
        runOperationsCommand(
          {
            key: "STALE",
            action: "machine.save",
            id: record.id,
            version: record.version - 1,
            data: { name: "STALE" },
          },
          admin,
          db,
        ),
      ).rejects.toThrow();
      const state = await getOperationsSnapshot(admin, db);
      expect(state.events.filter((e) => e.key === command.key)).toHaveLength(1);
      expect(
        state.records.filter((r) => r.data.name === "IDEMPOTENTENT-MACHINE"),
      ).toHaveLength(0);
    }, 60_000);
    it("upgrades an existing movement_type10 column additively and repeated setup preserves every record", async () => {
      const before = await getOperationsSnapshot(admin, db);
      await db.execute(
        sql.raw(
          "ALTER TABLE op_movements MODIFY COLUMN movement_type VARCHAR(10) NOT NULL",
        ),
      );
      await ensureOperationsSchema(db);
      await ensureOperationsSchema(db);
      const [columns] = await db.execute(
        sql.raw(
          "SELECT CHARACTER_MAXIMUM_LENGTH AS width FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='op_movements' AND COLUMN_NAME='movement_type'",
        ),
      );
      expect(Number(columns[0].width)).toBe(20);
      const after = await getOperationsSnapshot(admin, db);
      expect(after.records).toEqual(before.records);
      expect(after.movements).toEqual(before.movements);
      expect(after.events).toEqual(before.events);
      expect(after.revision).toBe(before.revision);
      const [legacy] = await db.execute(
        sql.raw("SELECT content FROM legacy_archive_sentinel WHERE id=1"),
      );
      expect(legacy[0].content).toBe("must remain untouched");
    }, 60_000);
    it("persists six-pair sales shortage production to actual transferred lots, then idempotent invoice correction and redispatch", async () => {
      const unrelated = await path("رياضي");
      const requested = {
        name: "جورب",
        size: "L",
        color: "أبيض",
        barcode: "NO-PHYSICAL-REQUESTED-LOT",
      };
      const record = await sale({ ...unrelated.batch, data: requested }, 6);
      await expect(
        run(
          "sales.deliver",
          {
            lines: [{ index: 0, pairs: 6 }],
            mode: "full",
            invoiceNumber: "NO-SUBSTITUTE",
            invoiceDate: "2026-12-15",
            amount: 60,
            signature: sig,
          },
          record,
          store,
        ),
      ).rejects.toThrow();
      await run(
        "sales.toProduction",
        {
          index: 0,
          pairs: 6,
          type: "رياضي",
          dueAt: "2026-12-20T11:30:00.000Z",
          attachments: [salesAttachment],
        },
        record,
        salesman,
      );
      const order = (await getOperationsSnapshot(admin, db)).records.find(
        (r) =>
          r.kind === "production_order" && r.data.salesOrderId === record.id,
      )!;
      const produced = await path("رياضي", 6, 0, order);
      expect(produced.batch.data.salesOrderId).toBe(record.id);
      expect(produced.batch.data.targetIdentity.barcode).toBe(
        requested.barcode,
      );
      await run(
        "sales.deliver",
        {
          lines: [{ index: 0, pairs: 6 }],
          mode: "full",
          invoiceNumber: "SIX-ACTUAL",
          invoiceDate: "2026-12-15",
          amount: 60,
          signature: sig,
        },
        record,
        store,
      );
      const before = await getOperationsSnapshot(admin, db);
      const invoice = before.records.find(
        (r) => r.kind === "invoice" && r.data.saleId === record.id,
      )!;
      expect(invoice.data.lines[0].barcode).toBe(requested.barcode);
      expect(invoice.data.lines[0].allocations[0].barcode).toBe(
        produced.batch.data.barcode,
      );
      expect(
        stockBalance(before, { ...unrelated.batch.data, grade: "first" }),
      ).toBe(27);
      const command: OpCommand = {
        key: "PERSIST-CORRECT-SIX",
        action: "record.correct",
        id: invoice.id,
        version: invoice.version,
        data: { reason: "إلغاء موثق", signature: sig },
      };
      await expect(
        runOperationsCommand(command, salesman, db),
      ).rejects.toThrow();
      const corrections = await Promise.all([
        runOperationsCommand(command, admin, db),
        runOperationsCommand(command, admin, db),
      ]);
      expect(corrections.filter((r) => r.idempotent)).toHaveLength(1);
      expect(corrections[0].record!.data.invoiceAmountDelta).toBe(-60);
      let after = await getOperationsSnapshot(admin, db);
      expect(after.records.find((r) => r.id === invoice.id)).toEqual(invoice);
      expect(
        after.movements
          .filter((m) => before.movements.some((old) => old.id === m.id))
          .map((m) => m.id)
          .sort(),
      ).toEqual(before.movements.map((m) => m.id).sort());
      expect(
        stockBalance(after, { ...produced.batch.data, grade: "first" }),
      ).toBe(6);
      expect(
        after.records.find((r) => r.id === record.id)!.data.invoicedAmount,
      ).toBe(0);
      const correctionMoves = after.movements.filter(
        (m) => m.recordId === corrections[0].record!.id,
      );
      expect(correctionMoves).toHaveLength(1);
      expect(correctionMoves[0].type).toBe("correction_in");
      expect(correctionMoves[0].barcode).toBe(produced.batch.data.barcode);
      await expect(
        runOperationsCommand(
          { ...command, key: "PERSIST-DOUBLE-CANCEL" },
          admin,
          db,
        ),
      ).rejects.toThrow();
      await run(
        "sales.deliver",
        {
          lines: [{ index: 0, pairs: 6 }],
          mode: "full",
          invoiceNumber: "SIX-REDISPATCH",
          invoiceDate: "2026-12-15",
          amount: 60,
          signature: sig,
        },
        record,
        store,
      );
      after = await getOperationsSnapshot(admin, db);
      expect(
        stockBalance(after, { ...produced.batch.data, grade: "first" }),
      ).toBe(0);
      expect(
        after.records.find((r) => r.id === record.id)!.data.invoicedAmount,
      ).toBe(60);
    }, 60_000);
    it("persists invoice cancel-and-replace trace and rolls back invalid replacement", async () => {
      const { batch } = await path("رياضي");
      const record = await sale(batch, 12);
      await run(
        "sales.deliver",
        {
          lines: [{ index: 0, pairs: 12 }],
          mode: "full",
          invoiceNumber: "P-REPLACE-I",
          invoiceDate: "2026-12-15",
          amount: 120,
          signature: sig,
        },
        record,
        store,
      );
      const invoice = (await getOperationsSnapshot(admin, db)).records.find(
        (r) => r.kind === "invoice" && r.data.saleId === record.id,
      )!;
      const correction = (
        await run(
          "record.correct",
          {
            mode: "replace",
            reason: "تصحيح كمية",
            signature: sig,
            replacement: {
              lines: [{ index: 0, pairs: 6 }],
              mode: "partial",
              invoiceNumber: "P-REPLACE-I2",
              invoiceDate: "2026-12-15",
              amount: 55,
            },
          },
          invoice,
        )
      ).record!;
      const snapshot = await getOperationsSnapshot(admin, db);
      const replacement = snapshot.records.find(
        (r) => r.id === correction.data.replacementId,
      )!;
      expect(snapshot.records.find((r) => r.id === invoice.id)).toEqual(
        invoice,
      );
      expect(correction.data.invoiceAmountDelta).toBe(-120);
      expect(replacement.data.amount).toBe(55);
      expect(replacement.data.replacesId).toBe(invoice.id);
      expect(
        snapshot.records.find((r) => r.id === record.id)!.data.invoicedAmount,
      ).toBe(55);
      expect(stockBalance(snapshot, { ...batch.data, grade: "first" })).toBe(
        21,
      );
      await expect(
        run(
          "record.correct",
          {
            mode: "replace",
            reason: "غير صالح",
            signature: sig,
            replacement: {
              lines: [{ index: 0, pairs: 13 }],
              mode: "full",
              invoiceNumber: "INVALID-P-REPLACE",
              invoiceDate: "2026-12-15",
              amount: 130,
            },
          },
          replacement,
        ),
      ).rejects.toThrow();
      const after = await getOperationsSnapshot(admin, db);
      expect(after.records).toEqual(snapshot.records);
      expect(after.movements).toEqual(snapshot.movements);
      expect(after.events).toEqual(snapshot.events);
    }, 60_000);
    it("persists return compensation and rejects nonnegative-stock violations", async () => {
      const data = {
        customer: { name: "عميل", phone: "0" },
        name: "جورب",
        size: "L",
        color: "أبيض",
        barcode: "P-RETURN-ONLY",
        grade: "first",
        pairs: 3,
        reason: "إرجاع",
        signature: sig,
      };
      const received = async (invoiceNumber: string) => {
        const ret = (await run("return.save", data, undefined, salesman))
          .record!;
        await run("return.send", { signature: sig }, ret, salesman);
        await run(
          "return.receive",
          {
            invoiceNumber,
            invoiceDate: "2026-12-15",
            amount: 30,
            signature: sig,
          },
          ret,
          store,
        );
        return ret;
      };
      const first = await received("P-RETURN-CANCEL");
      const correction = (
        await run(
          "record.correct",
          { reason: "عكس المرتجع", signature: sig },
          first,
        )
      ).record!;
      expect(correction.data.returnAmountDelta).toBe(-30);
      let snapshot = await getOperationsSnapshot(admin, db);
      expect(stockBalance(snapshot, data)).toBe(0);
      expect(
        snapshot.movements.find((m) => m.recordId === correction.id)!.type,
      ).toBe("correction_out");
      const second = await received("P-RETURN-RESOLD");
      const record = await sale({ ...first, data }, 3);
      await run(
        "sales.deliver",
        {
          lines: [{ index: 0, pairs: 3 }],
          mode: "full",
          invoiceNumber: "P-RETURN-SOLD",
          invoiceDate: "2026-12-15",
          amount: 30,
          signature: sig,
        },
        record,
        store,
      );
      snapshot = await getOperationsSnapshot(admin, db);
      await expect(
        run(
          "record.correct",
          { reason: "عكس غير آمن", signature: sig },
          second,
        ),
      ).rejects.toThrow();
      const after = await getOperationsSnapshot(admin, db);
      expect(after.records).toEqual(snapshot.records);
      expect(after.movements).toEqual(snapshot.movements);
      expect(stockBalance(after, data)).toBe(0);
    }, 60_000);
    it("persists collection reversal with immutable originals and worker goal reads without planning writes", async () => {
      await db.execute(
        sql.raw(
          "INSERT INTO op_files (file_key,owner_id,name,mime,byte_count) VALUES ('private/operations/4/persist-receipt.pdf',4,'إيصال اختبار.pdf','application/pdf',0)",
        ),
      );
      const collection = (
        await run(
          "collection.save",
          {
            customer: { name: "عميل", phone: "0" },
            amount: 20,
            method: "transfer",
            attachments: [{ key: "private/operations/4/persist-receipt.pdf" }],
            signature: sig,
          },
          undefined,
          salesman,
        )
      ).record!;
      const correction = (
        await run(
          "record.correct",
          {
            mode: "replace",
            reason: "تصحيح التحصيل",
            signature: sig,
            replacement: {
              customer: { name: "عميل", phone: "0" },
              amount: 15,
              method: "transfer",
              attachments: [
                { key: "private/operations/4/persist-receipt.pdf" },
              ],
            },
          },
          collection,
        )
      ).record!;
      const snapshot = await getOperationsSnapshot(admin, db);
      expect(snapshot.records.find((r) => r.id === collection.id)).toEqual(
        collection,
      );
      expect(
        snapshot.records.find((r) => r.id === correction.data.replacementId)!
          .data.amount,
      ).toBe(15);
      expect(correction.data.collectionAmountDelta).toBe(-20);
      await expect(
        run(
          "record.correct",
          { reason: "عكس", signature: sig },
          collection,
          salesman,
        ),
      ).rejects.toThrow();
      const goal = (
        await run("goal.save", {
          goalType: "production",
          name: "جورب",
          size: "L",
          color: "أبيض",
          target: 6,
          assigneeId: 10,
          startDate: "2026-12-01",
          endDate: "2026-12-31",
          signature: sig,
          managerSignature: sig,
        })
      ).record!;
      const worker = actors.find((a) => a.id === 10)!;
      const own = await getOperationsSnapshot(worker, db);
      expect(own.permissions).toContain("kpis");
      expect(own.permissions).not.toContain("planning");
      expect(own.records.some((r) => r.id === goal.id)).toBe(true);
      expect(
        (
          await getOperationsSnapshot(actors.find((a) => a.id === 11)!, db)
        ).records.some((r) => r.id === goal.id),
      ).toBe(false);
      await expect(
        run(
          "goal.save",
          {
            target: 7,
            signature: sig,
            managerSignature: sig,
            correctionReason: "تغيير",
          },
          goal,
          worker,
        ),
      ).rejects.toThrow();
    }, 60_000);
    it("validates current staff/department and ignores forged actor admin role", async () => {
      await expect(
        run("machine.save", { name: "FORGED" }, undefined, {
          ...salesman,
          role: "admin",
        }),
      ).rejects.toThrow();
      const order = (
        await run(
          "order.save",
          {
            name: "جورب",
            size: "L",
            color: "أبيض",
            type: "رياضي",
            source: "warehouse",
            pairs: 50,
            yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
            customer: { name: "عميل اختبار", phone: "0500000000" },
            dueAt: "2026-12-20T11:30:00.000Z",
            durationHours: 48,
            signature: sig,
            attachments: [orderAttachment],
          },
          undefined,
          production,
        )
      ).record!;
      await expect(
        run(
          "order.send",
          { signature: sig, assigneeId: 99999 },
          order,
          production,
        ),
      ).rejects.toThrow();
      await expect(
        run("order.send", { signature: sig, assigneeId: 4 }, order, production),
      ).rejects.toThrow();
      const state = await getOperationsSnapshot(admin, db);
      expect(state.records.find((r) => r.id === order.id)?.status).toBe(
        "draft",
      );
      const safe = await getOperationsSnapshot(salesman, db);
      expect(safe.records.some((r) => r.id === order.id)).toBe(false);
      expect(JSON.stringify(safe)).not.toContain("TEST_ONLY_SECRET");
      await db.execute(
        sql`UPDATE users SET toolPermissions=${JSON.stringify({ operations_configured: true, reports: true })} WHERE id=2`,
      );
      await expect(
        run("order.send", { signature: sig }, order, production),
      ).rejects.toThrow();
      await db.execute(sql`UPDATE users SET toolPermissions=NULL WHERE id=2`);
      await expect(
        getOperationsSnapshot(
          { id: 99999, name: "fake", role: "admin", isActive: 1 },
          db,
        ),
      ).rejects.toThrow();
    });
  },
);

describe("operations repository failure safety without a live DB", () => {
  it("propagates database errors instead of returning zero snapshots", async () => {
    const error = new Error("isolated database offline");
    const broken: OperationsDatabase = {
      execute: async () => {
        throw error;
      },
      transaction: async (fn) => fn(broken),
    };
    await expect(getOperationsSnapshot(admin, broken)).rejects.toThrow(
      "isolated database offline",
    );
    await expect(
      runOperationsCommand(
        { key: "broken", action: "machine.save", data: { name: "M" } },
        admin,
        broken,
      ),
    ).rejects.toThrow("isolated database offline");
  });
});
