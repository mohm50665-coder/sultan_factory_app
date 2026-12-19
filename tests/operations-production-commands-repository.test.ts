import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { APPROVED_MACHINE_NAMES } from "../shared/operations-machines";
import type {
  OpActor,
  OpCommand,
  OpData,
  OpEvent,
  OpRecord,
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
  name: "أدمن إنتاج معزول",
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
const rosso: OpActor = {
  id: 3,
  name: "عامل روسو معزول",
  role: "user",
  department: "rosso",
  isActive: 1,
};
const sales: OpActor = {
  id: 4,
  name: "مندوب معزول",
  role: "user",
  department: "sales",
  isActive: 1,
};
const worker: OpActor = {
  id: 5,
  name: "عامل إنتاج معزول",
  role: "user",
  department: "production",
  isActive: 1,
};
const inactive: OpActor = {
  id: 6,
  name: "روسو غير مفعل معزول",
  role: "user",
  department: "rosso",
  isActive: 0,
};
const design = {
  key: "private/operations/1/production-design.pdf",
  name: "design.pdf",
  mime: "application/pdf",
};
const ownImage = {
  key: "private/operations/2/production-image.png",
  name: "own.png",
  mime: "image/png",
};
const privateImage = {
  key: "private/operations/4/private-image.png",
  name: "private.png",
  mime: "image/png",
};
const orderData = (): OpData => ({
  name: "جورب أوامر إنتاج معزول",
  size: "M",
  color: "أبيض",
  colorNumber: "0012",
  type: "رياضي",
  orderKind: "product",
  source: "warehouse",
  pairs: 24,
  yarnComposition: [
    { name: "قطن ممشط", percentage: 80 },
    { name: "نايلون", percentage: 20 },
  ],
  customer: { name: "عميل اختبار", phone: "0500000000" },
  dueAt: "2026-12-23T12:00:00.000Z",
  signature,
  attachments: [design],
});
const finishData = (firstPairs = 11, secondPairs = 1): OpData => ({
  firstPairs,
  secondPairs,
  needles: 2,
  wasteGrams: 5,
  yarnUsedGrams: 999,
  components: [
    { name: "قطن ممشط", grams: 8, unitPricePerKg: 20 },
    { name: "نايلون", grams: 2, unitPricePerKg: 30 },
  ],
  manufacturingCostPerPair: 0.3,
  receiverId: rosso.id,
  signature,
});

const isolated =
  process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" &&
  Boolean(process.env.DATABASE_URL);
describe.skipIf(!isolated)(
  "production compound commands through isolated real SQL repository",
  () => {
    let pool: Pool;
    let db: OperationsDatabase;
    let sequence = 0;
    let originalProducts: unknown;
    let originalUsers: unknown;

    beforeAll(async () => {
      if (!isolated)
        throw new Error("Refusing database writes outside manus-webdev-test");
      const uri = new URL(process.env.DATABASE_URL!);
      if (!["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname))
        throw new Error("Refusing non-loopback factory database");
      const database = `production_commands_${process.pid}_${Date.now()}`;
      const bootstrap = createPool(uri.toString());
      try {
        await bootstrap.query(`CREATE DATABASE ${database}`);
      } finally {
        await bootstrap.end();
      }
      uri.pathname = `/${database}`;
      pool = createPool({ uri: uri.toString(), timezone: "Z" });
      const schema = readFileSync(
        new URL("../scripts/operations-test-schema.sql", import.meta.url),
        "utf8",
      );
      for (const statement of schema.split(";").filter((part) => part.trim()))
        await pool.query(statement);
      for (const actor of [admin, director, rosso, sales, worker, inactive]) {
        await pool.query(
          "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (?,?,?,?,?,?,?,?,?)",
          [
            actor.id,
            `production-only-${actor.id}`,
            actor.name,
            `production-only-${actor.id}`,
            `production-only-${actor.id}@example.invalid`,
            "ISOLATED_TEST_ONLY",
            actor.role,
            actor.department ?? null,
            actor.isActive,
          ],
        );
      }
      for (const id of [1, 2])
        await pool.query(
          "INSERT INTO products(id,barcode,name,size,color,weightGrams,yarnDetails,isActive,createdBy) VALUES (?,?,?,?,?,0,?,?,1)",
          [
            id,
            `PRODUCTION-LEGACY-${id}`,
            `منتج تاريخي معزول ${id}`,
            "M",
            "أبيض",
            JSON.stringify({ yarnCotton: 8, yarnNylon: 2 }),
            id === 1 ? 1 : 0,
          ],
        );
      db = drizzle(pool) as unknown as OperationsDatabase;
      await ensureOperationsSchema(db);
      await pool.query(
        "CREATE TABLE op_files (file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255) NOT NULL, mime VARCHAR(60) NOT NULL, byte_count INT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX(owner_id))",
      );
      for (const [file, owner] of [
        [design, admin.id],
        [ownImage, director.id],
        [privateImage, sales.id],
      ] as const)
        await pool.query(
          "INSERT INTO op_files(file_key,owner_id,name,mime,byte_count) VALUES (?,?,?,?,0)",
          [file.key, owner, file.name, file.mime],
        );
      originalProducts = (
        await pool.query("SELECT * FROM products ORDER BY id")
      )[0];
      originalUsers = (await pool.query("SELECT * FROM users ORDER BY id"))[0];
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
      const state = await snapshot();
      const row = [...state.records, ...(state.productCatalog ?? [])].find(
        (record) => record.id === id,
      );
      expect(row, `Persisted record ${id}`).toBeDefined();
      return row!;
    }
    function command(
      action: string,
      data: OpData = {},
      row?: OpRecord,
      key = `production-db-${++sequence}`,
    ): OpCommand {
      return operationsCommandSchema.parse({
        key,
        action,
        data,
        ...(row ? { id: row.id, version: row.version } : {}),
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
    async function setup() {
      const order = (await run("order.submit", orderData())).record!;
      await run("order.receive", { signature }, order.id, director);
      const machines: OpRecord[] = [];
      for (const name of ["RS1", "RS2"])
        machines.push((await run("machine.save", { name })).record!);
      const shift = (await run("shift.save", { name: "صباحية معزولة" }))
        .record!;
      const group = (patch: OpData = {}, key?: string) =>
        command(
          "batch.startGroup",
          {
            machineIds: machines.map((machine) => machine.id),
            shiftId: shift.id,
            products: [{ orderId: order.id }],
            signature,
            attachments: [design],
            ...patch,
          },
          undefined,
          key,
        );
      const start = () => runOperationsCommand(group(), director, db);
      return { order: await current(order.id), machines, shift, group, start };
    }
    async function persistedState() {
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
    async function unchangedLegacy() {
      expect(
        (await pool.query("SELECT * FROM products ORDER BY id"))[0],
      ).toEqual(originalProducts);
      expect((await pool.query("SELECT * FROM users ORDER BY id"))[0]).toEqual(
        originalUsers,
      );
    }
    type Write = { kind: "document" | "event"; value: OpRecord | OpEvent };
    function fault(shouldFail: (next: Write, completed: Write[]) => boolean) {
      const completed: Write[] = [];
      let triggered = false;
      const dialect = new MySqlDialect();
      const database: OperationsDatabase = {
        execute: (query) => db.execute(query),
        transaction: (fn, config) =>
          db.transaction(
            (tx) =>
              fn({
                execute: async (query) => {
                  const compiled = dialect.sqlToQuery(query);
                  const kind = compiled.sql.startsWith(
                    "INSERT INTO op_documents",
                  )
                    ? "document"
                    : compiled.sql.startsWith("INSERT INTO op_events")
                      ? "event"
                      : undefined;
                  const next = kind
                    ? ({
                        kind,
                        value: JSON.parse(String(compiled.params.at(-1))),
                      } as Write)
                    : undefined;
                  if (next && shouldFail(next, completed)) {
                    triggered = true;
                    throw new Error("production-test injected SQL failure");
                  }
                  const result = await tx.execute(query);
                  if (next) completed.push(next);
                  return result;
                },
                transaction: (callback, options) =>
                  tx.transaction(callback, options),
              }),
            config,
          ),
      };
      return {
        database,
        completed,
        get triggered() {
          return triggered;
        },
      };
    }

    it("creates two independent persisted batches for the same order/shift without quantities or downstream effects", async () => {
      const f = await setup();
      const before = await snapshot();
      const result = await f.start();
      expect(result.idempotent).toBe(false);
      expect(result.records).toHaveLength(2);
      expect(new Set(result.records!.map((row) => row.id)).size).toBe(2);
      expect(result.record).toEqual(result.records![0]);
      const persisted = await snapshot();
      for (const [index, batch] of result.records!.entries()) {
        expect(await current(batch.id)).toEqual(batch);
        expect(batch).toMatchObject({
          kind: "batch",
          status: "running",
          data: {
            machineId: f.machines[index].id,
            shiftId: f.shift.id,
            orderId: f.order.id,
            orderNumber: f.order.reference,
            orderDate: f.order.createdAt,
            firstPairs: 0,
            secondPairs: 0,
            signature,
            attachments: [design],
          },
        });
        expect(Number.isNaN(Date.parse(batch.data.startedAt))).toBe(false);
        expect(
          result.snapshot.records.find((row) => row.id === batch.id),
        ).toEqual(batch);
        expect(result.state.records.find((row) => row.id === batch.id)).toEqual(
          batch,
        );
      }
      expect(await current(f.order.id)).toEqual(f.order);
      expect(persisted.records.filter((row) => row.kind === "stage")).toEqual(
        [],
      );
      expect(persisted.movements).toEqual([]);
      for (const previous of before.records)
        expect(await current(previous.id)).toEqual(previous);
      const root = persisted.events.find(
        (event) => event.action === "batch.startGroup",
      )!;
      expect(root.key).toBeDefined();
      expect(root.snapshot._compoundRecordIds).toEqual(
        result.records!.map((row) => row.id),
      );
      expect(
        persisted.events.filter((event) => event.action === "batch.start"),
      ).toHaveLength(2);
      await unchangedLegacy();
    });

    it("rejects an invalid second machine after the first reducer step with every SQL table unchanged", async () => {
      const f = await setup();
      const before = await persistedState();
      await expect(
        runOperationsCommand(
          f.group({ machineIds: [f.machines[0].id, "missing-machine"] }),
          director,
          db,
        ),
      ).rejects.toThrow();
      expect(await persistedState()).toEqual(before);
    });

    it("rolls back real group transactions after a first document or first event and reuses stable child keys", async () => {
      const f = await setup();
      const root = f.group();
      const before = await persistedState();
      let observedChildKey: string | undefined;
      for (const kind of ["document", "event"] as const) {
        const injected = fault(
          (next, completed) =>
            next.kind === kind &&
            completed.some((write) => write.kind === kind),
        );
        await expect(
          runOperationsCommand(root, director, injected.database),
        ).rejects.toThrow("production-test injected SQL failure");
        expect(injected.triggered).toBe(true);
        expect(
          injected.completed.filter((write) => write.kind === kind),
        ).toHaveLength(1);
        if (kind === "event")
          observedChildKey = (
            injected.completed.find((write) => write.kind === "event")!
              .value as OpEvent
          ).key;
        expect(await persistedState()).toEqual(before);
      }
      const committed = await runOperationsCommand(root, director, db);
      expect(committed.records).toHaveLength(2);
      expect(
        (await snapshot()).events.some(
          (event) => event.key === observedChildKey,
        ),
      ).toBe(true);
    });

    it("serializes concurrent root retries into only two batches and returns both persisted records without writes on retry", async () => {
      const f = await setup();
      const root = f.group();
      const results = await Promise.all([
        runOperationsCommand(root, director, db),
        runOperationsCommand(root, director, db),
      ]);
      expect(results.map((result) => result.idempotent).sort()).toEqual([
        false,
        true,
      ]);
      expect(results[0].records).toEqual(results[1].records);
      const before = await persistedState();
      const retry = await runOperationsCommand(root, director, db);
      expect(retry.idempotent).toBe(true);
      expect(retry.records).toEqual(results[0].records);
      expect(await persistedState()).toEqual(before);
      const state = await snapshot();
      expect(state.records.filter((row) => row.kind === "batch")).toHaveLength(
        2,
      );
      expect(
        state.events.filter((event) => event.key === root.key),
      ).toHaveLength(1);
      expect(new Set(state.events.map((event) => event.key)).size).toBe(
        state.events.length,
      );
    });

    it("persists canonical 125 grams instead of fake 999, one pending Rosso stage, profile and immutable history/times", async () => {
      const f = await setup();
      const batch = (await f.start()).records![0];
      const originalOrder = await current(f.order.id);
      const originalSnapshot = structuredClone(batch.data.productSnapshot);
      const masterBefore = await current(batch.data.productId);
      const historicalEvents = (await snapshot()).events;
      const root = command("batch.finishAndSend", finishData(), batch);
      const result = await runOperationsCommand(root, director, db);
      expect(result.records).toHaveLength(2);
      const [sent, stage] = result.records!;
      expect(result.record).toEqual(sent);
      expect(await current(batch.id)).toEqual(sent);
      expect(sent).toMatchObject({
        status: "sent",
        assigneeId: rosso.id,
        data: {
          firstPairs: 11,
          secondPairs: 1,
          needles: 2,
          yarnUsedGrams: 125,
          wasteGrams: 5,
          wastePercentage: 4,
          receiverId: rosso.id,
          signature,
          sendSignature: signature,
          pairWeightGrams: 10,
          yarnUsageCalculation: "production_components",
        },
      });
      expect(sent.data.startedAt).toBe(batch.data.startedAt);
      expect(Date.parse(sent.data.endedAt)).toBeGreaterThanOrEqual(
        Date.parse(sent.data.startedAt),
      );
      expect(sent.data.sentAt).toBe(sent.data.endedAt);
      expect(stage).toMatchObject({
        kind: "stage",
        status: "pending",
        assigneeId: rosso.id,
        data: {
          batchId: batch.id,
          stage: "rosso",
          orderId: f.order.id,
          orderNumber: f.order.reference,
          orderDate: f.order.createdAt,
          name: f.order.data.name,
          size: "M",
          color: "أبيض",
          colorNumber: "0012",
          firstPairs: 11,
          secondPairs: 1,
          remainingFirstPairs: 11,
          remainingSecondPairs: 1,
        },
      });
      expect(await current(stage.id)).toEqual(stage);
      expect(stage.createdAt).toBe(sent.data.sentAt);
      expect(sent.data.productSnapshot).toEqual(originalSnapshot);
      expect(await current(f.order.id)).toEqual(originalOrder);
      const master = await current(batch.data.productId);
      expect(master.version).toBeGreaterThan(masterBefore.version);
      expect(master.data.technicalRevision).toBe(1);
      expect(master.data.technicalProfile).toEqual(sent.data.technicalProfile);
      expect(master.data.technicalSavedAt).toBe(sent.data.endedAt);
      expect(master.data.technicalSavedBy).toBe(director.id);
      expect(master.data.technicalSignature).toBe(signature);
      const state = await snapshot();
      for (const previous of historicalEvents)
        expect(state.events.find((event) => event.id === previous.id)).toEqual(
          previous,
        );
      const batchEvents = state.events.filter(
        (event) => event.recordId === batch.id,
      );
      expect(
        batchEvents
          .filter((event) =>
            ["batch.finish", "batch.send"].includes(event.action),
          )
          .map((event) => event.action)
          .sort(),
      ).toEqual(["batch.finish", "batch.send"]);
      expect(
        batchEvents.find((event) => event.action === "batch.finish")?.snapshot,
      ).toMatchObject({
        _status: "finished",
        yarnUsedGrams: 125,
        endedAt: sent.data.endedAt,
      });
      expect(
        batchEvents.find((event) => event.action === "batch.send")?.snapshot,
      ).toMatchObject({ _status: "sent", sentAt: sent.data.sentAt });
      expect(
        batchEvents.find((event) => event.key === root.key)?.snapshot
          ._compoundRecordIds,
      ).toEqual([sent.id, stage.id]);
      expect(state.records.filter((row) => row.kind === "stage")).toHaveLength(
        1,
      );
      expect(state.movements).toEqual([]);
      const beforeRetry = await persistedState();
      const retry = await runOperationsCommand(root, director, db);
      expect(retry.idempotent).toBe(true);
      expect(retry.records).toEqual(result.records);
      expect(await persistedState()).toEqual(beforeRetry);
      await unchangedLegacy();
    });

    it("rejects invalid/inactive/wrong-department receivers, version, input and signature with 100% unchanged SQL", async () => {
      const f = await setup();
      const batch = (await f.start()).records![0];
      const before = await persistedState();
      for (const patch of [
        { receiverId: 999 },
        { receiverId: inactive.id },
        { receiverId: sales.id },
        { signature: "" },
        { firstPairs: 25 },
        { firstPairs: -1 },
        { needles: -1 },
        { wasteGrams: -1 },
        { components: [{ name: "قطن ممشط", grams: -1, unitPricePerKg: 20 }] },
      ]) {
        await expect(
          runOperationsCommand(
            command(
              "batch.finishAndSend",
              { ...finishData(), ...patch },
              batch,
            ),
            director,
            db,
          ),
        ).rejects.toThrow();
        expect(await persistedState()).toEqual(before);
      }
      await expect(
        runOperationsCommand(
          command("batch.finishAndSend", finishData(), {
            ...batch,
            version: batch.version + 1,
          }),
          director,
          db,
        ),
      ).rejects.toThrow();
      expect(await persistedState()).toEqual(before);
    });

    it("rolls back master/batch/stage/events when the stage document or stage event fails after partial persistence", async () => {
      const f = await setup();
      const batch = (await f.start()).records![0];
      const before = await persistedState();
      for (const kind of ["document", "event"] as const) {
        const injected = fault(
          (next) =>
            next.kind === kind &&
            (kind === "document"
              ? (next.value as OpRecord).kind
              : (next.value as OpEvent).recordKind) === "stage",
        );
        await expect(
          runOperationsCommand(
            command("batch.finishAndSend", finishData(), batch),
            director,
            injected.database,
          ),
        ).rejects.toThrow("production-test injected SQL failure");
        expect(injected.triggered).toBe(true);
        expect(
          injected.completed.some(
            (write) =>
              write.kind === "document" &&
              (write.value as OpRecord).kind === "batch",
          ),
        ).toBe(true);
        expect(
          injected.completed.some(
            (write) =>
              write.kind === "document" &&
              (write.value as OpRecord).kind === "product",
          ),
        ).toBe(true);
        if (kind === "event")
          expect(
            injected.completed.some(
              (write) =>
                write.kind === "event" &&
                (write.value as OpEvent).action === "batch.finish",
            ),
          ).toBe(true);
        expect(await persistedState()).toEqual(before);
        expect(await current(batch.id)).toEqual(batch);
      }
      expect(
        (await run("batch.finishAndSend", finishData(), batch.id, director))
          .record?.status,
      ).toBe("sent");
    });

    it("allows only one concurrent finish on the same batch even with different root nonces", async () => {
      const f = await setup();
      const batch = (await f.start()).records![0];
      const roots = [
        command("batch.finishAndSend", finishData(), batch),
        command("batch.finishAndSend", finishData(), batch),
      ];
      const results = await Promise.allSettled(
        roots.map((root) => runOperationsCommand(root, director, db)),
      );
      expect(
        results.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      expect(
        results.filter((result) => result.status === "rejected"),
      ).toHaveLength(1);
      const winner = results.findIndex(
        (result) => result.status === "fulfilled",
      );
      const beforeRetry = await persistedState();
      expect(
        (await runOperationsCommand(roots[winner], director, db)).idempotent,
      ).toBe(true);
      expect(await persistedState()).toEqual(beforeRetry);
      const state = await snapshot();
      expect(state.records.filter((row) => row.kind === "stage")).toHaveLength(
        1,
      );
      expect(
        state.events.filter((event) => event.action === "batch.finishAndSend"),
      ).toHaveLength(1);
      expect(
        state.events.filter(
          (event) =>
            event.action === "batch.finish" && event.recordId === batch.id,
        ),
      ).toHaveLength(1);
      expect((await current(batch.data.productId)).data.technicalRevision).toBe(
        1,
      );
    });

    it("enforces actual aggregate pairs and signed current technical review across the two real batches", async () => {
      const f = await setup();
      const [first, second] = (await f.start()).records!;
      await run("batch.finishAndSend", finishData(), first.id, director);
      const firstFinished = await current(first.id);
      const originalOrder = await current(f.order.id);
      const master = await current(first.data.productId);
      const before = await persistedState();
      for (const data of [
        finishData(),
        {
          ...finishData(),
          reviewedTechnicalProductVersion: master.version + 1,
        },
        {
          ...finishData(13, 0),
          reviewedTechnicalProductVersion: master.version,
        },
        {
          ...finishData(),
          reviewedTechnicalProductVersion: master.version,
          signature: "",
        },
      ]) {
        await expect(
          run("batch.finishAndSend", data, second.id, director),
        ).rejects.toThrow();
        expect(await persistedState()).toEqual(before);
      }
      const result = await run(
        "batch.finishAndSend",
        {
          ...finishData(10, 2),
          reviewedTechnicalProductVersion: master.version,
        },
        second.id,
        director,
      );
      expect(result.record).toMatchObject({
        status: "sent",
        data: {
          reviewedTechnicalProductVersion: master.version,
          technicalReviewedBy: director.id,
        },
      });
      expect((await current(second.id)).data.productSnapshot).toEqual(
        second.data.productSnapshot,
      );
      expect(await current(first.id)).toEqual(firstFinished);
      expect(await current(f.order.id)).toEqual(originalOrder);
      const state = await snapshot();
      expect(
        state.records
          .filter((row) => row.kind === "batch")
          .reduce(
            (sum, row) => sum + row.data.firstPairs + row.data.secondPairs,
            0,
          ),
      ).toBe(24);
      expect(state.records.filter((row) => row.kind === "stage")).toHaveLength(
        2,
      );
      expect(state.movements).toEqual([]);
    });

    it("uses authoritative DB roles/activation, not supplied actor claims, for group/finish/sync", async () => {
      const f = await setup();
      const before = await persistedState();
      const forgedAdmin = {
        ...sales,
        role: "admin",
        department: "production",
        toolPermissions: { production: true },
        isActive: 1,
      };
      for (const actor of [
        forgedAdmin,
        { ...inactive, role: "admin", isActive: 1 },
      ]) {
        await expect(
          runOperationsCommand(f.group(), actor, db),
        ).rejects.toThrow();
        await expect(
          runOperationsCommand(command("machine.syncApproved"), actor, db),
        ).rejects.toThrow();
        expect(await persistedState()).toEqual(before);
      }
      await expect(
        runOperationsCommand(
          command("machine.syncApproved"),
          { ...worker, role: "manager" },
          db,
        ),
      ).rejects.toThrow();
      expect(await persistedState()).toEqual(before);
      const started = await runOperationsCommand(
        f.group(),
        { ...director, role: "user", department: "sales", isActive: 0 },
        db,
      );
      const batch = started.records![0];
      const running = await persistedState();
      await expect(
        runOperationsCommand(
          command("batch.finishAndSend", finishData(), batch),
          forgedAdmin,
          db,
        ),
      ).rejects.toThrow();
      expect(await persistedState()).toEqual(running);
      expect(
        (
          await runOperationsCommand(
            command("batch.finishAndSend", finishData(), batch),
            { ...director, role: "user", department: "sales" },
            db,
          )
        ).record?.status,
      ).toBe("sent");
      await unchangedLegacy();
    });

    it("validates private images inside products against op_files and ownership before any group write", async () => {
      const f = await setup();
      const before = await persistedState();
      for (const image of [
        privateImage,
        { ...privateImage, key: "private/operations/2/not-uploaded.png" },
        { ...privateImage, key: "https://example.invalid/image.png" },
      ]) {
        await expect(
          runOperationsCommand(
            f.group({ products: [{ orderId: f.order.id, image }] }),
            director,
            db,
          ),
        ).rejects.toThrow();
        expect(await persistedState()).toEqual(before);
      }
      const result = await runOperationsCommand(
        f.group({ products: [{ orderId: f.order.id, image: ownImage }] }),
        director,
        db,
      );
      expect(result.records).toHaveLength(2);
      for (const row of result.records!)
        expect((await current(row.id)).data.image).toEqual(ownImage);
    });

    it("syncs only missing NS2..NS6 up to 28 without renaming/reactivating old machines or changing legacy tables", async () => {
      const originals: OpRecord[] = [];
      for (const name of APPROVED_MACHINE_NAMES.filter(
        (name) => !/^NS[2-6]$/.test(name),
      ))
        originals.push((await run("machine.save", { name })).record!);
      const blocked = originals.find((row) => row.data.name === "NS1")!;
      await run(
        "record.disable",
        { reason: "محجوب في اختبار", signature },
        blocked.id,
      );
      const renamed = originals.find((row) => row.data.name === "LT2")!;
      await run("machine.save", { name: "اسم تاريخي لا يتغير" }, renamed.id);
      const before = await snapshot();
      const result = await run("machine.syncApproved", {}, undefined, director);
      expect(result.records?.map((row) => row.data.name)).toEqual([
        "NS2",
        "NS3",
        "NS4",
        "NS5",
        "NS6",
      ]);
      const state = await snapshot();
      expect(
        state.records.filter((row) => row.kind === "machine"),
      ).toHaveLength(28);
      for (const row of before.records)
        expect(await current(row.id)).toEqual(row);
      expect(
        state.records.some(
          (row) => row.kind === "machine" && row.data.name === "LT2",
        ),
      ).toBe(false);
      expect((await current(blocked.id)).data.adminLifecycle.state).toBe(
        "disabled",
      );
      const again = await run("machine.syncApproved", {}, undefined, director);
      expect(again.records).toEqual([]);
      expect((await snapshot()).records).toEqual(state.records);
      expect((await snapshot()).movements).toEqual([]);
      await unchangedLegacy();
    });

    it("keeps root keys global, rejects changed payload/action/actor and supports a full-length nonce", async () => {
      const f = await setup();
      const root = f.group({}, `root-${"x".repeat(123)}`);
      const result = await runOperationsCommand(root, director, db);
      const before = await persistedState();
      for (const changed of [
        { ...root, data: { ...root.data, machineIds: [f.machines[0].id] } },
        { ...root, action: "machine.syncApproved", data: {} },
      ]) {
        await expect(
          runOperationsCommand(changed, director, db),
        ).rejects.toThrow("مفتاح");
        expect(await persistedState()).toEqual(before);
      }
      await expect(runOperationsCommand(root, admin, db)).rejects.toThrow(
        "مفتاح",
      );
      expect(await persistedState()).toEqual(before);
      const retry = await runOperationsCommand(root, director, db);
      expect(retry.idempotent).toBe(true);
      expect(retry.records).toEqual(result.records);
      expect(await persistedState()).toEqual(before);
      const childEvents = (await snapshot()).events.filter(
        (event) => event.action === "batch.start",
      );
      expect(new Set(childEvents.map((event) => event.key)).size).toBe(2);
      for (const event of childEvents)
        expect(event.snapshot._command.data.compoundKey).toBe(root.key);
    });

    it("preserves the separate legacy finish/send flow with explicitly supplied legacy yarn usage", async () => {
      const f = await setup();
      const batch = (await f.start()).records![0];
      const finished = await run(
        "batch.finish",
        { ...finishData(), yarnUsedGrams: 500 },
        batch.id,
        director,
      );
      expect(finished.record?.status).toBe("finished");
      expect((await current(batch.id)).data.yarnUsedGrams).toBe(500);
      expect(
        (await snapshot()).records.filter((row) => row.kind === "stage"),
      ).toEqual([]);
      const sent = await run(
        "batch.send",
        { receiverId: rosso.id, signature },
        batch.id,
        director,
      );
      expect(await current(batch.id)).toEqual(sent.record);
      expect(sent.record?.status).toBe("sent");
      expect(
        (await snapshot()).records.filter((row) => row.kind === "stage"),
      ).toHaveLength(1);
      expect(
        (await snapshot()).events.some(
          (event) => event.action === "batch.finishAndSend",
        ),
      ).toBe(false);
      expect((await snapshot()).movements).toEqual([]);
      await unchangedLegacy();
    });
  },
);
