import { describe, expect, it } from "vitest";
import { applyCommand, permissionsFor, visibleState } from "../shared/operations-engine";
import { EMPTY_OP_STATE, type OpActor, type OpCommand, type OpData, type OpRecord, type OpState } from "../shared/operations-model";
import { buildProductCatalog, canManageProductCosts, canManageProducts, legacyProductRecord, normalizeTechnicalProfile } from "../shared/operations-products";
import { operationsCommandSchema } from "../server/operations-router";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "أدمن تكلفة", role: "admin", isActive: 1 };
const store: OpActor = { id: 2, name: "مسؤول المستودع", role: "user", department: "warehouse", isActive: 1 };
const production: OpActor = { id: 3, name: "مدير الإنتاج", role: "manager", department: "production", isActive: 1 };
const reviewer: OpActor = { id: 4, name: "مدير التسويق", role: "manager", department: "sales", isActive: 1 };
const sales: OpActor = { id: 5, name: "مندوب", role: "user", department: "sales", isActive: 1 };
const staff = [admin, store, production, reviewer, sales];
const at = new Date("2026-12-19T16:00:00.000Z");
const composition = [{ name: "قطن ممشط", percentage: 70 }, { name: "نايلون", percentage: 30 }];
const basics = { name: "جورب التكلفة", size: "M", color: "أبيض", colorNumber: "001", type: "رياضي", yarnComposition: composition };
const components = [{ name: "قطن ممشط", grams: 12, unitPricePerKg: 25 }, { name: "نايلون", grams: 8, unitPricePerKg: 50 }];
const cost = () => ({ components: structuredClone(components), manufacturingCostPerPair: 0.3, signature });
const orderData = () => ({ ...basics, pairs: 24, source: "warehouse", customer: { name: "عميل معزول", phone: "0500000000" }, dueAt: "2026-12-22T11:30:00Z", attachments: [{ key: "private/operations/2/cost-design.pdf" }], signature });

function harness(catalog: OpRecord[] = []) {
  let state = EMPTY_OP_STATE(), seq = 0;
  const current = (record: OpRecord) => state.records.find(row => row.id === record.id)!;
  const execute = (command: OpCommand, actor = store) => {
    const result = applyCommand(state, command, actor, at, { staff, productionReceiverId: production.id, productCatalog: catalog });
    // Every step crosses a persistent JSON boundary: undefined cannot act as a hidden default.
    state = JSON.parse(JSON.stringify(result.state));
    return result;
  };
  const command = (action: string, data: OpData, record?: OpRecord): OpCommand => {
    const row = record ? current(record) ?? record : undefined;
    return { key: `cost-domain-${++seq}`, action, data, ...(row ? { id: row.id, version: row.version } : {}) };
  };
  const run = (action: string, data: OpData, record?: OpRecord, actor = store) => execute(command(action, data, record), actor).record!;
  return { current, execute, command, run, get state() { return state; } };
}
function product(h: ReturnType<typeof harness>) { return h.run("product.save", { ...basics, signature }); }
function finishSetup(h: ReturnType<typeof harness>) {
  const order = h.run("order.submit", orderData());
  h.run("order.approve", { signature }, order, reviewer);
  h.run("order.receive", { signature }, order, production);
  const machine = h.run("machine.save", { name: "COST-M" }, undefined, admin);
  const shift = h.run("shift.save", { name: "COST-S" }, undefined, admin);
  const start = () => h.run("batch.start", { orderId: order.id, machineId: machine.id, shiftId: shift.id, signature }, undefined, production);
  return { order, start };
}

describe("signed warehouse product.cost persistent domain", () => {
  it("saves computed SAR cost and explicit actor/time/signature, incrementing only the master version", () => {
    const h = harness(), master = product(h), previous = structuredClone(h.state);
    const command = h.command("product.cost", cost(), master);
    expect(operationsCommandSchema.parse(command)).toEqual(command);
    const result = h.execute(command);
    expect(result.record).toMatchObject({ id: master.id, kind: "product", status: "active", version: master.version + 1,
      data: { ...basics, costUpdatedAt: at.toISOString(), costUpdatedBy: store.id, costUpdatedByName: store.name, costSignature: signature,
        technicalProfile: { pairWeightGrams: 20, yarnCostPerPair: 0.7, totalCostPerPair: 1, currency: "SAR" } } });
    expect(result.record!.data.technicalProfile).toEqual(normalizeTechnicalProfile(components, 0.3));
    expect(h.state.events.slice(0, previous.events.length)).toEqual(previous.events);
    expect(h.state.events.at(-1)).toMatchObject({ action: "product.cost", actorId: store.id, actorName: store.name, signature, version: result.record!.version, snapshot: { _command: command } });
    expect(h.state.movements).toEqual(previous.movements);
    expect(h.state.records).toHaveLength(1);
    const saved = structuredClone(h.state);
    expect(h.execute(command).idempotent).toBe(true);
    expect(h.state).toEqual(saved);
    expect(() => h.execute({ ...command, data: { ...cost(), manufacturingCostPerPair: 9 } })).toThrow("مفتاح الإجراء");
    expect(() => h.execute({ ...command, key: "stale-cost-version" })).toThrow("تم تعديل السجل");
    expect(h.state).toEqual(saved);
  });

  it("permits warehouse defaults/aliases and configured warehouse access, not sales or explicit opt-outs", () => {
    for (const department of ["warehouse", "storage", "المستودع", "المستودعات", "التخزين"]) {
      for (const toolPermissions of [undefined, { operations_configured: true, sales: true }, '{"operations_configured":true,"sales":true,"orders":false}']) {
        const actor = { ...store, department, toolPermissions }, h = harness();
        expect(canManageProducts(actor)).toBe(true);
        expect(canManageProductCosts(actor)).toBe(true);
        const master = h.run("product.save", { ...basics, signature }, undefined, actor);
        expect(h.run("product.cost", cost(), master, actor).kind).toBe("product");
      }
    }
    for (const actor of [sales, { ...sales, allowedSections: ["warehouse", "orders", "production"] }, { ...production, role: "user" },
      { ...store, isActive: 0 }, { ...store, toolPermissions: { warehouse: false } },
      { ...store, toolPermissions: '{"operations_configured":true,"sales":true,"warehouse":false,"orders":true}' },
      { ...store, toolPermissions: { operations_configured: true, orders: true, sales: false } },
      { ...production, toolPermissions: { operations_configured: true, orders: false } }]) {
      const h = harness(), master = product(h), before = structuredClone(h.state);
      expect(canManageProductCosts(actor)).toBe(false);
      expect(canManageProducts(actor)).toBe(false);
      expect(() => h.run("product.cost", cost(), master, actor)).toThrow();
      expect(h.state).toEqual(before);
    }
    expect(permissionsFor({ ...store, toolPermissions: { warehouse: false } })).not.toContain("warehouse");
    for (const actor of [admin, production, { ...production, role: "supervisor" }]) {
      const h = harness(), master = product(h);
      expect(canManageProductCosts(actor)).toBe(true);
      expect(h.run("product.cost", cost(), master, actor).kind).toBe("product");
    }
  });

  it("revalidates permission on an idempotent cost retry", () => {
    const h = harness(), master = product(h), command = h.command("product.cost", cost(), master);
    h.execute(command);
    const before = structuredClone(h.state);
    expect(() => h.execute(command, { ...store, toolPermissions: { warehouse: false } })).toThrow();
    expect(h.state).toEqual(before);
  });

  it.each([null, 0])("keeps missing rates/manufacturing null but honors explicit zero (%s)", rate => {
    const h = harness(), master = product(h);
    const saved = h.run("product.cost", { components: components.map(row => ({ ...row, unitPricePerKg: rate })), manufacturingCostPerPair: rate, signature }, master);
    expect(saved.data.technicalProfile.yarnCostPerPair).toBe(rate);
    expect(saved.data.technicalProfile.totalCostPerPair).toBe(rate);
  });

  it("accepts an explicit zero for a non-required technical component without fabricating missing rates", () => {
    const h = harness(), master = product(h);
    const state: OpState = structuredClone(h.state);
    state.records[0].data.technicalProfile = normalizeTechnicalProfile([...components, { name: "مكوّن تاريخي", grams: 0 }]);
    const command = h.command("product.cost", { ...cost(), components: [...components, { name: "مكوّن تاريخي", grams: 0, unitPricePerKg: null }] }, master);
    expect(applyCommand(state, command, store, at).record!.data.technicalProfile.totalCostPerPair).toBe(1);
  });

  it("rejects missing/negative/duplicate grams, missing required types, invalid rates and identity/total injection atomically", () => {
    const h = harness(), master = product(h);
    const invalid: OpData[] = [
      { ...cost(), name: "هوية بديلة" }, { ...cost(), productId: master.id }, { ...cost(), productVersion: master.version },
      { ...cost(), technicalProfile: {} }, { ...cost(), pairWeightGrams: 999 }, { ...cost(), totalCostPerPair: 1 }, { ...cost(), costUpdatedBy: 99 },
      { ...cost(), signature: "" }, { ...cost(), signature: "invalid" }, { ...cost(), signature: undefined },
      { ...cost(), components: [] }, { ...cost(), components: [components[0]] },
      { ...cost(), components: [components[0], components[0]] },
      { ...cost(), components: [{ name: components[0].name, unitPricePerKg: 10 }, components[1]] },
      { ...cost(), components: [{ ...components[0], grams: null }, components[1]] },
      { ...cost(), components: [{ ...components[0], grams: 0 }, components[1]] },
      { ...cost(), components: [{ ...components[0], grams: -1 }, components[1]] },
      { ...cost(), components: [{ ...components[0], unitPricePerKg: undefined }, components[1]] },
      { ...cost(), components: [{ ...components[0], unitPricePerKg: -1 }, components[1]] },
      { ...cost(), components: [{ ...components[0], total: 4 }, components[1]] },
      { ...cost(), manufacturingCostPerPair: undefined }, { ...cost(), manufacturingCostPerPair: -1 },
      { ...cost(), components: [...components, { name: "بامبو", grams: 3, unitPricePerKg: 10 }] },
    ];
    for (const data of invalid) {
      const before = structuredClone(h.state);
      expect(() => h.run("product.cost", data, master)).toThrow();
      expect(h.state).toEqual(before);
    }
    expect(() => h.run("product.cost", cost())).toThrow();
    expect(operationsCommandSchema.safeParse({ key: "missing-id", action: "product.cost", data: cost() }).success).toBe(false);
  });

  it("freezes observed gram names/values on later pricing, including explicit zeros and extra historical components", () => {
    const h = harness(), master = product(h);
    const saved = h.run("product.cost", cost(), master);
    const before = structuredClone(h.state);
    for (const changed of [components.map(row => ({ ...row, grams: row.grams + 1 })), [components[0]], [...components].reverse().map(row => ({ ...row, grams: row.grams / 2 }))]) {
      expect(() => h.run("product.cost", { ...cost(), components: changed }, saved)).toThrow();
      expect(h.state).toEqual(before);
    }
    const repriced = h.run("product.cost", { ...cost(), components: [...components].reverse().map(row => ({ ...row, unitPricePerKg: 0 })), manufacturingCostPerPair: 0 }, saved);
    expect(repriced.data.technicalProfile.totalCostPerPair).toBe(0);
    expect(repriced.data.technicalProfile.pairWeightGrams).toBe(20);
  });

  it("does not reuse an old composition's weights; a signed composition change requires new explicit weights", () => {
    const h = harness(), master = product(h);
    h.run("product.cost", cost(), master);
    const changed = h.run("product.save", { ...basics, yarnComposition: [{ name: "بامبو", percentage: 100 }], signature }, master);
    expect(changed.data.technicalProfile).toBeUndefined();
    const before = structuredClone(h.state);
    expect(() => h.run("product.cost", cost(), changed)).toThrow();
    expect(h.state).toEqual(before);
    expect(h.run("product.cost", { components: [{ name: "بامبو", grams: 18, unitPricePerKg: null }], manufacturingCostPerPair: null, signature }, changed).data.technicalProfile.pairWeightGrams).toBe(18);
  });

  it.each(["record.disable", "record.delete"])("rejects a new cost command after %s without changing the ledger", action => {
    const h = harness(), master = product(h);
    const blocked = h.run(action, { reason: "إيقاف اختباري", signature }, master, admin);
    const before = structuredClone(h.state);
    expect(() => h.run("product.cost", cost(), blocked)).toThrow(/معطل|محذوف/);
    expect(h.state).toEqual(before);
  });

  it("materializes only the legacy data.productId/productVersion path, once, without modifying the source", () => {
    const legacy = legacyProductRecord({ id: 7, ...basics, technicalProfile: normalizeTechnicalProfile(components) });
    const source = structuredClone(legacy), h = harness([legacy]);
    const command = h.command("product.cost", { ...cost(), productId: legacy.id, productVersion: 1 });
    expect(operationsCommandSchema.safeParse(command).success).toBe(true);
    expect(operationsCommandSchema.safeParse({ ...command, id: legacy.id, version: 1 }).success).toBe(false);
    const result = h.execute(command);
    expect(result.record).toMatchObject({ kind: "product", data: { legacyProductId: 7, costUpdatedBy: store.id } });
    expect(result.record!.id).toMatch(/^op-\d+-\d+$/);
    expect(buildProductCatalog(h.state.records, [legacy])).toEqual([result.record]);
    expect(h.execute(command).idempotent).toBe(true);
    expect(() => h.run("product.cost", command.data)).toThrow();
    expect(h.state.records).toHaveLength(1);
    expect(legacy).toEqual(source);
    const incomplete = legacyProductRecord({ id: 8, name: "قديم بلا أوزان أو تركيبة" });
    expect(() => harness([incomplete]).run("product.cost", { ...cost(), productId: incomplete.id, productVersion: 1 })).toThrow("تركيبة المنتج");
  });

  it("shows manual order products and latest production profile in warehouse state without rewriting historical snapshots", () => {
    const h = harness(), flow = finishSetup(h), batch = flow.start();
    const beforeOrder = structuredClone(h.current(flow.order)), beforeBatchSnapshot = structuredClone(batch.data.productSnapshot);
    const master = h.state.records.find(row => row.id === batch.data.productId)!;
    expect(visibleState(h.state, store).records.find(row => row.id === master.id)).toEqual(master);
    const finished = h.run("batch.finish", { ...cost(), firstPairs: 24, secondPairs: 0, needles: 0, yarnUsedGrams: 480, wasteGrams: 0 }, batch, production);
    const latest = h.current(master);
    expect(visibleState(h.state, store).records.find(row => row.id === master.id)!.data.technicalProfile).toEqual(finished.data.technicalProfile);
    expect(buildProductCatalog(h.state.records).find(row => row.id === master.id)!.data.technicalProfile).toEqual(finished.data.technicalProfile);
    const savedBatch = structuredClone(h.current(batch));
    h.run("product.cost", { ...cost(), manufacturingCostPerPair: 0 }, latest);
    expect(h.current(batch)).toEqual(savedBatch);
    expect(h.current(batch).data.productSnapshot).toEqual(beforeBatchSnapshot);
    expect(h.current(flow.order)).toEqual(beforeOrder);
    expect(h.state.movements).toEqual([]);
  });
});
