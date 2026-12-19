import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
import { orderMediaForRecord } from "../shared/operations-order-media";
import type {
  OpActor,
  OpCommand,
  OpData,
  OpRecord,
} from "../shared/operations-model";

const admin: OpActor = {
  id: 1,
  name: "أدمن صور معزول",
  role: "admin",
  isActive: 1,
};
const director: OpActor = {
  id: 2,
  name: "مدير صور معزول",
  role: "manager",
  department: "production",
  isActive: 1,
};
const rosso: OpActor = {
  id: 3,
  name: "روسو صور معزول",
  role: "user",
  department: "rosso",
  isActive: 1,
};
const unrelated: OpActor = {
  id: 4,
  name: "مندوب معزول",
  role: "user",
  department: "sales",
  isActive: 1,
};
const reviewer: OpActor = { id: 5, name: "مراجع صور معزول", role: "manager", department: "sales", isActive: 1 };
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const original = {
  key: "private/operations/1/order-original.png",
  name: "original.png",
  mime: "image/png",
  size: 100,
};
const extra = {
  key: "private/operations/1/order-extra.webp",
  name: "extra.webp",
  mime: "image/webp",
  size: 90,
};
const execution = {
  key: "private/operations/2/execution.jpg",
  name: "execution.jpg",
  mime: "image/jpeg",
  size: 80,
};
const pdf = {
  key: "private/operations/1/design.pdf",
  name: "design.pdf",
  mime: "application/pdf",
  size: 70,
};
const hidden = {
  key: "private/operations/4/hidden.png",
  name: "hidden.png",
  mime: "image/png",
  size: 60,
};
const masquerade = {
  key: "private/operations/1/pretend.png",
  name: "pretend.png",
  mime: "application/pdf",
  size: 50,
};
const fake = {
  version: 1,
  orderId: "other-order",
  reference: "FORGED",
  orderVersion: 9,
  sendCount: 9,
  image: hidden,
  document: null,
};
const orderData = (): OpData => ({
  name: "جورب صور معزول",
  size: "M",
  color: "أبيض",
  type: "رياضي",
  pairs: 24,
  source: "warehouse",
  yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
  customer: { name: "عميل اختبار", phone: "0500000000" },
  dueAt: "2026-12-23T12:00:00.000Z",
  signature,
  attachments: [pdf, original, extra],
  orderMediaSnapshot: fake,
});
const finish = {
  firstPairs: 24,
  secondPairs: 0,
  needlesUsed: 1,
  wasteGrams: 0,
  components: [{ name: "قطن ممشط", grams: 8, unitPricePerKg: 1 }],
  manufacturingCostPerPair: 0,
  receiverId: 3,
  signature,
  image: execution,
  orderMediaSnapshot: fake,
};
const isolated =
  process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" &&
  Boolean(process.env.DATABASE_URL);

describe.skipIf(!isolated)(
  "original order media in isolated SQL transactions",
  () => {
    let pool: Pool,
      db: OperationsDatabase,
      index = 0;
    beforeAll(async () => {
      if (!isolated) throw new Error("Refusing writes outside isolated runner");
      const uri = new URL(process.env.DATABASE_URL!);
      if (!["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname))
        throw new Error("Refusing factory database");
      const name = `order_media_${process.pid}_${Date.now()}`;
      const bootstrap = createPool(uri.toString());
      try {
        await bootstrap.query(`CREATE DATABASE ${name}`);
      } finally {
        await bootstrap.end();
      }
      uri.pathname = `/${name}`;
      pool = createPool({ uri: uri.toString(), timezone: "Z" });
      for (const statement of readFileSync(
        new URL("../scripts/operations-test-schema.sql", import.meta.url),
        "utf8",
      )
        .split(";")
        .filter((part) => part.trim()))
        await pool.query(statement);
      for (const person of [admin, director, rosso, unrelated, reviewer])
        await pool.query(
          "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (?,?,?,?,?,?,?,?,?)",
          [
            person.id,
            `media-${person.id}`,
            person.name,
            `media-${person.id}`,
            `media-${person.id}@example.invalid`,
            "ISOLATED_ONLY",
            person.role,
            person.department ?? null,
            1,
          ],
        );
      db = drizzle(pool) as unknown as OperationsDatabase;
      await ensureOperationsSchema(db);
      await pool.query(
        "CREATE TABLE op_files (file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255) NOT NULL, mime VARCHAR(60) NOT NULL, byte_count INT NOT NULL)",
      );
    }, 60_000);
    beforeEach(async () => {
      index = 0;
      for (const table of [
        "op_documents",
        "op_events",
        "op_movements",
        "op_files",
      ])
        await pool.query(`DELETE FROM ${table}`);
      await pool.query("UPDATE op_meta SET revision=0");
      for (const [file, owner] of [
        [original, 1],
        [extra, 1],
        [execution, 2],
        [pdf, 1],
        [hidden, 4],
        [masquerade, 1],
      ] as const)
        await pool.query(
          "INSERT INTO op_files(file_key,owner_id,name,mime,byte_count) VALUES (?,?,?,?,?)",
          [file.key, owner, file.name, file.mime, file.size],
        );
    });
    afterAll(async () => {
      await pool?.end();
    });
    const snapshot = (actor = admin) => getOperationsSnapshot(actor, db);
    const current = async (record: OpRecord) =>
      (await snapshot()).records.find((row) => row.id === record.id)!;
    const command = (
      action: string,
      data: OpData,
      record?: OpRecord,
    ): OpCommand => ({
      key: `order-media-db-${++index}`,
      action,
      data,
      ...(record ? { id: record.id, version: record.version } : {}),
    });
    const run = async (
      action: string,
      data: OpData = {},
      record?: OpRecord,
      actor = admin,
      database = db,
    ) => {
      const submitted = command(
        action,
        data,
        record ? await current(record) : undefined,
      );
      return {
        ...(await runOperationsCommand(submitted, actor, database)),
        command: submitted,
      };
    };
    async function persisted() {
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
          await pool.query(`SELECT * FROM ${table} ORDER BY 1,2`)
        )[0];
      return result;
    }
    async function setup() {
      let order = (await run("order.submit", orderData())).record!;
      order = (await run("order.approve", { signature }, order, reviewer)).record!;
      await run("order.receive", { signature }, order, director);
      const machine = (await run("machine.save", { name: "RS1" })).record!;
      const shift = (await run("shift.save", { name: "صباحية" })).record!;
      const startData = {
        orderId: order.id,
        machineId: machine.id,
        shiftId: shift.id,
        productionEntryVersion: 3,
        signature,
        orderMediaSnapshot: fake,
      };
      return {
        order,
        machine,
        shift,
        startData,
        start: async () =>
          (await run("batch.start", startData, undefined, director)).record!,
      };
    }

    it("persists authoritative file metadata and independent original/execution images; stages reveal only selected references", async () => {
      const f = await setup();
      expect(f.order.data.orderMediaSnapshot).toEqual({
        version: 1,
        orderId: f.order.id,
        reference: f.order.reference,
        orderVersion: f.order.version,
        sendCount: 1,
        image: original,
        document: pdf,
      });
      const batch = await f.start();
      expect(batch.data.image).toBeUndefined();
      const done = await run("batch.finishAndSend", finish, batch, director);
      const stage = done.records!.find((row) => row.kind === "stage")!;
      for (const row of done.records!) {
        const saved = await current(row);
        expect(saved.data.orderMediaSnapshot).toEqual(
          f.order.data.orderMediaSnapshot,
        );
        expect(saved.data.image).toEqual(execution);
      }
      const worker = await snapshot(rosso);
      expect(worker.records.some((row) => row.id === f.order.id)).toBe(false);
      const visible = worker.records.find((row) => row.id === stage.id)!;
      expect(visible.data.orderMediaSnapshot.image).toEqual(original);
      expect(visible.data.attachments).toBeUndefined();
      expect(visible.data.customer).toBeUndefined();
      expect(JSON.stringify(visible.data)).not.toContain(extra.key);
      expect(JSON.stringify(visible.data)).toContain(original.key);
      await run("stage.receive", { signature }, stage, rosso);
      await run(
        "stage.deliver",
        {
          firstPairs: 12,
          secondPairs: 0,
          receiverId: 1,
          signature,
          orderMediaSnapshot: fake,
        },
        stage,
        rosso,
      );
      const next = (await snapshot()).records.find(
        (row) => row.kind === "stage" && row.data.sourceId === stage.id,
      )!;
      expect(next.data.orderMediaSnapshot).toEqual(
        f.order.data.orderMediaSnapshot,
      );
      expect(next.data.image).toEqual(execution);
    });
    it("does not allow a submitted snapshot to borrow another order original or replace the saved original on finish", async () => {
      const f = await setup();
      const second = (
        await run("order.submit", {
          ...orderData(),
          name: "أمر مختلف",
          attachments: [extra],
        })
      ).record!;
      const started = await run(
        "batch.start",
        { ...f.startData, orderMediaSnapshot: second.data.orderMediaSnapshot },
        undefined,
        director,
      );
      expect(started.record!.data.orderMediaSnapshot.image).toEqual(original);
      const done = await run(
        "batch.finishAndSend",
        { ...finish, orderMediaSnapshot: second.data.orderMediaSnapshot },
        started.record,
        director,
      );
      expect(done.record!.data.orderMediaSnapshot.image).toEqual(original);
      expect((await current(second)).data.orderMediaSnapshot.image).toEqual(
        extra,
      );
    });
    it("ignores forged client metadata and saves op_files metadata for the original attachment", async () => {
      const order = (
        await run("order.submit", {
          ...orderData(),
          attachments: [
            { key: original.key, name: "lie", mime: "image/webp", size: 0 },
          ],
        })
      ).record!;
      expect(order.data.attachments).toEqual([original]);
      expect(order.data.orderMediaSnapshot.image).toEqual(original);
    });
    it.each([
      { key: masquerade.key, mime: "image/png" },
      { key: masquerade.key, mime: "text/plain" },
      { key: "private/operations/1/not-uploaded.png", mime: "image/png" },
      { key: original.key, mime: "application/pdf" },
    ])(
      "rejects absent files, disguised PDFs and fake PDF documents before any write: %j",
      async (file) => {
        const before = await persisted();
        await expect(
          run("order.submit", { ...orderData(), attachments: [file] }),
        ).rejects.toThrow();
        expect(await persisted()).toEqual(before);
      },
    );
    it("validates the inherited original inside the group transaction, not only the execution upload", async () => {
      const f = await setup();
      for (const missing of [false, true]) {
        if (missing)
          await pool.query("DELETE FROM op_files WHERE file_key=?", [
            original.key,
          ]);
        else
          await pool.query(
            "UPDATE op_files SET mime='application/pdf' WHERE file_key=?",
            [original.key],
          );
        const before = await persisted();
        await expect(
          run(
            "batch.startGroup",
            {
              machineIds: [f.machine.id],
              shiftId: f.shift.id,
              products: [{ orderId: f.order.id }],
              productionEntryVersion: 3,
              signature,
            },
            undefined,
            director,
          ),
        ).rejects.toThrow();
        expect(await persisted()).toEqual(before);
      }
    });
    it("rejects a hidden private execution image and leaves original, batch and product atomic", async () => {
      const f = await setup();
      const batch = await f.start();
      const before = await persisted();
      await expect(
        run(
          "batch.finishAndSend",
          { ...finish, image: hidden },
          batch,
          director,
        ),
      ).rejects.toThrow("صلاحية");
      expect(await persisted()).toEqual(before);
      await expect(
        run(
          "batch.finishAndSend",
          { ...finish, image: { ...masquerade, mime: "image/png" } },
          batch,
          director,
        ),
      ).rejects.toThrow();
      expect(await persisted()).toEqual(before);
    });
    it("keeps PDF-only originals authoritative as null images and never substitutes the execution image", async () => {
      const f = await setup();
      const order = (
        await run(
          "order.submit",
          { ...orderData(), attachments: [pdf] },
          f.order,
        )
      ).record!;
      await run("order.approve", { signature }, order, reviewer);
      await run("order.receive", { signature }, order, director);
      const batch = await f.start();
      expect(batch.data.orderMediaSnapshot).toMatchObject({
        image: null,
        document: pdf,
      });
      const done = await run("batch.finishAndSend", finish, batch, director);
      for (const row of done.records!) {
        expect(row.data.orderMediaSnapshot.image).toBeNull();
        expect(row.data.image).toEqual(execution);
        expect(
          orderMediaForRecord((await snapshot()).records, row)?.image,
        ).toBeNull();
      }
    });
    it("does not migrate history or write on snapshot/fallback reads", async () => {
      const f = await setup();
      const batch = await f.start();
      const oldOrder = await current(f.order),
        oldBatch = await current(batch);
      delete oldOrder.data.orderMediaSnapshot;
      delete oldBatch.data.orderMediaSnapshot;
      for (const row of [oldOrder, oldBatch])
        await pool.query("UPDATE op_documents SET document=? WHERE id=?", [
          JSON.stringify(row),
          row.id,
        ]);
      const before = await persisted();
      for (let i = 0; i < 2; i++) {
        const state = await snapshot();
        expect(
          orderMediaForRecord(
            state.records,
            state.records.find((row) => row.id === batch.id)!,
          )?.image,
        ).toEqual(original);
        expect(await persisted()).toEqual(before);
      }
    });
    it("rolls back a late stage persistence failure and retries exactly once even if the inherited file later disappears", async () => {
      const f = await setup();
      const batch = await f.start();
      const before = await persisted();
      const dialect = new MySqlDialect();
      let triggered = false;
      const fault: OperationsDatabase = {
        execute: (query) => db.execute(query),
        transaction: (fn, config) =>
          db.transaction(
            (tx) =>
              fn({
                execute: async (query) => {
                  const compiled = dialect.sqlToQuery(query);
                  if (
                    compiled.sql.startsWith("INSERT INTO op_documents") &&
                    JSON.parse(String(compiled.params.at(-1))).kind === "stage"
                  ) {
                    triggered = true;
                    throw new Error("order-media injected stage failure");
                  }
                  return tx.execute(query);
                },
                transaction: (callback, settings) =>
                  tx.transaction(callback, settings),
              }),
            config,
          ),
      };
      const submitted = command(
        "batch.finishAndSend",
        finish,
        await current(batch),
      );
      await expect(
        runOperationsCommand(submitted, director, fault),
      ).rejects.toThrow("injected");
      expect(triggered).toBe(true);
      expect(await persisted()).toEqual(before);
      const done = await runOperationsCommand(submitted, director, db);
      expect(done.records).toHaveLength(2);
      await pool.query("DELETE FROM op_files WHERE file_key=?", [original.key]);
      const committed = await persisted();
      const retry = await runOperationsCommand(submitted, director, db);
      expect(retry.idempotent).toBe(true);
      expect(retry.records).toEqual(done.records);
      expect(await persisted()).toEqual(committed);
    });
  },
);
