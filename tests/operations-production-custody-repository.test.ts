import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { SignJWT } from "jose";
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
import { getYarnCustodyBalance } from "../shared/operations-yarn-custody";
import type {
  OpActor,
  OpCommand,
  OpData,
  OpRecord,
} from "../shared/operations-model";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const inlineImage =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jrwoAAAAASUVORK5CYII=";
const admin: OpActor = {
  id: 1,
  name: "أدمن عهدة معزول",
  role: "admin",
  isActive: 1,
};
const director: OpActor = {
  id: 2,
  name: "مدير إنتاج معزول",
  role: "manager",
  department: "production",
  isActive: 1,
};
const warehouse: OpActor = {
  id: 3,
  name: "مدير مستودع معزول",
  role: "manager",
  department: "warehouse",
  isActive: 1,
};
const rosso: OpActor = {
  id: 4,
  name: "موظف روسو معزول",
  role: "user",
  department: "rosso",
  isActive: 1,
};
const outsider: OpActor = {
  id: 5,
  name: "مندوب معزول",
  role: "user",
  department: "sales",
  isActive: 1,
};
const design = {
  key: "private/operations/1/custody-design.pdf",
  name: "design.pdf",
  mime: "application/pdf",
};
const image = {
  key: "private/operations/2/custody-product.png",
  name: "product.png",
  mime: "image/png",
};
const hiddenImage = {
  key: "private/operations/5/hidden.png",
  name: "hidden.png",
  mime: "image/png",
};
const isolated =
  process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" &&
  Boolean(process.env.DATABASE_URL);

describe.skipIf(!isolated)(
  "production custody on real isolated SQL and server repository",
  () => {
    let pool: Pool,
      db: OperationsDatabase,
      sequence = 0;
    let isolatedDatabaseUrl: string;
    let preserved: unknown;
    beforeAll(async () => {
      if (!isolated)
        throw new Error("Refusing database writes outside manus-webdev-test");
      const uri = new URL(process.env.DATABASE_URL!);
      if (!["localhost", "127.0.0.1", "[::1]"].includes(uri.hostname))
        throw new Error("Refusing factory database");
      const bootstrap = createPool(uri.toString());
      const database = `custody_production_${process.pid}_${Date.now()}`;
      try {
        await bootstrap.query(`CREATE DATABASE ${database}`);
      } finally {
        await bootstrap.end();
      }
      uri.pathname = `/${database}`;
      isolatedDatabaseUrl = uri.toString();
      pool = createPool({
        uri: uri.toString(),
        timezone: "Z",
        connectionLimit: 6,
      });
      const schema = readFileSync(
        new URL("../scripts/operations-test-schema.sql", import.meta.url),
        "utf8",
      );
      for (const statement of schema.split(";").filter((part) => part.trim()))
        await pool.query(statement);
      for (const actor of [admin, director, warehouse, rosso, outsider])
        await pool.query(
          "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (?,?,?,?,?,?,?,?,?)",
          [
            actor.id,
            `custody-${actor.id}`,
            actor.name,
            `custody-${actor.id}`,
            `custody-${actor.id}@example.invalid`,
            "ISOLATED_ONLY",
            actor.role,
            actor.department ?? null,
            1,
          ],
        );
      db = drizzle(pool) as unknown as OperationsDatabase;
      await ensureOperationsSchema(db);
      await pool.query(
        "CREATE TABLE op_files(file_key VARCHAR(255) PRIMARY KEY,owner_id INT NOT NULL,name VARCHAR(255),mime VARCHAR(60),byte_count INT)",
      );
      for (const [file, owner] of [
        [design, 1],
        [image, 2],
        [hiddenImage, 5],
      ] as const)
        await pool.query(
          "INSERT INTO op_files(file_key,owner_id,name,mime,byte_count) VALUES (?,?,?,?,100)",
          [file.key, owner, file.name, file.mime],
        );
      preserved = {
        users: (await pool.query("SELECT * FROM users ORDER BY id"))[0],
        products: (await pool.query("SELECT * FROM products ORDER BY id"))[0],
      };
    }, 60_000);
    beforeEach(async () => {
      sequence = 0;
      for (const table of ["op_documents", "op_events", "op_movements"])
        await pool.query(`DELETE FROM ${table}`);
      await pool.query("UPDATE op_meta SET revision=0");
    });
    afterAll(async () => {
      await pool?.end();
    });
    const snapshot = () => getOperationsSnapshot(admin, db);
    async function current(id: string): Promise<OpRecord> {
      return (await snapshot()).records.find((row) => row.id === id)!;
    }
    function command(
      action: string,
      data: OpData = {},
      record?: OpRecord,
      key = `custody-db-${++sequence}`,
    ): OpCommand {
      return operationsCommandSchema.parse({
        key,
        action,
        data,
        ...(record ? { id: record.id, version: record.version } : {}),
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
        command(action, data, id ? await current(id) : undefined),
        actor,
        database,
      );
    }
    async function setup(
      received = 300,
      machineCount = 3,
      linked = true,
      v3 = true,
    ) {
      const order = (
        await run("order.submit", {
          name: "جورب عهدة",
          size: "M",
          color: "أبيض",
          colorNumber: "0012",
          type: "رياضي",
          orderKind: "product",
          source: "warehouse",
          pairs: 12 * machineCount,
          yarnComposition: [
            { name: "قطن ممشط", percentage: 80 },
            { name: "نايلون", percentage: 20 },
          ],
          customer: { name: "عميل معزول", phone: "0500000000" },
          dueAt: "2026-12-23T12:00:00Z",
          signature,
          attachments: [design],
        })
      ).record!;
      await run("order.receive", { signature }, order.id, director);
      let yarn: OpRecord | undefined;
      if (linked) {
        yarn = (
          await run(
            "yarn.submit",
            {
              productionOrderId: order.id,
              warehouseManagerId: warehouse.id,
              notes: "طلب مواد اختبار معزول",
              signature,
              lines: [
                {
                  name: "صنف مستودع لا يدعي مطابقة الأوزان",
                  number: "001",
                  color: "أبيض",
                  grams: 1000,
                },
              ],
              materials: [
                { name: "كرتون", number: "002", quantity: 500, unit: "حبة" },
              ],
            },
            undefined,
            director,
          )
        ).record!;
        await run(
          "yarn.warehouseReceive",
          { notes: "استلام المستودع", signature },
          yarn.id,
          warehouse,
        );
        await run(
          "yarn.issue",
          {
            mode: "partial",
            notes: "صرف جزئي",
            signature,
            shortageDueAt: "2026-12-24T12:00:00Z",
            lines: [{ index: 0, issuedGrams: received }],
            materials: [{ index: 0, issuedQuantity: 500 }],
          },
          yarn.id,
          warehouse,
        );
        await run(
          "yarn.receive",
          { notes: "استلام الإنتاج", signature },
          yarn.id,
          director,
        );
        yarn = await current(yarn.id);
      }
      const machines: OpRecord[] = [];
      for (let i = 0; i < machineCount; i++)
        machines.push((await run("machine.save", { name: `M${i}` })).record!);
      const shift = (await run("shift.save", { name: "صباحية" })).record!;
      const started = await run(
        "batch.startGroup",
        {
          machineIds: machines.map((row) => row.id),
          machineAllocations: machines.map((row) => ({ machineId: row.id, plannedPairs: 12 })),
          shiftId: shift.id,
          products: [
            { orderId: order.id, ...(yarn ? { yarnRequestId: yarn.id } : {}) },
          ],
          signature,
          ...(v3 ? { productionEntryVersion: 3 } : {}),
        },
        undefined,
        director,
      );
      return { order, yarn, batches: started.records!, machines, shift };
    }
    async function finishData(
      batch: OpRecord,
      patch: OpData = {},
    ): Promise<OpData> {
      return {
        productionEntryVersion: 3,
        firstPairs: 11,
        secondPairs: 1,
        needles: 2,
        wasteGrams: 5,
        yarnUsedGrams: 99999,
        components: [
          { name: "قطن ممشط", grams: 8 },
          { name: "نايلون", grams: 2 },
        ],
        image,
        attachments: [image],
        signature,
        receiverId: rosso.id,
        reviewedTechnicalProductVersion: (await current(batch.data.productId))
          .version,
        ...patch,
      };
    }
    async function allTables() {
      const result: Record<string, unknown> = {};
      for (const table of [
        "op_documents",
        "op_events",
        "op_movements",
        "op_meta",
        "op_files",
        "users",
        "products",
      ])
        result[table] = (
          await pool.query(`SELECT * FROM ${table} ORDER BY 1`)
        )[0];
      return result;
    }
    function fault(
      predicate: (sql: string, value: any) => boolean,
    ): OperationsDatabase {
      const dialect = new MySqlDialect();
      return {
        execute: (query) => db.execute(query),
        transaction: (fn, config) =>
          db.transaction(
            (tx) =>
              fn({
                execute: async (query) => {
                  const compiled = dialect.sqlToQuery(query);
                  if (
                    /^INSERT INTO op_(documents|events)/.test(compiled.sql) &&
                    predicate(
                      compiled.sql,
                      JSON.parse(String(compiled.params.at(-1))),
                    )
                  )
                    throw new Error("custody injected SQL failure");
                  return tx.execute(query);
                },
                transaction: (callback, options) =>
                  tx.transaction(callback, options),
              }),
            config,
          ),
      };
    }
    async function assertPreserved() {
      expect({
        users: (await pool.query("SELECT * FROM users ORDER BY id"))[0],
        products: (await pool.query("SELECT * FROM products ORDER BY id"))[0],
      }).toEqual(preserved);
    }

    it("finishes without fabricated needlesUsed, persists one deduction, exact retry is SELECT-only even after disable", async () => {
      const f = await setup();
      const batch = f.batches[0];
      const root = command(
        "batch.finishAndSend",
        await finishData(batch),
        batch,
      );
      expect(Object.hasOwn(root.data, "needlesUsed")).toBe(false);
      expect(operationsCommandSchema.safeParse(root).success).toBe(true);
      const result = await runOperationsCommand(root, director, db);
      expect(result.record).toMatchObject({
        status: "sent",
        data: { yarnUsedGrams: 125, needles: 2, image },
      });
      expect(Object.hasOwn(result.record!.data, "needlesUsed")).toBe(false);
      expect(Object.hasOwn((await current(batch.id)).data, "needlesUsed")).toBe(false);
      expect((await current(f.yarn!.id)).data).toMatchObject({
        productionConsumedGrams: 125,
        productionRemainingGrams: 175,
      });
      const consume = (await snapshot()).events.filter(
        (event) => event.action === "yarn.consume",
      );
      expect(consume).toHaveLength(1);
      expect(consume[0]).toMatchObject({
        recordId: f.yarn!.id,
        actorId: director.id,
        actorName: director.name,
        signature,
        snapshot: {
          batchId: batch.id,
          previousBatchConsumedGrams: 0,
          batchConsumedGrams: 125,
          deltaGrams: 125,
          consumedGrams: 125,
          remainingGrams: 175,
        },
      });
      await run(
        "record.disable",
        { reason: "تعطيل لا يعكس الأثر", signature },
        batch.id,
      );
      const before = await allTables();
      expect((await runOperationsCommand(root, director, db)).idempotent).toBe(
        true,
      );
      expect(await allTables()).toEqual(before);
      expect(
        getYarnCustodyBalance(await snapshot(), f.yarn!.id).consumedGrams,
      ).toBe(125);
      await assertPreserved();
    });

    it("preserves historical needlesUsed when a finished correction omits the field", async () => {
      const f = await setup();
      const batch = f.batches[0];
      await run(
        "batch.finish",
        await finishData(batch, { needlesUsed: 7 }),
        batch.id,
        director,
      );
      await run(
        "batch.finish",
        await finishData(batch, { wasteGrams: 15 }),
        batch.id,
        director,
      );
      expect((await current(batch.id)).data).toMatchObject({
        needlesUsed: 7,
        needles: 2,
        yarnUsedGrams: 135,
      });
      expect((await current(f.yarn!.id)).data).toMatchObject({
        productionConsumedGrams: 135,
        productionRemainingGrams: 165,
      });
    });

    it("serializes two different batches against the same received balance under the DB lock", async () => {
      const f = await setup(200, 2);
      const [first, second] = f.batches;
      const data = await finishData(first);
      const results = await Promise.allSettled(
        f.batches.map((batch) =>
          runOperationsCommand(
            command("batch.finishAndSend", data, batch),
            director,
            db,
          ),
        ),
      );
      expect(
        results.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      expect(
        results.filter((result) => result.status === "rejected"),
      ).toHaveLength(1);
      const rejected = results.find(
        (result) => result.status === "rejected",
      ) as PromiseRejectedResult;
      expect(String(rejected.reason)).toContain("يتجاوز المتبقي");
      expect(getYarnCustodyBalance(await snapshot(), f.yarn!.id)).toEqual({
        receivedGrams: 200,
        consumedGrams: 125,
        remainingGrams: 75,
      });
      expect(
        (await snapshot()).records.filter((row) => row.kind === "stage"),
      ).toHaveLength(1);
      expect(
        (await snapshot()).events.filter(
          (event) => event.action === "yarn.consume",
        ),
      ).toHaveLength(1);
      expect(
        [await current(first.id), await current(second.id)].filter(
          (row) => row.status === "running",
        ),
      ).toHaveLength(1);
    });

    it("same concurrent nonce commits only once and does not increment custody or technical master twice", async () => {
      const f = await setup();
      const batch = f.batches[0];
      const root = command(
        "batch.finishAndSend",
        await finishData(batch),
        batch,
      );
      const results = await Promise.all([
        runOperationsCommand(root, director, db),
        runOperationsCommand(root, director, db),
      ]);
      expect(results.map((result) => result.idempotent).sort()).toEqual([
        false,
        true,
      ]);
      expect((await current(f.yarn!.id)).data.productionConsumedGrams).toBe(
        125,
      );
      expect((await current(batch.data.productId)).data.technicalRevision).toBe(
        1,
      );
      expect(
        (await snapshot()).events.filter(
          (event) => event.action === "yarn.consume",
        ),
      ).toHaveLength(1);
    });

    it("rejects issued but not received top-ups and raw materials, then updates remaining upon explicit receipt", async () => {
      const f = await setup(130, 2);
      const [first, second] = f.batches;
      await run(
        "batch.finishAndSend",
        await finishData(first),
        first.id,
        director,
      );
      await run(
        "yarn.issue",
        {
          mode: "partial",
          notes: "توفير تكميلي قبل الاستلام",
          signature,
          shortageDueAt: "2026-12-24T12:00:00Z",
          lines: [{ index: 0, issuedGrams: 200 }],
          materials: [{ index: 0, issuedQuantity: 0 }],
        },
        f.yarn!.id,
        warehouse,
      );
      expect(
        getYarnCustodyBalance(await snapshot(), f.yarn!.id).receivedGrams,
      ).toBe(130);
      const before = await allTables();
      await expect(
        run(
          "batch.finishAndSend",
          await finishData(second),
          second.id,
          director,
        ),
      ).rejects.toThrow("يتجاوز المتبقي");
      expect(await allTables()).toEqual(before);
      await run(
        "yarn.receive",
        { notes: "استلام التوفير التكميلي", signature },
        f.yarn!.id,
        director,
      );
      expect((await current(f.yarn!.id)).data).toMatchObject({
        productionConsumedGrams: 125,
        productionRemainingGrams: 205,
      });
      await run(
        "batch.finishAndSend",
        await finishData(second),
        second.id,
        director,
      );
      expect(getYarnCustodyBalance(await snapshot(), f.yarn!.id)).toEqual({
        receivedGrams: 330,
        consumedGrams: 250,
        remainingGrams: 80,
      });
    });

    it("finished edit writes only positive/negative difference, send never deducts again", async () => {
      const f = await setup();
      const batch = f.batches[0];
      await run("batch.finish", await finishData(batch), batch.id, director);
      await run(
        "batch.finish",
        await finishData(batch, { firstPairs: 12 }),
        batch.id,
        director,
      );
      await run(
        "batch.finish",
        await finishData(batch, { firstPairs: 10 }),
        batch.id,
        director,
      );
      const state = await snapshot();
      expect(
        state.events
          .filter((event) => event.action === "yarn.consume")
          .map((event) => event.snapshot.deltaGrams)
          .sort((a, b) => a - b),
      ).toEqual([-20, 10, 125]);
      const requestBefore = await current(f.yarn!.id);
      await run("batch.send", { signature, receiverId: 4 }, batch.id, director);
      expect(await current(f.yarn!.id)).toEqual(requestBefore);
      expect(requestBefore.data).toMatchObject({
        productionConsumedGrams: 115,
        productionRemainingGrams: 185,
      });
    });

    it("rolls back custody/master/batch/stage/events on each real SQL persistence failure", async () => {
      const f = await setup();
      const batch = f.batches[0];
      const root = command(
        "batch.finishAndSend",
        await finishData(batch),
        batch,
      );
      const before = await allTables();
      for (const predicate of [
        (query: string, value: any) =>
          query.startsWith("INSERT INTO op_documents") &&
          value.kind === "yarn_request",
        (query: string, value: any) =>
          query.startsWith("INSERT INTO op_documents") &&
          value.kind === "stage",
        (query: string, value: any) =>
          query.startsWith("INSERT INTO op_events") &&
          value.action === "yarn.consume",
        (query: string, value: any) =>
          query.startsWith("INSERT INTO op_events") &&
          value.recordKind === "stage",
        (query: string, value: any) =>
          query.startsWith("INSERT INTO op_events") &&
          value.action === "batch.finishAndSend",
      ]) {
        await expect(
          runOperationsCommand(root, director, fault(predicate)),
        ).rejects.toThrow("custody injected SQL failure");
        expect(await allTables()).toEqual(before);
      }
      expect(
        (await runOperationsCommand(root, director, db)).record?.status,
      ).toBe("sent");
      await assertPreserved();
    });

    it("rejects PDF masquerading as image using authoritative op_files MIME and ownership, with no partial effect", async () => {
      const f = await setup();
      const batch = f.batches[0];
      const before = await allTables();
      for (const badImage of [
        { ...design, name: "fake.png", mime: "image/png" },
        hiddenImage,
        { ...image, key: "private/operations/2/nonexistent.png" },
        "data:image/png;base64,JVBERi0xLjQ=",
      ]) {
        await expect(
          run(
            "batch.finishAndSend",
            await finishData(batch, { image: badImage, attachments: [] }),
            batch.id,
            director,
          ),
        ).rejects.toThrow();
        expect(await allTables()).toEqual(before);
      }
      const result = await run(
        "batch.finishAndSend",
        await finishData(batch, { image: inlineImage, attachments: [] }),
        batch.id,
        director,
      );
      expect(result.record?.data.image).toBe(inlineImage);
      expect(
        result.records!.find((row) => row.kind === "stage")?.data.image,
      ).toBe(inlineImage);
    });

    it("validates inherited product image at finish, not merely newly supplied image", async () => {
      const f = await setup();
      const batch = f.batches[0];
      const stored = await current(batch.id);
      stored.data.image = { ...design, mime: "image/png" };
      await pool.query("UPDATE op_documents SET document=? WHERE id=?", [
        JSON.stringify(stored),
        stored.id,
      ]);
      const before = await allTables();
      await expect(
        run(
          "batch.finish",
          await finishData(batch, { image: undefined, attachments: [] }),
          batch.id,
          director,
        ),
      ).rejects.toThrow("raster");
      expect(await allTables()).toEqual(before);
    });

    it("new v3 permits absent needlesUsed but rejects invalid explicit values or composition with no finish version", async () => {
      const f = await setup(300, 1, false);
      const batch = f.batches[0];
      const before = await allTables();
      for (const patch of [
        { needlesUsed: -1 },
        { needlesUsed: 1.1 },
        { needlesUsed: null },
        { needlesUsed: "2" },
        { components: [{ name: "قطن ممشط", grams: 10 }] },
      ]) {
        await expect(
          run(
            "batch.finish",
            await finishData(batch, {
              productionEntryVersion: undefined,
              ...patch,
            }),
            batch.id,
            director,
          ),
        ).rejects.toThrow();
        expect(await allTables()).toEqual(before);
      }
      const result = await run(
        "batch.finishAndSend",
        await finishData(batch, { productionEntryVersion: undefined }),
        batch.id,
        director,
      );
      expect(Object.hasOwn(result.record!.data, "needlesUsed")).toBe(false);
      expect(result.record!.data.needles).toBe(2);
      expect(
        (await snapshot()).events.filter(
          (event) => event.action === "yarn.consume",
        ),
      ).toEqual([]);
      expect(
        (await snapshot()).records.filter((row) => row.kind === "yarn_request"),
      ).toEqual([]);
    });

    it("legacy linked unknown effects remain unknown on read and block writes without historical mutation", async () => {
      const f = await setup(300, 2, true, false);
      const [first, second] = f.batches;
      const historical = await current(first.id);
      historical.status = "sent";
      Object.assign(historical.data, {
        firstPairs: 12,
        secondPairs: 0,
        components: [],
        wasteGrams: 5,
        yarnUsedGrams: null,
        endedAt: "2026-12-19T02:00:00Z",
      });
      await pool.query("UPDATE op_documents SET document=? WHERE id=?", [
        JSON.stringify(historical),
        historical.id,
      ]);
      const before = await allTables();
      expect(
        getYarnCustodyBalance(await snapshot(), f.yarn!.id).consumedGrams,
      ).toBeNull();
      await expect(
        run(
          "batch.finish",
          await finishData(second, { productionEntryVersion: undefined }),
          second.id,
          director,
        ),
      ).rejects.toThrow("غير محسوب");
      expect(await allTables()).toEqual(before);
    });

    it("legacy linked receipt uses receivedGrams and canonical usage, not issued or manual claimed usage", async () => {
      const f = await setup(300, 1, true, false);
      const batch = f.batches[0];
      const historical = await current(f.yarn!.id);
      delete historical.data.materialsWorkflowVersion;
      historical.data.receivedGrams = 100;
      historical.data.lines[0].receivedGrams = 9999;
      await pool.query("UPDATE op_documents SET document=? WHERE id=?", [
        JSON.stringify(historical),
        historical.id,
      ]);
      const before = await allTables();
      await expect(
        run(
          "batch.finish",
          await finishData(batch, {
            productionEntryVersion: undefined,
            yarnUsedGrams: 1,
          }),
          batch.id,
          director,
        ),
      ).rejects.toThrow("يتجاوز المتبقي");
      expect(await allTables()).toEqual(before);
      historical.data.receivedGrams = 200;
      await pool.query("UPDATE op_documents SET document=? WHERE id=?", [
        JSON.stringify(historical),
        historical.id,
      ]);
      await run(
        "batch.finish",
        await finishData(batch, {
          productionEntryVersion: undefined,
          yarnUsedGrams: 1,
        }),
        batch.id,
        director,
      );
      expect((await current(f.yarn!.id)).data).toMatchObject({
        productionConsumedGrams: 125,
        productionRemainingGrams: 75,
      });
    });

    it("serves authenticated commands through the complete original Express HTTP server without mocks", async () => {
      const f = await setup();
      const batch = f.batches[0];
      const port = await new Promise<number>((resolve, reject) => {
        const probe = createServer();
        probe.on("error", reject);
        probe.listen(0, "127.0.0.1", () => {
          const address = probe.address();
          if (!address || typeof address === "string")
            return reject(new Error("No test port"));
          probe.close(() => resolve(address.port));
        });
      });
      const secret = randomUUID();
      const issuedAtMs = Date.now();
      const token = await new SignJWT({
        userId: director.id,
        issuedAtMs,
        sessionKind: "employee",
      })
        .setProtectedHeader({ alg: "HS256", typ: "sultan-local-session+jwt" })
        .setIssuer("sultan-factory")
        .setAudience("sultan-local-employee")
        .setSubject(String(director.id))
        .setJti(randomUUID())
        .setIssuedAt(Math.floor(issuedAtMs / 1000))
        .setExpirationTime("5m")
        .sign(new TextEncoder().encode(secret));
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "server/_core/index.ts"],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            DATABASE_URL: isolatedDatabaseUrl,
            JWT_SECRET: secret,
            PORT: String(port),
            NODE_ENV: "test",
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += chunk.toString();
      });
      child.stderr.on("data", (chunk) => {
        output += chunk.toString();
      });
      const base = `http://127.0.0.1:${port}`;
      try {
        let ready = false;
        for (let attempt = 0; attempt < 150; attempt++) {
          if (child.exitCode !== null)
            throw new Error(`Original test server exited: ${output}`);
          try {
            if ((await fetch(`${base}/api/health`)).ok) {
              ready = true;
              break;
            }
          } catch {
            /* wait for original server */
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(ready, output).toBe(true);
        const send = async (root: OpCommand) => {
          const response = await fetch(`${base}/api/trpc/operations.command`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-session-id": token,
            },
            body: JSON.stringify({ json: root }),
          });
          return {
            status: response.status,
            body: (await response.json()) as any,
          };
        };
        const before = await allTables();
        const rejected = await send(
          command(
            "batch.finishAndSend",
            await finishData(batch, {
              image: { ...design, mime: "image/png" },
            }),
            batch,
          ),
        );
        expect(rejected.status).toBe(400);
        expect(await allTables()).toEqual(before);
        const root = command(
          "batch.finishAndSend",
          await finishData(batch),
          batch,
        );
        const accepted = await send(root);
        expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
        expect(accepted.body.result.data.json.record.status).toBe("sent");
        const persisted = await allTables();
        const retried = await send(root);
        expect(retried.status).toBe(200);
        expect(retried.body.result.data.json.idempotent).toBe(true);
        expect(await allTables()).toEqual(persisted);
        expect((await current(f.yarn!.id)).data).toMatchObject({
          productionConsumedGrams: 125,
          productionRemainingGrams: 175,
        });
        await assertPreserved();
      } finally {
        const ended = new Promise<void>((resolve) => {
          if (child.exitCode !== null) resolve();
          else child.once("exit", () => resolve());
        });
        child.kill("SIGTERM");
        await ended;
      }
    }, 30_000);
  },
);
