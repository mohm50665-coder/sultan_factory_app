import { describe, expect, it } from "vitest";
import { applyCommand, visibleState } from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpCommand,
  type OpData,
  type OpRecord,
  type OpState,
} from "../shared/operations-model";
import {
  buildProductCatalog,
  canManageProducts,
  legacyProductRecord,
  normalizeTechnicalProfile,
  sameYarnComposition,
} from "../shared/operations-products";
import { orderReceiptIsCurrent } from "../shared/operations-order-receipt";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = {
  id: 1,
  name: "مدير النظام",
  role: "admin",
  isActive: 1,
};
const director: OpActor = {
  id: 2,
  name: "مدير الإنتاج",
  role: "manager",
  department: "production",
  isActive: 1,
};
const salesman: OpActor = {
  id: 3,
  name: "المندوب",
  role: "user",
  department: "sales",
  isActive: 1,
};
const now = new Date("2026-12-15T10:00:00Z");
const composition = [{ name: "قطن ممشط", percentage: 100 }];
const basics = () => ({
  name: "جورب",
  size: "L",
  color: "أبيض",
  colorNumber: "001",
  type: "رياضي",
  yarnComposition: structuredClone(composition),
});
const orderData = () => ({
  ...basics(),
  pairs: 1,
  source: "warehouse",
  customer: { name: "عميل", phone: "0500000000" },
  dueAt: "2026-12-20T11:30:00.000Z",
  attachments: [{ key: "private/operations/1/design.pdf" }],
  signature,
});
const finishData = () => ({
  firstPairs: 1,
  secondPairs: 0,
  needles: 0,
  yarnUsedGrams: 100,
  wasteGrams: 1,
  components: [{ name: "قطن ممشط", grams: 20 }],
  signature,
});

function harness(initial = EMPTY_OP_STATE(), catalog: OpRecord[] = []) {
  let state = initial,
    sequence = initial.events.length;
  const current = (record: OpRecord) =>
    state.records.find((row) => row.id === record.id)!;
  const execute = (command: OpCommand, actor = admin) => {
    const result = applyCommand(state, command, actor, now, {
      productionReceiverId: director.id,
      productCatalog: catalog,
      staff: [admin, director],
    });
    state = result.state;
    return result;
  };
  const run = (
    action: string,
    data: OpData = {},
    record?: OpRecord,
    actor = admin,
  ) => {
    const row = record ? (current(record) ?? record) : undefined;
    return execute(
      {
        key: `products-${++sequence}`,
        action,
        data,
        ...(row ? { id: row.id, version: row.version } : {}),
      },
      actor,
    ).record!;
  };
  return {
    run,
    execute,
    current,
    get state() {
      return state;
    },
  };
}
function sentOrder(h: ReturnType<typeof harness>, data: OpData = {}) {
  return h.run("order.submit", { ...orderData(), ...data });
}
function batchSetup(
  h: ReturnType<typeof harness>,
  order = sentOrder(h),
  receive = true,
) {
  const machine = h.run("machine.save", {
    name: `M-${h.state.records.length}`,
  });
  const shift = h.run("shift.save", { name: `S-${h.state.records.length}` });
  if (receive) h.run("order.receive", { signature }, order, director);
  return {
    order,
    start: () =>
      h.run(
        "batch.start",
        {
          orderId: order.id,
          machineId: machine.id,
          shiftId: shift.id,
          signature,
        },
        undefined,
        director,
      ),
  };
}
const productOf = (h: ReturnType<typeof harness>, order: OpRecord) =>
  h.state.records.find((row) => row.id === order.data.productId)!;

describe("unified operations product basics", () => {
  it("automatically saves privileged new order specifications and reuses the same identity on the next order", () => {
    const h = harness();
    const first = h.run("order.save", orderData(), undefined, director);
    const product = productOf(h, first);
    expect(product.kind).toBe("product");
    expect(product.status).toBe("active");
    expect(product.data.technicalSpecifications).toBe("قطن ممشط 100%");
    expect(first.data.productSnapshot).toMatchObject({
      id: product.id,
      version: product.version,
      ...basics(),
    });
    const second = h.run("order.save", orderData(), undefined, director);
    expect(second.data.productId).toBe(product.id);
    expect(
      h.state.records.filter((row) => row.kind === "product"),
    ).toHaveLength(1);
    expect(second.data.productVersion).toBe(2);
    expect(h.state.movements).toEqual([]);
  });

  it("materializes legacy maintenance via the protected RPC payload instead of a virtual command id", () => {
    const legacy = legacyProductRecord({
      id: 19,
      name: "جورب",
      size: "L",
      color: "أبيض",
    });
    const h = harness(EMPTY_OP_STATE(), [legacy]);
    const saved = h.run("product.save", {
      ...basics(),
      productId: legacy.id,
      productVersion: 1,
      signature,
    });
    expect(saved.id).toMatch(/^op-/);
    expect(saved.data.legacyProductId).toBe(19);
    expect(buildProductCatalog(h.state.records, [legacy])).toHaveLength(1);
  });
  it("supports explicitly clearing a linked product when editing into a privileged variant", () => {
    const h = harness();
    const old = sentOrder(h);
    const changed = h.run(
      "order.submit",
      {
        ...orderData(),
        name: "متغير جديد",
        productId: null,
        productVersion: null,
      },
      old,
    );
    expect(changed.data.productId).not.toBe(old.data.productId);
    expect(
      h.state.records.filter((row) => row.kind === "product"),
    ).toHaveLength(2);
  });
  it("permits a nonprivileged order selecting an existing product with its optimistic version", () => {
    const h = harness();
    const master = h.run(
      "product.save",
      { ...basics(), signature },
      undefined,
      director,
    );
    const order = h.run(
      "order.save",
      { ...orderData(), productId: master.id, productVersion: master.version },
      undefined,
      salesman,
    );
    expect(order.data.productId).toBe(master.id);
    expect(order.data.productVersion).toBe(master.version + 1);
    expect(order.data.productSnapshot.version).toBe(order.data.productVersion);
    expect(
      visibleState(h.state, salesman).records.some(
        (row) => row.id === master.id,
      ),
    ).toBe(true);
  });

  it("requires explicit versions on selected products and rejects stale selections without mutating input", () => {
    const h = harness();
    const master = h.run("product.save", { ...basics(), signature });
    for (const productVersion of [undefined, 0, "1", 2]) {
      const before = structuredClone(h.state);
      expect(() =>
        h.run("order.save", {
          ...orderData(),
          productId: master.id,
          productVersion,
        }),
      ).toThrow("تم تعديل المنتج");
      expect(h.state).toEqual(before);
    }
    h.run("product.save", { ...basics(), signature }, master);
    expect(() =>
      h.run("order.save", {
        ...orderData(),
        productId: master.id,
        productVersion: master.version,
      }),
    ).toThrow("تم تعديل المنتج");
    expect(() => h.run("product.save", { ...basics(), signature })).toThrow(
      "موجود بالفعل",
    );
    expect(() =>
      h.execute({
        key: "stale-delete",
        action: "product.delete",
        id: master.id,
        version: master.version,
        data: { signature, reason: "إيقاف" },
      }),
    ).toThrow("تم تعديل السجل");
  });

  it("rejects new products and product master maintenance by ordinary staff", () => {
    const h = harness();
    for (const actor of [
      salesman,
      { ...director, role: "user" },
      { ...director, isActive: 0 },
    ]) {
      expect(canManageProducts(actor)).toBe(false);
      expect(() =>
        h.run("product.save", { ...basics(), signature }, undefined, actor),
      ).toThrow();
      expect(() =>
        h.run("order.save", orderData(), undefined, actor),
      ).toThrow();
    }
    expect(canManageProducts({ ...director, role: "supervisor" })).toBe(true);
    expect(() => h.run("product.save", basics())).toThrow("التوقيع");
  });

  it.each(["name", "size", "color", "colorNumber", "type"])(
    "creates a privileged %s variant instead of silently changing an existing identity",
    (field) => {
      const h = harness();
      const original = h.run("product.save", { ...basics(), signature });
      const changed = {
        ...orderData(),
        productId: original.id,
        productVersion: original.version,
        [field]: field === "type" ? "شتوي" : "variant",
      };
      expect(() => h.run("order.save", changed, undefined, salesman)).toThrow(
        "تغيير هوية المنتج",
      );
      const order = h.run("order.save", changed, undefined, director);
      expect(order.data.productId).not.toBe(original.id);
      expect(h.current(original)).toEqual(original);
      expect(
        h.state.records.filter((row) => row.kind === "product"),
      ).toHaveLength(2);
    },
  );

  it("materializes legacy selection into v2 without changing the legacy source and completes missing basics", () => {
    const legacy = legacyProductRecord({
      id: 7,
      name: "جورب",
      size: "L",
      color: "أبيض",
      yarnDetails: { yarnCotton: 15, yarnNylon: 5 },
    });
    const before = structuredClone(legacy);
    const h = harness(EMPTY_OP_STATE(), [legacy]);
    const order = h.run(
      "order.save",
      { ...orderData(), productId: legacy.id, productVersion: 1 },
      undefined,
      salesman,
    );
    const master = productOf(h, order);
    expect(master.id).not.toBe(legacy.id);
    expect(master.data).toMatchObject({
      legacyProductId: 7,
      ...basics(),
      technicalProfile: { pairWeightGrams: 20, yarnCostPerPair: null },
    });
    expect(master.data.technicalProfile.components).toEqual(
      expect.arrayContaining([
        { name: "قطن", grams: 15, unitPricePerKg: null },
        { name: "نايلون", grams: 5, unitPricePerKg: null },
      ]),
    );
    expect(
      master.data.technicalProfile.components[0].percentage,
    ).toBeUndefined();
    expect(h.state.records.some((row) => row.id === legacy.id)).toBe(false);
    expect(legacy).toEqual(before);
    expect(buildProductCatalog(h.state.records, [legacy])).toEqual([master]);
  });

  it("does not fabricate composition, product type, color number, or gram weights for incomplete legacy products", () => {
    const legacy = legacyProductRecord({
      id: 8,
      name: "جورب",
      size: "L",
      color: "أبيض",
      weightGrams: 30,
    });
    expect(legacy.data.type).toBeUndefined();
    expect(legacy.data.colorNumber).toBeUndefined();
    expect(legacy.data.yarnComposition).toBeUndefined();
    expect(legacy.data.technicalProfile).toBeUndefined();
    const h = harness(EMPTY_OP_STATE(), [legacy]);
    expect(() =>
      h.run("order.save", {
        ...orderData(),
        productId: legacy.id,
        productVersion: 1,
        yarnComposition: [{ name: "قطن ممشط", percentage: 99 }],
      }),
    ).toThrow("100%");
  });

  it("preserves profile for unchanged composition and invalidates it when composition changes", () => {
    const h = harness();
    const { order, start } = batchSetup(h);
    const batch = start();
    h.run("batch.finish", finishData(), batch, director);
    let master = productOf(h, order);
    const historical = structuredClone(h.current(order).data.productSnapshot);
    master = h.run("product.save", { ...basics(), signature }, master);
    expect(master.data.technicalProfile.pairWeightGrams).toBe(20);
    master = h.run(
      "product.save",
      {
        ...basics(),
        yarnComposition: [{ name: "بامبو", percentage: 100 }],
        signature,
      },
      master,
    );
    expect(master.data.technicalProfile).toBeUndefined();
    expect(h.current(order).data.productSnapshot).toEqual(historical);
    expect(
      sameYarnComposition(composition, [
        { name: "قطن ممشط", percentage: "100" },
      ]),
    ).toBe(true);
  });

  it("admin disables a referenced product with reason/signature, preserving snapshots and blocking descendant operations", () => {
    const legacy = legacyProductRecord({ id: 9, ...basics() });
    const h = harness(EMPTY_OP_STATE(), [legacy]);
    const order = sentOrder(h, { productId: legacy.id, productVersion: 1 });
    const master = productOf(h, order);
    const snapshot = structuredClone(order.data.productSnapshot);
    expect(() => h.run("record.disable", { signature }, master)).toThrow(
      "سبب الإجراء الإداري",
    );
    expect(() =>
      h.run("product.delete", { signature, reason: "إيقاف" }, master, salesman),
    ).toThrow();
    expect(() =>
      h.run("product.delete", { signature, reason: "تجاوز" }, master),
    ).toThrow("الإدارة الموحدة");
    expect(() =>
      h.run("record.delete", { signature, reason: "مرتبط" }, master),
    ).toThrow(order.reference);
    const disabled = h.run(
      "record.disable",
      { signature, reason: "إيقاف" },
      master,
    );
    expect(disabled).toMatchObject({
      status: "active",
      version: master.version + 1,
      data: {
        adminLifecycle: { state: "disabled", reason: "إيقاف", signature },
      },
    });
    expect(buildProductCatalog(h.state.records, [legacy])).toEqual([]);
    expect(h.current(order).data.productSnapshot).toEqual(snapshot);
    expect(h.state.movements).toEqual([]);
    expect(() =>
      h.run("order.save", {
        ...orderData(),
        productId: disabled.id,
        productVersion: disabled.version,
      }),
    ).toThrow("معطل");
    expect(() => batchSetup(h, order).start()).toThrow("معطل");
    expect(h.current(disabled)).toEqual(disabled);
  });

  it("requires materializing a legacy reference before admin lifecycle deletion and never changes the source", () => {
    const legacy = legacyProductRecord({
      id: 10,
      name: "جورب",
      size: "L",
      color: "أبيض",
    });
    const h = harness(EMPTY_OP_STATE(), [legacy]);
    expect(() =>
      h.run("product.delete", { reason: "مكرر", signature }, legacy),
    ).toThrow("الإدارة الموحدة");
    const saved = h.run("product.save", {
      ...basics(),
      productId: legacy.id,
      productVersion: 1,
      signature,
    });
    const deleted = h.run(
      "record.delete",
      { reason: "مكرر", signature },
      saved,
    );
    expect(deleted.id).not.toBe(legacy.id);
    expect(deleted.status).toBe("active");
    expect(deleted.data.adminLifecycle.state).toBe("deleted");
    expect(deleted.data.legacyProductId).toBe(10);
    expect(buildProductCatalog(h.state.records, [legacy])).toEqual([]);
    expect(legacy.status).toBe("active");
  });
});

describe("production technical profiles and costs", () => {
  it("computes weight and actual costs and snapshots the new profile on the next order and batch", () => {
    const h = harness();
    const { order, start } = batchSetup(h);
    const batch = start();
    const oldOrder = structuredClone(h.current(order));
    const oldBatchSnapshot = structuredClone(batch.data.productSnapshot);
    const oldEvents = structuredClone(h.state.events);
    const finished = h.run(
      "batch.finish",
      {
        ...finishData(),
        components: [
          { name: "قطن ممشط", grams: 20, unitPricePerKg: 25 },
          { name: "نايلون", grams: 10, unitPricePerKg: 40 },
        ],
        manufacturingCostPerPair: 0,
      },
      batch,
      director,
    );
    expect(finished.data.pairWeightGrams).toBe(30);
    expect(finished.data.technicalProfile).toMatchObject({
      pairWeightGrams: 30,
      manufacturingCostPerPair: 0,
      yarnCostPerPair: 0.9,
      totalCostPerPair: 0.9,
      currency: "SAR",
    });
    expect(finished.data.components[0].percentage).toBeCloseTo(200 / 3);
    expect(finished.data.costing.yarnCostPerPair).toBe(0.9);
    expect(finished.data.productSnapshot).toEqual(oldBatchSnapshot);
    expect(h.current(order)).toEqual(oldOrder);
    expect(h.state.events.slice(0, oldEvents.length)).toEqual(oldEvents);
    const master = productOf(h, order);
    expect(master.data.technicalRevision).toBe(1);
    const next = sentOrder(h, {
      productId: master.id,
      productVersion: master.version,
    });
    expect(next.data.productSnapshot.technicalProfile).toEqual(
      finished.data.technicalProfile,
    );
    const nextBatch = batchSetup(h, next).start();
    expect(nextBatch.data.technicalProfile).toEqual(
      finished.data.technicalProfile,
    );
    expect(nextBatch.data.technicalProductVersion).toBe(
      productOf(h, next).version,
    );
    expect(h.state.movements).toEqual([]);
  });

  it("hydrates batch profile from the current compatible product even when the historical order snapshot predates it", () => {
    const h = harness();
    const setup = batchSetup(h);
    const historicalOrder = sentOrder(h);
    const first = setup.start();
    h.run(
      "batch.finish",
      {
        ...finishData(),
        manufacturingCostPerPair: 2,
        components: [{ name: "قطن ممشط", grams: 10, unitPricePerKg: 100 }],
      },
      first,
      director,
    );
    const second = batchSetup(h, historicalOrder).start();
    expect(second.data.technicalProfile.totalCostPerPair).toBe(3);
    expect(second.data.productSnapshot.version).toBe(
      productOf(h, setup.order).version,
    );
    expect(
      h.current(setup.order).data.productSnapshot.technicalProfile,
    ).toBeUndefined();
  });

  it.each([
    {
      components: [{ name: "قطن ممشط", grams: 20 }],
      manufacturing: undefined,
      yarn: null,
      total: null,
    },
    {
      components: [{ name: "قطن ممشط", grams: 20, unitPricePerKg: 25 }],
      manufacturing: undefined,
      yarn: 0.5,
      total: null,
    },
    {
      components: [
        { name: "قطن ممشط", grams: 20 },
        { name: "بامبو", grams: 10, unitPricePerKg: 10 },
      ],
      manufacturing: 1,
      yarn: null,
      total: null,
    },
    {
      components: [{ name: "قطن ممشط", grams: 20, unitPricePerKg: 0 }],
      manufacturing: 0,
      yarn: 0,
      total: 0,
    },
    {
      components: [
        { name: "قطن ممشط", grams: 20, unitPricePerKg: 25 },
        { name: "بامبو", grams: 0 },
      ],
      manufacturing: 2,
      yarn: 0.5,
      total: 2.5,
    },
  ])(
    "keeps missing costs null and respects explicit zero: $yarn / $total",
    ({ components, manufacturing, yarn, total }) => {
      const profile = normalizeTechnicalProfile(components, manufacturing);
      expect(profile.yarnCostPerPair).toBe(yarn);
      expect(profile.totalCostPerPair).toBe(total);
      expect(profile.manufacturingCostPerPair).toBe(manufacturing ?? null);
    },
  );

  it.each([-1, NaN, Infinity, "25"])(
    "rejects invalid component rate %s",
    (rate) => {
      expect(() =>
        normalizeTechnicalProfile([
          { name: "قطن ممشط", grams: 20, unitPricePerKg: rate },
        ]),
      ).toThrow();
      expect(() =>
        normalizeTechnicalProfile([{ name: "قطن ممشط", grams: 20 }], rate),
      ).toThrow();
    },
  );

  it("fails optimistic concurrent technical overwrites atomically and permits correction by the same batch", () => {
    const h = harness();
    const { start } = batchSetup(h);
    const concurrentSetup = batchSetup(h);
    const first = start(),
      concurrent = concurrentSetup.start();
    h.run("batch.finish", finishData(), first, director);
    const before = structuredClone(h.state);
    expect(() =>
      h.run(
        "batch.finish",
        { ...finishData(), components: [{ name: "قطن ممشط", grams: 21 }] },
        concurrent,
        director,
      ),
    ).toThrow("المواصفات الفنية");
    expect(h.state).toEqual(before);
    const correction = h.run(
      "batch.finish",
      { ...finishData(), components: [{ name: "قطن ممشط", grams: 22 }] },
      first,
      director,
    );
    expect(correction.data.technicalProfile.pairWeightGrams).toBe(22);
  });

  it.each([
    { components: [] },
    { components: [{ name: "قطن ممشط", grams: 0 }] },
  ])(
    "does not overwrite a saved profile or conflict on an empty/all-zero gram result",
    ({ components }) => {
      const h = harness();
      const { order, start } = batchSetup(h);
      const emptySetup = batchSetup(h);
      const weighted = start(),
        empty = emptySetup.start();
      h.run("batch.finish", finishData(), weighted, director);
      const master = structuredClone(productOf(h, order));
      const finished = h.run(
        "batch.finish",
        { ...finishData(), components },
        empty,
        director,
      );
      expect(finished.data.pairWeightGrams).toBe(0);
      expect(finished.data.technicalProfile).toBeUndefined();
      expect(finished.data.costing.yarnCostPerPair).toBeNull();
      expect(productOf(h, order)).toEqual(master);
    },
  );

  it("does not update an incompatible changed master and keeps batch snapshots immutable", () => {
    const h = harness();
    const { order, start } = batchSetup(h);
    const batch = start(),
      snapshot = structuredClone(batch.data.productSnapshot);
    const master = h.run(
      "product.save",
      {
        ...basics(),
        yarnComposition: [{ name: "بامبو", percentage: 100 }],
        signature,
      },
      productOf(h, order),
    );
    const finished = h.run("batch.finish", finishData(), batch, director);
    expect(finished.data.technicalProfile.pairWeightGrams).toBe(20);
    expect(finished.data.productSnapshot).toEqual(snapshot);
    expect(h.current(master)).toEqual(master);
  });
});

describe("mandatory production director receipt", () => {
  it("lets only the assigned director complete an older unlinked order without inventing composition", () => {
    const seed = harness();
    const order = sentOrder(seed);
    const initial: OpState = structuredClone(seed.state);
    initial.records = initial.records.filter((row) => row.kind !== "product");
    const old = initial.records.find((row) => row.id === order.id)!;
    for (const field of [
      "productId",
      "productVersion",
      "productSnapshot",
      "yarnComposition",
      "technicalSpecifications",
    ])
      delete old.data[field];
    const h = harness(initial);
    const received = h.run(
      "order.receive",
      { signature, yarnComposition: composition },
      old,
      director,
    );
    expect(received.data.productId).toBeTruthy();
    expect(received.data.productSnapshot.yarnComposition).toEqual(composition);
    const batch = batchSetup(h, received, false).start();
    h.run("batch.finish", finishData(), batch, director);
    expect(productOf(h, received).data.technicalProfile.pairWeightGrams).toBe(
      20,
    );

    const uncompleted = harness(initial);
    const receipt = uncompleted.run(
      "order.receive",
      { signature },
      old,
      director,
    );
    expect(receipt.data.yarnComposition).toBeUndefined();
    const unavailable = batchSetup(uncompleted, receipt, false).start();
    expect(() =>
      uncompleted.run("batch.finish", finishData(), unavailable, director),
    ).toThrow("استكمل مواصفات المنتج");
  });

  it("rejects batch start before explicit assigned receipt, including admin starts", () => {
    const h = harness();
    const { order, start } = batchSetup(h, sentOrder(h), false);
    expect(order.status).toBe("sent");
    expect(() => start()).toThrow("استلام أمر الإنتاج");
    const machine = h.state.records.find((row) => row.kind === "machine")!;
    const shift = h.state.records.find((row) => row.kind === "shift")!;
    expect(() =>
      h.run("batch.start", {
        orderId: order.id,
        machineId: machine.id,
        shiftId: shift.id,
        signature,
      }),
    ).toThrow("استلام أمر الإنتاج");
    h.run("order.receive", { signature }, order, director);
    expect(start().status).toBe("running");
  });

  it("accepts only the active assigned director or assigned admin, not a visible inbox or ordinary worker", () => {
    const h = harness();
    const order = sentOrder(h);
    for (const actor of [
      admin,
      salesman,
      { ...director, id: 4 },
      { ...director, role: "user" },
      { ...director, isActive: 0 },
    ])
      expect(() =>
        h.run("order.receive", { signature }, order, actor),
      ).toThrow();
    expect(() => h.run("order.receive", {}, order, director)).toThrow(
      "التوقيع",
    );
    const assignedAdmin = sentOrder(h, { receiverId: admin.id });
    expect(
      h.run("order.receive", { signature }, assignedAdmin).data.receivedBy,
    ).toBe(admin.id);
  });

  it("records signed receipt version and actor without changing sent status and retries the same command idempotently", () => {
    const h = harness();
    const order = sentOrder(h);
    const command: OpCommand = {
      key: "receipt-key",
      action: "order.receive",
      id: order.id,
      version: order.version,
      data: { signature, receivedBy: 999, receivedVersion: 999 },
    };
    const result = h.execute(command, director);
    const receipt = result.record!;
    expect(receipt.status).toBe("sent");
    expect(receipt.data).toMatchObject({
      receivedBy: director.id,
      receivedByName: director.name,
      receivedVersion: receipt.version,
      receivedSendCount: 1,
      receiveSignature: signature,
    });
    expect(h.execute(command, director).idempotent).toBe(true);
    expect(() =>
      h.run("order.receive", { signature }, receipt, director),
    ).toThrow("بالفعل");
    expect(() =>
      h.execute({ ...command, key: "stale-receipt" }, director),
    ).toThrow("تم تعديل السجل");
  });

  it("invalidates current receipt on resend/save, preserves old events, and permits receiving a new dispatch", () => {
    const h = harness();
    const order = sentOrder(h);
    h.run("order.receive", { signature }, order, director);
    const receiptEvent = structuredClone(
      h.state.events.find((event) => event.action === "order.receive")!,
    );
    const resent = h.run("order.send", { signature }, order);
    expect(resent.data.sendCount).toBe(2);
    expect(resent.data.receivedAt).toBeUndefined();
    expect(orderReceiptIsCurrent(resent)).toBe(false);
    h.run("order.receive", { signature }, resent, director);
    const saved = h.run("order.save", { ...orderData(), pairs: 101 }, resent);
    for (const field of [
      "receivedAt",
      "receivedBy",
      "receivedByName",
      "receivedVersion",
      "receiveSignature",
      "receivedSendCount",
    ])
      expect(saved.data[field]).toBeUndefined();
    expect(
      h.state.events.find((event) => event.id === receiptEvent.id),
    ).toEqual(receiptEvent);
    expect(orderReceiptIsCurrent(saved)).toBe(false);
    expect(() =>
      h.run("order.receive", { signature }, saved, director),
    ).toThrow("أعد إرسال");
    const newDispatch = h.run("order.send", { signature }, saved);
    expect(
      h.run("order.receive", { signature }, newDispatch, director).data
        .receivedSendCount,
    ).toBe(3);
  });

  it("keeps receipt current after stock-progress version changes and derives batch identity without client fields", () => {
    const h = harness();
    const setup = batchSetup(h);
    const order = h.current(setup.order);
    const originalVersion = order.data.receivedVersion;
    order.version += 1;
    order.data.storedPairs = 1;
    expect(order.data.receivedVersion).toBe(originalVersion);
    expect(orderReceiptIsCurrent(order)).toBe(true);
    const batch = setup.start();
    expect(batch.data).toMatchObject({
      ...basics(),
      orderId: order.id,
      orderNumber: order.reference,
      productId: order.data.productId,
    });
    const machine = h.state.records.find((row) => row.kind === "machine")!;
    const shift = h.state.records.find((row) => row.kind === "shift")!;
    expect(() =>
      h.run(
        "batch.start",
        {
          orderId: order.id,
          machineId: machine.id,
          shiftId: shift.id,
          signature,
          colorNumber: "wrong",
        },
        undefined,
        director,
      ),
    ).toThrow("لا تطابق");
  });

  it("rejects edits and resends after any batch or sent yarn effect", () => {
    const h = harness();
    const { order, start } = batchSetup(h);
    start();
    expect(() => h.run("order.send", { signature }, order)).toThrow(
      "آثار إنتاج أو صرف",
    );
    expect(() => h.run("order.save", orderData(), order)).toThrow(
      "آثار إنتاج أو صرف",
    );
    const other = sentOrder(h);
    h.run("order.receive", { signature }, other, director);
    const yarn = h.run(
      "yarn.save",
      {
        warehouseManagerId: admin.id,
        notes: "طلب",
        productionOrderId: other.id,
        lines: [{ name: "قطن", number: "30", color: "أبيض", grams: 10 }],
        signature,
      },
      undefined,
      director,
    );
    h.run("yarn.send", { notes: "إرسال", signature }, yarn, director);
    expect(() => h.run("order.send", { signature }, other)).toThrow(
      "آثار إنتاج أو صرف",
    );
    expect(() => h.run("order.submit", orderData(), other)).toThrow(
      "آثار إنتاج أو صرف",
    );
  });
});
