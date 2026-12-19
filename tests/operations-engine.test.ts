import { describe, expect, it } from "vitest";
import {
  applyCommand,
  permissionsFor,
  stockBalance,
  validateOperationsSignature,
  visibleState,
  warehouseDeadline,
} from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpCommand,
  type OpData,
  type OpRecord,
  type OpState,
} from "../shared/operations-model";

export const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="520" height="180"><rect width="100%" height="100%" fill="white"/><path d="M1 1 L20 20" fill="none" stroke="black"/></svg>')}`;
const admin: OpActor = { id: 1, name: "مدير", role: "admin", isActive: 1 };
const production: OpActor = {
  id: 2,
  name: "إنتاج",
  role: "manager",
  department: "production",
  isActive: 1,
};
const store: OpActor = {
  id: 3,
  name: "مستودع",
  role: "user",
  department: "warehouse",
  isActive: 1,
};
const salesman: OpActor = {
  id: 4,
  name: "مندوب",
  role: "user",
  department: "sales",
  isActive: 1,
};
const marketing: OpActor = {
  id: 5,
  name: "تسويق",
  role: "manager",
  department: "sales",
  isActive: 1,
};
const now = new Date("2026-12-15T10:00:00.000Z");
function harness(initial = EMPTY_OP_STATE()) {
  let state = initial,
    index = initial.events.length;
  const run = (
    action: string,
    data: OpData = {},
    record?: OpRecord,
    actor = admin,
    at = now,
  ) => {
    const current = record
      ? state.records.find((r) => r.id === record.id)!
      : undefined;
    const command = {
      key: `test-${++index}`,
      action,
      data,
      ...(current ? { id: current.id, version: current.version } : {}),
    };
    const result = applyCommand(state, command, actor, at, {
      staff: [admin, production, marketing, { ...store, role: "manager" }],
      productionReceiverId: current?.data.productionAssigneeId ?? production.id,
    });
    state = result.state;
    return result.record!;
  };
  return {
    run,
    get state() {
      return state;
    },
  };
}
function orderData(type = "رياضي", count = 1000) {
  return {
    name: "جورب",
    size: "L",
    color: "أبيض",
    pairs: count,
    type,
    source: "warehouse",
    yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
    customer: { name: "عميل اختبار", phone: "0500000000" },
    dueAt: "2026-12-20T11:30:00.000Z",
    durationHours: 48,
    signature,
    attachments: [
      {
        key: "private/operations/1/order-design.pdf",
        name: "تصميم اختبار.pdf",
        mime: "application/pdf",
      },
    ],
  };
}
function setupBatch(
  h: ReturnType<typeof harness>,
  type = "رياضي",
  first = 29,
  second = 6,
) {
  const machine = h.run("machine.save", { name: "M1" }),
    shift = h.run("shift.save", { name: "وردية 1" });
  const order = h.run("order.save", orderData(type, first + second), undefined, production);
  h.run(
    "order.send",
    { signature, assigneeId: production.id },
    order,
    production,
  );
  h.run("order.approve", { signature }, order, marketing);
  h.run("order.receive", { signature }, order, production);
  const batch = h.run(
    "batch.start",
    {
      machineId: machine.id,
      shiftId: shift.id,
      orderId: order.id,
      name: "جورب",
      size: "L",
      color: "أبيض",
      type,
      signature,
    },
    undefined,
    production,
  );
  const finished = h.run(
    "batch.finish",
    {
      firstPairs: first,
      secondPairs: second,
      needles: 3,
      yarnUsedGrams: 0,
      wasteGrams: 7,
      components: [
        { name: "قطن", grams: 2 },
        { name: "نايلون", grams: 1 },
      ],
      signature,
    },
    batch,
    production,
    new Date("2026-12-15T10:30:00Z"),
  );
  h.run("batch.send", { receiverId: 10, signature }, finished, production);
  return finished;
}
function fullPath(
  h: ReturnType<typeof harness>,
  type = "رياضي",
  first = 29,
  second = 6,
) {
  const batch = setupBatch(h, type, first, second);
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
  let stage = h.state.records.find(
    (r) => r.kind === "stage" && r.data.batchId === batch.id,
  )!;
  for (const [index, name] of route.entries()) {
    expect(stage.data.stage).toBe(name);
    expect(stage.data.barcode).toBe(batch.data.barcode);
    const worker: OpActor = {
      id: 10 + index,
      name,
      role: "user",
      department: name,
      isActive: 1,
    };
    stage = h.run("stage.receive", { signature }, stage, worker);
    if (name !== "storage") {
      h.run(
        "stage.deliver",
        {
          firstPairs: first,
          secondPairs: second,
          damagedFirstPairs: 0,
          damagedSecondPairs: 0,
          convertPairs: 0,
          receiverId: 11 + index,
          signature,
        },
        stage,
        worker,
      );
      stage = h.state.records
        .filter(
          (r) =>
            r.kind === "stage" &&
            r.data.batchId === batch.id &&
            r.data.stage === route[index + 1],
        )
        .at(-1)!;
    }
  }
  return { batch, stage };
}
function pack(h: ReturnType<typeof harness>, stage: OpRecord) {
  const l1 = h.run(
    "label.create",
    { packPairs: 12, price: 20, grade: "first" },
    stage,
  );
  const l2 = h.run(
    "label.create",
    { packPairs: 12, price: 20, grade: "first" },
    stage,
  );
  const l3 = h.run(
    "label.create",
    { packPairs: 3, price: 5, grade: "first" },
    stage,
  );
  const l4 = h.run(
    "label.create",
    { packPairs: 6, price: 5, grade: "second" },
    stage,
  );
  return [l1, l2, l3, l4];
}
function makeSale(h: ReturnType<typeof harness>, batch: OpRecord, count = 40) {
  const sale = h.run(
    "sales.save",
    {
      customer: { name: "عميل", phone: "0500000000" },
      lines: [{ ...batch.data, grade: "first", pairs: count }],
      signature,
      attachments: [],
    },
    undefined,
    salesman,
  );
  h.run("sales.send", { signature }, sale, salesman);
  h.run("sales.approve", { signature }, sale, marketing);
  return sale;
}

describe("operations engine", () => {
  it.each(["رياضي", "مانع انزلاق"])(
    "runs the entire %s path, labels and partial storage with immutable barcodes",
    (type) => {
      const h = harness();
      const { batch, stage } = fullPath(h, type);
      const labels = pack(h, stage);
      expect(h.state.movements).toHaveLength(0);
      expect(new Set(labels.map((l) => l.data.labelBarcode)).size).toBe(4);
      h.run("label.print", {}, labels[0]);
      h.run("label.print", {}, labels[0]);
      expect(h.state.movements).toHaveLength(0);
      expect(() =>
        h.run("stock.transfer", { signature, labelsAttached: false }, stage),
      ).toThrow();
      h.run(
        "stock.transfer",
        { signature, labelsAttached: true, labelIds: labels.map((l) => l.id) },
        stage,
      );
      expect(stockBalance(h.state, { ...batch.data, grade: "first" })).toBe(27);
      expect(stockBalance(h.state, { ...batch.data, grade: "second" })).toBe(6);
      const storage = h.state.records.find((r) => r.id === stage.id)!;
      expect(storage.data.remainingFirstPairs).toBe(2);
      expect(storage.data.remainingSecondPairs).toBe(0);
      expect(storage.data.unpackedFirstPairs).toBe(2);
      expect(() =>
        h.run(
          "stock.transfer",
          {
            signature,
            labelsAttached: true,
            labelIds: labels.map((l) => l.id),
          },
          stage,
        ),
      ).toThrow();
      h.run("label.print", {}, labels[0]);
      expect(h.state.movements).toHaveLength(4);
      expect(h.state.records.find((r) => r.id === batch.id)?.data.barcode).toBe(
        batch.data.barcode,
      );
    },
  );
  it("tracks yarn partial issue, one automatic purchase, receiving increments and later full issue", () => {
    const h = harness();
    const order = h.run(
      "order.submit",
      { ...orderData(), assigneeId: production.id },
      undefined,
      production,
    );
    h.run("order.approve", { signature }, order, marketing);
    h.run("order.receive", { signature }, order, production);
    const yarn = h.run(
      "yarn.save",
      {
        productionOrderId: order.id,
        warehouseManagerId: store.id,
        notes: "طلب المواد",
        lines: [{ name: "قطن", number: "30", color: "أبيض", grams: 100 }],
        signature,
      },
      undefined,
      production,
    );
    h.run("yarn.send", { notes: "إرسال", signature }, yarn, production);
    h.run("yarn.warehouseReceive", { notes: "استلام", signature }, yarn, {
      ...store,
      role: "manager",
    });
    h.run(
      "yarn.issue",
      {
        lines: [{ index: 0, issuedGrams: 40 }],
        mode: "partial",
        notes: "صرف جزئي",
        shortageDueAt: "2090-01-01T10:00:00Z",
        signature,
      },
      yarn,
      { ...store, role: "manager" },
    );
    h.run(
      "yarn.receive",
      { notes: "استلام الإنتاج", signature },
      yarn,
      production,
    );
    expect(
      h.state.records.find((r) => r.id === yarn.id)?.data.receivedGrams,
    ).toBe(40);
    expect(() =>
      h.run(
        "yarn.receive",
        { notes: "استلام الإنتاج", signature },
        yarn,
        production,
      ),
    ).toThrow();
    expect(
      h.state.records.filter((r) => r.kind === "purchase_request"),
    ).toHaveLength(1);
    expect(
      h.state.records.find((r) => r.kind === "purchase_request")?.data.lines[0]
        .missingGrams,
    ).toBe(60);
    expect(() =>
      h.run("yarn.send", { notes: "تذكير", signature }, yarn, production),
    ).toThrow();
    expect(h.state.records.find((r) => r.id === yarn.id)?.status).toBe(
      "partial",
    );
    h.run(
      "yarn.issue",
      {
        lines: [{ index: 0, issuedGrams: 60 }],
        mode: "full",
        notes: "صرف كامل",
        signature,
      },
      yarn,
      { ...store, role: "manager" },
    );
    h.run(
      "yarn.receive",
      { notes: "استلام الإنتاج", signature },
      yarn,
      production,
    );
    expect(h.state.records.find((r) => r.id === yarn.id)?.status).toBe(
      "received",
    );
    expect(
      h.state.records.find((r) => r.kind === "purchase_request")?.status,
    ).toBe("fulfilled");
    expect(() =>
      h.run(
        "yarn.save",
        {
          lines: [{ name: "قطن", number: "30", color: "أبيض", grams: 20 }],
          signature,
        },
        yarn,
        production,
      ),
    ).toThrow();
  });
  it("sells only actual dispatch, creates invoices, linked deficits and receives returns once", () => {
    const h = harness();
    const { batch, stage } = fullPath(h);
    const labels = pack(h, stage);
    h.run("stock.transfer", { signature, labelsAttached: true }, stage);
    const sale = makeSale(h, batch);
    h.run(
      "sales.deliver",
      {
        lines: [{ index: 0, pairs: 12 }],
        mode: "partial",
        invoiceNumber: "I-1",
        invoiceDate: "2026-12-15",
        amount: 120,
        signature,
      },
      sale,
      store,
    );
    expect(stockBalance(h.state, { ...batch.data, grade: "first" })).toBe(15);
    expect(
      h.state.records.find((r) => r.id === sale.id)?.data.invoicedAmount,
    ).toBe(120);
    expect(h.state.records.filter((r) => r.kind === "invoice")).toHaveLength(1);
    expect(
      h.state.records.find((r) => r.id === sale.id)?.data.shortages[0]
        .missingPairs,
    ).toBe(28);
    h.run(
      "sales.toProduction",
      {
        index: 0,
        pairs: 13,
        dueAt: "2026-12-20T11:30:00.000Z",
        type: "رياضي",
        attachments: orderData().attachments,
      },
      sale,
      salesman,
    );
    expect(
      h.state.records.find(
        (r) => r.kind === "production_order" && r.data.salesOrderId === sale.id,
      )?.data.pairs,
    ).toBe(13);
    expect(() =>
      h.run(
        "sales.toProduction",
        {
          index: 0,
          pairs: 1,
          dueAt: "2026-12-20T11:30:00.000Z",
          type: "رياضي",
          attachments: orderData().attachments,
        },
        sale,
        salesman,
      ),
    ).toThrow();
    const ret = h.run(
      "return.save",
      {
        customer: { name: "عميل", phone: "0500000000" },
        name: batch.data.name,
        size: batch.data.size,
        color: batch.data.color,
        barcode: batch.data.barcode,
        grade: "first",
        pairs: 3,
        reason: "مرتجع",
        saleId: sale.id,
        signature,
      },
      undefined,
      salesman,
    );
    h.run("return.send", { signature }, ret, salesman);
    h.run(
      "return.receive",
      {
        invoiceNumber: "R-1",
        invoiceDate: "2026-12-15",
        amount: 30,
        signature,
      },
      ret,
      store,
    );
    expect(stockBalance(h.state, { ...batch.data, grade: "first" })).toBe(18);
    const net =
      h.state.records
        .filter((r) => r.kind === "invoice")
        .reduce((sum, r) => sum + r.data.amount, 0) -
      h.state.records
        .filter((r) => r.kind === "return" && r.status === "received")
        .reduce((sum, r) => sum + r.data.amount, 0);
    expect(net).toBe(90);
    expect(() =>
      h.run(
        "return.receive",
        {
          invoiceNumber: "R-2",
          invoiceDate: "2026-12-15",
          amount: 30,
          signature,
        },
        ret,
        store,
      ),
    ).toThrow();
    expect(() =>
      h.run("return.save", { pairs: 1, signature }, ret, salesman),
    ).toThrow();
    expect(() =>
      h.run(
        "sales.save",
        { customer: { name: "عميل", phone: "0" }, lines: [], signature },
        sale,
        salesman,
      ),
    ).toThrow();
    expect(labels).toHaveLength(4);
  });
  it("enforces grade-aware aggregate stock including duplicate variant order lines", () => {
    const h = harness();
    const { batch, stage } = fullPath(h);
    pack(h, stage);
    h.run("stock.transfer", { signature, labelsAttached: true }, stage);
    const data = { ...batch.data, grade: "first", pairs: 30 };
    const sale = h.run(
      "sales.save",
      {
        customer: { name: "عميل", phone: "0" },
        lines: [data, data],
        signature,
      },
      undefined,
      salesman,
    );
    h.run("sales.send", { signature }, sale, salesman);
    h.run("sales.approve", { signature }, sale, marketing);
    const before = structuredClone(h.state);
    expect(() =>
      h.run(
        "sales.deliver",
        {
          lines: [
            { index: 0, pairs: 20 },
            { index: 1, pairs: 20 },
          ],
          mode: "partial",
          invoiceNumber: "X",
          invoiceDate: "2026-12-15",
          amount: 1,
          signature,
        },
        sale,
        store,
      ),
    ).toThrow();
    expect(h.state).toEqual(before);
    const sale2 = h.run(
      "sales.save",
      {
        customer: { name: "عميل", phone: "0" },
        lines: [{ ...batch.data, grade: "second", pairs: 7 }],
        signature,
      },
      undefined,
      salesman,
    );
    h.run("sales.send", { signature }, sale2, salesman);
    h.run("sales.approve", { signature }, sale2, marketing);
    expect(() =>
      h.run(
        "sales.deliver",
        {
          lines: [{ index: 0, pairs: 7 }],
          mode: "full",
          invoiceNumber: "Y",
          invoiceDate: "2026-12-15",
          amount: 1,
          signature,
        },
        sale2,
        store,
      ),
    ).toThrow();
  });
  it("conserves first/second conversion, damage and repeated partial handovers", () => {
    const h = harness();
    const batch = setupBatch(h, "رياضي", 10, 2);
    let r = h.state.records.find((x) => x.kind === "stage")!;
    for (const name of ["rosso", "qalb", "kawiya"]) {
      const worker = { id: 10, name, role: "user", department: name, isActive: 1 };
      h.run("stage.receive", { signature }, r, worker);
      h.run("stage.deliver", {
        firstPairs: 10, secondPairs: 2, receiverId: 10, signature,
      }, r, worker);
      r = h.state.records.find((x) => x.kind === "stage" && x.data.sourceId === r.id)!;
    }
    const worker = {
      id: 10,
      name: "عامل",
      role: "user",
      department: "inspection",
      isActive: 1,
    };
    h.run("stage.receive", { signature }, r, worker);
    h.run(
      "stage.deliver",
      {
        firstPairs: 3,
        secondPairs: 4,
        damagedFirstPairs: 1,
        damagedSecondPairs: 0,
        convertPairs: 2,
        damageReason: "عيب في النسيج أثناء الفحص",
        receiverId: 11,
        signature,
      },
      r,
      worker,
    );
    let current = h.state.records.find((x) => x.id === r.id)!;
    expect(current.data.remainingFirstPairs).toBe(4);
    expect(current.data.remainingSecondPairs).toBe(0);
    expect(
      current.data.deliveredFirstPairs +
        current.data.deliveredSecondPairs +
        current.data.damagedPairs +
        current.data.remainingFirstPairs +
        current.data.remainingSecondPairs,
    ).toBe(12);
    const before = structuredClone(h.state);
    expect(() =>
      h.run(
        "stage.deliver",
        {
          firstPairs: 1,
          secondPairs: 5,
          convertPairs: 0,
          receiverId: 11,
          signature,
        },
        r,
        worker,
      ),
    ).toThrow();
    expect(h.state).toEqual(before);
    h.run(
      "stage.deliver",
      { firstPairs: 4, secondPairs: 0, receiverId: 11, signature },
      r,
      worker,
    );
    current = h.state.records.find((x) => x.id === r.id)!;
    expect(current.status).toBe("delivered");
    expect(
      h.state.records
        .filter((x) => x.kind === "stage" && x.data.stage === "packing")
        .reduce((sum, x) => sum + x.data.firstPairs + x.data.secondPairs, 0),
    ).toBe(11);
    expect(batch.data.wastePercentage).toBeNull();
    expect(batch.data.pairWeightGrams).toBe(3);
  });
  it("uses global idempotency keys and stale versions without mutating input", () => {
    const command: OpCommand = {
      key: "unique-key",
      action: "machine.save",
      data: { name: "M", ignored: undefined },
    };
    const empty = EMPTY_OP_STATE(),
      first = applyCommand(empty, command, admin, now);
    expect(empty).toEqual(EMPTY_OP_STATE());
    const persisted = JSON.parse(JSON.stringify(first.state)) as OpState;
    const retry = applyCommand(persisted, command, admin, now);
    expect(retry.idempotent).toBe(true);
    expect(retry.state.revision).toBe(1);
    expect(() =>
      applyCommand(persisted, { ...command, data: { name: "N" } }, admin, now),
    ).toThrow();
    expect(() => applyCommand(persisted, command, production, now)).toThrow();
    expect(() =>
      applyCommand(
        persisted,
        {
          key: "new",
          action: "machine.save",
          id: first.record!.id,
          version: 0,
          data: { name: "N" },
        },
        admin,
        now,
      ),
    ).toThrow();
  });
  it("limits only concurrently running products for a machine/shift and releases completed capacity", () => {
    const h = harness(),
      machine = h.run("machine.save", { name: "M" }),
      shift = h.run("shift.save", { name: "S" });
    const start = () => {
      const order = h.run("order.save", orderData("رياضي", 1));
      h.run("order.send", { signature, assigneeId: admin.id }, order);
      h.run("order.approve", { signature }, order, marketing);
      h.run("order.receive", { signature }, order);
      return h.run("batch.start", {
        machineId: machine.id,
        shiftId: shift.id,
        orderId: order.id,
        name: "جورب",
        size: "L",
        color: "أبيض",
        type: "رياضي",
        startedAt: "1990-01-01",
        barcode: "fake",
        signature,
      });
    };
    const running = Array.from({ length: 5 }, start);
    expect(() => start()).toThrow();
    expect(running[0].data.startedAt).toBe(now.toISOString());
    expect(running[0].data.barcode).not.toBe("fake");
    h.run(
      "batch.finish",
      {
        firstPairs: 1,
        secondPairs: 0,
        needles: 0,
        yarnUsedGrams: 10,
        wasteGrams: 2,
        components: [],
        endedAt: "1990-01-01",
        signature,
      },
      running[0],
    );
    expect(start().status).toBe("running");
    expect(
      h.state.records.find((r) => r.id === running[0].id)?.data.endedAt,
    ).toBe(now.toISOString());
    expect(
      h.state.records.find((r) => r.id === running[0].id)?.data.wasteWarning,
    ).toBe(true);
  });
  it("limits five distinct products per machine/shift operational day even after finishing and allows next day", () => {
    const h = harness(),
      machine = h.run("machine.save", { name: "M" }),
      shift = h.run("shift.save", { name: "S" });
    let sixth: OpRecord | undefined;
    for (let i = 0; i < 6; i++) {
      const order = h.run("order.save", { ...orderData("رياضي", 1), name: `منتج-${i}` });
      h.run("order.send", { signature, assigneeId: admin.id }, order);
      h.run("order.approve", { signature }, order, marketing);
      h.run("order.receive", { signature }, order);
      if (i === 5) {
        sixth = order;
        break;
      }
      const batch = h.run("batch.start", {
        machineId: machine.id,
        shiftId: shift.id,
        orderId: order.id,
        name: order.data.name,
        size: "L",
        color: "أبيض",
        type: "رياضي",
        signature,
      });
      h.run(
        "batch.finish",
        {
          firstPairs: 1,
          secondPairs: 0,
          needles: 0,
          yarnUsedGrams: 0,
          wasteGrams: 0,
          components: [],
          signature,
        },
        batch,
      );
    }
    const data = {
      machineId: machine.id,
      shiftId: shift.id,
      orderId: sixth!.id,
      name: sixth!.data.name,
      size: "L",
      color: "أبيض",
      type: "رياضي",
      signature,
    };
    expect(() => h.run("batch.start", data)).toThrow();
    expect(
      h.run(
        "batch.start",
        data,
        undefined,
        admin,
        new Date("2026-12-16T00:00:00+03:00"),
      ).status,
    ).toBe("running");
  });
  it("corrects finished quantities safely before send preserving first finish time and rejects post-send edits", () => {
    const h = harness(),
      machine = h.run("machine.save", { name: "M" }),
      shift = h.run("shift.save", { name: "S" }),
      order = h.run("order.save", orderData("رياضي", 10));
    h.run("order.send", { signature, assigneeId: admin.id }, order);
    h.run("order.approve", { signature }, order, marketing);
    h.run("order.receive", { signature }, order);
    const batch = h.run("batch.start", {
      machineId: machine.id,
      shiftId: shift.id,
      orderId: order.id,
      name: "جورب",
      size: "L",
      color: "أبيض",
      type: "رياضي",
      signature,
    });
    const data = {
      firstPairs: 10,
      secondPairs: 0,
      needles: 0,
      yarnUsedGrams: 100,
      wasteGrams: 0,
      components: [],
      signature,
    };
    const finished = h.run("batch.finish", data, batch),
      corrected = h.run(
        "batch.finish",
        { ...data, firstPairs: 9, secondPairs: 1 },
        finished,
        admin,
        new Date("2026-12-16T00:00:00Z"),
      );
    expect(corrected.data.endedAt).toBe(finished.data.endedAt);
    expect(corrected.data.startedAt).toBe(batch.data.startedAt);
    expect(corrected.data.barcode).toBe(batch.data.barcode);
    expect(corrected.version).toBe(finished.version + 1);
    h.run("batch.send", { receiverId: 10, signature }, corrected);
    expect(() => h.run("batch.finish", data, corrected)).toThrow();
  });
  it("creates multiple complete labels atomically with no stock effect and rejects oversized count", () => {
    const h = harness(),
      { stage } = fullPath(h);
    const label = h.run(
      "label.create",
      { count: 2, packPairs: 12, price: 10, grade: "first" },
      stage,
    );
    const labels = h.state.records.filter(
      (r) => r.kind === "label" && r.data.stageId === stage.id,
    );
    expect(labels).toHaveLength(2);
    expect(new Set(labels.map((l) => l.data.labelBarcode)).size).toBe(2);
    expect(h.state.movements).toHaveLength(0);
    expect(label.data.packPairs).toBe(12);
    const before = structuredClone(h.state);
    expect(() =>
      h.run(
        "label.create",
        { count: 2, packPairs: 3, price: 10, grade: "first" },
        stage,
      ),
    ).toThrow();
    expect(h.state).toEqual(before);
    for (const count of [0, -1, 0.5, 1001])
      expect(() =>
        h.run(
          "label.create",
          { count, packPairs: 3, price: 10, grade: "first" },
          stage,
        ),
      ).toThrow();
  });
  it("rejects invalid pairs, unsafe signatures, missing signature and initial order amounts", () => {
    for (const value of [-1, 0.5, NaN, Infinity, "12"])
      expect(() =>
        applyCommand(
          EMPTY_OP_STATE(),
          {
            key: "q",
            action: "order.save",
            data: { ...orderData(), pairs: value },
          },
          admin,
          now,
        ),
      ).toThrow();
    expect(() =>
      applyCommand(
        EMPTY_OP_STATE(),
        { key: "q", action: "order.save", data: { ...orderData(), amount: 3 } },
        admin,
        now,
      ),
    ).toThrow();
    expect(() =>
      applyCommand(
        EMPTY_OP_STATE(),
        {
          key: "q",
          action: "order.save",
          data: { ...orderData(), type: "unknown" },
        },
        admin,
        now,
      ),
    ).toThrow();
    expect(() => validateOperationsSignature("")).toThrow();
    expect(validateOperationsSignature(signature)).toBe(signature);
    for (const content of [
      "<script>alert(1)</script>",
      '<path onclick="x"/>',
      "<foreignObject/>",
      '<path href="https://evil"/>',
      "<style>@import url(x)</style>",
    ])
      expect(() =>
        validateOperationsSignature(
          `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg>${content}</svg>`)}`,
        ),
      ).toThrow();
    const h = harness(),
      r = h.run("order.save", orderData());
    expect(() => h.run("order.send", {}, r)).toThrow();
  });
  it("enforces server RBAC, explicit revokes, staff assignment and safe snapshot visibility", () => {
    const h = harness(),
      batch = setupBatch(h),
      stage = h.state.records.find((r) => r.kind === "stage")!;
    const assigned = {
      id: 10,
      name: "روسو",
      role: "user",
      department: "rosso",
      isActive: 1,
    };
    const other = { ...assigned, id: 11 };
    expect(
      visibleState(h.state, assigned).records.some((r) => r.id === stage.id),
    ).toBe(true);
    expect(
      visibleState(h.state, other).records.some((r) => r.id === stage.id),
    ).toBe(false);
    expect(() => h.run("stage.receive", { signature }, stage, other)).toThrow();
    expect(() =>
      h.run("sales.approve", { signature }, stage, salesman),
    ).toThrow();
    expect(() =>
      h.run("machine.save", { name: "X" }, undefined, salesman),
    ).toThrow();
    const revoked = {
      ...assigned,
      toolPermissions: {
        operations_configured: true,
        stages: false,
        reports: true,
      },
    };
    expect(permissionsFor(revoked)).toEqual(["reports"]);
    expect(() =>
      h.run("stage.receive", { signature }, stage, revoked),
    ).toThrow();
    expect(
      visibleState(h.state, { ...admin, isActive: 0 }).records,
    ).toHaveLength(0);
    const board = {
      id: 20,
      name: "مجلس",
      role: "user",
      department: "board_representative",
      isActive: 1,
    };
    expect(visibleState(h.state, board).records).toHaveLength(
      h.state.records.length,
    );
    expect(() =>
      h.run("machine.save", { name: "X" }, undefined, board),
    ).toThrow();
    expect(permissionsFor(store)).toContain("production");
    expect(batch.data.barcode).toBeTruthy();
  });
  it("does not trust caller-provided financial totals or receive fields", () => {
    const h = harness();
    const sale = h.run(
      "sales.save",
      {
        customer: { name: "عميل", phone: "0" },
        lines: [
          {
            name: "جورب",
            size: "L",
            color: "أبيض",
            barcode: "B",
            grade: "first",
            pairs: 1,
            deliveredPairs: 1,
          },
        ],
        invoicedAmount: 999,
        approvedAt: now.toISOString(),
        signature,
      },
      undefined,
      salesman,
    );
    expect(sale.data.invoicedAmount).toBeUndefined();
    expect(sale.data.approvedAt).toBeUndefined();
    expect(sale.data.lines[0].deliveredPairs).toBe(0);
    const order = h.run(
      "order.submit",
      { ...orderData(), assigneeId: production.id },
      undefined,
      production,
    );
    h.run("order.approve", { signature }, order, marketing);
    h.run("order.receive", { signature }, order, production);
    const yarn = h.run(
      "yarn.save",
      {
        productionOrderId: order.id,
        warehouseManagerId: store.id,
        notes: "طلب",
        lines: [
          {
            name: "قطن",
            number: "1",
            color: "أبيض",
            grams: 100,
            issuedGrams: 99,
          },
        ],
        receivedGrams: 99,
        receivedAt: now.toISOString(),
        signature,
      },
      undefined,
      production,
    );
    expect(yarn.data.receivedGrams).toBe(0);
    expect(yarn.data.lines[0].issuedGrams).toBe(0);
  });
  it("protects active production orders from post-effect corrections", () => {
    const h = harness();
    const batch = setupBatch(h);
    const order = h.state.records.find((r) => r.id === batch.data.orderId)!;
    expect(() =>
      h.run("order.save", orderData("رياضي", 2000), order, production),
    ).toThrow();
  });
  it("enforces customer source requirements and current director read oversight", () => {
    const h = harness();
    expect(() =>
      h.run("order.save", {
        ...orderData(),
        source: "representative",
        customer: undefined,
      }),
    ).toThrow();
    expect(() =>
      h.run("order.save", {
        ...orderData(),
        source: "custom",
        customer: { name: "شركة", phone: "0" },
      }),
    ).toThrow();
    const r = h.run("order.save", {
      ...orderData(),
      source: "custom",
      customer: {
        name: "شركة",
        phone: "0",
        responsible: "مسؤول",
      },
    });
    expect(r.data.customer).toEqual({
      name: "شركة",
      responsible: "مسؤول",
      phone: "0",
    });
    const { stage } = fullPath(h);
    expect(
      visibleState(h.state, production).records.some((r) => r.id === stage.id),
    ).toBe(true);
    expect(() =>
      h.run(
        "stock.transfer",
        { signature, labelsAttached: true },
        stage,
        production,
      ),
    ).toThrow();
  });
  it("requires dual goal signatures, documents revisions and never stores invented achieved values", () => {
    const h = harness();
    const data = {
      goalType: "production",
      name: "جورب",
      size: "L",
      color: "أبيض",
      target: 100,
      assigneeId: production.id,
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      signature,
      managerSignature: signature,
      achieved: 999,
    };
    expect(() =>
      h.run("goal.save", { ...data, managerSignature: "" }),
    ).toThrow();
    const goal = h.run("goal.save", data, undefined, production);
    expect(goal.data.achieved).toBeUndefined();
    expect(() =>
      h.run("goal.save", { ...data, target: 200 }, goal, production),
    ).toThrow();
    const edited = h.run(
      "goal.save",
      { ...data, target: 200, correctionReason: "تعديل موثق" },
      goal,
      production,
    );
    expect(edited.version).toBe(goal.version + 1);
    expect(edited.data.target).toBe(200);
  });
  it("requires receipt attachment for independent collection and rejects edits after collection effect", () => {
    const h = harness(),
      data = {
        customer: { name: "عميل", phone: "0" },
        amount: 20,
        method: "transfer",
        signature,
      };
    expect(() => h.run("collection.save", data, undefined, salesman)).toThrow();
    const collection = h.run(
      "collection.save",
      { ...data, attachments: [{ key: "private/operations/4/receipt.pdf" }] },
      undefined,
      salesman,
    );
    expect(collection.status).toBe("collected");
    expect(h.state.movements).toHaveLength(0);
    expect(() =>
      h.run(
        "collection.save",
        { ...data, attachments: [{ key: "private/operations/4/receipt.pdf" }] },
        collection,
        salesman,
      ),
    ).toThrow();
  });
  it("rejects linked return quantities above actual sale and allows optional unlinked returns with invoice", () => {
    const h = harness(),
      { batch, stage } = fullPath(h);
    pack(h, stage);
    h.run("stock.transfer", { signature, labelsAttached: true }, stage);
    const sale = makeSale(h, batch);
    h.run(
      "sales.deliver",
      {
        lines: [{ index: 0, pairs: 3 }],
        mode: "partial",
        invoiceNumber: "I-R",
        invoiceDate: "2026-12-15",
        amount: 30,
        signature,
      },
      sale,
      store,
    );
    const data = {
      customer: { name: "عميل", phone: "0" },
      name: batch.data.name,
      size: batch.data.size,
      color: batch.data.color,
      barcode: batch.data.barcode,
      grade: "first",
      pairs: 4,
      reason: "إرجاع",
      saleId: sale.id,
      signature,
    };
    const linked = h.run("return.save", data, undefined, salesman);
    h.run("return.send", { signature }, linked, salesman);
    expect(() =>
      h.run(
        "return.receive",
        {
          invoiceNumber: "R-TOO-MANY",
          invoiceDate: "2026-12-15",
          amount: 10,
          signature,
        },
        linked,
        store,
      ),
    ).toThrow();
    const unlinked = h.run(
      "return.save",
      { ...data, saleId: undefined },
      undefined,
      salesman,
    );
    h.run("return.send", { signature }, unlinked, salesman);
    expect(() =>
      h.run(
        "return.receive",
        { invoiceDate: "2026-12-15", amount: 10, signature },
        unlinked,
        store,
      ),
    ).toThrow();
    h.run(
      "return.receive",
      {
        invoiceNumber: "R-UNLINKED",
        invoiceDate: "2026-12-15",
        amount: 10,
        signature,
      },
      unlinked,
      store,
    );
    const before = structuredClone(h.state);
    h.run("sales.send", { signature }, sale, salesman);
    const current = h.state.records.find((r) => r.id === sale.id)!;
    expect(current.status).toBe("partial");
    expect(current.data.invoicedAmount).toBe(30);
    expect(h.state.movements).toEqual(before.movements);
    expect(current.data.approvedAt).toBe(
      before.records.find((r) => r.id === sale.id)?.data.approvedAt,
    );
  });
});

describe("warehouseDeadline exact Asia/Riyadh working hours", () => {
  it.each([
    ["2026-12-14T12:45:22.123+03:00", "2026-12-16T12:45:22.123+03:00"],
    ["2026-12-17T12:30:00+03:00", "2026-12-20T12:30:00+03:00"],
    ["2026-12-18T12:00:00+03:00", "2026-12-21T00:00:00+03:00"],
    ["2026-12-17T23:30:00+03:00", "2026-12-20T23:30:00+03:00"],
    ["2026-12-16T00:00:00+03:00", "2026-12-18T00:00:00+03:00"],
    ["2026-12-19T00:00:00+03:00", "2026-12-21T00:00:00+03:00"],
  ])("%s -> %s", (start, end) =>
    expect(warehouseDeadline(start)).toBe(new Date(end).toISOString()),
  );
  it("rejects invalid time", () =>
    expect(() => warehouseDeadline("invalid")).toThrow());
});

function shortagePath(h: ReturnType<typeof harness>) {
  const requested = {
    name: "جورب",
    size: "L",
    color: "أبيض",
    barcode: "REQUESTED-LOT",
    grade: "first",
    pairs: 6,
  };
  const sale = h.run(
    "sales.save",
    { customer: { name: "عميل", phone: "0" }, lines: [requested], signature },
    undefined,
    salesman,
  );
  h.run("sales.send", { signature }, sale, salesman);
  h.run("sales.approve", { signature }, sale, marketing);
  h.run(
    "sales.toProduction",
    {
      index: 0,
      pairs: 6,
      type: "رياضي",
      dueAt: "2026-12-20T11:30:00.000Z",
      yarnComposition: orderData().yarnComposition,
      attachments: orderData().attachments,
    },
    sale,
    salesman,
  );
  const order = h.state.records.find(
    (r) => r.kind === "production_order" && r.data.salesOrderId === sale.id,
  )!;
  h.run("order.send", { signature, assigneeId: admin.id }, order);
  h.run("order.approve", { signature }, order, marketing);
  h.run("order.receive", { signature }, order);
  const machine = h.run("machine.save", { name: "SHORTAGE-M" });
  const shift = h.run("shift.save", { name: "SHORTAGE-S" });
  const batch = h.run(
    "batch.start",
    {
      machineId: machine.id,
      shiftId: shift.id,
      orderId: order.id,
      name: requested.name,
      size: requested.size,
      color: requested.color,
      type: "رياضي",
      signature,
    },
    undefined,
    production,
  );
  h.run(
    "batch.finish",
    {
      firstPairs: 6,
      secondPairs: 0,
      needles: 0,
      yarnUsedGrams: 0,
      wasteGrams: 0,
      components: [],
      signature,
    },
    batch,
    production,
  );
  h.run("batch.send", { receiverId: 10, signature }, batch, production);
  let stage = h.state.records.find(
    (r) => r.kind === "stage" && r.data.batchId === batch.id,
  )!;
  for (const name of [
    "rosso",
    "qalb",
    "kawiya",
    "inspection",
    "packing",
    "storage",
  ]) {
    expect(stage.data.stage).toBe(name);
    h.run("stage.receive", { signature }, stage);
    if (name !== "storage") {
      h.run(
        "stage.deliver",
        { firstPairs: 6, secondPairs: 0, receiverId: 10, signature },
        stage,
      );
      stage = h.state.records
        .filter((r) => r.kind === "stage" && r.data.batchId === batch.id)
        .at(-1)!;
    }
  }
  h.run("label.create", { packPairs: 6, price: 20, grade: "first" }, stage);
  return { sale, batch, stage, requested, order };
}
const dispatchData = (number: string, count = 6, amount = 60) => ({
  lines: [{ index: 0, pairs: count }],
  mode: "full",
  invoiceNumber: number,
  invoiceDate: "2026-12-15",
  amount,
  signature,
});

describe("confirmed correction and identity acceptance", () => {
  it("delivers six shortage pairs through every real production stage without rewriting the requested barcode or taking unrelated stock", () => {
    const h = harness();
    const unrelated = fullPath(h, "رياضي", 6, 0);
    h.run(
      "label.create",
      { packPairs: 6, price: 20, grade: "first" },
      unrelated.stage,
    );
    h.run(
      "stock.transfer",
      { labelsAttached: true, signature },
      unrelated.stage,
    );
    const { sale, batch, stage, requested, order } = shortagePath(h);
    expect(order.data.targetIdentity).toEqual({
      name: requested.name,
      size: requested.size,
      color: requested.color,
      barcode: requested.barcode,
      grade: requested.grade,
    });
    expect(batch.data.salesOrderId).toBe(sale.id);
    expect(batch.data.salesLineIndex).toBe(0);
    expect(batch.data.barcode).not.toBe(requested.barcode);
    const before = structuredClone(h.state);
    expect(() =>
      h.run("sales.deliver", dispatchData("SHORT-FAIL"), sale, store),
    ).toThrow();
    expect(h.state).toEqual(before);
    h.run("stock.transfer", { labelsAttached: true, signature }, stage);
    h.run("sales.deliver", dispatchData("SHORT-SUCCESS"), sale, store);
    const invoice = h.state.records.find(
      (r) => r.kind === "invoice" && r.data.saleId === sale.id,
    )!;
    expect(invoice.data.lines[0].barcode).toBe(requested.barcode);
    expect(invoice.data.lines[0].allocations[0].barcode).toBe(
      batch.data.barcode,
    );
    expect(
      h.state.records.find((r) => r.id === sale.id)!.data.lines[0].barcode,
    ).toBe(requested.barcode);
    expect(stockBalance(h.state, { ...batch.data, grade: "first" })).toBe(0);
    expect(
      stockBalance(h.state, { ...unrelated.batch.data, grade: "first" }),
    ).toBe(6);
  });
  it("cancels an invoice once, restores actual produced lot allocations and permits one fresh dispatch", () => {
    const h = harness(),
      { sale, batch, stage, requested } = shortagePath(h);
    h.run("stock.transfer", { labelsAttached: true, signature }, stage);
    h.run("sales.deliver", dispatchData("CANCEL-I"), sale, store);
    const invoice = h.state.records.find((r) => r.kind === "invoice")!;
    const original = structuredClone(invoice),
      originalMovements = structuredClone(h.state.movements);
    const command: OpCommand = {
      key: "INVOICE-CORRECT",
      action: "record.correct",
      id: invoice.id,
      version: invoice.version,
      data: { reason: "إلغاء موثق", signature },
    };
    const result = applyCommand(h.state, command, admin, now);
    expect(result.record!.kind).toBe("correction");
    expect(result.record!.data.invoiceAmountDelta).toBe(-60);
    expect(result.record!.data.financialEffects).toEqual([
      { account: "sales", amount: -60, originalRecordId: invoice.id },
    ]);
    expect(result.state.records.find((r) => r.id === invoice.id)).toEqual(
      original,
    );
    expect(result.state.movements.slice(0, originalMovements.length)).toEqual(
      originalMovements,
    );
    expect(result.state.movements.at(-1)!.type).toBe("correction_in");
    expect(result.state.movements.at(-1)!.barcode).toBe(batch.data.barcode);
    expect(stockBalance(result.state, requested)).toBe(0);
    expect(stockBalance(result.state, { ...batch.data, grade: "first" })).toBe(
      6,
    );
    expect(
      result.state.records.find((r) => r.id === sale.id)!.data.invoicedAmount,
    ).toBe(0);
    expect(applyCommand(result.state, command, admin, now).idempotent).toBe(
      true,
    );
    expect(() =>
      applyCommand(result.state, { ...command, key: "NEW-CANCEL" }, admin, now),
    ).toThrow();
    const reprocess = harness(result.state);
    reprocess.run(
      "sales.deliver",
      dispatchData("CANCEL-REPROCESS"),
      sale,
      store,
    );
    expect(
      stockBalance(reprocess.state, { ...batch.data, grade: "first" }),
    ).toBe(0);
    expect(() =>
      reprocess.run("sales.deliver", dispatchData("CANCEL-TWICE"), sale, store),
    ).toThrow();
    expect(
      visibleState(result.state, salesman).records.some(
        (r) => r.kind === "correction",
      ),
    ).toBe(true);
  });
  it("atomically cancels and replaces invoice amounts/quantities with immutable financial trace", () => {
    const h = harness(),
      { sale, batch, stage } = shortagePath(h);
    h.run("stock.transfer", { labelsAttached: true, signature }, stage);
    h.run("sales.deliver", dispatchData("REPLACE-I"), sale, store);
    const invoice = h.state.records.find((r) => r.kind === "invoice")!;
    const correction = h.run(
      "record.correct",
      {
        mode: "replace",
        reason: "تصحيح جزئي",
        signature,
        replacement: { ...dispatchData("REPLACE-I2", 3, 25), mode: "partial" },
      },
      invoice,
    );
    const replacement = h.state.records.find(
      (r) => r.id === correction.data.replacementId,
    )!;
    expect(replacement.data.replacesId).toBe(invoice.id);
    expect(correction.data.invoiceAmountDelta).toBe(-60);
    expect(replacement.data.amount).toBe(25);
    expect(
      h.state.records.find((r) => r.id === sale.id)!.data.invoicedAmount,
    ).toBe(25);
    expect(
      h.state.records.find((r) => r.id === sale.id)!.data.lines[0]
        .deliveredPairs,
    ).toBe(3);
    expect(stockBalance(h.state, { ...batch.data, grade: "first" })).toBe(3);
    const before = structuredClone(h.state);
    expect(() =>
      h.run(
        "record.correct",
        {
          mode: "replace",
          reason: "غير صالح",
          signature,
          replacement: dispatchData("INVALID-REPLACE", 7),
        },
        replacement,
      ),
    ).toThrow();
    expect(h.state).toEqual(before);
  });
  it("returns the actual allocated lot, rejects invoice cancellation with active linked returns, and conserves return compensation", () => {
    const h = harness(),
      { sale, batch, stage } = shortagePath(h);
    h.run("stock.transfer", { labelsAttached: true, signature }, stage);
    h.run("sales.deliver", dispatchData("RETURN-ACTUAL"), sale, store);
    const invoice = h.state.records.find((r) => r.kind === "invoice")!;
    const ret = h.run(
      "return.save",
      {
        customer: { name: "عميل", phone: "0" },
        ...batch.data,
        grade: "first",
        pairs: 3,
        reason: "إرجاع",
        saleId: sale.id,
        signature,
      },
      undefined,
      salesman,
    );
    h.run("return.send", { signature }, ret, salesman);
    h.run(
      "return.receive",
      {
        invoiceNumber: "ACTUAL-R",
        invoiceDate: "2026-12-15",
        amount: 30,
        signature,
      },
      ret,
      store,
    );
    const before = structuredClone(h.state);
    expect(() =>
      h.run("record.correct", { reason: "إلغاء", signature }, invoice),
    ).toThrow();
    expect(h.state).toEqual(before);
    const correction = h.run(
      "record.correct",
      { reason: "عكس المرتجع", signature },
      ret,
    );
    expect(correction.data.returnAmountDelta).toBe(-30);
    expect(h.state.records.find((r) => r.id === ret.id)!.status).toBe(
      "received",
    );
    expect(h.state.movements.at(-1)!.type).toBe("correction_out");
    expect(stockBalance(h.state, { ...batch.data, grade: "first" })).toBe(0);
    h.run(
      "record.correct",
      { reason: "إلغاء الفاتورة بعد المرتجع", signature },
      invoice,
    );
    expect(stockBalance(h.state, { ...batch.data, grade: "first" })).toBe(6);
  });
  it("rejects return reversal without available physical stock, never silently subtracting below zero", () => {
    const h = harness();
    const data = {
      customer: { name: "عميل", phone: "0" },
      name: "جورب",
      size: "L",
      color: "أبيض",
      barcode: "RETURNED-ONLY",
      grade: "first",
      pairs: 3,
      reason: "إرجاع",
      signature,
    };
    const ret = h.run("return.save", data, undefined, salesman);
    h.run("return.send", { signature }, ret, salesman);
    h.run(
      "return.receive",
      {
        invoiceNumber: "R-ONLY",
        invoiceDate: "2026-12-15",
        amount: 30,
        signature,
      },
      ret,
      store,
    );
    const sale = makeSale(h, { ...ret, data }, 3);
    h.run("sales.deliver", dispatchData("RETURN-RESOLD", 3, 30), sale, store);
    const before = structuredClone(h.state);
    expect(() =>
      h.run("record.correct", { reason: "عكس", signature }, ret),
    ).toThrow();
    expect(h.state).toEqual(before);
    expect(stockBalance(h.state, data)).toBe(0);
  });
  it("corrects collections with fresh authenticated signatures and explicit permission/version/idempotency checks", () => {
    const h = harness();
    const data = {
      customer: { name: "عميل", phone: "0" },
      amount: 20,
      method: "transfer",
      attachments: [{ key: "private/operations/4/receipt.pdf" }],
      signature,
    };
    const collection = h.run("collection.save", data, undefined, salesman);
    const before = structuredClone(h.state);
    expect(() =>
      h.run(
        "record.correct",
        { reason: "عكس", signature },
        collection,
        salesman,
      ),
    ).toThrow();
    expect(() =>
      h.run("record.correct", { reason: "عكس" }, collection),
    ).toThrow();
    expect(() => h.run("record.correct", { signature }, collection)).toThrow();
    expect(() =>
      applyCommand(
        h.state,
        {
          key: "STALE-CORRECTION",
          action: "record.correct",
          id: collection.id,
          version: collection.version + 1,
          data: { reason: "عكس", signature },
        },
        admin,
        now,
      ),
    ).toThrow();
    expect(h.state).toEqual(before);
    const correction = h.run(
      "record.correct",
      {
        mode: "replace",
        reason: "تصحيح التحصيل",
        signature,
        replacement: { ...data, amount: 15 },
      },
      collection,
    );
    expect(correction.data.collectionAmountDelta).toBe(-20);
    const replacement = h.state.records.find(
      (r) => r.id === correction.data.replacementId,
    )!;
    expect(replacement.data.amount).toBe(15);
    expect(replacement.ownerId).toBe(salesman.id);
    expect(h.state.records.find((r) => r.id === collection.id)).toEqual(
      collection,
    );
    expect(h.state.movements).toHaveLength(0);
    expect(h.state.events.at(-1)!.actorId).toBe(admin.id);
    expect(
      h.state.events.some(
        (e) => e.action === "record.correct" && e.signature === signature,
      ),
    ).toBe(true);
  });
  it("safely amends legacy order/yarn quantities while preserving old production, issued and received effects", () => {
    const h = harness(),
      batch = setupBatch(h, "رياضي", 994, 6),
      order = h.state.records.find((r) => r.id === batch.data.orderId)!;
    // This branch deliberately exercises pre-approval historical records only.
    // Marked orders are covered by approval-domain's explicit stale-approval amendment denial.
    delete order.data.approvalWorkflowVersion;
    const correction = h.run(
      "record.correct",
      {
        mode: "replace",
        reason: "زيادة المستقبل",
        signature,
        replacement: { pairs: 1100, dueAt: "2026-12-25T11:30:00.000Z" },
      },
      order,
    );
    expect(correction.data.originalSnapshot.data.pairs).toBe(1000);
    expect(h.state.records.find((r) => r.id === order.id)!.data.pairs).toBe(
      1100,
    );
    expect(h.state.records.find((r) => r.id === batch.id)!.data.barcode).toBe(
      batch.data.barcode,
    );
    expect(() =>
      h.run(
        "record.correct",
        {
          mode: "replace",
          reason: "عكس إنتاج",
          signature,
          replacement: { pairs: 1 },
        },
        order,
      ),
    ).toThrow();
    expect(() =>
      h.run(
        "record.correct",
        {
          mode: "replace",
          reason: "تغيير هوية",
          signature,
          replacement: { name: "آخر" },
        },
        order,
      ),
    ).toThrow();
    const yarn: OpRecord = {
      id: "op-999-1",
      kind: "yarn_request",
      reference: "YARN-LEGACY",
      status: "sent",
      version: 1,
      ownerId: production.id,
      assigneeId: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      data: {
        lines: [
          {
            name: "قطن",
            number: "30",
            color: "أبيض",
            grams: 100,
            issuedGrams: 0,
          },
        ],
        signature,
      },
    };
    h.state.records.push(yarn);

    h.run(
      "yarn.issue",
      { lines: [{ issuedGrams: 40 }], mode: "partial", signature },
      yarn,
      store,
    );
    h.run("yarn.receive", { signature }, yarn, production);
    const amend = h.run(
      "record.correct",
      {
        mode: "replace",
        reason: "زيادة الخيوط",
        signature,
        replacement: {
          lines: [{ name: "قطن", number: "30", color: "أبيض", grams: 120 }],
        },
      },
      yarn,
    );
    const current = h.state.records.find((r) => r.id === yarn.id)!;
    expect(current.data.lines[0]).toEqual({
      name: "قطن",
      number: "30",
      color: "أبيض",
      grams: 120,
      issuedGrams: 40,
    });
    expect(current.data.receivedGrams).toBe(40);
    expect(amend.data.originalSnapshot.data.lines[0].grams).toBe(100);
    expect(
      h.state.records.find(
        (r) =>
          r.kind === "purchase_request" && r.data.yarnRequestId === yarn.id,
      )!.data.lines[0].missingGrams,
    ).toBe(80);
    expect(() =>
      h.run(
        "record.correct",
        {
          mode: "replace",
          reason: "عكس الصرف",
          signature,
          replacement: {
            lines: [{ name: "قطن", number: "30", color: "أبيض", grams: 39 }],
          },
        },
        yarn,
      ),
    ).toThrow();
    expect(() =>
      h.run("record.correct", { reason: "غير مدعوم", signature }, batch),
    ).toThrow();
  });
  it("permits only own/assigned goal KPI reads and records a real second manager identity without planning write escalation", () => {
    const h = harness(),
      worker: OpActor = {
        id: 10,
        name: "عامل",
        role: "user",
        department: "rosso",
        isActive: 1,
      };
    const data = {
      goalType: "production",
      name: "جورب",
      size: "L",
      color: "أبيض",
      target: 10,
      assigneeId: worker.id,
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      signature,
      managerSignature: signature,
    };
    const { managerSignature: submittedImage, ...unsignedManagerData } = data;
    const goal = h.run("goal.save", unsignedManagerData, undefined, production);
    expect(goal.data.managerSignature).toBeUndefined();
    const peerManager = { ...production, id: 22, name: "مدير ثان" };
    expect(
      visibleState(h.state, peerManager).records.some((r) => r.id === goal.id),
    ).toBe(true);
    expect(permissionsFor(worker)).toContain("kpis");
    expect(permissionsFor(worker)).not.toContain("planning");
    expect(
      visibleState(h.state, worker).records.some((r) => r.id === goal.id),
    ).toBe(true);
    expect(
      visibleState(h.state, { ...worker, id: 11 }).records.some(
        (r) => r.id === goal.id,
      ),
    ).toBe(false);
    expect(() =>
      h.run("goal.save", { ...data, correctionReason: "تغيير" }, goal, worker),
    ).toThrow();
    expect(goal.data.managerSignatureActorId).toBeNull();
    expect(() =>
      h.run("goal.signManager", { signature }, goal, production),
    ).toThrow();
    const signed = h.run("goal.signManager", { signature }, goal, admin);
    expect(signed.data.signatureActorId).toBe(production.id);
    expect(signed.data.managerSignatureActorId).toBe(admin.id);
    expect(() =>
      h.run("goal.signManager", { signature }, goal, admin),
    ).toThrow();
  });
});
