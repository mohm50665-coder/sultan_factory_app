import { describe, expect, it } from "vitest";
import { applyCommand } from "../shared/operations-engine";
import { validateProductionOrderDeletionResponse } from "../shared/operations-order-cascade-response";
import { EMPTY_OP_STATE, OP_MODULES, type OpActor, type OpCommand, type OpRecord } from "../shared/operations-model";

const admin: OpActor = { id: 1, name: "أدمن الاختبار", role: "admin", isActive: 1 };
const at = new Date("2026-12-19T03:00:00Z");
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
function fixture(financial = false) {
  const order: OpRecord = { id: "op-2-1", kind: "production_order", reference: "PRODUCTION_ORDER-000001", status: "received", version: 3, ownerId: 1, assigneeId: 1, createdAt: at.toISOString(), updatedAt: at.toISOString(), data: { name: "منتج اختبار", size: "M", color: "أبيض", pairs: 12 } };
  const batch: OpRecord = { ...order, id: "op-3-1", kind: "batch", reference: "BATCH-000001", status: "sent", version: 2, data: { orderId: order.id, name: "منتج اختبار", size: "M", color: "أبيض", firstPairs: 12, secondPairs: 0, barcode: "LOT-CASCADE" } };
  const before = { ...EMPTY_OP_STATE(), revision: 5, records: [order, batch] };
  before.events.push({ id: "evt-before", key: "before-start", recordId: batch.id, recordKind: "batch", action: "batch.start", at: at.toISOString(), actorId: 1, actorName: admin.name, version: 1, snapshot: { ...batch.data } });
  before.movements.push({ id: "move-before", key: "move-before", recordId: batch.id, batchId: batch.id, orderId: order.id, barcode: "LOT-CASCADE", name: "منتج اختبار", size: "M", color: "أبيض", grade: "first", pairs: 12, type: "in", actorId: 1, at: at.toISOString() });
  const command: OpCommand = { key: "cascade-response-test", action: "order.deleteCascade", id: order.id, version: order.version, data: { reason: "حذف كامل للاختبار", signature, confirmCascade: true, expectedRevision: before.revision } };
  if (financial) {
    const otherBatch: OpRecord = { ...batch, id: "op-4-1", reference: "BATCH-000002", data: { ...batch.data, orderId: "other-order" } };
    const invoice: OpRecord = { ...order, id: "op-5-1", kind: "invoice", reference: "INVOICE-000001", status: "issued", data: {
      amount: 250.75, pairs: 24, lines: [{ index: 0, pairs: 24, allocations: [
        { batchId: batch.id, movementId: "move-sale-1", pairs: 12 },
        { batchId: otherBatch.id, movementId: "move-sale-2", pairs: 12 },
      ] }],
    } };
    const collection: OpRecord = { ...order, id: "op-6-1", kind: "collection", reference: "COLLECTION-000001", status: "collected", data: { amount: 400.5, customer: { name: "عميل مشترك" } } };
    before.records.push(otherBatch, invoice, collection);
    before.movements.push(
      { ...before.movements[0], id: "move-other-in", key: "other-in", recordId: otherBatch.id, batchId: otherBatch.id, orderId: "other-order" },
      { ...before.movements[0], id: "move-sale-1", key: "sale-1", recordId: invoice.id, type: "sale" },
      { ...before.movements[0], id: "move-sale-2", key: "sale-2", recordId: invoice.id, batchId: otherBatch.id, orderId: "other-order", type: "sale" },
    );
    command.data.financialAdjustments = [
      { recordId: invoice.id, amount: 113.35 },
      { recordId: collection.id, amount: 85.25 },
    ];
  }
  const applied = applyCommand(before, command, admin, at);
  const result = { ...applied, snapshot: { ...structuredClone(applied.state), staff: [admin], permissions: [...OP_MODULES], productCatalog: [], serverTime: at.toISOString() } };
  return { before, command, result, batch };
}

describe("confirmed production-order cascade receipt", () => {
  it("accepts the real reducer receipt only when both ledgers contain the same minimal witness", () => {
    const { before, command, result } = fixture();
    expect(() => validateProductionOrderDeletionResponse(result, command, before, admin)).not.toThrow();
  });
  it("accepts read-only order identity overlays and database JSON key ordering", () => {
    const { before, command, result } = fixture();
    for (const state of [result.state, result.snapshot]) {
      const witness = state.records.find((record) => record.id === command.id)!;
      witness.data = Object.fromEntries(Object.entries({ ...witness.data, orderId: witness.id, orderNumber: witness.reference, orderDate: witness.createdAt, orderKind: "product" }).reverse());
    }
    expect(() => validateProductionOrderDeletionResponse(result, command, before, admin)).not.toThrow();
  });
  it("accepts an exact idempotent retry without demanding a second revision increment", () => {
    const { before, command, result } = fixture();
    const retry = applyCommand(result.state, command, admin, at);
    expect(retry.idempotent).toBe(true);
    expect(() => validateProductionOrderDeletionResponse({ ...retry, snapshot: result.snapshot }, command, before, admin)).not.toThrow();
  });
  it.each([
    ["missing receipt", (r: any) => { delete r.record; }],
    ["missing idempotent", (r: any) => { delete r.idempotent; }],
    ["missing authoritative state", (r: any) => { delete r.state; }],
    ["missing authorized snapshot", (r: any) => { delete r.snapshot; }],
    ["wrong root", (r: any) => { r.record.id = "op-999-1"; }],
    ["wrong reference", (r: any) => { r.record.reference = "OTHER"; }],
    ["wrong actor", (r: any) => { r.record.data.orderCascadeDeletion.by = 9; }],
    ["wrong reason", (r: any) => { r.record.data.orderCascadeDeletion.reason = "سبب مختلف"; }],
    ["wrong signature", (r: any) => { r.record.data.orderCascadeDeletion.signature = "different"; }],
    ["wrong review revision", (r: any) => { r.record.data.orderCascadeDeletion.revisionBefore += 1; }],
    ["wrong counts", (r: any) => { r.record.data.orderCascadeDeletion.counts.records += 1; }],
    ["no new revision", (r: any) => { r.state.revision = 5; r.snapshot.revision = 5; }],
    ["different state/snapshot revision", (r: any) => { r.snapshot.revision += 1; }],
    ["missing stored witness", (r: any) => { r.state.records = []; }],
  ] as const)("rejects %s without publishing a false deletion confirmation", (_name, change) => {
    const { before, command, result } = fixture();
    const damaged = structuredClone(result);
    change(damaged);
    expect(() => validateProductionOrderDeletionResponse(damaged, command, before, admin)).toThrow("لم يكتمل تأكيد حذف");
  });
  it.each(["state", "snapshot"] as const)("rejects deleted descendants or movements that remain in %s", (part) => {
    const { before, command, result, batch } = fixture();
    for (const [key, row] of [["records", batch], ["events", before.events[0]], ["movements", before.movements[0]]] as const) {
      const damaged: any = structuredClone(result);
      damaged[part][key].push(structuredClone(row));
      expect(() => validateProductionOrderDeletionResponse(damaged, command, before, admin)).toThrow("لم يكتمل تأكيد حذف");
    }
  });
  it("refuses to confirm deletion against a different reviewed snapshot or actor", () => {
    const { before, command, result } = fixture();
    expect(() => validateProductionOrderDeletionResponse(result, command, { ...before, revision: before.revision + 1 }, admin)).toThrow();
    expect(() => validateProductionOrderDeletionResponse(result, command, before, { id: 2, name: "أدمن آخر" })).toThrow();
  });
  it("accepts actual invoice and collection amounts, never prorating the 12/24 pairs", () => {
    const { before, command, result } = fixture(true);
    expect(() => validateProductionOrderDeletionResponse(result, command, before, admin)).not.toThrow();
    expect(result.state.records.find(row => row.id === "op-5-1")?.data).toMatchObject({ amount: 137.4, pairs: 12 });
    expect(result.state.records.find(row => row.id === "op-6-1")?.data.amount).toBe(315.25);
    expect(() => validateProductionOrderDeletionResponse({
      ...applyCommand(result.state, command, admin, at), snapshot: result.snapshot,
    }, command, before, admin)).not.toThrow();
  });
  it.each(["missing", "wrong removed amount", "wrong remainder", "extra effect"])("rejects %s even when all witness copies agree", (damage) => {
    const { before, command, result } = fixture(true);
    for (const witness of [result.record!, ...[result.state, result.snapshot].map(state => state.records.find(row => row.id === command.id)!)]) {
      const receipt = witness.data.orderCascadeDeletion;
      if (damage === "missing") delete receipt.financialEffects;
      else if (damage === "wrong removed amount") receipt.financialEffects[0].removedAmount = 125.375;
      else if (damage === "wrong remainder") receipt.financialEffects[0].remainingAmount = 0;
      else receipt.financialEffects.push({ ...receipt.financialEffects[0], recordId: "unrelated" });
    }
    expect(() => validateProductionOrderDeletionResponse(result, command, before, admin)).toThrow("لم يكتمل تأكيد حذف");
  });
  it.each(["state", "snapshot"] as const)("rejects stale or missing shared financial updates in %s", (part) => {
    const { before, command, result } = fixture(true);
    for (const [id, field, value] of [
      ["op-5-1", "amount", 250.75], ["op-5-1", "pairs", 24], ["op-6-1", "amount", 400.5],
    ] as const) {
      const damaged = structuredClone(result);
      damaged[part].records.find(row => row.id === id)!.data[field] = value;
      expect(() => validateProductionOrderDeletionResponse(damaged, command, before, admin)).toThrow("لم يكتمل تأكيد حذف");
    }
    const missing = structuredClone(result);
    missing[part].records = missing[part].records.filter(row => row.id !== "op-6-1");
    expect(() => validateProductionOrderDeletionResponse(missing, command, before, admin)).toThrow("لم يكتمل تأكيد حذف");
  });
});
