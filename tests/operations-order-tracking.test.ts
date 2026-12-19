import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { applyCommand, visibleState } from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpCommand,
  type OpData,
  type OpRecord,
} from "../shared/operations-model";
import {
  productionOrderIdentity,
  storedProductionOrderPairs,
} from "../shared/operations-order-tracking";
import {
  ensureOperationsSchema,
  getOperationsSnapshot,
  runOperationsCommand,
  type OperationsDatabase,
} from "../server/operations-repository";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = {
  id: 1,
  name: "أدمن تتبع مستقل",
  role: "admin",
  isActive: 1,
};
const reviewer: OpActor = {
  id: 3,
  name: "مدير تسويق مستقل",
  role: "manager",
  department: "sales",
  isActive: 1,
};
const worker = (id: number, department: string): OpActor => ({
  id,
  name: department,
  role: "user",
  department,
  isActive: 1,
});
const initialTime = new Date("2026-12-17T13:00:00.000Z");
const orderAttachment = {
  key: "private/operations/1/order-design.pdf",
  name: "تصميم اختبار.pdf",
  mime: "application/pdf",
};
function fixture(
  count = 36,
  orderKind = "product",
  type = "رياضي",
  colorNumber?: string,
  machineQuotas?: number[],
) {
  let state = EMPTY_OP_STATE(),
    index = 0;
  const history: OpCommand[] = [];
  const current = (record: OpRecord) =>
    state.records.find((r) => r.id === record.id)!;
  const run = (
    action: string,
    data: OpData = {},
    record?: OpRecord,
    actor = admin,
  ) => {
    const command: OpCommand = {
      key: `tracking-${++index}`,
      action,
      data,
      ...(record ? { id: record.id, version: current(record).version } : {}),
    };
    const result = applyCommand(
      state,
      command,
      actor,
      new Date(initialTime.getTime() + index * 60000),
      {
        productionReceiverId: 2,
        staff: [
          admin,
          reviewer,
          {
            id: 2,
            name: "مدير استلام",
            role: "manager",
            department: "production",
            isActive: 1,
          },
        ],
      },
    );
    history.push(command);
    state = result.state;
    return result.record!;
  };
  const order = run("order.submit", {
    name: "منتج تتبع",
    size: "M",
    color: "أبيض",
    ...(colorNumber !== undefined ? { colorNumber } : {}),
    pairs: count,
    type,
    orderKind,
    source: "warehouse",
    yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
    customer: { name: "عميل اختبار", phone: "0500000000" },
    dueAt: "2026-12-22T11:30:00.000Z",
    signature,
    attachments: [orderAttachment],
  });
  run("order.approve", { signature }, order, reviewer);
  run("order.receive", { signature }, order, {
    id: 2,
    name: "مدير استلام",
    role: "manager",
    department: "production",
    isActive: 1,
  });
  const machine = run("machine.save", { name: "RB1" }),
    shift = run("shift.save", { name: "صباحية" });
  const reservedBatches: OpRecord[] = [];
  if (machineQuotas) {
    const machines = machineQuotas.map((_, i) => i === 0 ? machine : run("machine.save", { name: `RB${i + 1}` }));
    run("batch.startGroup", {
      machineIds: machines.map(row => row.id),
      machineAllocations: machines.map((row, i) => ({ machineId: row.id, plannedPairs: machineQuotas[i] })),
      products: [{ orderId: order.id }], shiftId: shift.id, signature,
    });
    reservedBatches.push(...machines.map(row => state.records.find(record => record.kind === "batch" && record.data.machineId === row.id)!));
  }
  const batch = (first: number, second = 0, damage = 0, convert = 0) => {
    const b = reservedBatches.shift() ?? run("batch.start", {
      orderId: order.id,
      machineId: machine.id,
      shiftId: shift.id,
      name: order.data.name,
      size: order.data.size,
      color: order.data.color,
      type,
      signature,
      orderNumber: "FORGED",
      orderDate: "2000-01-01",
      orderKind: "FORGED",
    });
    run(
      "batch.finish",
      {
        firstPairs: first,
        secondPairs: second,
        needles: 0,
        yarnUsedGrams: 0,
        wasteGrams: 0,
        components: [],
        signature,
      },
      b,
    );
    run("batch.send", { receiverId: 10, signature }, b);
    const route =
      type === "مانع انزلاق"
        ? [
            "rosso",
            "qalb",
            "antislip",
            "kawiya",
            "inspection",
            "packing",
            "storage",
          ]
        : ["rosso", "qalb", "kawiya", "inspection", "packing", "storage"];
    let stage = state.records.find(
      (r) => r.kind === "stage" && r.data.batchId === b.id,
    )!;
    for (const [i, name] of route.entries()) {
      run("stage.receive", { signature }, stage);
      if (name !== "storage") {
        const damageHere = name === "rosso" ? damage : 0;
        const convertHere = name === "inspection" ? convert : 0;
        run(
          "stage.deliver",
          {
            firstPairs:
              stage.data.remainingFirstPairs - damageHere - convertHere,
            secondPairs: stage.data.remainingSecondPairs + convertHere,
            damagedFirstPairs: damageHere,
            ...(damageHere > 0
              ? { damageReason: "تالف موثق في اختبار التتبع" }
              : {}),
            convertPairs: convertHere,
            receiverId: 11 + i,
            signature,
          },
          stage,
        );
        stage = state.records
          .filter(
            (r) =>
              r.kind === "stage" &&
              r.data.batchId === b.id &&
              r.data.stage === route[i + 1],
          )
          .at(-1)!;
      }
    }
    return { batch: current(b), stage: current(stage) };
  };
  const label = (stage: OpRecord, grade = "first", packPairs = 12) =>
    run(
      "label.create",
      {
        packPairs,
        grade,
        price: 20,
        orderNumber: "FORGED",
        orderDate: "2000-01-01",
      },
      stage,
    );
  const transfer = (stage: OpRecord, labels: OpRecord[]) =>
    run(
      "stock.transfer",
      { labelIds: labels.map((l) => l.id), labelsAttached: true, signature },
      stage,
    );
  return {
    order,
    machine,
    shift,
    run,
    current,
    batch,
    label,
    transfer,
    history,
    get state() {
      return state;
    },
  };
}

describe("production order number, date and warehouse completion", () => {
  it("uses the unique server reference and original creation date across edits and retries", () => {
    const h = fixture();
    const identity = productionOrderIdentity(h.state.records, h.order)!;
    expect(identity).toMatchObject({
      orderId: h.order.id,
      orderNumber: h.order.reference,
      orderDate: h.order.createdAt,
    });
    h.run(
      "order.submit",
      {
        ...h.order.data,
        pairs: 48,
        orderNumber: "FORGED",
        orderDate: "2000-01-01",
      },
      h.order,
    );
    h.run("order.send", { signature }, h.order);
    const edited = h.current(h.order);
    expect(edited.createdAt).toBe(h.order.createdAt);
    expect(edited.data.orderDate).toBe(h.order.createdAt);
    expect(edited.data.orderNumber).toBe(h.order.reference);
    expect(edited.updatedAt).not.toBe(h.order.createdAt);
    const last = h.history.at(-1)!;
    expect(applyCommand(h.state, last, admin).state).toEqual(h.state);
    const another = h.run("order.submit", { ...h.current(h.order).data });
    expect(another.reference).not.toBe(h.order.reference);
  });
  it.each(
    ["رياضي", "مانع انزلاق"].flatMap((type) =>
      ["product", "sample"].map((kind) => [type, kind]),
    ),
  )(
    "preserves identity through every %s stage for %s and closes only at actual entry",
    (type, kind) => {
      const h = fixture(18, kind, type),
        { batch, stage } = h.batch(12, 6);
      const identity = productionOrderIdentity(h.state.records, h.order)!;
      for (const record of h.state.records.filter(
        (r) => r.kind === "batch" || r.kind === "stage",
      ))
        expect(record.data).toMatchObject(identity);
      expect(batch.data.orderKind).toBe(kind);
      expect(h.current(h.order).status).toBe("sent");
      const labels = [h.label(stage), h.label(stage, "second", 6)];
      for (const label of labels) expect(label.data).toMatchObject(identity);
      h.run("label.print", {}, labels[0]);
      h.run("label.print", {}, labels[0]);
      expect(h.state.movements).toHaveLength(0);
      expect(h.current(h.order).status).toBe("sent");
      h.transfer(stage, labels);
      expect(h.current(h.order)).toMatchObject({
        status: "completed",
        data: { storedPairs: 18, remainingPairs: 0, completedBy: 1 },
      });
      expect(h.current(h.order).data.completedAt).toBe(
        h.current(stage).data.transferredAt,
      );
      for (const movement of h.state.movements)
        expect(movement).toMatchObject(identity);
      const completionEvents = h.state.events.filter(
        (e) => e.recordId === h.order.id && e.snapshot._status === "completed",
      );
      expect(completionEvents).toHaveLength(1);
      expect(completionEvents[0].signature).toBe(signature);
      const last = h.history.at(-1)!;
      const replay = applyCommand(h.state, last, admin);
      expect(replay.idempotent).toBe(true);
      expect(replay.state).toEqual(h.state);
      const completed = h.current(h.order);
      h.run("label.print", {}, labels[0]);
      expect(h.current(h.order)).toEqual(completed);
      expect(() =>
        h.run("batch.start", {
          orderId: completed.id,
          machineId: h.machine.id,
          shiftId: h.shift.id,
          name: completed.data.name,
          size: completed.data.size,
          color: completed.data.color,
          type,
          signature,
        }),
      ).toThrow("حالة السجل");
      expect(() => h.run("order.send", { signature }, completed)).toThrow(
        "حالة السجل",
      );
      expect(() =>
        h.run("order.submit", { ...completed.data }, completed),
      ).toThrow("حالة السجل");
    },
  );
  it.each(["رياضي", "مانع انزلاق"])(
    "copies color number only from the source order through %s and stock entry",
    (type) => {
      const h = fixture(12, "product", type, "0012");
      const { batch, stage } = h.batch(12);
      expect(batch.data.colorNumber).toBe("0012");
      for (const record of h.state.records.filter((r) =>
        ["batch", "stage"].includes(r.kind),
      )) {
        expect(record.data.color).toBe("أبيض");
        expect(record.data.colorNumber).toBe("0012");
      }
      const label = h.label(stage);
      expect(label.data.colorNumber).toBe("0012");
      h.transfer(stage, [label]);
      expect(h.state.movements[0]).toMatchObject({
        color: "أبيض",
        colorNumber: "0012",
        pairs: 12,
      });
      const replay = applyCommand(h.state, h.history.at(-1)!, admin);
      expect(replay.state.movements).toHaveLength(1);
      expect(replay.state).toEqual(h.state);
      expect(() =>
        h.run(
          "order.submit",
          { ...h.current(h.order).data, colorNumber: "9999" },
          h.current(h.order),
        ),
      ).toThrow("حالة السجل");
    },
  );
  it("waits for all batches and partial labels, without counting storage or printing as entry", () => {
    const h = fixture(36, "product", "رياضي", undefined, [24, 12]),
      first = h.batch(24),
      second = h.batch(12);
    const a = h.label(first.stage),
      b = h.label(first.stage),
      c = h.label(second.stage);
    h.transfer(first.stage, [a]);
    expect(h.current(h.order)).toMatchObject({
      status: "sent",
      data: { storedPairs: 12, remainingPairs: 24 },
    });
    h.transfer(second.stage, [c]);
    expect(h.current(h.order)).toMatchObject({
      status: "sent",
      data: { storedPairs: 24, remainingPairs: 12 },
    });
    h.transfer(first.stage, [b]);
    expect(h.current(h.order)).toMatchObject({
      status: "completed",
      data: { storedPairs: 36, remainingPairs: 0 },
    });
    expect(new Set(h.state.movements.map((m) => m.key)).size).toBe(3);
    const state = h.state;
    expect(() =>
      h.run(
        "stock.transfer",
        { signature, labelsAttached: true, labelIds: [b.id] },
        first.stage,
      ),
    ).toThrow();
    expect(h.state).toEqual(state);
  });
  it("keeps received instructions valid while storing one machine before finishing its reserved sibling", () => {
    const h = fixture(36, "product", "رياضي", undefined, [12, 24]);
    const first = h.batch(12);
    h.transfer(first.stage, [h.label(first.stage)]);
    expect(h.current(h.order).data.storedPairs).toBe(12);
    expect(h.current(h.order).status).toBe("sent");
    expect(h.state.records.filter(row => row.kind === "batch" && row.status === "running")).toHaveLength(1);
    const second = h.batch(24);
    h.transfer(second.stage, [h.label(second.stage), h.label(second.stage)]);
    expect(h.current(h.order).status).toBe("completed");
  });
  it("ends at finished storage with documented damage while preserving actual stock and conversion totals", () => {
    const damaged = fixture(24),
      a = damaged.batch(24, 0, 12);
    damaged.transfer(a.stage, [damaged.label(a.stage)]);
    expect(damaged.current(damaged.order)).toMatchObject({
      status: "completed",
      data: { storedPairs: 12, remainingPairs: 12 },
    });
    expect(storedProductionOrderPairs(damaged.state, damaged.order.id)).toBe(12);
    expect(damaged.current(damaged.order).data.completedAt).toBe(damaged.current(a.stage).data.transferredAt);
    const beforeRetry = structuredClone(damaged.state);
    expect(applyCommand(damaged.state, damaged.history.at(-1)!, admin).state).toEqual(beforeRetry);
    const converted = fixture(24),
      b = converted.batch(24, 0, 0, 12);
    converted.transfer(b.stage, [
      converted.label(b.stage),
      converted.label(b.stage, "second"),
    ]);
    expect(converted.current(converted.order).status).toBe("completed");
  });
  it("shows the order identity to the assigned stage worker without the private parent", () => {
    const h = fixture(12),
      { batch } = h.batch(12);
    const stage = h.state.records.find(
      (r) =>
        r.kind === "stage" &&
        r.data.batchId === batch.id &&
        r.data.stage === "rosso",
    )!;
    const snapshot = visibleState(h.state, worker(10, "rosso"));
    expect(
      snapshot.records.some(
        (r) => r.kind === "production_order" || r.kind === "batch",
      ),
    ).toBe(false);
    const visibleStage = snapshot.records.find((r) => r.id === stage.id)!;
    expect(
      productionOrderIdentity(snapshot.records, visibleStage),
    ).toMatchObject({
      orderId: h.order.id,
      orderNumber: h.order.reference,
      orderDate: h.order.createdAt,
    });
    expect(visibleStage.data.customer).toBeUndefined();
  });
  it("resolves older authorized stages read-only rather than mutating old records or guessing a date", () => {
    const h = fixture(12),
      { batch } = h.batch(12);
    const original = structuredClone(h.state);
    for (const r of original.records.filter(
      (r) => r.kind === "stage" || r.kind === "batch",
    )) {
      delete r.data.orderNumber;
      delete r.data.orderDate;
      if (r.kind === "stage") delete r.data.orderId;
    }
    const before = structuredClone(original);
    const visible = visibleState(original, worker(10, "rosso"));
    expect(
      visible.records.find((r) => r.kind === "stage")?.data.orderDate,
    ).toBe(h.order.createdAt);
    expect(original).toEqual(before);
    const detached = { ...batch, data: { batchId: "unknown" } };
    expect(productionOrderIdentity([], detached)).toBeNull();
  });
  it("carries identity to optional materials and purchase shortages from the server", () => {
    const h = fixture();
    const director: OpActor = {
      id: 2,
      name: "مدير استلام",
      role: "manager",
      department: "production",
      isActive: 1,
    };
    const yarn = h.run(
      "yarn.save",
      {
        warehouseManagerId: admin.id,
        notes: "طلب",
        productionOrderId: h.order.id,
        orderNumber: "FORGED",
        orderDate: "2000-01-01",
        lines: [{ name: "قطن", number: "20", color: "أبيض", grams: 100 }],
        signature,
        attachments: [],
      },
      undefined,
      director,
    );
    h.run("yarn.send", { notes: "إرسال", signature }, yarn, director);
    h.run("yarn.warehouseReceive", { notes: "استلام", signature }, yarn);
    h.run(
      "yarn.issue",
      {
        mode: "partial",
        lines: [{ index: 0, issuedGrams: 50 }],
        notes: "نقص",
        shortageDueAt: "2090-01-01T10:00:00Z",
        signature,
      },
      yarn,
    );
    const identity = productionOrderIdentity(h.state.records, h.order)!;
    expect(h.current(yarn).data).toMatchObject(identity);
    expect(
      h.state.records.find((r) => r.kind === "purchase_request")?.data,
    ).toMatchObject(identity);
  });
  it("redacts tracking metadata from unauthorized stock sources and excludes sales returns from completion", () => {
    const h = fixture(12),
      { stage } = h.batch(12);
    h.transfer(stage, [h.label(stage)]);
    const sales = visibleState(h.state, worker(40, "sales"));
    expect(sales.movements).toHaveLength(1);
    expect(sales.movements[0]).toMatchObject({
      recordId: "",
      batchId: null,
      actorId: 0,
    });
    expect(sales.movements[0].orderNumber).toBeUndefined();
    expect(sales.movements[0].orderDate).toBeUndefined();
    const state = structuredClone(h.state);
    state.movements.push({
      ...state.movements[0],
      id: "returned",
      key: "returned",
      type: "return",
      pairs: 12,
    });
    expect(storedProductionOrderPairs(state, h.order.id)).toBe(12);
  });
});

const isolated =
  process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" &&
  Boolean(process.env.DATABASE_URL);
describe.skipIf(!isolated)(
  "order completion atomic persistence on private isolated database",
  () => {
    let pool: Pool, db: OperationsDatabase;
    beforeAll(async () => {
      const uri = new URL(process.env.DATABASE_URL!);
      if (
        !isolated ||
        !["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname)
      )
        throw new Error("Refusing factory database");
      const bootstrap = createPool(uri.toString()),
        database = `order_tracking_${process.pid}_${Date.now()}`;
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
        "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (1,'tracking-admin','أدمن مستقل','tracking-admin','admin@example.invalid','TEST_ONLY','admin',NULL,1),(2,'tracking-director','مدير مستقل','tracking-director','director@example.invalid','TEST_ONLY','manager','production',1),(3,'tracking-reviewer','مدير تسويق مستقل','tracking-reviewer','reviewer@example.invalid','TEST_ONLY','manager','sales',1)",
      );
      for (const [i, department] of [
        "rosso",
        "qalb",
        "antislip",
        "kawiya",
        "inspection",
        "packing",
        "storage",
      ].entries())
        await pool.query(
          "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (?,?,?,?,?,'TEST_ONLY','user',?,1)",
          [
            10 + i,
            `tracking-${department}`,
            department,
            `tracking-${department}`,
            `${department}@example.invalid`,
            department,
          ],
        );
      db = drizzle(pool) as unknown as OperationsDatabase;
      await ensureOperationsSchema(db);
      await pool.query(
        "CREATE TABLE IF NOT EXISTS op_files (file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255) NOT NULL, mime VARCHAR(60) NOT NULL, byte_count INT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX (owner_id))",
      );
      await pool.query(
        "INSERT INTO op_files (file_key,owner_id,name,mime,byte_count) VALUES (?,?,?,?,0)",
        [
          orderAttachment.key,
          admin.id,
          orderAttachment.name,
          orderAttachment.mime,
        ],
      );
    }, 60000);
    beforeEach(async () => {
      for (const table of ["op_documents", "op_events", "op_movements"])
        await pool.query(`DELETE FROM ${table}`);
      await pool.query("UPDATE op_meta SET revision=0");
    });
    afterAll(async () => {
      await pool?.end();
    });
    async function replay(commands: OpCommand[], type = "رياضي") {
      const departments =
        type === "مانع انزلاق"
          ? [10, 11, 12, 13, 14, 15, 16]
          : [10, 11, 13, 14, 15, 16];
      let delivery = 0;
      for (const original of commands) {
        const command = structuredClone(original);
        if (command.action === "batch.send") delivery = 0;
        if (command.action === "stage.deliver")
          command.data.receiverId = departments[++delivery];
        await runOperationsCommand(
          command,
          command.action === "order.approve"
            ? reviewer
            : command.action === "order.receive"
              ? {
                  id: 2,
                  name: "مدير مستقل",
                  role: "manager",
                  department: "production",
                  isActive: 1,
                }
              : admin,
          db,
        );
      }
    }
    async function replayUntilTransfer(type = "رياضي") {
      const h = fixture(18, "sample", type, "0012"),
        { stage } = h.batch(12, 6);
      h.transfer(stage, [h.label(stage), h.label(stage, "second", 6)]);
      const last = h.history.at(-1)!;
      await replay(h.history.slice(0, -1), type);
      return { last, orderId: h.order.id, stageId: stage.id };
    }
    it.each(["رياضي", "مانع انزلاق"])(
      "persists %s identity and a single signed completion with retry",
      async (type) => {
        const { last, orderId, stageId } = await replayUntilTransfer(type);
        const before = await getOperationsSnapshot(admin, db);
        expect(before.records.find((r) => r.id === orderId)?.status).toBe(
          "sent",
        );
        await runOperationsCommand(last, admin, db);
        const after = await getOperationsSnapshot(admin, db),
          order = after.records.find((r) => r.id === orderId)!;
        expect(order).toMatchObject({
          status: "completed",
          data: {
            storedPairs: 18,
            remainingPairs: 0,
            attachments: [orderAttachment],
            yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
            technicalSpecifications: "قطن ممشط 100%",
          },
        });
        for (const record of after.records.filter((r) =>
          ["production_order", "batch", "stage", "label"].includes(r.kind),
        ))
          expect(record.data.colorNumber).toBe("0012");
        expect(order.data.completedAt).toBe(
          after.records.find((r) => r.id === stageId)?.data.transferredAt,
        );
        expect(
          after.events.filter(
            (e) => e.recordId === orderId && e.snapshot._status === "completed",
          ),
        ).toHaveLength(1);
        for (const movement of after.movements)
          expect(movement).toMatchObject({
            orderId,
            orderNumber: order.reference,
            orderDate: order.createdAt,
            colorNumber: "0012",
          });
        const retry = await runOperationsCommand(last, admin, db);
        expect(retry.idempotent).toBe(true);
        expect(retry.snapshot).toMatchObject({
          records: after.records,
          events: after.events,
          movements: after.movements,
          revision: after.revision,
        });
      },
      60000,
    );
    it("persists storage completion with real damage and keeps actual pairs on retry", async () => {
      const h = fixture(24), { stage } = h.batch(24, 0, 12);
      h.transfer(stage, [h.label(stage)]);
      await replay(h.history);
      const before = await getOperationsSnapshot(admin, db);
      expect(before.records.find(row => row.id === h.order.id)).toMatchObject({
        status: "completed", data: { pairs: 24, storedPairs: 12, remainingPairs: 12 },
      });
      expect(before.movements.reduce((sum, movement) => sum + movement.pairs, 0)).toBe(12);
      expect(before.records.find(row => row.kind === "stage" && row.data.stage === "rosso")!.data.damagedFirstPairs).toBe(12);
      const retry = await runOperationsCommand(h.history.at(-1)!, admin, db);
      expect(retry.idempotent).toBe(true);
      const after = await getOperationsSnapshot(admin, db);
      expect(after).toMatchObject({ records: before.records, events: before.events, movements: before.movements, revision: before.revision });
    }, 60000);
    it("keeps partial entry open and serializes two batch entries into one completion", async () => {
      const h = fixture(36, "product", "رياضي", undefined, [24, 12]),
        first = h.batch(24),
        second = h.batch(12);
      const a = h.label(first.stage),
        b = h.label(first.stage),
        c = h.label(second.stage);
      h.transfer(first.stage, [a]);
      h.transfer(first.stage, [b]);
      h.transfer(second.stage, [c]);
      await replay(h.history.slice(0, -2));
      const before = await getOperationsSnapshot(admin, db);
      expect(before.records.find((r) => r.id === h.order.id)).toMatchObject({
        status: "sent",
        data: { storedPairs: 12, remainingPairs: 24 },
      });
      await Promise.all(
        h.history
          .slice(-2)
          .map((command) => runOperationsCommand(command, admin, db)),
      );
      const after = await getOperationsSnapshot(admin, db);
      expect(after.records.find((r) => r.id === h.order.id)).toMatchObject({
        status: "completed",
        data: { storedPairs: 36, remainingPairs: 0 },
      });
      expect(after.movements).toHaveLength(3);
      expect(
        after.events.filter(
          (e) =>
            e.recordId === h.order.id && e.snapshot._status === "completed",
        ),
      ).toHaveLength(1);
    }, 60000);
    it("rolls back order, labels, stage and movement if completion-event persistence fails", async () => {
      const { last } = await replayUntilTransfer();
      const before = await getOperationsSnapshot(admin, db),
        dialect = new MySqlDialect();
      const failing: OperationsDatabase = {
        execute: (query) => db.execute(query),
        transaction: (fn, config) =>
          db.transaction(
            (tx) =>
              fn({
                execute: (query) => {
                  const parsed = dialect.sqlToQuery(query);
                  if (
                    parsed.sql.startsWith("INSERT INTO op_events") &&
                    parsed.params.some(
                      (p) =>
                        typeof p === "string" &&
                        p.includes('"_status":"completed"'),
                    )
                  )
                    throw new Error("isolated completion event failure");
                  return tx.execute(query);
                },
                transaction: (callback, options) =>
                  tx.transaction(callback, options),
              }),
            config,
          ),
      };
      await expect(runOperationsCommand(last, admin, failing)).rejects.toThrow(
        "isolated completion event failure",
      );
      const after = await getOperationsSnapshot(admin, db);
      expect(after.records).toEqual(before.records);
      expect(after.events).toEqual(before.events);
      expect(after.movements).toEqual(before.movements);
      expect(after.revision).toBe(before.revision);
    }, 60000);
  },
);
