import { describe, expect, it } from "vitest";
import { applyCommand } from "../shared/operations-engine";
import {
  productionOrderUnallocatedPairs,
  validateMachineAllocations,
} from "../shared/operations-production-allocation";
import { EMPTY_OP_STATE, type OpActor, type OpCommand, type OpData, type OpRecord } from "../shared/operations-model";
import { calculateProductionYarnUsage } from "../shared/operations-production-calculations";
import { getYarnCustodyBalance } from "../shared/operations-yarn-custody";

const at = new Date("2026-12-20T07:00:00Z");
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const managerSignature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M2 18 L18 2"/></svg>')}`;
const actor: OpActor = { id: 1, name: "أدمن معزول", role: "admin", isActive: 1 };
const rosso: OpActor = { id: 2, name: "روسو", role: "user", department: "rosso", isActive: 1 };
const sales: OpActor = { id: 3, name: "مندوب", role: "user", department: "sales", isActive: 1 };
const reviewer: OpActor = { id: 4, name: "مدير تسويق مستقل", role: "manager", department: "marketing", isActive: 1 };
const options = { staff: [actor, rosso, sales, reviewer], productionReceiverId: 1 };
const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jrwoAAAAASUVORK5CYII=";
function fixture(pairs = 36) {
  let state = EMPTY_OP_STATE(), seq = 0;
  const run = (action: string, data: OpData, id?: string, by = actor) => {
    const row = state.records.find((record) => record.id === id);
    const command: OpCommand = { key: `allocation-${++seq}`, action, data,
      ...(id ? { id, version: row!.version } : {}) };
    const result = applyCommand(state, command, by, at, options);
    state = result.state;
    return { ...result, command };
  };
  const order = run("order.submit", {
    name: "جورب حصة", size: "M", color: "أبيض", type: "رياضي", source: "warehouse", pairs,
    yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
    customer: { name: "عميل معزول", phone: "0500000000" }, dueAt: "2026-12-23T12:00:00Z",
    signature, attachments: [{ key: "private/operations/1/design.pdf" }],
  }).record!;
  run("order.approve", { signature: managerSignature }, order.id, reviewer);
  run("order.receive", { signature }, order.id);
  const machines = ["RS1", "RS2"].map((name) => run("machine.save", { name }).record!);
  const shift = run("shift.save", { name: "صباحية" }).record!;
  const allocations = (a = 14, b = pairs - a) => [
    { machineId: machines[0].id, plannedPairs: a }, { machineId: machines[1].id, plannedPairs: b },
  ];
  const group = (patch: OpData = {}) => ({
    machineIds: machines.map((machine) => machine.id), machineAllocations: allocations(),
    products: [{ orderId: order.id }], shiftId: shift.id, signature, productionEntryVersion: 3, ...patch,
  });
  const finish = (batch: OpRecord, total = batch.data.plannedPairs, patch: OpData = {}) => ({
    firstPairs: total - 1, secondPairs: 1, needles: 0, needlesUsed: 0, wasteGrams: 5,
    components: [{ name: "قطن ممشط", grams: 10 }], yarnUsedGrams: 999999,
    signature, image, receiverId: 2,
    reviewedTechnicalProductVersion: state.records.find((row) => row.id === batch.data.productId)!.version,
    ...patch,
  });
  return { run, order, machines, shift, allocations, group, finish,
    get state() { return state; }, set state(value) { state = value; } };
}

describe("explicit per-machine allocation", () => {
  it("reserves 14+22 once for a 36-pair order and retries without allocating twice", () => {
    const f = fixture();
    const result = f.run("batch.startGroup", f.group());
    expect(result.records?.map((row) => row.data.plannedPairs)).toEqual([14, 22]);
    expect(result.records?.every((row) => row.data.productionAllocationVersion === 1)).toBe(true);
    expect(productionOrderUnallocatedPairs(f.state.records, f.order)).toBe(0);
    const before = structuredClone(f.state);
    expect(applyCommand(f.state, result.command, actor, at, options).idempotent).toBe(true);
    expect(f.state).toEqual(before);
    expect(() => f.run("batch.start", { machineId: f.machines[0].id, shiftId: f.shift.id,
      orderId: f.order.id, signature })).toThrow("متبقية");
    expect(f.state).toEqual(before);
  });
  it.each([35, 37])("rejects a total of %i before creating any batch", (sum) => {
    const f = fixture(); const before = structuredClone(f.state);
    expect(() => f.run("batch.startGroup", f.group({ machineAllocations: f.allocations(14, sum - 14) }))).toThrow("مجموع");
    expect(f.state).toEqual(before);
  });
  it.each([undefined, [], [{ machineId: "bad", plannedPairs: 36 }]])("rejects missing or foreign allocations: %j", (machineAllocations) => {
    const f = fixture(); const before = structuredClone(f.state);
    expect(() => f.run("batch.startGroup", f.group({ machineAllocations }))).toThrow();
    expect(f.state).toEqual(before);
  });
  it("rejects duplicates, zero, signed/fractional/string quotas, missing signatures and wrong actors", () => {
    const f = fixture(); const before = structuredClone(f.state);
    for (const plannedPairs of [0, -1, 1.1, "14", null])
      expect(() => f.run("batch.startGroup", f.group({ machineAllocations: [
        { machineId: f.machines[0].id, plannedPairs }, { machineId: f.machines[1].id, plannedPairs: 22 },
      ] }))).toThrow();
    expect(() => f.run("batch.startGroup", f.group({ machineAllocations: [f.allocations()[0], f.allocations()[0]] }))).toThrow("تكرر");
    expect(() => f.run("batch.startGroup", f.group({ signature: "" }))).toThrow("التوقيع");
    expect(() => f.run("batch.startGroup", f.group(), undefined, sales)).toThrow();
    expect(f.state).toEqual(before);
  });
  it("refuses 13 and 15 against quota 14 through both finish routes before custody/profile effects", () => {
    const f = fixture(); const batch = f.run("batch.startGroup", f.group()).records![0];
    const before = structuredClone(f.state);
    for (const action of ["batch.finish", "batch.finishAndSend"])
      for (const total of [13, 15]) {
        expect(() => f.run(action, f.finish(batch, total), batch.id)).toThrow("حصة");
        expect(f.state).toEqual(before);
      }
    for (const patch of [{ plannedPairs: 13 }, { productionAllocationVersion: 0 }]) {
      expect(() => f.run("batch.finish", f.finish(batch, 14, patch), batch.id)).toThrow("ثابتة");
      expect(f.state).toEqual(before);
    }
  });
  it("finishes each quota independently, automatically computes usage and creates exactly one Rosso custody", () => {
    const f = fixture();
    const [first, second] = f.run("batch.startGroup", f.group()).records!;
    const done = f.run("batch.finishAndSend", f.finish(first), first.id);
    expect(done.record).toMatchObject({ status: "sent", data: { plannedPairs: 14, firstPairs: 13, secondPairs: 1, yarnUsedGrams: 145 } });
    expect(f.state.records.find((row) => row.id === second.id)?.status).toBe("running");
    expect(done.records?.filter((row) => row.kind === "stage")).toHaveLength(1);
    const before = structuredClone(f.state);
    expect(applyCommand(f.state, done.command, actor, at, options).idempotent).toBe(true);
    expect(f.state).toEqual(before);
    f.run("batch.finishAndSend", f.finish(second), second.id);
    expect(f.state.records.filter((row) => row.kind === "stage")).toHaveLength(2);
    expect(f.state.records.filter((row) => row.kind === "batch").reduce((sum, row) => sum + row.data.firstPairs + row.data.secondPairs, 0)).toBe(36);
    expect(f.state.records.find((row) => row.id === f.order.id)?.data.pairs).toBe(36);
  });
  it("does not let allocation metadata change the existing separate non-v3 yarn calculation route", () => {
    const f = fixture();
    const batch = f.run("batch.startGroup", f.group({ productionEntryVersion: undefined })).records![0];
    const result = f.run("batch.finish", f.finish(batch, 14, { yarnUsedGrams: 777 }), batch.id);
    expect(result.record).toMatchObject({ status: "finished", data: {
      plannedPairs: 14, productionAllocationVersion: 1, firstPairs: 13, secondPairs: 1,
      yarnUsedGrams: 777, wasteGrams: 5,
    } });
    expect(f.state.records.filter((row) => row.kind === "stage")).toHaveLength(0);
    expect(f.state.movements).toEqual([]);
  });
  it("cannot bypass equality at separate send or forge quota at start", () => {
    const f = fixture();
    expect(() => f.run("batch.start", { machineId: f.machines[0].id, shiftId: f.shift.id, orderId: f.order.id, plannedPairs: 14, signature })).toThrow("كامل");
    const batch = f.run("batch.startGroup", f.group()).records![0];
    f.run("batch.finish", f.finish(batch), batch.id);
    const saved = f.state.records.find((row) => row.id === batch.id)!;
    expect(saved.data.yarnUsedGrams).toBe(145);
    saved.data.firstPairs = 12; // Simulated corrupt stored quota, not a production write.
    const before = structuredClone(f.state);
    expect(() => f.run("batch.send", { signature, receiverId: 2 }, batch.id)).toThrow("حصة");
    expect(f.state).toEqual(before);
  });
  it("rolls back all pure effects if a later composed send fails", () => {
    const f = fixture(); const batch = f.run("batch.startGroup", f.group()).records![0];
    // Add a live stage only to force the downstream stage guard; no input state may mutate.
    const before = structuredClone(f.state);
    expect(() => f.run("batch.finishAndSend", f.finish(batch, 14, { receiverId: 3 }), batch.id)).toThrow();
    expect(f.state).toEqual(before);
  });
  it("counts linked custody only once with automatic yarn and a signed allocation finish", () => {
    const f = fixture();
    const yarn: OpRecord = { ...f.order, id: "quota-yarn", kind: "yarn_request", reference: "Y-1", status: "received",
      data: { productionOrderId: f.order.id, receivedGrams: 500 } };
    f.state.records.push(yarn);
    const batch = f.run("batch.startGroup", f.group({ products: [{ orderId: f.order.id, yarnRequestId: yarn.id }] })).records![0];
    const done = f.run("batch.finishAndSend", f.finish(batch), batch.id);
    expect(getYarnCustodyBalance(f.state, yarn.id)).toMatchObject({ consumedGrams: 145, remainingGrams: 355 });
    expect(f.state.events.filter((event) => event.action === "yarn.consume")).toHaveLength(1);
    const before = structuredClone(f.state);
    expect(applyCommand(f.state, done.command, actor, at, options).idempotent).toBe(true);
    expect(f.state).toEqual(before);
  });
  it.each([11, 12])("keeps %i actual pairs as integers, with no decimal dozen arithmetic", (pairs) => {
    const f = fixture(pairs);
    const batch = f.run("batch.start", { machineId: f.machines[0].id, shiftId: f.shift.id, orderId: f.order.id, signature }).record!;
    expect(batch.data.plannedPairs).toBe(pairs);
    const done = f.run("batch.finishAndSend", f.finish(batch, pairs), batch.id);
    expect(done.record!.data.firstPairs + done.record!.data.secondPairs).toBe(pairs);
    expect(calculateProductionYarnUsage(pairs - 1, 1, [{ grams: 10 }], 5).yarnUsedGrams).toBe(pairs * 10 + 5);
  });
});

describe("documented historic remainder without mutation", () => {
  it("deduplicates a batch and ignores stages while retaining reservations after disable", () => {
    const f = fixture(); const batch = f.run("batch.startGroup", f.group()).records![0];
    batch.data.adminLifecycle = { state: "disabled" };
    const rows = [batch, structuredClone(batch), { ...batch, id: "stage-copy", kind: "stage" as const }];
    const before = structuredClone(rows);
    expect(productionOrderUnallocatedPairs(rows, f.order)).toBe(22);
    expect(rows).toEqual(before);
  });
  it("keeps legacy running batches quota-free, permits their signed finish, then allocates only documented remainder", () => {
    const f = fixture(); const old = f.run("batch.start", { machineId: f.machines[0].id, shiftId: f.shift.id, orderId: f.order.id, signature }).record!;
    const stored = f.state.records.find((row) => row.id === old.id)!;
    delete stored.data.plannedPairs; delete stored.data.productionAllocationVersion;
    expect(productionOrderUnallocatedPairs(f.state.records, f.order)).toBeNull();
    expect(stored.data.plannedPairs).toBeUndefined();
    expect(() => f.run("batch.startGroup", f.group())).toThrow("التاريخي");
    f.run("batch.finish", f.finish(old, 10), old.id);
    expect(productionOrderUnallocatedPairs(f.state.records, f.order)).toBe(26);
    const next = f.run("batch.startGroup", f.group({ machineAllocations: f.allocations(11, 15) })).records!;
    expect(next.map((row) => row.data.plannedPairs)).toEqual([11, 15]);
    expect(productionOrderUnallocatedPairs(f.state.records, f.order)).toBe(0);
    expect(f.state.records.find((row) => row.id === old.id)?.data.plannedPairs).toBeUndefined();
  });
  it("returns null for unknown, conflicting or over-reserved history, never a manufactured zero", () => {
    const f = fixture(); const batch = f.run("batch.startGroup", f.group()).records![0];
    expect(productionOrderUnallocatedPairs([batch, { ...batch, version: 99 }], f.order)).toBeNull();
    expect(productionOrderUnallocatedPairs([{ ...batch, data: { ...batch.data, plannedPairs: 37 } }], f.order)).toBeNull();
    expect(productionOrderUnallocatedPairs([{ ...batch, data: { ...batch.data, plannedPairs: undefined } }], f.order)).toBeNull();
    expect(() => validateMachineAllocations(["m"], [{ machineId: "m", plannedPairs: 0 }], 0)).toThrow();
  });
});
