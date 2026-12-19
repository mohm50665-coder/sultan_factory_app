import { describe, expect, it } from "vitest";
import { operationalBlockers, operationalSnapshot, recordAdminPolicy } from "../shared/operations-admin-lifecycle";
import type { OpRecord, OpSnapshot, OpState } from "../shared/operations-model";
const at = "2026-12-19T10:00:00Z";
const make = (kind: OpRecord["kind"], id: string, data: Record<string, any> = {}): OpRecord => ({ id, kind, reference: id, status: "active", version: 1, ownerId: 1, assigneeId: null, createdAt: at, updatedAt: at, data });
const state = (records: OpRecord[]): OpState => ({ revision: 1, records, events: [], movements: [] });
describe("commercial immutable lifecycle dependencies", () => {
  it.each(["stock_entry", "sales_dispatch"] as const)("keeps %s as executed even if legacy cached movement is unavailable", kind => {
    const r = make(kind, "op-1-1");
    expect(recordAdminPolicy(state([r]), r)).toMatchObject({ hasEffects: true, canDelete: false, canDisable: true });
  });
  it("blocks deleting a customer referenced by an actual invoice instead of orphaning the name", () => {
    const c = make("customer", "op-1-1");
    const invoice = make("invoice", "op-2-1", { customerId: c.id, invoiceNumber: "INV-1", invoiceDate: "2026-12-19", amount: 50 });
    expect(recordAdminPolicy(state([c, invoice]), c)).toMatchObject({ hasEffects: true, canDelete: false, canDisable: true });
  });
  it("does not mistake an external or snapshot customer ID for a live customer parent", () => {
    const c = make("customer", "op-1-1", { adminLifecycle: { state: "disabled" } });
    const order = make("sales_order", "op-2-1", { customerId: "legacy-customer-2", customer: { id: c.id, name: "نسخة تاريخية" } });
    expect(operationalBlockers([c, order], order)).toEqual([]);
  });
  it("prevents operations under a disabled v2 customer or dispatch while preserving accounting originals", () => {
    const c = make("customer", "op-1-1", { adminLifecycle: { state: "disabled" } });
    const dispatch = make("sales_dispatch", "op-2-1", { customerId: c.id });
    const invoice = make("invoice", "op-3-1", { customerId: c.id, dispatchId: dispatch.id, amount: 70 });
    expect(operationalBlockers([c, dispatch, invoice], invoice).map(r => r.id)).toEqual([c.id]);
    const snapshot: OpSnapshot = { ...state([c, dispatch, invoice]), staff: [], permissions: ["sales"], serverTime: at };
    expect(operationalSnapshot(snapshot).records).toEqual([]);
    expect(snapshot.records).toHaveLength(3);
    expect(invoice.data.amount).toBe(70);
  });
  it("protects product sources used in warehouse and dispatch lines", () => {
    const p = make("product", "op-1-1", { barcode: "P1", adminLifecycle: { state: "disabled" } });
    const dispatch = make("sales_dispatch", "op-2-1", { lines: [{ barcode: "P1" }] });
    const receipt = make("stock_entry", "op-3-1", { lines: [{ barcode: "P1" }] });
    expect(operationalBlockers([p, dispatch, receipt], dispatch).map(r => r.id)).toEqual([p.id]);
    expect(operationalBlockers([p, dispatch, receipt], receipt).map(r => r.id)).toEqual([p.id]);
  });
  it("keeps imported reviews visible for completion while excluding them and disabled masters from the selector", () => {
    const active = make("customer", "active-customer"), pending = { ...make("customer", "pending-customer"), status: "needs_review" };
    const disabled = make("customer", "disabled-customer", { adminLifecycle: { state: "disabled" } });
    const snapshot: OpSnapshot = { ...state([active, pending, disabled]), customerCatalog: [active, pending, disabled], staff: [], permissions: ["sales"], serverTime: at };
    const result = operationalSnapshot(snapshot);
    expect(result.customerCatalog).toEqual([active]);
    expect(result.records).toContainEqual(pending);
    expect(snapshot.customerCatalog).toHaveLength(3);
  });
});
