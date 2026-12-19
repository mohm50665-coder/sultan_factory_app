import { describe, expect, it } from "vitest";
import { applyCommand, visibleState, permissionsFor } from "../shared/operations-engine";
import { EMPTY_OP_STATE, type OpActor, type OpCommand, type OpData, type OpRecord } from "../shared/operations-model";
import { productionSourceUnallocatedPairs, productionOrderUnallocatedPairs } from "../shared/operations-production-allocation";
import { productionPlanApprovalIsCurrent, normalizeProductionSourceInput, productionPlanProductBinding } from "../shared/operations-production-source";
import { sharedExecutionImageForRecord } from "../shared/operations-order-media";

const at = new Date("2026-12-20T07:00:00Z");
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "أدمن معزول", role: "admin", isActive: 1 };
const planner: OpActor = { id: 2, name: "معد الخطة", role: "user", department: "planning", isActive: 1 };
const production: OpActor = { id: 3, name: "مسؤول إنتاج", role: "manager", department: "production", isActive: 1,
  toolPermissions: { operations_configured: true, production: true } };
const other: OpActor = { ...production, id: 4, name: "مسؤول آخر" };
const reviewer: OpActor = { id: 5, name: "معتمد أمر", role: "manager", department: "sales", isActive: 1 };
const route = ["rosso", "qalb", "kawiya", "inspection", "packing", "storage"];
const workers: OpActor[] = route.map((department, i) => ({ id: 20 + i, name: department, department, role: "user", isActive: 1 }));
const staff = [admin, planner, production, other, reviewer, ...workers];
const options = { staff, productionReceiverId: admin.id };
const actual = { key: "private/operations/3/actual.png", mime: "image/png" };
const reference = { key: "private/operations/1/reference.png", mime: "image/png" };
const basics = { name: "جورب خطة", size: "M", color: "أبيض", colorNumber: "001-A", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] };
function fixture(approved = true, target = 24) {
  let state = EMPTY_OP_STATE(), seq = 0;
  const command = (action: string, data: OpData, id?: string): OpCommand => ({ key: `source-${++seq}`, action, data, ...(id ? { id, version: state.records.find(row => row.id === id)!.version } : {}) });
  const run = (action: string, data: OpData, id?: string, actor = admin) => {
    const cmd = command(action, data, id);
    const result = applyCommand(state, cmd, actor, at, options); state = result.state; return { ...result, command: cmd };
  };
  const product = run("product.save", { ...basics, signature }).record!;
  // Saved reference metadata is a source snapshot, never an actual execution image.
  state.records.find(row => row.id === product.id)!.data.image = reference;
  const plan = run("goal.save", { ...basics, productId: product.id, productVersion: product.version,
    goalType: "production", target, assigneeId: production.id, startDate: "2026-12-20", endDate: "2026-12-31", signature }, undefined, planner).record!;
  if (approved) run("goal.signManager", { signature }, plan.id);
  const machines = ["RS1", "RS2"].map(name => run("machine.save", { name }).record!);
  const shift = run("shift.save", { name: "صباحية" }).record!;
  const current = (id = plan.id) => state.records.find(row => row.id === id)!;
  const start = (patch: OpData = {}, actor = production) => run("batch.start", { sourceKind: "plan", planId: plan.id,
    machineId: machines[0].id, shiftId: shift.id, signature, productionEntryVersion: 3, ...patch }, undefined, actor);
  const group = (patch: OpData = {}, actor = production) => run("batch.startGroup", { sourceKind: "plan", products: [{ planId: plan.id }],
    machineIds: machines.map(row => row.id), machineAllocations: machines.map(row => ({ machineId: row.id, plannedPairs: target / 2 })),
    shiftId: shift.id, signature, productionEntryVersion: 3, ...patch }, undefined, actor);
  const finish = (batch: OpRecord, patch: OpData = {}) => run("batch.finishAndSend", {
    firstPairs: batch.data.plannedPairs, secondPairs: 0, components: [{ name: "قطن ممشط", grams: 10 }],
    wasteGrams: 0, needles: 0, signature, image: actual.key, attachments: [actual], receiverId: workers[0].id,
    reviewedTechnicalProductVersion: current(product.id).version, ...patch,
  }, batch.id, production);
  const toStorage = (batch: OpRecord) => {
    let stage = state.records.find(row => row.kind === "stage" && row.data.batchId === batch.id)!;
    for (const name of route) {
      const worker = workers.find(row => row.department === name)!;
      run("stage.receive", { signature }, stage.id, worker);
      if (name === "storage") return current(stage.id);
      run("stage.deliver", { signature, firstPairs: stage.data.firstPairs, secondPairs: 0,
        receiverId: workers[route.indexOf(name) + 1].id }, stage.id, worker);
      stage = state.records.find(row => row.kind === "stage" && row.data.sourceId === stage.id)!;
    }
    throw new Error("storage not reached");
  };
  return { run, command, current, start, group, finish, toStorage, plan, product, machines, shift,
    get state() { return state; }, set state(value) { state = value; } };
}

describe("approved production plan as an independent source", () => {
  it("starts without an order and carries immutable product, source and approval snapshots", () => {
    const f = fixture(); expect(productionPlanApprovalIsCurrent(f.current())).toBe(true);
    const { record: batch } = f.start();
    expect(batch!.data).toMatchObject({ sourceKind: "plan", planId: f.plan.id, productionSourceId: f.plan.id,
      sourceReference: f.plan.reference, sourceDate: f.plan.createdAt, sourceVersion: 2, planApprovedVersion: 2,
      ...basics, productId: f.product.id, plannedPairs: 24 });
    expect(batch!.data.orderId).toBeUndefined(); expect(batch!.data.orderNumber).toBeUndefined();
    expect(batch!.data.planApprovalSnapshot.managerSignatureActorId).toBe(admin.id);
    expect(f.state.records.filter(row => row.kind === "production_order")).toHaveLength(0);
    expect(productionSourceUnallocatedPairs(f.state.records, f.current())).toBe(0);
  });
  it("executes finishAndSend, every stage, label and stock transfer without an order", () => {
    const f = fixture(); const batch = f.start().record!; f.finish(batch);
    const storage = f.toStorage(batch);
    const label = f.run("label.create", { packPairs: 12, price: 10, grade: "first", count: 2 }, storage.id, workers[5]).record!;
    expect(label.data).toMatchObject({ sourceKind: "plan", planId: f.plan.id, productionSourceId: f.plan.id });
    const before = structuredClone(f.current());
    const done = f.run("stock.transfer", { signature, labelsAttached: true }, storage.id, workers[5]);
    expect(done.record!.status).toBe("stored"); expect(f.current()).toEqual(before);
    expect(f.state.movements.reduce((sum, row) => sum + row.pairs, 0)).toBe(24);
    for (const row of f.state.movements) expect(row).toMatchObject({ sourceKind: "plan", productionSourceId: f.plan.id, colorNumber: "001-A" });
    expect(applyCommand(f.state, done.command, workers[5], at, options).idempotent).toBe(true);
    expect(f.state.movements).toHaveLength(2);
  });
  it("reserves 12+12 exactly once and reuses an actual photo for the same approved plan", () => {
    const f = fixture(); const started = f.group(); const [a, b] = started.records!;
    expect(f.state.records.filter(row => row.kind === "batch")).toHaveLength(2);
    f.finish(a); expect(sharedExecutionImageForRecord(f.state.records, b)?.file.key).toBe(actual.key);
    const ended = f.finish(b, { image: undefined, attachments: [] });
    expect(ended.record!.data.image).toBe(actual.key);
    expect(productionSourceUnallocatedPairs([a, a, b], f.current())).toBe(0);
    expect(applyCommand(f.state, started.command, production, at, options).idempotent).toBe(true);
    expect(() => f.start()).toThrow("متبقية");
  });
  it("does not accept a reference product photo as actual or borrow from a different plan", () => {
    const f = fixture(); const batch = f.start().record!;
    expect(() => f.finish(batch, { image: reference.key, attachments: [reference] })).toThrow("صورة");
    expect(() => f.finish(batch, { image: undefined, attachments: [] })).toThrow("صورة");
  });
  it("keeps approved product snapshots fixed even when the active catalog technical version advances", () => {
    const f = fixture(); const approved = structuredClone(f.current().data.productSnapshot);
    const master = f.current(f.product.id); master.version++; master.data.technicalRevision = 9;
    const batch = f.start().record!;
    expect(batch.data.productSnapshot).toEqual(approved);
    expect(batch.data.productVersion).toBe(approved.version);
    expect(batch.data.technicalProductVersion).toBe(master.version);
  });
  it("rejects finishing below/above quota and rolls back a failed compound receiver without effects", () => {
    const f = fixture(); const batch = f.start().record!, before = structuredClone(f.state);
    for (const patch of [{ firstPairs: 23 }, { firstPairs: 25 }, { receiverId: other.id }]) {
      expect(() => f.finish(batch, patch)).toThrow(); expect(f.state).toEqual(before);
    }
  });
  it("only exposes the approved assigned plan to production without planning/kpis", () => {
    const f = fixture(); expect(permissionsFor(production)).toEqual(["production"]);
    expect(visibleState(f.state, production).records.some(row => row.id === f.plan.id)).toBe(true);
    expect(visibleState(f.state, other).records.some(row => row.id === f.plan.id)).toBe(false);
    expect(() => f.start({}, other)).toThrow();
    expect(() => f.start({}, { ...production, toolPermissions: { operations_configured: true, planning: true } })).toThrow();
  });
  it("rejects reapproval and any source mutation after batches, without invalidating approval", () => {
    const f = fixture(); const before = structuredClone(f.state);
    expect(() => f.run("goal.signManager", { signature }, f.plan.id)).toThrow("بالفعل"); expect(f.state).toEqual(before);
    expect(productionPlanApprovalIsCurrent(f.current())).toBe(true);
    f.start();
    expect(() => f.run("goal.save", { ...f.current().data, target: 48, correctionReason: "زيادة", signature }, f.plan.id)).toThrow("آثار");
    expect(() => f.run("goal.signManager", { signature }, f.plan.id)).toThrow("آثار");
  });
  it("edits invalidate previous manager approval until an independent fresh signature", () => {
    const f = fixture(); f.run("goal.save", { ...basics, target: 36, correctionReason: "تعديل", signature }, f.plan.id, planner);
    expect(productionPlanApprovalIsCurrent(f.current())).toBe(false); expect(() => f.start()).toThrow();
    f.run("goal.signManager", { signature }, f.plan.id); expect(productionPlanApprovalIsCurrent(f.current())).toBe(true);
    expect(f.start().record!.data.plannedPairs).toBe(36);
  });
  it.each(["unapproved", "legacy_text", "stale_version", "deleted", "disabled", "custom", "missing_product", "self_signed"])("rejects %s plans before effects", mode => {
    const f = fixture(mode !== "unapproved" && mode !== "legacy_text"); const plan = f.current();
    if (mode === "legacy_text") plan.data.managerSignature = signature;
    if (mode === "stale_version") plan.version++;
    if (mode === "deleted" || mode === "disabled") plan.data.adminLifecycle = { state: mode };
    if (mode === "custom") plan.data.goalType = "custom";
    if (mode === "missing_product") delete plan.data.productId;
    if (mode === "self_signed") plan.data.managerSignatureActorId = planner.id;
    const before = structuredClone(f.state); expect(() => f.start()).toThrow(); expect(() => f.group()).toThrow(); expect(f.state).toEqual(before);
  });
  it("keeps unbound historic tracking goals saveable but never infers product identity", () => {
    const f = fixture(); const data = { goalType: "production", name: basics.name, size: basics.size, color: basics.color,
      target: 12, assigneeId: production.id, startDate: "2026-12-20", endDate: "2026-12-31", signature };
    const old = f.run("goal.save", data, undefined, planner).record!;
    expect(old.data.productId).toBeUndefined(); f.run("goal.signManager", { signature }, old.id);
    expect(() => f.start({ planId: old.id })).toThrow();
    expect(() => productionPlanProductBinding(data, [f.product, { ...f.product, id: "other-product" }])).toThrow("صراحة");
  });
  it.each([{ orderId: "other" }, { sourceKind: "order" }, { name: "منتج حر" }, { type: "شتوي" }, { productId: "other" }, { pairs: 25 }, { quantity: 25 }, { plannedPairs: 25 }, { plannedPairs: 12 }])("rejects source/identity/quantity tampering %j", patch => {
    const f = fixture(); const before = structuredClone(f.state); expect(() => f.start(patch)).toThrow(); expect(f.state).toEqual(before);
  });
  it.each([23, 25])("rejects partial or excessive group allocation %i atomically", total => {
    const f = fixture(); const before = structuredClone(f.state);
    expect(() => f.group({ machineAllocations: [{ machineId: f.machines[0].id, plannedPairs: 12 }, { machineId: f.machines[1].id, plannedPairs: total - 12 }] })).toThrow("مجموع");
    expect(f.state).toEqual(before);
  });
  it("rejects source-less and conflicting legacy/new single/group starts", () => {
    expect(() => normalizeProductionSourceInput({})).toThrow(); expect(() => normalizeProductionSourceInput({ orderId: "o", planId: "p" })).toThrow();
    const f = fixture();
    for (const data of [{ planId: undefined, sourceKind: undefined }, { orderId: "x" }]) expect(() => f.start(data)).toThrow();
    expect(() => f.group({ orderId: "x" })).toThrow(); expect(() => f.group({ products: [{ planId: f.plan.id, orderId: "x" }] })).toThrow();
    expect(() => f.group({ products: [{ planId: f.plan.id }, { planId: f.plan.id }] })).toThrow();
    const before = structuredClone(f.state); expect(() => f.group({ signature: "" })).toThrow(); expect(f.state).toEqual(before);
  });
  it("uses existing approved received order payload unchanged and never subtracts order plan tracking twice", () => {
    const f = fixture(); const order = f.run("order.submit", { ...basics, pairs: 24, source: "warehouse", customer: { name: "عميل", phone: "0500000000" }, dueAt: "2026-12-23T12:00:00Z", signature, attachments: [{ key: "private/operations/1/design.pdf" }], assigneeId: admin.id, planId: f.plan.id }).record!;
    f.run("order.approve", { signature }, order.id, reviewer); f.run("order.receive", { signature }, order.id, admin);
    const batch = f.run("batch.start", { orderId: order.id, machineId: f.machines[0].id, shiftId: f.shift.id, signature }, undefined, admin).record!;
    expect(batch.data.sourceKind).toBe("order"); expect(batch.data.planId).toBe(f.plan.id); expect(productionOrderUnallocatedPairs(f.state.records, f.current(order.id))).toBe(0);
    const historic = { ...batch, data: { ...batch.data, planId: f.plan.id } };
    expect(productionSourceUnallocatedPairs([historic], f.current())).toBe(24);
  });
});
