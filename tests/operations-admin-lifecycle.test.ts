import { describe, expect, it } from "vitest";
import { applyCommand, stockBalance, visibleState } from "../shared/operations-engine";
import { adminLifecycleState, commandOperationalBlockers, operationalBlockers, operationalSnapshot, recordAdminPolicy } from "../shared/operations-admin-lifecycle";
import { buildProductCatalog } from "../shared/operations-products";
import { operationProductCatalog } from "../server/operations-repository";
import { operationsCommandSchema } from "../server/operations-router";
import { EMPTY_OP_STATE, type OpActor, type OpCommand, type OpData, type OpRecord, type OpSnapshot, type OpState, type RecordKind } from "../shared/operations-model";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "أدمن", role: "admin", isActive: 1 };
const otherAdmin: OpActor = { ...admin, id: 2, name: "أدمن آخر" };
const director: OpActor = { id: 3, name: "مدير الإنتاج", role: "manager", department: "production", isActive: 1 };
const reviewer: OpActor = { id: 4, name: "مدير التسويق", role: "manager", department: "sales", isActive: 1 };
const now = new Date("2026-12-19T01:00:00Z");
const basics = { name: "جورب", size: "M", color: "أبيض", colorNumber: "01", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] };
const orderData = { ...basics, pairs: 36, source: "warehouse", customer: { name: "عميل", phone: "0500000000" }, dueAt: "2026-12-20T11:30:00Z", attachments: [{ key: "private/operations/1/design.pdf" }], signature, receiverId: director.id };
const record = (kind: RecordKind, status = "draft", data: OpData = {}, id = "op-1-1"): OpRecord => ({ id, kind, reference: `${kind}-${id}`, status, version: 1, ownerId: director.id, assigneeId: director.id, createdAt: now.toISOString(), updatedAt: now.toISOString(), data: structuredClone(data) });
const stateOf = (...records: OpRecord[]): OpState => ({ ...EMPTY_OP_STATE(), records });
const lifecycle = (state: OpState, row: OpRecord, action = "record.disable", data: OpData = {}, actor = admin) => applyCommand(state, { key: `${action}-${state.revision}-${actor.id}`, action, id: row.id, version: row.version, data: { reason: "قرار موثق", signature, ...(action === "record.delete" && row.kind === "production_order" ? { confirmCascade: true, expectedRevision: state.revision } : {}), ...data } }, actor, now);
function harness() {
  let state = EMPTY_OP_STATE(), n = 0;
  const current = (row: OpRecord) => state.records.find(item => item.id === row.id)!;
  const run = (action: string, data: OpData = {}, row?: OpRecord, actor = admin) => {
    const target = row ? current(row) : undefined;
    const result = applyCommand(state, { key: `life-${++n}`, action, data: { ...(action === "record.delete" && target?.kind === "production_order" ? { confirmCascade: true, expectedRevision: state.revision } : {}), ...data }, ...(target ? { id: target.id, version: target.version } : {}) }, actor, now, { staff: [admin, director, reviewer], productionReceiverId: director.id });
    state = result.state; return result.record!;
  };
  return { run, current, get state() { return state; } };
}
const snapshotOf = (state: OpState): OpSnapshot => ({ ...state, staff: [], permissions: [], serverTime: now.toISOString() });

describe("admin lifecycle pure policy and reducer", () => {
  it.each<RecordKind>(["product", "production_order", "yarn_request", "purchase_request", "batch", "stage", "sales_order", "invoice", "collection", "return", "goal", "machine", "shift", "label", "correction"])("disables %s without replacing operational status, quantities, relationships or previous history", kind => {
    const row = record(kind, "active", { ...basics, pairs: 12, amount: 150, originalSnapshot: { id: "historic-only" } });
    const before = stateOf(row), original = structuredClone(before);
    const after = lifecycle(before, row);
    expect(before).toEqual(original);
    expect(after.record).toMatchObject({ status: row.status, version: 2, data: { ...row.data, adminLifecycle: { state: "disabled", reason: "قرار موثق", signature, at: now.toISOString(), by: admin.id, byName: admin.name, previousState: "active" } } });
    expect(after.state.movements).toEqual(before.movements);
    expect(after.state.events[0].snapshot._adminLifecycleBefore).toEqual(row);
    const restored = lifecycle(after.state, after.record!, "record.restore", {}, otherAdmin);
    expect(restored.record).toMatchObject({ status: row.status, data: { adminLifecycle: { state: "active", by: otherAdmin.id, previousState: "disabled" } } });
    expect(restored.state.events[0]).toEqual(after.state.events[0]);
  });

  it.each(["draft", "sent", "received", "returned", "filed"])("allows deleting an unexecuted production order in %s; receipt/signature are not production", status => {
    const row = record("production_order", status, { ...basics, signature, receivedAt: now.toISOString(), receivedVersion: 1, receiveSignature: signature });
    const state = stateOf(row);
    state.events.push({ id: "receive", key: "receive", action: "order.receive", recordId: row.id, recordKind: row.kind, at: now.toISOString(), actorId: director.id, actorName: director.name, version: 1, signature, snapshot: structuredClone(row.data) });
    expect(recordAdminPolicy(state, row)).toMatchObject({ canDelete: true, hasEffects: false });
    const result = lifecycle(state, row, "record.delete");
    expect(result.record!.status).toBe("deleted");
    expect(result.state.records).toHaveLength(1);
    expect(result.state.events.some(event => event.id === state.events[0].id)).toBe(false);
    expect(adminLifecycleState(result.record!)).toBe("deleted");
    expect(visibleState(result.state, admin).records).toHaveLength(1);
    expect(visibleState(result.state, director).records).toHaveLength(0);
    for (const action of ["record.restore", "record.disable", "record.delete"]) expect(() => lifecycle(result.state, result.record!, action)).toThrow();
  });

  it.each<RecordKind>(["machine", "shift", "product", "goal", "sales_order", "return", "yarn_request", "invoice", "collection", "purchase_request"])("deletes an isolated unexecuted %s but never reuses its reference", kind => {
    const row = record(kind);
    const result = lifecycle(stateOf(row), row, "record.delete");
    expect(result.record!.reference).toBe(row.reference);
    expect(adminLifecycleState(result.record!)).toBe("deleted");
    if (kind === "machine") {
      const next = applyCommand(result.state, { key: "next-machine", action: "machine.save", data: { name: "NEW" } }, admin, now);
      expect(next.record!.reference).not.toBe(row.reference);
    }
  });

  it.each<[RecordKind, string, OpData]>([
    ["batch", "running", {}], ["stage", "pending", {}], ["stage", "delivered", { deliveredFirstPairs: 12 }], ["label", "created", {}],
    ["invoice", "issued", { amount: 200 }], ["collection", "collected", { amount: 200 }], ["return", "received", { pairs: 12 }],
    ["yarn_request", "partial", { lines: [{ grams: 100, issuedGrams: 2 }] }], ["yarn_request", "received", { receivedGrams: 2 }],
    ["purchase_request", "pending", { yarnRequestId: "op-2-1" }], ["correction", "applied", {}],
  ])("refuses delete of executed/linked %s %s and explains disable", (kind, status, data) => {
    const row = record(kind, status, data), state = stateOf(row);
    expect(recordAdminPolicy(state, row)).toMatchObject({ canDelete: false, hasEffects: true, canDisable: true });
    expect(() => lifecycle(state, row, "record.delete")).toThrow("التعطيل");
  });

  it.each(["productId", "orderId", "productionOrderId", "batchId", "stageId", "sourceId", "saleId", "salesOrderId", "invoiceId", "yarnRequestId", "machineId", "shiftId", "planId", "targetId", "originalId", "replacesId", "replacementId", "correctionId", "purchaseRequestId"])("rejects any incoming %s reference, even from an unexecuted/disabled/deleted record", key => {
    const parent = record("product"), child = record("yarn_request", "draft", { [key]: parent.id }, "op-2-1");
    for (const lifecycleState of ["active", "disabled", "deleted"]) {
      child.data.adminLifecycle = { state: lifecycleState };
      const state = stateOf(parent, child), policy = recordAdminPolicy(state, parent);
      expect(policy.canDelete).toBe(false);
      expect(policy.blockers.join()).toContain(child.reference);
      expect(() => lifecycle(state, parent, "record.delete")).toThrow(child.reference);
    }
  });

  it("ignores historical snapshots and arbitrary text instead of inventing live references", () => {
    const parent = record("product", "active"), row = record("goal", "active", { originalSnapshot: parent, productSnapshot: { id: parent.id }, note: parent.id }, "op-2-1");
    expect(recordAdminPolicy(stateOf(parent, row), parent).canDelete).toBe(true);
    parent.data.adminLifecycle = { state: "disabled" };
    expect(operationalBlockers([parent, row], row)).toEqual([]);
  });

  it("blocks descendants, nested invoice allocations, live stock barcodes, but not parent via label back-pointer", () => {
    const machine = record("machine", "active", { adminLifecycle: { state: "disabled" } });
    const order = record("production_order", "sent", {}, "op-2-1");
    const batch = record("batch", "running", { machineId: machine.id, orderId: order.id, barcode: "LOT" }, "op-3-1");
    const stage = record("stage", "received", { batchId: batch.id, labelIds: ["op-5-1"] }, "op-4-1");
    const label = record("label", "created", { stageId: stage.id, batchId: batch.id, barcode: "LOT" }, "op-5-1");
    const sale = record("sales_order", "draft", { lines: [{ barcode: "LOT" }] }, "op-6-1");
    const invoice = record("invoice", "issued", { lines: [{ allocations: [{ batchId: batch.id }] }] }, "op-7-1");
    const state = stateOf(machine, order, batch, stage, label, sale, invoice);
    const operational = operationalSnapshot({ ...snapshotOf(state), productCatalog: [] });
    expect(operational.records.map(row => row.id)).toEqual([order.id]);
    expect(operational.events).toBe(state.events); expect(operational.movements).toBe(state.movements);
    machine.data.adminLifecycle = { state: "active" }; label.data.adminLifecycle = { state: "disabled" };
    expect(operationalBlockers(state.records, stage)).toEqual([]);
    expect(commandOperationalBlockers(state.records, { labelIds: [label.id] })).toContainEqual(label);
    expect(recordAdminPolicy(state, label).canRestore).toBe(true);
    order.data.adminLifecycle = { state: "disabled" };
    expect(recordAdminPolicy(state, label).canRestore).toBe(false);
    expect(() => lifecycle(state, label, "record.restore")).toThrow(order.reference);
  });

  it("terminates on cyclic live references without allowing restore below a blocked ancestor", () => {
    const a = record("yarn_request", "draft", { productionOrderId: "op-2-1", adminLifecycle: { state: "disabled" } });
    const b = record("production_order", "sent", { yarnRequestId: a.id, adminLifecycle: { state: "disabled" } }, "op-2-1");
    expect(recordAdminPolicy(stateOf(a, b), a).canRestore).toBe(false);
    expect(operationalSnapshot(snapshotOf(stateOf(a, b))).records).toEqual([]);
  });

  it.each(["record.delete", "record.disable", "record.restore"])("requires active admin, id/version, reason <=4000 and a safe signature for %s including direct calls", action => {
    const row = record("machine", "active", action === "record.restore" ? { adminLifecycle: { state: "disabled" } } : {});
    const state = stateOf(row), before = structuredClone(state);
    for (const actor of [director, { ...admin, isActive: 0 }, { ...admin, isActive: undefined }]) expect(() => lifecycle(state, row, action, {}, actor)).toThrow();
    for (const data of [{ reason: "" }, { reason: " " }, { reason: 1 }, { reason: "س".repeat(4001) }, { signature: "" }, { signature: undefined }, { signature: "bad" }]) expect(() => lifecycle(state, row, action, data)).toThrow();
    expect(lifecycle(state, row, action, { reason: "س".repeat(4000) }).record).toBeTruthy();
    const valid: OpCommand = { key: "valid-schema", action, id: row.id, version: 1, data: { reason: "سبب", signature } };
    expect(operationsCommandSchema.safeParse(valid).success).toBe(true);
    for (const patch of [{ id: undefined }, { version: undefined }, { version: 2 }, { id: "user-1" }]) {
      const command = { ...valid, ...patch };
      expect(() => applyCommand(state, command, admin, now)).toThrow();
    }
    expect(state).toEqual(before);
  });

  it("keeps idempotency, stale conflicts, multiple-admin attribution and successful non-admin retries after delete", () => {
    const h = harness();
    const order = h.run("order.submit", orderData, undefined, director);
    const submit = h.state.events.find(event => event.recordId === order.id)!.snapshot._command as OpCommand;
    const deleted = h.run("record.delete", { reason: "لا تنفيذ", signature }, order);
    expect(() => applyCommand(h.state, submit, director, now)).toThrow("متقاعد");
    expect(visibleState(h.state, director).records.some(row => row.id === order.id)).toBe(false);
    const deletion = h.state.events.find(event => event.action === "order.deleteCascade")!.snapshot._command as OpCommand;
    expect(applyCommand(h.state, deletion, admin, now).idempotent).toBe(true);
    expect(() => applyCommand(h.state, deletion, otherAdmin, now)).toThrow();
    expect(() => applyCommand(h.state, deletion, { ...admin, role: "user" }, now)).toThrow();
    expect(() => applyCommand(h.state, { ...deletion, data: { ...deletion.data, reason: "مختلف" } }, admin, now)).toThrow();
    expect(() => applyCommand(h.state, { ...deletion, key: "stale", version: deleted.version - 1 }, otherAdmin, now)).toThrow("تم تعديل السجل");
  });

  it("preserves stock, finance and all historical facts on disable and still permits independent correction", () => {
    const row = record("return", "received", { ...basics, barcode: "LOT", grade: "first", pairs: 12, amount: 120, invoiceDate: "2026-12-15", invoiceNumber: "RET" });
    const state = stateOf(row);
    state.movements.push({ id: "m1", key: "m1", at: "2026-12-15T00:00:00Z", recordId: row.id, batchId: null, barcode: "LOT", name: basics.name, size: basics.size, color: basics.color, grade: "first", pairs: 12, type: "return", actorId: admin.id });
    const before = structuredClone(state);
    const disabled = lifecycle(state, row);
    expect(stockBalance(disabled.state, row.data)).toBe(12);
    expect(disabled.record!.data.amount).toBe(120); expect(disabled.record!.data.invoiceDate).toBe("2026-12-15");
    expect(disabled.state.movements).toEqual(before.movements);
    expect(visibleState(disabled.state, { ...director, department: "sales" }).records).toContainEqual(disabled.record);
    expect(() => applyCommand(disabled.state, { key: "ret-send", action: "return.send", id: row.id, version: 2, data: { signature } }, admin, now)).toThrow("معطل");
    const corrected = applyCommand(disabled.state, { key: "independent-correction", action: "record.correct", id: row.id, version: 2, data: { reason: "إلغاء أثر مستقل", signature } }, admin, now);
    expect(corrected.record!.kind).toBe("correction"); expect(stockBalance(corrected.state, row.data)).toBe(0);
    expect(corrected.state.records.find(item => item.id === row.id)).toEqual(disabled.record);
    expect(corrected.state.movements[0]).toEqual(before.movements[0]);
  });

  it("guards ordinary direct actions and inherited references on execution, receipt and raw stock identities", () => {
    const h = harness(); const order = h.run("order.submit", orderData); h.run("order.approve", { signature }, order, reviewer); h.run("order.receive", { signature }, order, director);
    const machine = h.run("machine.save", { name: "M" }), shift = h.run("shift.save", { name: "S" });
    const batch = h.run("batch.start", { orderId: order.id, machineId: machine.id, shiftId: shift.id, signature }, undefined, director);
    const before = structuredClone(h.state.records.filter(row => row.id !== order.id));
    h.run("record.disable", { reason: "إيقاف العمل", signature }, order);
    expect(h.state.records.filter(row => row.id !== order.id)).toEqual(before);
    for (const [action, data, row] of [["batch.finish", { firstPairs: 12, secondPairs: 0, signature }, batch], ["batch.start", { orderId: order.id, machineId: machine.id, shiftId: shift.id, signature }, undefined], ["return.save", { ...basics, barcode: batch.data.barcode, grade: "first", pairs: 1, reason: "معيب", customer: orderData.customer, signature }, undefined]] as const) expect(() => h.run(action, data, row, director)).toThrow();
    h.run("record.restore", { reason: "استئناف", signature }, order);
    expect(h.run("batch.finish", { firstPairs: 36, secondPairs: 0, needles: 0, yarnUsedGrams: 0, wasteGrams: 0, components: [], signature }, batch, director).status).toBe("finished");
  });

  it("filters all catalog constructors without resurrecting legacy products and ignores injected lifecycle metadata", () => {
    const h = harness();
    const product = h.run("product.save", { ...basics, signature, adminLifecycle: { state: "deleted" } });
    expect(product.data.adminLifecycle).toBeUndefined();
    const order = h.run("order.submit", { ...orderData, productId: product.id, productVersion: product.version, adminLifecycle: { state: "disabled" } });
    expect(order.data.adminLifecycle).toBeUndefined();
    h.run("order.approve", { signature }, order, reviewer);
    const disabled = h.run("record.disable", { reason: "إيقاف", signature }, product);
    expect(buildProductCatalog(h.state.records)).toEqual([]); expect(operationProductCatalog([], h.state.records)).toEqual([]);
    expect(operationalSnapshot({ ...snapshotOf(h.state), productCatalog: [disabled] }).records).toEqual([]);
    expect(() => h.run("order.submit", { ...orderData, productId: disabled.id, productVersion: disabled.version })).toThrow("معطل");
    expect(() => h.run("order.receive", { signature }, order, director)).toThrow("معطل");
  });

  it("retains server-owned restore metadata through ordinary edits and forbids financial replacement through disabled references", () => {
    const h = harness();
    const machine = h.run("machine.save", { name: "M" });
    h.run("record.disable", { reason: "إيقاف", signature }, machine);
    const restored = h.run("record.restore", { reason: "استئناف", signature }, machine);
    const edited = h.run("machine.save", { name: "M2", adminLifecycle: { state: "deleted" } }, machine);
    expect(edited.data.adminLifecycle).toEqual(restored.data.adminLifecycle);
    const collection = record("collection", "collected", { amount: 120, adminLifecycle: { state: "disabled" } });
    expect(() => applyCommand(stateOf(collection), { key: "replace-disabled-money", action: "record.correct", id: collection.id, version: 1,
      data: { mode: "replace", reason: "بديل", signature, replacement: { amount: 1 } } }, admin, now)).toThrow("معطل");
    expect(applyCommand(stateOf(collection), { key: "cancel-disabled-money", action: "record.correct", id: collection.id, version: 1,
      data: { reason: "إلغاء مستقل", signature } }, admin, now).record!.kind).toBe("correction");
  });
});
