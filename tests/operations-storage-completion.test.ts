import { describe, expect, it } from "vitest";
import { productionOrderStorageIsFinished, storedProductionOrderPairs } from "../shared/operations-order-tracking";
import { EMPTY_OP_STATE, type OpRecord, type OpState } from "../shared/operations-model";
const at = "2026-12-19T16:00:00.000Z";
const make = (kind: OpRecord["kind"], id: string, status: string, data: Record<string, any>): OpRecord => ({ id, kind, reference: id, status, version: 1, ownerId: 1, assigneeId: 1, createdAt: at, updatedAt: at, data });
function fixture(): OpState {
  return { ...EMPTY_OP_STATE(), records: [
    make("production_order", "order", "sent", { pairs: 24 }),
    make("batch", "batch", "sent", { orderId: "order" }),
    make("stage", "rosso", "delivered", { batchId: "batch", stage: "rosso", damagedFirstPairs: 3 }),
    make("stage", "storage", "stored", { batchId: "batch", stage: "storage", remainingFirstPairs: 0, remainingSecondPairs: 0 }),
    make("label", "label", "transferred", { stageId: "storage", labelsAttached: true, packPairs: 3 }),
  ], movements: [{ id: "m", key: "k", at, recordId: "storage", batchId: "batch", barcode: "LOT", name: "منتج", size: "M", color: "أبيض", grade: "first", pairs: 21, type: "in", actorId: 1 }] };
}
describe("production completion follows actual end of storage", () => {
  it("finishes storage despite documented damage without inventing the original requested quantity", () => {
    const state = fixture(), before = structuredClone(state);
    expect(storedProductionOrderPairs(state, "order")).toBe(21);
    expect(productionOrderStorageIsFinished(state, "order")).toBe(true);
    expect(state).toEqual(before);
  });
  it.each(["pending", "received", "partial"])("does not finish merely on storage %s", status => {
    const state = fixture(); state.records.find(r => r.id === "storage")!.status = status;
    expect(productionOrderStorageIsFinished(state, "order")).toBe(false);
  });
  it("does not finish while a previous stage still holds a partial quantity", () => {
    const state = fixture(); state.records.find(r => r.id === "rosso")!.status = "partial";
    expect(productionOrderStorageIsFinished(state, "order")).toBe(false);
  });
  it("does not close other machines which are still running or awaiting storage", () => {
    const state = fixture(); state.records.push(make("batch", "machine-2", "running", { orderId: "order" }));
    expect(productionOrderStorageIsFinished(state, "order")).toBe(false);
    state.records.at(-1)!.status = "sent";
    expect(productionOrderStorageIsFinished(state, "order")).toBe(false);
    state.records.push(make("stage", "storage-2", "stored", { batchId: "machine-2", stage: "storage", remainingFirstPairs: 0, remainingSecondPairs: 0 }), make("label", "label-2", "transferred", { stageId: "storage-2", labelsAttached: true }));
    expect(productionOrderStorageIsFinished(state, "order")).toBe(true);
  });
  it("does not consider untransferred or unattached labels a finished storage stage", () => {
    const state = fixture(), label = state.records.find(r => r.id === "label")!;
    label.status = "created"; expect(productionOrderStorageIsFinished(state, "order")).toBe(false);
    label.status = "transferred"; label.data.labelsAttached = false;
    expect(productionOrderStorageIsFinished(state, "order")).toBe(false);
  });
  it("requires actual storage and zero balances, not a requested total or a return", () => {
    const state = fixture(); state.records.find(r => r.id === "storage")!.data.remainingFirstPairs = 1;
    expect(productionOrderStorageIsFinished(state, "order")).toBe(false);
    expect(productionOrderStorageIsFinished(EMPTY_OP_STATE(), "order")).toBe(false);
  });
});
