import { describe, expect, it } from "vitest";
import { applyCommand } from "../shared/operations-engine";
import { executeProductionOrderDeletion, productionOrderDeletionPlan } from "../shared/operations-order-cascade";
import { buildOperationsReport } from "../shared/operations-reports";
import { operationsCommandSchema } from "../server/operations-router";
import type { OpActor, OpCommand, OpData, OpEvent, OpMovement, OpRecord, OpState } from "../shared/operations-model";

const businessDay = "2026-12-15", correctionDay = "2026-12-16", deletionDay = "2026-12-19";
const at = `${businessDay}T08:00:00Z`, deletedAt = new Date(`${deletionDay}T08:00:00Z`);
const admin: OpActor = { id: 1, role: "admin", name: "أدمن مراجعة مالية", isActive: 1 };
const signature = "data:image/png;base64,YQ==";
const identity = { barcode: "EXACT", name: "جورب", size: "M", color: "أبيض", grade: "first" as const };
const row = (kind: OpRecord["kind"], id: string, data: OpData, status = "active"): OpRecord => ({
  id, kind, data, status, reference: `REF-${id}`, version: 1, ownerId: admin.id, assigneeId: null, createdAt: at, updatedAt: at,
});
const event = (r: OpRecord, action: string): OpEvent => ({ id: `event-${r.id}`, key: `key-${r.id}`, action,
  recordId: r.id, recordKind: r.kind, at, actorId: admin.id, actorName: admin.name, version: 1, signature, snapshot: structuredClone(r.data) });
const move = (id: string, recordId: string, type: OpMovement["type"], pairs: number, batchId: string | null = null): OpMovement => ({
  id, key: id, recordId, type, pairs, batchId, at, actorId: admin.id, ...identity,
});
function fixture() {
  const order = row("production_order", "op-1-1", { pairs: 10 }, "completed");
  const otherOrder = row("production_order", "op-2-1", { pairs: 10 }, "completed");
  const batch = row("batch", "op-3-1", { orderId: order.id });
  const otherBatch = row("batch", "op-4-1", { orderId: otherOrder.id });
  const sale = row("sales_order", "op-5-1", { customer: { name: "اسم واحد لا يثبت العلاقة" }, invoicedAmount: 450,
    lines: [{ ...identity, pairs: 10, deliveredPairs: 10 }, { ...identity, name: "بند مستقل", pairs: 10, deliveredPairs: 10 }] }, "delivered");
  const invoice = row("invoice", "op-6-1", { saleId: sale.id, invoiceNumber: "MIX-450", invoiceDate: businessDay, amount: 450, pairs: 20,
    lines: [
      { ...identity, index: 0, pairs: 10, allocations: [{ ...identity, movementId: "move-3-1", batchId: batch.id, pairs: 10 }] },
      { ...identity, name: "بند مستقل", index: 1, pairs: 10, allocations: [{ ...identity, movementId: "move-3-2", batchId: otherBatch.id, pairs: 10 }] },
    ] }, "issued");
  const partial = row("collection", "op-7-1", { customer: { name: "اسم واحد لا يثبت العلاقة" }, amount: 500, method: "receipt" }, "collected");
  const full = row("collection", "op-8-1", { customer: { name: "اسم مختلف ومثبت إداريًا" }, amount: 80.55, method: "transfer" }, "collected");
  const zero = row("collection", "op-9-1", { customer: { name: "عميل ثالث" }, amount: 30, method: "network" }, "collected");
  const unselected = row("collection", "op-10-1", { customer: structuredClone(partial.data.customer), amount: 250, method: "receipt" }, "collected");
  const state: OpState = { revision: 20, records: [order, otherOrder, batch, otherBatch, sale, invoice, partial, full, zero, unselected],
    events: [event(invoice, "sales.deliver"), ...[partial, full, zero, unselected].map(r => event(r, "collection.save"))],
    movements: [move("move-1-1", batch.id, "in", 10, batch.id), move("move-2-1", otherBatch.id, "in", 10, otherBatch.id),
      move("move-3-1", invoice.id, "sale", 10, batch.id), move("move-3-2", invoice.id, "sale", 10, otherBatch.id)] };
  return { state, order, otherOrder, batch, otherBatch, sale, invoice, partial, full, zero, unselected };
}
const deletion = (f: ReturnType<typeof fixture>, financialAdjustments?: unknown): OpCommand => ({ key: "financial-delete", action: "order.deleteCascade",
  id: f.order.id, version: f.order.version, data: { reason: "اعتماد العلاقة الفعلية والمبالغ الصريحة", signature, confirmCascade: true, expectedRevision: f.state.revision,
    ...(financialAdjustments === undefined ? {} : { financialAdjustments }) } });
const report = (state: OpState, day: string) => buildOperationsReport(state, day, day).metrics;

describe("production order cascade exact explicit finance", () => {
  it("previews missing actual amounts without guessing, keeps structural scope, and refuses strict/direct execution", () => {
    const f = fixture(), before = structuredClone(f.state);
    const preview = productionOrderDeletionPlan(f.state, f.order.id, { preview: true });
    expect(preview.financialRequirements).toEqual([{ recordId: f.invoice.id, kind: "invoice", reference: f.invoice.reference,
      originalAmount: 450, removedAmount: null, remainingAmount: null, requiresAmount: true }]);
    expect(() => productionOrderDeletionPlan(f.state, f.order.id)).toThrow("المبلغ الفعلي");
    expect(() => applyCommand(f.state, deletion(f), admin, deletedAt)).toThrow("المبلغ الفعلي");
    expect(() => executeProductionOrderDeletion(f.state, preview, deletion(f), admin, deletedAt.toISOString(), "سبب", signature)).toThrow("غير مكتملة");
    const strict = productionOrderDeletionPlan(f.state, f.order.id, { financialAdjustments: [{ recordId: f.invoice.id, amount: 120 }] });
    for (const key of ["recordIds", "updatedRecordIds", "eventIds", "movementIds", "counts"] as const) expect(preview[key]).toEqual(strict[key]);
    expect(f.state).toEqual(before);
  });

  it("removes manual 120 from mixed 450, not a pair ratio, preserving the unrelated line/order and real business dates", () => {
    const f = fixture(), before = structuredClone(f.state), adjustments = [{ recordId: f.invoice.id, amount: 120 }];
    const plan = productionOrderDeletionPlan(f.state, f.order.id, { financialAdjustments: adjustments });
    expect(productionOrderDeletionPlan(f.state, f.order.id, { financialAdjustments: adjustments, preview: true })).toEqual(plan);
    const result = applyCommand(f.state, deletion(f, adjustments), admin, deletedAt);
    const kept = result.state.records.find(r => r.id === f.invoice.id)!;
    expect(kept).toMatchObject({ version: 2, data: { amount: 330, pairs: 10 } });
    expect(kept.data.lines).toEqual([f.invoice.data.lines[1]]);
    expect(result.state.records.find(r => r.id === f.otherOrder.id)).toEqual(f.otherOrder);
    expect(result.state.records.find(r => r.id === f.otherBatch.id)).toEqual(f.otherBatch);
    expect(result.state.records.find(r => r.id === f.sale.id)).toMatchObject({ data: { invoicedAmount: 330, lines: [{ deliveredPairs: 0 }, { deliveredPairs: 10 }] } });
    expect(result.record!.data.orderCascadeDeletion.financialEffects).toEqual(plan.financialRequirements);
    expect(report(before, businessDay).invoiceAmount).toBe(450);
    expect(report(result.state, businessDay).invoiceAmount).toBe(330);
    expect(report(result.state, deletionDay).invoiceAmount).toBe(0);
    expect(result.state.events.find(e => e.action === "sales.deliver" && e.recordId === f.invoice.id)).toMatchObject({ at, snapshot: { amount: 330, pairs: 10 } });
    expect(f.state).toEqual(before);
  });

  it("changes only explicitly selected collections: partial/full/zero, regardless of customer names, and records exact evidence", () => {
    const f = fixture();
    const adjustments = [{ recordId: f.zero.id, amount: 0 }, { recordId: f.partial.id, amount: 120.11 },
      { recordId: f.invoice.id, amount: 120 }, { recordId: f.full.id, amount: 80.55 }];
    const c = deletion(f, adjustments), plan = productionOrderDeletionPlan(f.state, f.order.id, { financialAdjustments: adjustments });
    expect(operationsCommandSchema.safeParse(c).success).toBe(true);
    expect(plan.financialAdjustments).toEqual([...adjustments].sort((a, b) => a.recordId.localeCompare(b.recordId)));
    const result = applyCommand(f.state, c, admin, deletedAt);
    expect(result.state.records.find(r => r.id === f.partial.id)).toMatchObject({ version: 2, data: { amount: 379.89 } });
    expect(result.state.records.some(r => r.id === f.full.id)).toBe(false);
    expect(result.state.records.find(r => r.id === f.zero.id)).toMatchObject({ version: 2, data: { amount: 30 } });
    expect(result.state.records.find(r => r.id === f.unselected.id)).toEqual(f.unselected);
    expect(result.state.events.find(e => e.id === `event-${f.unselected.id}`)).toEqual(f.state.events.find(e => e.id === `event-${f.unselected.id}`));
    expect(result.record!.data.orderCascadeDeletion.financialEffects).toEqual(plan.financialRequirements);
    expect(plan.financialRequirements).toContainEqual({ recordId: f.partial.id, kind: "collection", reference: f.partial.reference,
      originalAmount: 500, removedAmount: 120.11, remainingAmount: 379.89, requiresAmount: true });
    expect(report(f.state, businessDay).collectionAmount).toBeCloseTo(860.55, 2);
    expect(report(result.state, businessDay).collectionAmount).toBeCloseTo(659.89, 2);
    expect(report(result.state, deletionDay).collectionAmount).toBe(0);
    expect(applyCommand(result.state, c, admin, deletedAt)).toMatchObject({ idempotent: true, state: result.state });
    expect(() => applyCommand(result.state, deletion(f, [{ recordId: f.invoice.id, amount: 121 }]), admin, deletedAt)).toThrow("مفتاح");
    const stale = structuredClone(f.state); stale.revision++;
    expect(() => applyCommand(stale, c, admin, deletedAt)).toThrow("المراجعة");
    const first = f.state.events.find(e => e.recordId === f.partial.id)!;
    expect(() => applyCommand(result.state, { key: first.key, action: "collection.save", data: f.partial.data }, admin, deletedAt)).toThrow("متقاعد");
  });

  it.each([NaN, Infinity, -1, 450.01, 0.001, 1.005, "120", null])("rejects invalid financial amount %s in preview and strict without mutation", amount => {
    const f = fixture(), original = structuredClone(f.state), financialAdjustments = [{ recordId: f.invoice.id, amount }];
    for (const preview of [true, false]) expect(() => productionOrderDeletionPlan(f.state, f.order.id, { preview, financialAdjustments: financialAdjustments as any })).toThrow();
    expect(() => applyCommand(f.state, deletion(f, financialAdjustments), admin, deletedAt)).toThrow();
    if (amount !== 450.01) expect(operationsCommandSchema.safeParse(deletion(f, financialAdjustments)).success).toBe(false);
    expect(f.state).toEqual(original);
  });

  it("rejects unknown/nonfinancial/unaffected/duplicate and malformed entries, including in preview", () => {
    const f = fixture();
    const unrelated = row("invoice", "op-11-1", { amount: 90, pairs: 2, lines: [] }, "issued"); f.state.records.push(unrelated);
    const bad: unknown[] = [null, {}, [{ recordId: "unknown", amount: 0 }], [{ recordId: f.order.id, amount: 0 }],
      [{ recordId: unrelated.id, amount: 1 }], [{ recordId: f.invoice.id, amount: 120 }, { recordId: f.invoice.id, amount: 120 }],
      [{ recordId: f.invoice.id, amount: 120, extra: true }], [{ recordId: f.invoice.id }], [{ amount: 120 }], [{ recordId: " ", amount: 0 }]];
    for (const financialAdjustments of bad) {
      expect(() => productionOrderDeletionPlan(f.state, f.order.id, { preview: true, financialAdjustments: financialAdjustments as any })).toThrow();
      expect(() => applyCommand(f.state, deletion(f, financialAdjustments), admin, deletedAt)).toThrow();
    }
    expect(() => applyCommand(f.state, { ...deletion(f), data: { ...deletion(f).data, preview: true } }, admin, deletedAt)).toThrow("حمولة");
  });

  it("requires explicit zero for a free share and subtracts fixed-point cents without float drift", () => {
    const f = fixture(); f.invoice.data.amount = 0.3;
    const financialAdjustments = [{ recordId: f.invoice.id, amount: 0.1 }];
    expect(applyCommand(f.state, deletion(f, financialAdjustments), admin, deletedAt).state.records.find(r => r.id === f.invoice.id)!.data.amount).toBe(0.2);
    f.invoice.data.amount = 0;
    expect(() => productionOrderDeletionPlan(f.state, f.order.id)).toThrow();
    expect(applyCommand(f.state, deletion(f, [{ recordId: f.invoice.id, amount: 0 }]), admin, deletedAt).state.records.find(r => r.id === f.invoice.id)!.data.amount).toBe(0);
  });

  it("fully owned invoices/returns remove their actual registered amounts without requiring manual entries", () => {
    const f = fixture();
    f.invoice.data.lines = [f.invoice.data.lines[0]]; f.invoice.data.pairs = 10; f.invoice.data.amount = 137.91;
    f.state.movements = f.state.movements.filter(m => m.id !== "move-3-2");
    f.state.movements.find(m => m.id === "move-3-1")!.salesOrderId = f.sale.id;
    const ret = row("return", "op-11-1", { ...identity, saleId: f.sale.id, invoiceDate: businessDay, pairs: 3, amount: 23.47 }, "received");
    f.state.records.push(ret); f.state.events.push(event(ret, "return.receive")); f.state.movements.push({ ...move("move-4-1", ret.id, "return", 3), salesOrderId: f.sale.id });
    const plan = productionOrderDeletionPlan(f.state, f.order.id), result = applyCommand(f.state, deletion(f), admin, deletedAt);
    expect(plan.financialRequirements).toContainEqual({ recordId: f.invoice.id, kind: "invoice", reference: f.invoice.reference,
      originalAmount: 137.91, removedAmount: 137.91, remainingAmount: 0, requiresAmount: false });
    expect(plan.financialRequirements).toContainEqual({ recordId: ret.id, kind: "return", reference: ret.reference,
      originalAmount: 23.47, removedAmount: 23.47, remainingAmount: 0, requiresAmount: false });
    expect(result.state.records.some(r => [ret.id, f.invoice.id].includes(r.id))).toBe(false);
    expect(() => productionOrderDeletionPlan(f.state, f.order.id, { financialAdjustments: [{ recordId: f.invoice.id, amount: 1 }] })).toThrow("بالكامل");
    expect(report(result.state, businessDay)).toMatchObject({ invoiceAmount: 0, returnAmount: 0 });
  });

  it("updates mixed return/invoice/collection correction snapshots, deltas and actual historical periods", () => {
    const f = fixture();
    // One legacy invoice movement consumes 10 pairs from each order; return 12
    // therefore contains 10 erased pairs and 2 surviving pairs, not a money ratio.
    f.invoice.data.lines = [{ ...identity, index: 0, pairs: 20, allocations: [{ ...identity, movementId: "move-3-1", batchId: null, pairs: 20 }] }];
    f.state.movements = f.state.movements.filter(m => m.id !== "move-3-2");
    Object.assign(f.state.movements.find(m => m.id === "move-3-1")!, { pairs: 20, batchId: null, salesOrderId: f.sale.id });
    const ret = row("return", "op-11-1", { ...identity, saleId: f.sale.id, invoiceDate: businessDay, pairs: 12, amount: 90 }, "received");
    f.state.records.push(ret); f.state.events.push(event(ret, "return.receive")); f.state.movements.push({ ...move("move-4-1", ret.id, "return", 12), salesOrderId: f.sale.id });
    const preview = productionOrderDeletionPlan(f.state, f.order.id, { preview: true });
    expect(preview.financialRequirements.find(e => e.recordId === ret.id)).toMatchObject({ originalAmount: 90, removedAmount: null, requiresAmount: true });
    expect(() => productionOrderDeletionPlan(f.state, f.order.id, { financialAdjustments: [{ recordId: f.invoice.id, amount: 120 }] })).toThrow("المبلغ الفعلي");
    for (const target of [ret, f.invoice, f.partial]) {
      const result = applyCommand(f.state, { key: `correct-${target.id}`, action: "record.correct", id: target.id, version: target.version,
        data: { reason: "تصحيح مالي فعلي", signature } }, admin, new Date(`${correctionDay}T08:00:00Z`));
      f.state = result.state;
    }
    const financialAdjustments = [{ recordId: f.invoice.id, amount: 120 }, { recordId: ret.id, amount: 55 }, { recordId: f.partial.id, amount: 120 }];
    const c = deletion(f, financialAdjustments), result = applyCommand(f.state, c, admin, deletedAt);
    for (const [targetId, amount, field] of [[f.invoice.id, 330, "invoiceAmountDelta"], [ret.id, 35, "returnAmountDelta"], [f.partial.id, 380, "collectionAmountDelta"]] as const) {
      const correction = result.state.records.find(r => r.kind === "correction" && r.data.targetId === targetId)!;
      expect(correction.data.originalSnapshot.data.amount).toBe(amount);
      expect(correction.data[field]).toBe(-amount);
      expect(correction.data.financialEffects[0].amount).toBe(-amount);
      expect(result.state.events.find(e => e.recordId === correction.id && e.action === "record.correct")!.snapshot[field]).toBe(-amount);
    }
    expect(report(result.state, businessDay)).toMatchObject({ invoiceAmount: 330, returnAmount: 35 });
    expect(report(result.state, businessDay).collectionAmount).toBeCloseTo(740.55, 2);
    expect(report(result.state, correctionDay)).toMatchObject({ invoiceAmount: -330, returnAmount: -35, collectionAmount: -380 });
    expect(report(result.state, deletionDay)).toMatchObject({ invoiceAmount: 0, returnAmount: 0, collectionAmount: 0 });
    const retainedReturn = result.state.records.find(r => r.id === ret.id)!;
    expect(retainedReturn.data).toMatchObject({ pairs: 2, amount: 35 });
  });
});
