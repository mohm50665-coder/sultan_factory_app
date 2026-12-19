import { describe, expect, it } from "vitest";
import { pendingProductionCustodies } from "../shared/operations-production-inbox";
import { EMPTY_OP_STATE, type OpActor, type OpData, type OpRecord, type OpSnapshot } from "../shared/operations-model";

const actor: OpActor = { id: 2, name: "مدير الإنتاج", role: "manager", department: "production", isActive: 1 };
const at = "2026-12-19T10:00:00Z";
const record = (kind: OpRecord["kind"], data: OpData = {}, overrides: Partial<OpRecord> = {}): OpRecord => ({ id: "order-1", kind, status: "sent", reference: "ORDER-1", version: 1, ownerId: 1, assigneeId: 2, createdAt: at, updatedAt: at, data: { sendCount: 1, ...data }, ...overrides });
const snapshot = (...records: OpRecord[]): OpSnapshot => ({ ...EMPTY_OP_STATE(), records, permissions: ["production"], staff: [], serverTime: at });

describe("production incoming custody alert", () => {
  it("alerts only the assigned recipient on a new production order and never mutates it", () => {
    const order = record("production_order"), state = snapshot(order), before = structuredClone(state);
    expect(pendingProductionCustodies(state, actor).map(row => row.id)).toEqual([order.id]);
    expect(pendingProductionCustodies(state, { ...actor, id: 3 })).toEqual([]);
    expect(pendingProductionCustodies(state, { ...actor, id: 1, role: "admin" })).toEqual([]);
    expect(state).toEqual(before);
  });
  it.each([null, { ...actor, isActive: 0 }, { ...actor, isActive: undefined }, { ...actor, role: "user" }, { ...actor, department: "sales" }])("does not alert inactive or unauthorized accounts", user => {
    expect(pendingProductionCustodies(snapshot(record("production_order")), user)).toEqual([]);
  });
  it("requires an authorized production snapshot", () => {
    expect(pendingProductionCustodies(null, actor)).toEqual([]);
    expect(pendingProductionCustodies({ ...snapshot(record("production_order")), permissions: ["orders"] }, actor)).toEqual([]);
  });
  it("clears only for receipt of the current dispatch, and returns for a new dispatch", () => {
    const accepted = record("production_order", { receivedAt: at, receivedBy: 2, receivedSendCount: 1 });
    expect(pendingProductionCustodies(snapshot(accepted), actor)).toEqual([]);
    accepted.data.sendCount = 2;
    expect(pendingProductionCustodies(snapshot(accepted), actor)).toHaveLength(1);
  });
  it.each(["returned", "filed", "completed", "deleted", "draft"])("does not signal a %s order as new custody", status => {
    expect(pendingProductionCustodies(snapshot(record("production_order", {}, { status })), actor)).toEqual([]);
  });
  it("ignores returned-pending, disabled or blocked parent orders and existing execution", () => {
    for (const order of [record("production_order", { returnPending: true }), record("production_order", { adminLifecycle: { state: "disabled" } })])
      expect(pendingProductionCustodies(snapshot(order), actor)).toEqual([]);
    const order = record("production_order");
    expect(pendingProductionCustodies(snapshot(order, record("batch", { orderId: order.id }, { id: "batch-1" })), actor)).toEqual([]);
    const product = record("product", { adminLifecycle: { state: "disabled" } }, { id: "product-1" });
    expect(pendingProductionCustodies(snapshot({ ...order, data: { ...order.data, productId: product.id } }, product), actor)).toEqual([]);
  });
  it.each(["issued", "partial"])("signals an unreceived %s materials response and each supplemental reply", status => {
    const material = record("yarn_request", { materialsWorkflowVersion: 2, productionManagerId: 2, responseCount: 1, receivedResponseCount: 0 }, { status });
    const state = snapshot(material);
    expect(pendingProductionCustodies(state, actor)).toHaveLength(1);
    material.data.receivedResponseCount = 1;
    expect(pendingProductionCustodies(state, actor)).toEqual([]);
    material.data.responseCount = 2;
    expect(pendingProductionCustodies(state, actor)).toHaveLength(1);
  });
  it.each([
    { productionManagerId: 3 }, { responseCount: 0 }, { responseCount: "1" }, { responseCount: NaN },
    { receivedResponseCount: -1 }, { materialsWorkflowVersion: 1 },
  ])("ignores an unavailable or malformed materials reply", change => {
    const material = record("yarn_request", { materialsWorkflowVersion: 2, productionManagerId: 2, responseCount: 1, receivedResponseCount: 0, ...change }, { status: "issued" });
    expect(pendingProductionCustodies(snapshot(material), actor)).toEqual([]);
  });
});
