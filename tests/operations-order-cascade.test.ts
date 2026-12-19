import { describe, expect, it } from "vitest";
import { applyCommand, stockBalance, visibleState } from "../shared/operations-engine";
import { recordAdminPolicy } from "../shared/operations-admin-lifecycle";
import { productionOrderDeletionPlan, isProductionOrderCascadeDeleted } from "../shared/operations-order-cascade";
import { operationsCommandSchema } from "../server/operations-router";
import { EMPTY_OP_STATE, type OpActor, type OpCommand, type OpData, type OpEvent, type OpMovement, type OpRecord, type OpState, type RecordKind } from "../shared/operations-model";

const at = "2026-12-19T01:00:00.000Z", now = new Date(at);
const admin: OpActor = { id: 1, role: "admin", name: "أدمن معزول", isActive: 1 };
const director: OpActor = { id: 2, role: "manager", name: "مدير", department: "production", isActive: 1 };
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const basics = { name: "جورب", size: "M", color: "أبيض", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] };
const identity = { barcode: "SHARED", name: basics.name, size: basics.size, color: basics.color, grade: "first" as const };
const record = (kind: RecordKind, id: string, data: OpData = {}, status = "active"): OpRecord => ({ id, kind, reference: `${kind.toUpperCase()}-${id}`, status, version: 1, ownerId: admin.id, assigneeId: director.id, createdAt: at, updatedAt: at, data });
const event = (row: OpRecord, key = `event-${row.id}`, action = "order.submit", data: OpData = {}): OpEvent => ({ id: `event-${key}`, key, action, recordId: row.id, recordKind: row.kind, at, actorId: admin.id, actorName: admin.name, version: row.version, snapshot: { ...structuredClone(row.data), ...data } });
const movement = (id: string, row: OpRecord, type: OpMovement["type"], pairs: number, extra: Partial<OpMovement> = {}): OpMovement => ({ id, key: id, at, recordId: row.id, batchId: null, ...identity, type, pairs, actorId: admin.id, ...extra });
function fixture() {
  const product = record("product", "op-1-1", basics), machine = record("machine", "op-2-1", { name: "M" }), shift = record("shift", "op-3-1", { name: "S" }), goal = record("goal", "op-4-1", { target: 100 });
  const order = record("production_order", "op-5-1", { ...basics, pairs: 24, productId: product.id, planId: goal.id, storedPairs: 24, attachments: ["private/operations/shared.pdf"] }, "completed");
  const yarn = record("yarn_request", "op-6-1", { productionOrderId: order.id, lines: [{ grams: 100, issuedGrams: 100, receivedGrams: 100 }] }, "received");
  const purchase = record("purchase_request", "op-7-1", { yarnRequestId: yarn.id }, "fulfilled");
  const batches = [8, 9].map(i => record("batch", `op-${i}-1`, { ...identity, orderId: order.id, yarnRequestId: yarn.id, productId: product.id, machineId: machine.id, shiftId: shift.id }, "sent"));
  const stages = ["rosso", "qalb", "kawiya", "inspection", "packing", "storage"].map((stage, i) => record("stage", `op-${10 + i}-1`, { ...identity, batchId: batches[i % 2].id, stage }, "stored"));
  const labels = stages.slice(-2).map((stage, i) => record("label", `op-${16 + i}-1`, { ...identity, stageId: stage.id, batchId: stage.data.batchId, packPairs: 12 }, "transferred"));
  const otherOrder = record("production_order", "op-18-1", { ...basics, pairs: 24, productId: product.id }, "sent");
  const otherBatch = record("batch", "op-19-1", { ...identity, orderId: otherOrder.id, machineId: machine.id, productId: product.id }, "sent");
  const unrelated = [product, machine, shift, goal, otherOrder, otherBatch];
  const records = [...unrelated, order, yarn, purchase, ...batches, ...stages, ...labels];
  const state: OpState = { revision: 30, records, events: records.map(row => event(row)), movements: [
    movement("move-26-1", stages.at(-1)!, "in", 24, { batchId: batches[0].id, orderId: order.id }),
    movement("move-27-1", otherBatch, "in", 24, { batchId: otherBatch.id, orderId: otherOrder.id }),
  ] };
  return { state, order, batches, stages, yarn, purchase, labels, unrelated, otherBatch, otherOrder };
}
const command = (state: OpState, row: OpRecord, patch: OpData = {}): OpCommand => ({ key: `delete-${state.revision}`, action: "order.deleteCascade", id: row.id, version: row.version,
  data: { reason: "إلغاء موثق", signature, confirmCascade: true, expectedRevision: state.revision, ...patch } });
const erase = (state: OpState, order: OpRecord, patch: OpData = {}) => applyCommand(state, command(state, order, patch), admin, now);

describe("production order full cascade pure reducer", () => {
  it("previews and physically removes all machines/materials/stages/labels/movements, retaining only a minimal root witness", () => {
    const f = fixture(), original = structuredClone(f.state), plan = productionOrderDeletionPlan(f.state, f.order.id);
    expect(plan.recordIds).toContain(f.order.id);
    expect(plan.byKind).toEqual({ production_order: 1, yarn_request: 1, purchase_request: 1, batch: 2, stage: 6, label: 2 });
    expect(plan.counts).toEqual({ records: 13, events: 13, movements: 1 });
    const result = erase(f.state, f.order);
    expect(f.state).toEqual(original);
    expect(result.record).toMatchObject({ id: f.order.id, reference: f.order.reference, status: "deleted", version: 2, data: { adminLifecycle: { state: "deleted" }, orderCascadeDeletion: { schemaVersion: 1, counts: plan.counts, revisionBefore: f.state.revision } } });
    expect(isProductionOrderCascadeDeleted(result.record!)).toBe(true);
    expect(Object.keys(result.record!.data).sort()).toEqual(["adminLifecycle", "orderCascadeDeletion"]);
    expect(JSON.stringify(result.record!.data)).not.toContain("private/operations");
    expect(result.state.records.filter(row => row.id !== f.order.id)).toEqual(f.unrelated);
    expect(result.state.events.some(e => plan.eventIds.includes(e.id))).toBe(false);
    expect(result.state.movements.some(m => plan.movementIds.includes(m.id))).toBe(false);
    expect(result.state.movements).toEqual([f.state.movements[1]]);
    expect(stockBalance(result.state, identity)).toBe(24);
    expect(visibleState(result.state, director).records.some(row => row.id === f.order.id)).toBe(false);
  });

  it("permits cascade of executed and disabled orders but never changes non-order deletion policy", () => {
    const f = fixture(); f.order.data.adminLifecycle = { state: "disabled" };
    expect(recordAdminPolicy(f.state, f.order).canDelete).toBe(true);
    expect(erase(f.state, f.order).record!.status).toBe("deleted");
    expect(recordAdminPolicy(f.state, f.batches[0]).canDelete).toBe(false);
    const old = { ...command(f.state, f.order), action: "record.delete", data: { reason: "إلغاء", signature } };
    expect(() => applyCommand(f.state, old, admin, now)).toThrow("order.deleteCascade");
    expect(applyCommand(f.state, { ...old, data: command(f.state, f.order).data }, admin, now).record!.status).toBe("deleted");
  });

  it.each(["confirmCascade", "expectedRevision", "reason", "signature"])("requires %s in the router and direct reducer", field => {
    const f = fixture(), c = command(f.state, f.order); delete c.data[field];
    expect(operationsCommandSchema.safeParse(c).success).toBe(false);
    expect(() => applyCommand(f.state, c, admin, now)).toThrow();
  });

  it("requires id/version, active admin, safe reason/signature and a reviewed global revision", () => {
    const f = fixture(), c = command(f.state, f.order), original = structuredClone(f.state);
    for (const actor of [director, { ...admin, isActive: 0 }, { ...admin, isActive: undefined }])
      expect(() => applyCommand(f.state, c, actor, now)).toThrow();
    for (const patch of [{ id: undefined }, { version: undefined }, { version: 2 }, { id: f.batches[0].id }]) {
      const input = { ...c, ...patch };
      expect(() => applyCommand(f.state, input, admin, now)).toThrow();
    }
    for (const data of [{ expectedRevision: 29 }, { expectedRevision: "30" }, { confirmCascade: 1 }, { reason: "<script>" }, { reason: "\u0000" }, { signature: "javascript:x" }, { reason: "س".repeat(4001) }])
      expect(() => applyCommand(f.state, { ...c, data: { ...c.data, ...data } }, admin, now)).toThrow();
    const changed = structuredClone(f.state); changed.revision++;
    expect(() => applyCommand(changed, c, admin, now)).toThrow("المراجعة");
    expect(f.state).toEqual(original);
  });

  it("same-key exact delete retry succeeds before stale revision/version, collisions and revoked authority fail", () => {
    const f = fixture(), c = command(f.state, f.order), deleted = applyCommand(f.state, c, admin, now);
    const retried = applyCommand(deleted.state, c, admin, now);
    expect(retried).toMatchObject({ idempotent: true, state: deleted.state, record: deleted.record });
    expect(() => applyCommand(deleted.state, { ...c, data: { ...c.data, reason: "مختلف" } }, admin, now)).toThrow("مفتاح");
    expect(() => applyCommand(deleted.state, c, { ...admin, id: 3 }, now)).toThrow();
    expect(() => applyCommand(deleted.state, c, director, now)).toThrow();
    expect(() => applyCommand(deleted.state, c, { ...admin, isActive: 0 }, now)).toThrow();
    expect(() => applyCommand(deleted.state, { ...c, key: "different" }, admin, now)).toThrow("تم تعديل");
  });

  it("retires order.submit without an id and multi-order batch.startGroup keys without retaining payloads", () => {
    const f = fixture();
    const submit: OpCommand = { key: "old-submit", action: "order.submit", data: { ...basics, attachments: ["private/operations/old"], signature } };
    f.state.events.push(event(f.order, submit.key, submit.action, { _command: submit }));
    const group: OpCommand = { key: "old-group", action: "batch.startGroup", data: { products: [{ orderId: f.otherOrder.id }, { orderId: f.order.id }], signature } };
    f.state.events.push(event(f.otherBatch, group.key, group.action, { _command: group, _compoundRecordIds: [f.otherBatch.id, f.batches[0].id] }));
    const result = erase(f.state, f.order);
    for (const old of [submit, group, { ...submit, data: { arbitrary: "collision" } }])
      expect(() => applyCommand(result.state, old, admin, now)).toThrow("متقاعد");
    expect(JSON.stringify(result.record!.data)).not.toContain("private/operations");
    expect(result.state.records.find(row => row.id === f.otherBatch.id)).toEqual(f.otherBatch);
  });

  it("keeps other orders/master records and explicit unrelated batch sales with a shared barcode", () => {
    const f = fixture(), invoice = record("invoice", "op-28-1", { pairs: 6, amount: 60, lines: [{ ...identity, index: 0, pairs: 6, allocations: [{ ...identity, pairs: 6, batchId: f.otherBatch.id, movementId: "move-29-1" }] }] }, "issued");
    f.state.records.push(invoice); f.state.events.push(event(invoice));
    const saleMovement = movement("move-29-1", invoice, "sale", 6, { batchId: f.otherBatch.id, orderId: f.otherOrder.id });
    f.state.movements.push(saleMovement);
    const result = erase(f.state, f.order);
    expect(result.state.records.find(row => row.id === invoice.id)).toEqual(invoice);
    expect(result.state.movements).toContainEqual(saleMovement);
    expect(stockBalance(result.state, identity)).toBe(18);
  });

  it("recomputes external shared yarn custody from surviving batches and removes only erased consumption snapshots", () => {
    const f = fixture(), custody = record("yarn_request", "op-21-1", { receivedGrams: 100, productionConsumedGrams: 50, productionRemainingGrams: 50 }, "received");
    Object.assign(f.batches[0].data, { yarnRequestId: custody.id, firstPairs: 10, secondPairs: 0, components: [{ name: "قطن", grams: 2 }], wasteGrams: 0 });
    Object.assign(f.otherBatch.data, { yarnRequestId: custody.id, firstPairs: 10, secondPairs: 0, components: [{ name: "قطن", grams: 3 }], wasteGrams: 0 });
    f.state.records.push(custody);
    f.state.events.push(event(custody, "consume-deleted", "yarn.consume", { batchId: f.batches[0].id, batchConsumedGrams: 20, deltaGrams: 20 }), event(custody, "consume-surviving", "yarn.consume", { batchId: f.otherBatch.id, batchConsumedGrams: 30, deltaGrams: 30 }));
    const result = erase(f.state, f.order), next = result.state.records.find(row => row.id === custody.id)!;
    expect(next.version).toBe(2);
    expect(next.data).toMatchObject({ receivedGrams: 100, productionConsumedGrams: 30, productionRemainingGrams: 70 });
    expect(result.state.events.some(e => e.action === "yarn.consume" && e.snapshot.batchId === f.batches[0].id)).toBe(false);
    expect(result.state.events.some(e => e.action === "yarn.consume" && e.snapshot.batchId === f.otherBatch.id && e.snapshot.deltaGrams === 30)).toBe(true);
  });

  it("preserves mixed invoice allocations and recalculates sales with no guessed amount when zero-valued", () => {
    const f = fixture(), sale = record("sales_order", "op-22-1", { lines: [{ ...identity, pairs: 12, deliveredPairs: 12 }], invoicedAmount: 0 }, "delivered");
    const invoice = record("invoice", "op-23-1", { saleId: sale.id, pairs: 12, amount: 0, invoiceNumber: "MIXED", invoiceDate: "2026-12-18", lines: [{ ...identity, index: 0, pairs: 12, allocations: [
      { ...identity, pairs: 6, batchId: f.batches[0].id, movementId: "move-28-1" },
      { ...identity, pairs: 6, batchId: f.otherBatch.id, movementId: "move-28-2" },
    ] }] }, "issued");
    f.state.records.push(sale, invoice); f.state.events.push(event(sale, "sales-deliver", "sales.deliver"), event(invoice, "invoice-deliver", "sales.deliver"));
    f.state.movements.push(movement("move-28-1", invoice, "sale", 6, { batchId: f.batches[0].id, salesOrderId: sale.id }), movement("move-28-2", invoice, "sale", 6, { batchId: f.otherBatch.id, salesOrderId: sale.id }));
    const financialAdjustments = [{ recordId: invoice.id, amount: 0 }];
    const plan = productionOrderDeletionPlan(f.state, f.order.id, { financialAdjustments }), result = erase(f.state, f.order, { financialAdjustments });
    expect(plan.recordIds).not.toContain(invoice.id);
    const retained = result.state.records.find(row => row.id === invoice.id)!;
    expect(retained).toMatchObject({ version: 2, data: { pairs: 6, amount: 0 } });
    expect(retained.data.lines[0].allocations).toEqual([invoice.data.lines[0].allocations[1]]);
    expect(result.state.records.find(row => row.id === sale.id)).toMatchObject({ status: "partial", version: 2, data: { invoicedAmount: 0, lines: [{ deliveredPairs: 6 }] } });
    expect(result.state.events.some(e => plan.eventIds.includes(e.id))).toBe(false);
    expect(result.state.events.find(e => e.recordId === invoice.id && e.action === "sales.deliver")!.snapshot.pairs).toBe(6);
    // Until the owner approves financial distribution, no amount is silently invented.
    invoice.data.amount = 120;
    expect(() => erase(f.state, f.order)).toThrow("اعتماد توزيع");
  });

  it("uses quantity provenance not a shared barcode to split legacy sale/return movements and replaces old movement IDs", () => {
    const f = fixture(), sale = record("sales_order", "op-22-1", { lines: [{ ...identity, pairs: 30, deliveredPairs: 30 }], invoicedAmount: 0 }, "delivered");
    const invoice = record("invoice", "op-23-1", { saleId: sale.id, pairs: 30, amount: 0, lines: [{ ...identity, index: 0, pairs: 30, allocations: [{ ...identity, pairs: 30, batchId: null, movementId: "move-28-1" }] }] }, "issued");
    const ret = record("return", "op-24-1", { ...identity, saleId: sale.id, pairs: 26, amount: 0 }, "received");
    f.state.records.push(sale, invoice, ret);
    f.state.movements.push(movement("move-28-1", invoice, "sale", 30, { salesOrderId: sale.id }), movement("move-29-1", ret, "return", 26));
    const result = erase(f.state, f.order, { financialAdjustments: [{ recordId: invoice.id, amount: 0 }, { recordId: ret.id, amount: 0 }] }), keptInvoice = result.state.records.find(r => r.id === invoice.id)!;
    expect(keptInvoice.data.pairs).toBe(6);
    expect(result.state.records.find(r => r.id === ret.id)!.data.pairs).toBe(2);
    expect(result.state.movements.some(m => ["move-28-1", "move-29-1"].includes(m.id))).toBe(false);
    expect(result.state.movements.find(m => m.id === keptInvoice.data.lines[0].allocations[0].movementId)!.pairs).toBe(6);
    expect(stockBalance(result.state, identity)).toBe(20);
    const second = erase(result.state, result.state.records.find(r => r.id === f.otherOrder.id)!);
    expect(second.state.movements).toHaveLength(0);
    expect(second.state.records.some(r => [invoice.id, ret.id].includes(r.id))).toBe(false);
  });

  it("updates a shared invoice correction snapshot/effects and keeps only surviving compensation allocations", () => {
    const f = fixture(), sale = record("sales_order", "op-22-1", { lines: [{ ...identity, pairs: 30, deliveredPairs: 0 }], invoicedAmount: 0 }, "approved");
    const invoice = record("invoice", "op-23-1", { saleId: sale.id, pairs: 30, amount: 0, lines: [{ ...identity, index: 0, pairs: 30, allocations: [{ ...identity, pairs: 30, batchId: null, movementId: "move-28-1" }] }] }, "issued");
    const correction = record("correction", "op-24-1", { targetId: invoice.id, originalId: invoice.id, saleId: sale.id, effect: "void", originalSnapshot: structuredClone(invoice), invoiceAmountDelta: 0, stockMovementIds: ["move-29-1"], financialEffects: [{ account: "sales", amount: 0, originalRecordId: invoice.id }] }, "applied");
    f.state.records.push(sale, invoice, correction);
    f.state.events.push(event(correction, "shared-corrected", "record.correct"));
    f.state.movements.push(movement("move-28-1", invoice, "sale", 30, { salesOrderId: sale.id }), movement("move-29-1", correction, "correction_in", 30, { originalMovementId: "move-28-1", salesOrderId: sale.id }));
    const result = erase(f.state, f.order, { financialAdjustments: [{ recordId: invoice.id, amount: 0 }] }), next = result.state.records.find(r => r.id === correction.id)!;
    expect(next.version).toBe(2);
    expect(next.data.originalSnapshot.data.pairs).toBe(6);
    expect(next.data.invoicedAmount).toBe(0);
    expect(next.data.stockMovementIds).toHaveLength(1);
    const compensation = result.state.movements.find(m => m.id === next.data.stockMovementIds[0])!;
    expect(compensation.pairs).toBe(6);
    expect(compensation.originalMovementId).toBe(next.data.originalSnapshot.data.lines[0].allocations[0].movementId);
    expect(stockBalance(result.state, identity)).toBe(24);
    expect(JSON.stringify(next)).not.toContain('"move-28-1"');
    expect(JSON.stringify(next)).not.toContain('"move-29-1"');
  });

  it("removes invoices/returns and their financial corrections tied only to the removed order", () => {
    const f = fixture(), sale = record("sales_order", "op-22-1", { lines: [{ ...identity, pairs: 6, deliveredPairs: 0 }], invoicedAmount: 0 }, "approved");
    const invoice = record("invoice", "op-23-1", { saleId: sale.id, pairs: 6, amount: 60, lines: [{ ...identity, index: 0, pairs: 6, allocations: [{ ...identity, pairs: 6, batchId: f.batches[0].id, movementId: "move-28-1" }] }] }, "issued");
    const correction = record("correction", "op-24-1", { targetId: invoice.id, originalId: invoice.id, effect: "void", originalSnapshot: structuredClone(invoice), stockMovementIds: ["move-29-1"], financialEffects: [{ account: "sales", amount: -60, originalRecordId: invoice.id }] }, "applied");
    f.state.records.push(sale, invoice, correction);
    f.state.events.push(event(invoice, "sold", "sales.deliver"), event(correction, "corrected", "record.correct"));
    f.state.movements.push(movement("move-28-1", invoice, "sale", 6, { batchId: f.batches[0].id, salesOrderId: sale.id }), movement("move-29-1", correction, "correction_in", 6, { batchId: f.batches[0].id, originalMovementId: "move-28-1" }));
    const result = erase(f.state, f.order);
    expect(result.state.records.some(row => [invoice.id, correction.id].includes(row.id))).toBe(false);
    expect(result.state.records.find(row => row.id === sale.id)!.data.invoicedAmount).toBe(0);
    expect(stockBalance(result.state, identity)).toBe(24);
  });
  it("removes v2 dispatch quantities once across partial invoices and exact allocated collections, preserving mixed actual amounts", () => {
    const f = fixture();
    const sale = record("sales_order", "op-22-1", { commercialWorkflowVersion: 2, lines: [{ ...identity, pairs: 12, deliveredPairs: 12 }], invoicedAmount: 120 }, "delivered");
    const a = { ...identity, pairs: 6, batchId: f.batches[0].id, movementId: "move-28-1" };
    const b = { ...identity, pairs: 6, batchId: f.otherBatch.id, movementId: "move-28-2" };
    const dispatch = record("sales_dispatch", "op-23-1", { commercialWorkflowVersion: 2, saleId: sale.id, pairs: 12, lines: [{ ...identity, index: 0, pairs: 12, allocations: [a, b] }] }, "dispatched");
    const first = record("invoice", "op-24-1", { commercialWorkflowVersion: 2, saleId: sale.id, pairs: 2, amount: 20, lines: [{ ...identity, index: 0, pairs: 2, allocations: [{ ...a, dispatchId: dispatch.id, pairs: 2, offsetPairs: 0 }] }] }, "issued");
    const mixed = record("invoice", "op-25-1", { commercialWorkflowVersion: 2, saleId: sale.id, pairs: 10, amount: 100, lines: [{ ...identity, index: 0, pairs: 10, allocations: [{ ...a, dispatchId: dispatch.id, pairs: 4, offsetPairs: 2 }, { ...b, dispatchId: dispatch.id, offsetPairs: 0 }] }] }, "issued");
    const paidFirst = record("collection", "op-26-1", { invoiceId: first.id, amount: 20 }, "collected");
    const paidMixed = record("collection", "op-27-1", { invoiceId: mixed.id, amount: 50 }, "collected");
    const external = record("invoice", "op-28-1", { commercialWorkflowVersion: 2, customerId: "same-customer", pairs: 7, amount: 777, lines: [] }, "issued");
    const added = [sale, dispatch, first, mixed, paidFirst, paidMixed, external];
    f.state.records.push(...added); f.state.events.push(...added.map(r => event(r)));
    f.state.movements.push(movement(a.movementId, dispatch, "sale", 6, { batchId: f.batches[0].id, salesOrderId: sale.id }), movement(b.movementId, dispatch, "sale", 6, { batchId: f.otherBatch.id, salesOrderId: sale.id }));
    const review = productionOrderDeletionPlan(f.state, f.order.id, { preview: true });
    expect(review.financialRequirements).toEqual(expect.arrayContaining([
      expect.objectContaining({ recordId: first.id, removedAmount: 20, remainingAmount: 0 }),
      expect.objectContaining({ recordId: mixed.id, requiresAmount: true, removedAmount: null }),
      expect.objectContaining({ recordId: paidFirst.id, removedAmount: 20, remainingAmount: 0 }),
      expect.objectContaining({ recordId: paidMixed.id, requiresAmount: true, removedAmount: null }),
    ]));
    expect(() => erase(f.state, f.order)).toThrow("اعتماد توزيع");
    const result = erase(f.state, f.order, { financialAdjustments: [{ recordId: mixed.id, amount: 30 }, { recordId: paidMixed.id, amount: 20 }] });
    expect(result.state.records.some(r => r.id === first.id || r.id === paidFirst.id)).toBe(false);
    expect(result.state.records.find(r => r.id === dispatch.id)).toMatchObject({ data: { pairs: 6, lines: [{ pairs: 6, allocations: [b] }] } });
    expect(result.state.records.find(r => r.id === mixed.id)).toMatchObject({ data: { pairs: 6, amount: 70 } });
    expect(result.state.records.find(r => r.id === paidMixed.id)).toMatchObject({ data: { amount: 30 } });
    expect(result.state.records.find(r => r.id === external.id)).toEqual(external);
    expect(result.state.records.find(r => r.id === sale.id)).toMatchObject({ status: "partial", data: { invoicedAmount: 70, invoicedPairs: 6, lines: [{ deliveredPairs: 6, invoicedPairs: 6 }] } });
    expect(stockBalance(result.state, identity)).toBe(18);
  });

  it("shifts surviving v2 partial invoice offsets when a legacy shared movement loses its exact FIFO prefix", () => {
    const f = fixture();
    const sale = record("sales_order", "op-22-1", { commercialWorkflowVersion: 2, lines: [{ ...identity, pairs: 30, deliveredPairs: 30 }] }, "delivered");
    const allocation = { ...identity, pairs: 30, batchId: null, movementId: "move-28-1" };
    const dispatch = record("sales_dispatch", "op-23-1", { commercialWorkflowVersion: 2, saleId: sale.id, pairs: 30, lines: [{ ...identity, index: 0, pairs: 30, allocations: [allocation] }] }, "dispatched");
    const invoice = (id: string, start: number, pairs: number, amount: number) => record("invoice", id, { commercialWorkflowVersion: 2, saleId: sale.id, pairs, amount, lines: [{ ...identity, index: 0, pairs, allocations: [{ ...allocation, dispatchId: dispatch.id, offsetPairs: start, pairs }] }] }, "issued");
    const first = invoice("op-24-1", 0, 10, 100), mixed = invoice("op-25-1", 10, 15, 150), last = invoice("op-26-1", 25, 5, 50);
    const added = [sale, dispatch, first, mixed, last]; f.state.records.push(...added); f.state.events.push(...added.map(r => event(r)));
    f.state.movements.push(movement("move-28-1", dispatch, "sale", 30, { salesOrderId: sale.id }));
    const result = erase(f.state, f.order, { financialAdjustments: [{ recordId: mixed.id, amount: 140 }] });
    expect(result.state.records.some(r => r.id === first.id)).toBe(false);
    const keptMixed = result.state.records.find(r => r.id === mixed.id)!, keptLast = result.state.records.find(r => r.id === last.id)!;
    expect(keptMixed.data).toMatchObject({ pairs: 1, amount: 10, lines: [{ allocations: [{ offsetPairs: 0, pairs: 1 }] }] });
    expect(keptLast.data).toMatchObject({ pairs: 5, amount: 50, lines: [{ allocations: [{ offsetPairs: 1, pairs: 5 }] }] });
    const id = keptMixed.data.lines[0].allocations[0].movementId;
    expect(id).not.toBe("move-28-1"); expect(keptLast.data.lines[0].allocations[0].movementId).toBe(id);
    expect(result.state.movements.find(m => m.id === id)?.pairs).toBe(6);
    expect(result.state.records.find(r => r.id === sale.id)).toMatchObject({ data: { invoicedPairs: 6, invoicedAmount: 60, lines: [{ deliveredPairs: 6 }] } });
  });
});
