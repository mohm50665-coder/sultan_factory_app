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
import type { OpActor, OpData, OpRecord } from "../shared/operations-model";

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
  name: "روسو معزول",
  role: "user",
  department: "rosso",
  isActive: 1,
};
const another: OpActor = {
  id: 4,
  name: "مدير آخر معزول",
  role: "manager",
  department: "production",
  isActive: 1,
};
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const original = {
  key: "private/operations/1/original.png",
  mime: "image/png",
  name: "original.png",
  size: 60,
};
const actual = {
  key: "private/operations/2/actual.jpg",
  mime: "image/jpeg",
  name: "actual.jpg",
  size: 80,
};
const hidden = {
  key: "private/operations/99/hidden.jpg",
  mime: "image/jpeg",
  name: "hidden.jpg",
  size: 80,
};
const isolated =
  process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" &&
  Boolean(process.env.DATABASE_URL);

describe.skipIf(!isolated)("shared execution image: isolated SQL only", () => {
  let pool: Pool,
    db: OperationsDatabase,
    seq = 0;
  beforeAll(async () => {
    if (!isolated) throw new Error("Refusing writes outside isolated runner");
    const uri = new URL(process.env.DATABASE_URL!);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname))
      throw new Error("Refusing factory database");
    const bootstrap = createPool(uri.toString());
    const name = `shared_execution_${process.pid}_${Date.now()}`;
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
    for (const person of [admin, director, rosso, another])
      await pool.query(
        "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (?,?,?,?,?,?,?,?,1)",
        [
          person.id,
          `shared-${person.id}`,
          person.name,
          `shared-${person.id}`,
          `${person.id}@example.invalid`,
          "ISOLATED_ONLY",
          person.role,
          person.department ?? null,
        ],
      );
    db = drizzle(pool) as unknown as OperationsDatabase;
    await ensureOperationsSchema(db);
    await pool.query(
      "CREATE TABLE op_files (file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255) NOT NULL, mime VARCHAR(60) NOT NULL, byte_count INT NOT NULL)",
    );
  }, 60_000);
  afterAll(async () => {
    await pool?.end();
  });
  beforeEach(async () => {
    seq = 0;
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
      [actual, 2],
      [hidden, 99],
    ] as const)
      await pool.query(
        "INSERT INTO op_files(file_key,owner_id,name,mime,byte_count) VALUES (?,?,?,?,?)",
        [file.key, owner, file.name, file.mime, file.size],
      );
  });
  const snapshot = (actor = admin) => getOperationsSnapshot(actor, db);
  const current = async (record: OpRecord) =>
    (await snapshot()).records.find((row) => row.id === record.id)!;
  const run = async (
    action: string,
    data: OpData,
    record?: OpRecord,
    actor = admin,
    database = db,
  ) => {
    const row = record && (await current(record));
    return runOperationsCommand(
      {
        key: `shared-db-${++seq}`,
        action,
        data,
        ...(row ? { id: row.id, version: row.version } : {}),
      },
      actor,
      database,
    );
  };
  const createOrder = async () => {
    const order = (
      await run("order.submit", {
        name: "جورب صورة SQL",
        size: "M",
        color: "أبيض",
        type: "رياضي",
        source: "warehouse",
        pairs: 24,
        yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
        customer: { name: "عميل", phone: "0500000000" },
        dueAt: "2026-12-23T12:00:00Z",
        signature,
        attachments: [original],
      })
    ).record!;
    await run("order.receive", { signature }, order, director);
    return order;
  };
  async function setup() {
    const order = await createOrder();
    const machines: OpRecord[] = [];
    for (const name of ["RS1", "RS2"])
      machines.push((await run("machine.save", { name })).record!);
    const shift = (await run("shift.save", { name: "صباحية" })).record!;
    const start = async (selected = order) =>
      (
        await run(
          "batch.startGroup",
          {
            machineIds: machines.map((row) => row.id),
            machineAllocations: machines.map((row) => ({
              machineId: row.id,
              plannedPairs: 12,
            })),
            shiftId: shift.id,
            products: [{ orderId: selected.id }],
            productionEntryVersion: 3,
            signature,
          },
          undefined,
          director,
        )
      ).records!;
    return { order, start, batches: await start() };
  }
  async function finishData(batch: OpRecord, patch: OpData = {}) {
    const master = (await snapshot()).records.find(
      (row) => row.id === batch.data.productId,
    )!;
    return {
      productionEntryVersion: 3,
      firstPairs: 11,
      secondPairs: 1,
      needles: 0,
      wasteGrams: 5,
      components: [{ name: "قطن ممشط", grams: 8 }],
      manufacturingCostPerPair: 0,
      signature,
      receiverId: 3,
      reviewedTechnicalProductVersion: master.version,
      ...patch,
    };
  }
  async function persisted() {
    const result: Record<string, unknown> = {};
    for (const table of [
      "op_documents",
      "op_events",
      "op_movements",
      "op_files",
      "op_meta",
      "users",
      "products",
    ])
      result[table] = (
        await pool.query(`SELECT * FROM ${table} ORDER BY 1,2`)
      )[0];
    return result;
  }
  const finish = async (
    batch: OpRecord,
    patch: OpData = {},
    actor = director,
    database = db,
  ) =>
    run(
      "batch.finishAndSend",
      await finishData(batch, patch),
      batch,
      actor,
      database,
    );

  it("requires the first actual raster despite an original image and rejects using the original itself", async () => {
    const f = await setup(),
      before = await persisted();
    await expect(finish(f.batches[0])).rejects.toThrow(/صورة/);
    await expect(finish(f.batches[0], { image: original.key })).rejects.toThrow(
      /ليست صورة تنفيذ/,
    );
    expect(await persisted()).toEqual(before);
  });
  it.each([false, true])(
    "validates and persists same-order image with explicit UI key=%s, authorizes another director and stages, and leaves history unchanged",
    async (explicit) => {
      const f = await setup(),
        [first, second] = f.batches;
      await finish(first, { image: actual });
      const before = await snapshot(),
        originalFirst = await current(first),
        originalOrder = await current(f.order);
      const result = await finish(
        second,
        {
          ...(explicit ? { image: actual.key } : {}),
          attachments: [],
          executionImageSource: {
            sourceBatchId: "forged",
            sourceBatchReference: "FORGED",
          },
        },
        another,
      );
      expect(result.record!.data.image).toBe(actual.key);
      expect(result.record!.data.executionImageSource).toEqual({
        sourceBatchId: first.id,
        sourceBatchReference: first.reference,
      });
      expect(await current(first)).toEqual(originalFirst);
      expect(await current(f.order)).toEqual(originalOrder);
      const afterEvents = (await snapshot()).events;
      for (const historical of before.events)
        expect(afterEvents.find((event) => event.id === historical.id)).toEqual(
          historical,
        );
      const stage = result.records!.find((row) => row.kind === "stage")!;
      expect(stage.data.image).toBe(actual.key);
      const worker = await snapshot(rosso);
      expect(
        worker.records.some(
          (row) =>
            row.id === stage.id &&
            JSON.stringify(row.data).includes(JSON.stringify(actual.key)),
        ),
      ).toBe(true);
      expect(worker.records.some((row) => row.id === first.id)).toBe(false);
    },
  );
  it.each(["missing", "pdf"])(
    "rejects effective inherited file that became %s and makes no writes",
    async (mode) => {
      const f = await setup(),
        [first, second] = f.batches;
      await finish(first, { image: actual });
      if (mode === "missing")
        await pool.query("DELETE FROM op_files WHERE file_key=?", [actual.key]);
      else
        await pool.query(
          "UPDATE op_files SET mime='application/pdf' WHERE file_key=?",
          [actual.key],
        );
      const before = await persisted();
      await expect(finish(second)).rejects.toThrow(/غير موجود|raster/);
      await expect(finish(second, { image: actual.key })).rejects.toThrow(
        /غير موجود|raster/,
      );
      expect(await persisted()).toEqual(before);
    },
  );
  it.each([
    null,
    "",
    "https://example.invalid/image.jpg",
    "private/operations/2/design.pdf",
    { key: actual.key, mime: "application/pdf" },
  ])(
    "rejects explicit invalid input %j despite available sibling",
    async (image) => {
      const f = await setup(),
        [first, second] = f.batches;
      await finish(first, { image: actual });
      const before = await persisted();
      await expect(finish(second, { image })).rejects.toThrow(/صورة/);
      expect(await persisted()).toEqual(before);
    },
  );
  it("rejects cross-order shared keys even for a file owner who can view both orders", async () => {
    const f = await setup();
    await finish(f.batches[0], { image: actual });
    const other = await createOrder(),
      [second] = await f.start(other),
      before = await persisted();
    await expect(finish(second)).rejects.toThrow(/صورة/);
    await expect(finish(second, { image: actual.key })).rejects.toThrow(
      /نفس أمر الإنتاج/,
    );
    expect(await persisted()).toEqual(before);
  });
  it("rejects a hidden upload and a disabled source without granting file access", async () => {
    const f = await setup(),
      [first, second] = f.batches;
    let before = await persisted();
    await expect(finish(first, { image: hidden.key })).rejects.toThrow(
      /صلاحية/,
    );
    expect(await persisted()).toEqual(before);
    await finish(first, { image: actual });
    const source = await current(first);
    source.data.adminLifecycle = { state: "disabled" };
    await pool.query("UPDATE op_documents SET document=? WHERE id=?", [
      JSON.stringify(source),
      first.id,
    ]);
    before = await persisted();
    await expect(finish(second)).rejects.toThrow(/صورة/);
    await expect(finish(second, { image: actual.key })).rejects.toThrow(
      /نفس أمر الإنتاج/,
    );
    expect(await persisted()).toEqual(before);
  });
  it("preserves independent quota/signature/technical review guards and rollback after late stage failure", async () => {
    const f = await setup(),
      [first, second] = f.batches;
    await finish(first, { image: actual });
    const before = await persisted();
    for (const patch of [
      { firstPairs: 10 },
      { signature: "invalid" },
      { reviewedTechnicalProductVersion: 99999 },
    ]) {
      await expect(finish(second, patch)).rejects.toThrow();
      expect(await persisted()).toEqual(before);
    }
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
                  throw new Error("shared image injected stage failure");
                }
                return tx.execute(query);
              },
              transaction: (callback, settings) =>
                tx.transaction(callback, settings),
            }),
          config,
        ),
    };
    const row = await current(second);
    const command = {
      key: `shared-db-${++seq}`,
      action: "batch.finishAndSend",
      id: row.id,
      version: row.version,
      data: await finishData(second),
    };
    await expect(runOperationsCommand(command, another, fault)).rejects.toThrow(
      /injected/,
    );
    expect(triggered).toBe(true);
    expect(await persisted()).toEqual(before);
    const done = await runOperationsCommand(command, another, db);
    await pool.query("DELETE FROM op_files WHERE file_key=?", [actual.key]);
    const committed = await persisted();
    const retry = await runOperationsCommand(command, another, db);
    expect(retry.idempotent).toBe(true);
    expect(retry.records).toEqual(done.records);
    expect(await persisted()).toEqual(committed);
  });
});
