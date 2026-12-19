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
import type {
  OpActor,
  OpCommand,
  OpData,
  OpRecord,
} from "../shared/operations-model";
import {
  ensureOperationsSchema,
  getOperationsSnapshot,
  runOperationsCommand,
  type OperationsDatabase,
} from "../server/operations-repository";
import { operationsCommandSchema } from "../server/operations-router";
import { orderReceiptIsCurrent } from "../shared/operations-order-receipt";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const newSignature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M2 2 L30 30"/></svg>')}`;
const admin: OpActor = {
  id: 1,
  name: "أدمن مراجعة معزول",
  role: "admin",
  isActive: 1,
};
const director: OpActor = {
  id: 2,
  name: "مدير مراجعة معيّن",
  role: "manager",
  department: "production",
  isActive: 1,
};
const otherDirector: OpActor = {
  ...director,
  id: 3,
  name: "مشرف مراجعة آخر",
  role: "supervisor",
};
const owner: OpActor = {
  id: 4,
  name: "منشئ مراجعة معزول",
  role: "user",
  department: "sales",
  isActive: 1,
};
const otherOwner: OpActor = { ...owner, id: 5, name: "مندوب آخر" };
const disabled: OpActor = {
  ...director,
  id: 6,
  name: "مدير معطل",
  isActive: 0,
};
const design = {
  key: "private/operations/4/review-design.pdf",
  name: "تصميم اختبار.pdf",
  mime: "application/pdf",
};
const basics = {
  name: "جورب مراجعة معزول",
  size: "M",
  color: "أبيض",
  colorNumber: "001",
  type: "رياضي",
  yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
};
const isolated =
  process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" &&
  Boolean(process.env.DATABASE_URL);

describe.skipIf(!isolated)(
  "production order review through real repository and RPC on isolated MySQL",
  () => {
    let pool: Pool;
    let db: OperationsDatabase;
    let raw: OperationsDatabase;
    let sequence = 0;
    let originalUsers: unknown;
    let originalProducts: unknown;
    const dialect = new MySqlDialect();
    const sqlLog: string[] = [];
    function guarded(
      source: OperationsDatabase,
      failEvent = false,
    ): OperationsDatabase {
      return {
        execute: (query) => {
          const statement = dialect.sqlToQuery(query).sql;
          sqlLog.push(statement);
          if (!/^(?:SELECT\b|INSERT INTO `?op_|UPDATE `?op_)/i.test(statement))
            throw new Error(`Refusing non-operation SQL: ${statement}`);
          if (failEvent && /^INSERT INTO op_events/i.test(statement))
            throw new Error("isolated review persistence failure");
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
          "Refusing factory database: local isolated MySQL required",
        );
      const database = `order_review_${process.pid}_${Date.now()}`;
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
      for (const actor of [
        admin,
        director,
        otherDirector,
        owner,
        otherOwner,
        disabled,
      ])
        await pool.query(
          "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (?,?,?,?,?,?,?,?,?)",
          [
            actor.id,
            `order-review-only-${actor.id}`,
            actor.name,
            `order-review-only-${actor.id}`,
            `order-review-${actor.id}@example.invalid`,
            "ISOLATED_REVIEW_ONLY",
            actor.role,
            actor.department ?? null,
            actor.isActive,
          ],
        );
      await pool.query(
        "INSERT INTO products(id,barcode,name,size,color,weightGrams,isActive,createdBy) VALUES (1,'REVIEW-ARCHIVE','منتج مرجعي لا يتغير','M','أبيض',0,1,1)",
      );
      raw = drizzle(pool) as unknown as OperationsDatabase;
      await ensureOperationsSchema(raw);
      await pool.query(
        "CREATE TABLE IF NOT EXISTS op_files (file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255) NOT NULL, mime VARCHAR(60) NOT NULL, byte_count INT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX (owner_id))",
      );
      await pool.query(
        "INSERT INTO op_files(file_key,owner_id,name,mime,byte_count) VALUES (?,?,?,?,0)",
        [design.key, owner.id, design.name, design.mime],
      );
      originalUsers = (await pool.query("SELECT * FROM users ORDER BY id"))[0];
      originalProducts = (
        await pool.query("SELECT * FROM products ORDER BY id")
      )[0];
      db = guarded(raw);
    }, 60_000);
    beforeEach(async () => {
      sequence = 0;
      sqlLog.length = 0;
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
        sqlLog.every((statement) =>
          /^(?:SELECT\b|INSERT INTO `?op_|UPDATE `?op_)/i.test(statement),
        ),
      ).toBe(true);
    });
    afterAll(async () => {
      await pool?.end();
    });
    const snapshot = () => getOperationsSnapshot(admin, db);
    async function current(id: string): Promise<OpRecord> {
      return (await snapshot()).records.find((row) => row.id === id)!;
    }
    async function payload(
      action: string,
      data: OpData,
      id?: string,
    ): Promise<OpCommand> {
      const row = id ? await current(id) : undefined;
      return operationsCommandSchema.parse({
        key: `order-review-${++sequence}`,
        action,
        data,
        ...(row ? { id, version: row.version } : {}),
      }) as OpCommand;
    }
    async function run(
      action: string,
      data: OpData = {},
      id?: string,
      actor = owner,
      database = db,
    ) {
      return runOperationsCommand(
        await payload(action, data, id),
        actor,
        database,
      );
    }
    async function submit(receiverId = director.id) {
      const product = (
        await run("product.save", { ...basics, signature }, undefined, admin)
      ).record!;
      return (
        await run("order.submit", {
          ...basics,
          productId: product.id,
          productVersion: product.version,
          pairs: 36,
          source: "warehouse",
          orderKind: "sample",
          customer: { name: "عميل مراجعة", phone: "0500000000" },
          dueAt: "2026-12-22T11:30:00.000Z",
          attachments: [design],
          assigneeId: receiverId,
          signature,
        })
      ).record!;
    }
    const returnOrder = (id: string, actor = director, data: OpData = {}) =>
      run(
        "order.return",
        {
          reason: "تحتاج التعليمات إلى مراجعة",
          notes: "أعد توضيحها",
          signature,
          ...data,
        },
        id,
        actor,
      );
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
    async function startData(id: string) {
      const machine = (
        await run(
          "machine.save",
          { name: `REVIEW-M-${sequence}` },
          undefined,
          admin,
        )
      ).record!;
      const shift = (
        await run(
          "shift.save",
          { name: `REVIEW-S-${sequence}` },
          undefined,
          admin,
        )
      ).record!;
      return {
        orderId: id,
        machineId: machine.id,
        shiftId: shift.id,
        signature,
      };
    }

    it("keeps snapshot read-only and exposes historical returned orders to the creator and assigned director", async () => {
      const order = await submit();
      await returnOrder(order.id);
      const before = await persisted();
      sqlLog.length = 0;
      for (const actor of [admin, owner, director]) {
        const state = await getOperationsSnapshot(actor, db);
        expect(state.records.find((row) => row.id === order.id)).toMatchObject({
          status: "returned",
          ownerId: owner.id,
          assigneeId: director.id,
        });
        expect(
          state.events.find((event) => event.action === "order.return"),
        ).toMatchObject({
          actorId: director.id,
          signature,
          snapshot: {
            returnReason: "تحتاج التعليمات إلى مراجعة",
            returnNotes: "أعد توضيحها",
            returnedTo: owner.id,
          },
        });
        expect(JSON.stringify(state)).not.toContain("ISOLATED_REVIEW_ONLY");
      }
      expect(sqlLog.every((statement) => /^SELECT\b/i.test(statement))).toBe(
        true,
      );
      expect(await persisted()).toEqual(before);
    });
    it("rejects reasons, signatures, note lengths and unassigned admin/director decisions without any writes", async () => {
      const order = await submit();
      const before = await persisted();
      for (const actor of [
        admin,
        otherDirector,
        owner,
        otherOwner,
        disabled,
        { ...owner, role: "admin" },
      ])
        for (const action of ["order.return", "order.receive"])
          await expect(
            run(action, { reason: "سبب", signature }, order.id, actor),
          ).rejects.toThrow();
      for (const data of [
        { reason: undefined },
        { reason: "  " },
        { reason: 1 },
        { reason: "أ".repeat(4001) },
        { signature: undefined },
        { signature: "" },
        { signature: "unsafe" },
        { notes: null },
        { notes: 1 },
        { notes: "أ".repeat(4001) },
      ])
        await expect(returnOrder(order.id, director, data)).rejects.toThrow();
      for (const notes of [null, 42, "أ".repeat(4001)])
        await expect(
          run("order.receive", { signature, notes }, order.id, director),
        ).rejects.toThrow();
      expect(await persisted()).toEqual(before);
    });
    it("checks the assigned recipient's current directory role, activation and module permission", async () => {
      const order = await submit();
      const before = await persisted();
      const [rows] = await pool.query("SELECT * FROM users WHERE id=2");
      const original = (rows as any[])[0];
      try {
        for (const patch of [
          "isActive=0",
          "role='user'",
          "department='sales'",
          'toolPermissions=\'{"operations_configured":true,"reports":true}\'',
        ]) {
          await pool.query(`UPDATE users SET ${patch} WHERE id=2`);
          for (const action of ["order.return", "order.receive"])
            await expect(
              run(action, { signature, reason: "سبب" }, order.id, director),
            ).rejects.toThrow();
          await pool.query(
            "UPDATE users SET isActive=?,role=?,department=?,toolPermissions=?,updatedAt=? WHERE id=2",
            [
              original.isActive,
              original.role,
              original.department,
              original.toolPermissions,
              original.updatedAt,
            ],
          );
        }
      } finally {
        await pool.query(
          "UPDATE users SET isActive=?,role=?,department=?,toolPermissions=?,updatedAt=? WHERE id=2",
          [
            original.isActive,
            original.role,
            original.department,
            original.toolPermissions,
            original.updatedAt,
          ],
        );
      }
      expect(await persisted()).toEqual(before);
    });
    it("allows the assigned admin or active production supervisor, but never a proxy admin", async () => {
      const order = await submit(admin.id);
      expect(
        (
          await run(
            "order.receive",
            { signature, notes: "مناسب" },
            order.id,
            admin,
          )
        ).record!.data.receiptNotes,
      ).toBe("مناسب");
      expect((await returnOrder(order.id, admin)).record!.data.returnedBy).toBe(
        admin.id,
      );
      const resent = (
        await run(
          "order.send",
          {
            receiverId: otherDirector.id,
            resolutionNotes: "تم توضيحه",
            signature: newSignature,
          },
          order.id,
        )
      ).record!;
      expect(resent.assigneeId).toBe(otherDirector.id);
      await expect(
        run("order.receive", { signature }, order.id, admin),
      ).rejects.toThrow("المعيّن والمخوّل");
      expect(
        (await returnOrder(order.id, otherDirector)).record!.data.returnCount,
      ).toBe(2);
    });
    it("persists receive → return → save → resolve/send → receive → start with immutable identity and history", async () => {
      const order = await submit();
      const data = await startData(order.id);
      await run(
        "order.receive",
        { signature, notes: "الاستلام الأول" },
        order.id,
        director,
      );
      await returnOrder(order.id);
      const previous = (await snapshot()).events;
      const saved = (
        await run(
          "order.save",
          { instructions: "تعليمات مصححة", signature: newSignature },
          order.id,
        )
      ).record!;
      expect(saved).toMatchObject({
        status: "returned",
        data: { returnPending: true, sendCount: 1 },
      });
      expect(orderReceiptIsCurrent(saved)).toBe(false);
      await expect(
        run("batch.start", data, undefined, director),
      ).rejects.toThrow();
      await expect(
        run("order.receive", { signature }, order.id, director),
      ).rejects.toThrow();
      for (const action of ["order.send", "order.submit"]) {
        for (const actor of [director, otherDirector, otherOwner])
          await expect(
            run(
              action,
              { signature, resolutionNotes: "معالجة" },
              order.id,
              actor,
            ),
          ).rejects.toThrow("للمنشئ أو الأدمن");
        for (const resolutionNotes of [undefined, "  ", 12, "أ".repeat(4001)])
          await expect(
            run(action, { signature, resolutionNotes }, order.id),
          ).rejects.toThrow("بيان معالجة");
      }
      const sent = (
        await run(
          "order.send",
          { signature: newSignature, resolutionNotes: "تم إصلاح التعليمات" },
          order.id,
        )
      ).record!;
      expect(sent).toMatchObject({
        id: order.id,
        reference: order.reference,
        ownerId: order.ownerId,
        createdAt: order.createdAt,
        assigneeId: director.id,
        data: {
          orderDate: order.createdAt,
          orderNumber: order.reference,
          sendCount: 2,
          returnPending: false,
          resolvedBy: owner.id,
          resolutionNotes: "تم إصلاح التعليمات",
          signature: newSignature,
        },
      });
      await expect(
        run("batch.start", data, undefined, director),
      ).rejects.toThrow("استلام أمر الإنتاج");
      const receipt = (
        await run(
          "order.receive",
          { signature: newSignature, notes: "" },
          order.id,
          director,
        )
      ).record!;
      expect(receipt.data.receivedSendCount).toBe(2);
      expect(orderReceiptIsCurrent(receipt)).toBe(true);
      expect(
        (await run("batch.start", data, undefined, director)).record!.status,
      ).toBe("running");
      await expect(returnOrder(order.id)).rejects.toThrow("آثار إنتاج أو صرف");
      const state = await snapshot();
      expect(state.movements).toEqual([]);
      for (const event of previous)
        expect(state.events.find((row) => row.id === event.id)).toEqual(event);
    });
    it("serializes receive/return decisions on the same expected version and retries exactly once", async () => {
      const order = await submit();
      const receive = await payload(
        "order.receive",
        { signature, notes: "قرار الاستلام" },
        order.id,
      );
      const returned = await payload(
        "order.return",
        { signature, reason: "قرار الإعادة" },
        order.id,
      );
      const results = await Promise.allSettled([
        runOperationsCommand(receive, director, db),
        runOperationsCommand(returned, director, db),
      ]);
      expect(
        results.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      expect(
        results.filter((result) => result.status === "rejected"),
      ).toHaveLength(1);
      const decision = results[0].status === "fulfilled" ? receive : returned;
      const before = await persisted();
      expect(
        (await runOperationsCommand(decision, director, db)).idempotent,
      ).toBe(true);
      expect(await persisted()).toEqual(before);
      await expect(
        runOperationsCommand(
          { ...decision, data: { ...decision.data, notes: "تصادم" } },
          director,
          db,
        ),
      ).rejects.toThrow("مفتاح الإجراء");
      await expect(
        runOperationsCommand(
          { ...decision, key: "stale-review-decision" },
          director,
          db,
        ),
      ).rejects.toThrow("تم تعديل السجل");
      expect(
        (await snapshot()).events.filter((event) =>
          ["order.receive", "order.return"].includes(event.action),
        ),
      ).toHaveLength(1);
    });
    it("serializes identical returns and files, with no duplicate count or movement", async () => {
      const order = await submit();
      const returned = await payload(
        "order.return",
        { signature, reason: "سبب" },
        order.id,
      );
      const returns = await Promise.all([
        runOperationsCommand(returned, director, db),
        runOperationsCommand(returned, director, db),
      ]);
      expect(returns.filter((result) => result.idempotent)).toHaveLength(1);
      expect(returns[0].record!.data.returnCount).toBe(1);
      await expect(returnOrder(order.id)).rejects.toThrow("حالة السجل");
      const filed = await payload(
        "order.file",
        { signature, reason: "تعذر التنفيذ" },
        order.id,
      );
      const files = await Promise.all([
        runOperationsCommand(filed, owner, db),
        runOperationsCommand(filed, owner, db),
      ]);
      expect(files.filter((result) => result.idempotent)).toHaveLength(1);
      const state = await snapshot();
      expect(
        state.events.filter((event) => event.action === "order.return"),
      ).toHaveLength(1);
      expect(
        state.events.filter((event) => event.action === "order.file"),
      ).toHaveLength(1);
      expect(state.movements).toEqual([]);
    });
    it("keeps pending return restrictions after an old draft conversion and supports atomic resolution submit", async () => {
      const order = await submit();
      await returnOrder(order.id);
      const pending = await current(order.id);
      pending.status = "draft";
      await pool.query("UPDATE op_documents SET document=? WHERE id=?", [
        JSON.stringify(pending),
        order.id,
      ]);
      for (const action of ["order.send", "order.submit"]) {
        await expect(run(action, { signature }, order.id)).rejects.toThrow(
          "بيان معالجة",
        );
        await expect(
          run(action, { signature, resolutionNotes: "تم" }, order.id, director),
        ).rejects.toThrow("للمنشئ أو الأدمن");
      }
      const sent = (
        await run(
          "order.submit",
          {
            signature: newSignature,
            resolutionNotes: "المعالجة مكتملة",
            instructions: "التصحيح",
          },
          order.id,
          admin,
        )
      ).record!;
      expect(sent).toMatchObject({
        status: "sent",
        ownerId: owner.id,
        data: {
          returnPending: false,
          sendCount: 2,
          resolvedBy: admin.id,
          resolutionNotes: "المعالجة مكتملة",
        },
      });
      expect(orderReceiptIsCurrent(sent)).toBe(false);
    });
    it("preserves recipient unless explicitly changed by creator/admin and does not silently replace a disabled recipient", async () => {
      const order = await submit(otherDirector.id);
      await expect(
        run(
          "order.send",
          { signature, assigneeId: director.id },
          order.id,
          otherDirector,
        ),
      ).rejects.toThrow("تغيير مستلم");
      expect(
        (await run("order.send", { signature }, order.id)).record!.assigneeId,
      ).toBe(otherDirector.id);
      await returnOrder(order.id, otherDirector);
      const [rows] = await pool.query("SELECT * FROM users WHERE id=3");
      const original = (rows as any[])[0];
      try {
        await pool.query("UPDATE users SET isActive=0 WHERE id=3");
        const before = await persisted();
        await expect(
          run("order.send", { signature, resolutionNotes: "معالجة" }, order.id),
        ).rejects.toThrow("عيّن مستلمًا صالحًا");
        expect(await persisted()).toEqual(before);
        expect(
          (
            await run(
              "order.send",
              {
                signature: newSignature,
                receiverId: director.id,
                resolutionNotes: "معالجة مع تعيين صريح",
              },
              order.id,
            )
          ).record!.assigneeId,
        ).toBe(director.id);
      } finally {
        await pool.query("UPDATE users SET isActive=?,updatedAt=? WHERE id=3", [
          original.isActive,
          original.updatedAt,
        ]);
      }
      await expect(
        run("order.receive", { signature }, order.id, admin),
      ).rejects.toThrow("المعيّن والمخوّل");
    });
    it("rejects returned/filed mutation after actual yarn issue, and does not create inventory while deciding", async () => {
      const order = await submit();
      await run("order.receive", { signature }, order.id, director);
      const yarn = (
        await run(
          "yarn.save",
          {
            productionOrderId: order.id,
            warehouseManagerId: admin.id,
            notes: "طلب",
            lines: [{ name: "قطن", number: "20", color: "أبيض", grams: 100 }],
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
        admin,
      );
      await run(
        "yarn.issue",
        {
          signature,
          notes: "نقص",
          shortageDueAt: "2090-01-01T10:00:00Z",
          mode: "partial",
          lines: [{ index: 0, issuedGrams: 25 }],
        },
        yarn.id,
        admin,
      );
      const before = await persisted();
      await expect(returnOrder(order.id)).rejects.toThrow("آثار إنتاج أو صرف");
      for (const action of ["order.save", "order.send", "order.submit"])
        await expect(run(action, { signature }, order.id)).rejects.toThrow(
          "آثار إنتاج أو صرف",
        );
      expect(await persisted()).toEqual(before);
      expect((await snapshot()).movements).toEqual([]);
    });
    it("persists returned → signed edit → filed as final and leaves owner, original date, history and stock unchanged", async () => {
      const order = await submit();
      await returnOrder(order.id);
      await run(
        "order.save",
        { instructions: "تعذر التنفيذ بعد مراجعة التعليمات", signature },
        order.id,
      );
      const before = await persisted();
      for (const actor of [director, otherDirector, otherOwner])
        await expect(
          run("order.file", { signature, reason: "سبب" }, order.id, actor),
        ).rejects.toThrow("للمنشئ أو الأدمن");
      for (const data of [
        { signature },
        { signature, reason: " " },
        { signature, reason: "أ".repeat(4001) },
        { reason: "تعذر التنفيذ" },
      ])
        await expect(run("order.file", data, order.id)).rejects.toThrow();
      expect(await persisted()).toEqual(before);
      const prior = (await snapshot()).events;
      const filed = (
        await run(
          "order.file",
          { signature: newSignature, reason: "تعذر التنفيذ" },
          order.id,
        )
      ).record!;
      expect(filed).toMatchObject({
        status: "filed",
        ownerId: owner.id,
        assigneeId: director.id,
        reference: order.reference,
        createdAt: order.createdAt,
        data: {
          filingReason: "تعذر التنفيذ",
          filedBy: owner.id,
          filedByName: owner.name,
          fileSignature: newSignature,
        },
      });
      expect(filed.data).not.toHaveProperty("completedAt");
      const terminal = await persisted();
      for (const action of [
        "order.file",
        "order.save",
        "order.submit",
        "order.send",
        "order.receive",
        "order.return",
      ])
        await expect(
          run(
            action,
            { signature, reason: "سبب", resolutionNotes: "تم" },
            order.id,
            admin,
          ),
        ).rejects.toThrow();
      expect(await persisted()).toEqual(terminal);
      const data = await startData(order.id);
      await expect(
        run("batch.start", data, undefined, director),
      ).rejects.toThrow();
      const state = await snapshot();
      for (const event of prior)
        expect(state.events.find((row) => row.id === event.id)).toEqual(event);
      expect(state.records.some((row) => row.kind === "batch")).toBe(false);
      expect(state.movements).toEqual([]);
    });
    it("rolls back return, resolution submit and filing entirely when event persistence fails", async () => {
      const order = await submit();
      await run(
        "order.receive",
        { signature, notes: "استلام قائم" },
        order.id,
        director,
      );
      const failing = guarded(raw, true);
      let before = await persisted();
      await expect(
        run(
          "order.return",
          { signature, reason: "إعادة" },
          order.id,
          director,
          failing,
        ),
      ).rejects.toThrow("isolated review persistence failure");
      expect(await persisted()).toEqual(before);
      expect(orderReceiptIsCurrent(await current(order.id))).toBe(true);
      await returnOrder(order.id);
      before = await persisted();
      await expect(
        run(
          "order.submit",
          {
            signature: newSignature,
            resolutionNotes: "معالجة",
            instructions: "إصلاح",
          },
          order.id,
          owner,
          failing,
        ),
      ).rejects.toThrow("isolated review persistence failure");
      expect(await persisted()).toEqual(before);
      await expect(
        run(
          "order.file",
          { signature, reason: "تعذر التنفيذ" },
          order.id,
          owner,
          failing,
        ),
      ).rejects.toThrow("isolated review persistence failure");
      expect(await persisted()).toEqual(before);
    });
  },
);
