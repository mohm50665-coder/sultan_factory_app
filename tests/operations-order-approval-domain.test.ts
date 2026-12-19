import { describe, expect, it } from "vitest";
import { applyCommand, permissionsFor, validateOperationsSignature, visibleState } from "../shared/operations-engine";
import { isSalesApprovalManager, operationsSignatureError, pendingProductionOrderApprovals, productionOrderApprovalIsCurrent, productionOrderRequiresApproval } from "../shared/operations-order-approval";
import { orderReceiptIsCurrent } from "../shared/operations-order-receipt";
import { pendingProductionCustodies } from "../shared/operations-production-inbox";
import { EMPTY_OP_STATE, type OpActor, type OpData, type OpRecord, type OpSnapshot, type OpState } from "../shared/operations-model";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "أدمن", role: "admin", isActive: 1 };
const owner: OpActor = { id: 2, name: "المرسل", role: "user", department: "sales", isActive: 1 };
const reviewer: OpActor = { id: 3, name: "مراجع", role: "manager", department: "التسويق", isActive: 1 };
const production: OpActor = { id: 4, name: "الإنتاج", role: "manager", department: "production", isActive: 1 };
const staff = [admin, owner, reviewer, production];
const basics = { name: "جورب", size: "M", color: "أبيض", colorNumber: "001", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] };
const design = { key: "private/operations/2/design.pdf", name: "تصميم.pdf", mime: "application/pdf" };
const at = new Date("2026-12-19T15:00:00.000Z");
let key = 0;
const command = (state: OpState, action: string, data: OpData, record?: OpRecord, actor = owner) =>
  applyCommand(state, { key: `approval-domain-${++key}`, action, data, ...(record ? { id: record.id, version: state.records.find(r => r.id === record.id)!.version } : {}) }, actor, at, { staff, productionReceiverId: production.id });
function setup(action = "order.submit", extra: OpData = {}) {
  let state = EMPTY_OP_STATE();
  const master = command(state, "product.save", { ...basics, signature }, undefined, admin);
  state = master.state;
  const result = command(state, action, { ...basics, productId: master.record!.id, productVersion: master.record!.version, pairs: 36,
    source: "warehouse", customer: { name: "عميل", phone: "0500000000" }, dueAt: "2026-12-22T10:00:00.000Z", attachments: [design], signature, ...extra });
  return { state: result.state, order: result.record! };
}
function snapshot(state: OpState, permissions: OpSnapshot["permissions"] = ["orders", "production"]): OpSnapshot {
  return { ...state, staff, permissions, serverTime: at.toISOString() };
}
function withApproval() {
  const initial = setup();
  const result = command(initial.state, "order.approve", { signature, notes: "تمت المراجعة" }, initial.order, reviewer);
  return { state: result.state, order: result.record! };
}

describe("production order sales approval domain", () => {
  it("imports the pure approval helper without an engine cycle and preserves exact signature validation", () => {
    for (const value of [signature, ` ${signature} `, "data:image/png;base64,YQ==", undefined, 1, "", "invalid",
      "data:image/svg+xml;charset=utf-8,%ZZ", `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg><script/></svg>')}`]) {
      if (operationsSignatureError(value) === null) expect(validateOperationsSignature(value)).toBe(String(value).trim());
      else expect(() => validateOperationsSignature(value)).toThrow(operationsSignatureError(value)!);
    }
    for (const toolPermissions of [undefined, "invalid", {}, { operations_configured: true, orders: false }, { operations_configured: true, orders: true }, '{"operations_configured":true,"orders":true}']) {
      const actor = { ...reviewer, toolPermissions };
      expect(isSalesApprovalManager(actor)).toBe(permissionsFor(actor).includes("orders"));
    }
  });
  it("rejects legacy administrative amendments on marked orders instead of retaining stale approval", () => {
    const { state, order } = withApproval();
    expect(() => command(state, "record.correct", { signature, reason: "تصحيح", mode: "replace", replacement: { pairs: 40 } }, order, admin)).toThrow();
    expect(state.records.find(row => row.id === order.id)!.data.pairs).toBe(36);
  });
  it("allows only explicitly active sales/marketing managers with orders permission, never position/admin", () => {
    for (const department of ["sales", "marketing", "المبيعات", "التسويق"]) expect(isSalesApprovalManager({ ...reviewer, department })).toBe(true);
    for (const patch of [{ isActive: undefined }, { isActive: 0 }, { role: "admin" }, { role: "user", position: "مدير التسويق" }, { department: "production" }, { toolPermissions: { operations_configured: true, orders: false } }])
      expect(isSalesApprovalManager({ ...reviewer, ...patch })).toBe(false);
  });
  it.each(["order.save", "order.submit"])("%s stamps new order and ignores forged approval/receipt/dispatch metadata", action => {
    const { state, order } = setup(action, { approvalWorkflowVersion: 0, approvalCycle: 900, approvedCycle: 900, approvedBy: 2, approvedAt: at.toISOString(), approvalSignature: signature, sendCount: 42, sentAt: at.toISOString(), receivedBy: production.id, receivedAt: at.toISOString(), assigneeId: production.id });
    expect(order).toMatchObject({ status: "pending_approval", assigneeId: reviewer.id, data: { approvalWorkflowVersion: 1, approvalCycle: 1, approvalManagerId: reviewer.id, productionAssigneeId: production.id, approvalSubmittedBy: owner.id, approvalSubmittedByName: owner.name } });
    for (const field of ["approvedBy", "approvedAt", "approvalSignature", "sendCount", "sentAt", "receivedAt"]) expect(order.data).not.toHaveProperty(field);
    expect(state.movements).toEqual([]);
    expect(pendingProductionOrderApprovals(snapshot(state), reviewer).map(r => r.id)).toEqual([order.id]);
    expect(pendingProductionCustodies(snapshot(state), production)).toEqual([]);
  });
  it("hides pending/returned/filed marked orders from unrelated production, while owner/reviewer/board retain visibility", () => {
    const { state, order } = setup();
    const board = { ...owner, id: 20, department: "upper_management" };
    for (const status of ["pending_approval", "approval_returned", "filed", "sent"]) {
      state.records.find(r => r.id === order.id)!.status = status;
      expect(visibleState(state, production).records.some(r => r.id === order.id)).toBe(false);
      for (const actor of [owner, reviewer, board]) expect(visibleState(state, actor).records.some(r => r.id === order.id)).toBe(true);
    }
  });
  it("approve records the pre-decision version, dispatches once and never receives production", () => {
    const { state, order } = withApproval();
    expect(order).toMatchObject({ status: "sent", assigneeId: production.id, data: { approvedCycle: 1, approvedVersion: 1, approvedBy: reviewer.id, approvedByName: reviewer.name, approvalSignature: signature, sendCount: 1, sentAt: at.toISOString() } });
    expect(order.data).not.toHaveProperty("receivedAt");
    expect(productionOrderApprovalIsCurrent(order)).toBe(true);
    expect(orderReceiptIsCurrent(order)).toBe(false);
    expect(pendingProductionCustodies(snapshot(state), production)).toHaveLength(1);
    const receipt = command(state, "order.receive", { signature }, order, production);
    const progressed = { ...receipt.record!, version: receipt.record!.version + 5, data: { ...receipt.record!.data, storedPairs: 12 } };
    expect(productionOrderApprovalIsCurrent(progressed)).toBe(true);
    expect(orderReceiptIsCurrent(progressed)).toBe(true);
  });
  it("denies approval/rejection by proxy admin, other reviewer, inactive reviewer and ordinary sales", () => {
    const { state, order } = setup();
    for (const actor of [admin, owner, production, { ...reviewer, id: 99 }, { ...reviewer, isActive: 0 }, { ...reviewer, toolPermissions: { operations_configured: true, orders: false } }])
      for (const action of ["order.approve", "order.reject"]) expect(() => command(state, action, { signature, reason: "سبب" }, order, actor)).toThrow();
    for (const data of [{ signature }, { signature, reason: " " }, { reason: "سبب" }, { signature: "invalid", reason: "سبب" }])
      expect(() => command(state, "order.reject", data, order, reviewer)).toThrow();
  });
  it.each(["size", "color", "pairs", "customer", "dueAt", "attachments", "yarnComposition"])("validates actual %s before approval, not the decision payload", field => {
    const { state, order } = setup();
    delete state.records.find(r => r.id === order.id)!.data[field];
    expect(() => command(state, "order.approve", { signature }, order, reviewer)).toThrow();
    expect(() => command(state, "order.approve", { signature, [field]: (order.data as any)[field] }, order, reviewer)).toThrow();
  });
  it("reject→resolve/edit→review again invalidates old approval, preserves identity and increments cycle not sendCount", () => {
    const initial = setup();
    const rejected = command(initial.state, "order.reject", { signature, reason: "راجع التعليمات", notes: "تفصيل" }, initial.order, reviewer);
    expect(rejected.record).toMatchObject({ status: "approval_returned", assigneeId: owner.id, data: { approvalReturnReason: "راجع التعليمات", approvalReturnNotes: "تفصيل", approvalReturnedBy: reviewer.id, approvalReturnedByName: reviewer.name, approvalReturnedCycle: 1, approvalReturnSignature: signature } });
    expect(() => command(rejected.state, "order.save", { signature }, initial.order)).toThrow("بيان معالجة");
    const edited = command(rejected.state, "order.save", { signature, instructions: "مصححة", resolutionNotes: "تم التوضيح" }, initial.order);
    expect(edited.record).toMatchObject({ id: initial.order.id, reference: initial.order.reference, createdAt: initial.order.createdAt, status: "pending_approval", data: { approvalCycle: 2, resolvedBy: owner.id, resolutionNotes: "تم التوضيح" } });
    expect(edited.record!.data).not.toHaveProperty("sentAt");
    const approved = command(edited.state, "order.approve", { signature }, initial.order, reviewer);
    const resend = command(approved.state, "order.send", { signature }, initial.order);
    expect(resend.record!.data.approvalCycle).toBe(3);
    expect(resend.record!.data.sendCount).toBe(1);
    expect(resend.record!.data).not.toHaveProperty("approvedAt");
    expect(productionOrderApprovalIsCurrent(resend.record!)).toBe(false);
  });
  it("production return and edited resubmission always go back through marketing", () => {
    const initial = withApproval();
    const returned = command(initial.state, "order.return", { signature, reason: "تعليمات غير واضحة" }, initial.order, production);
    const edited = command(returned.state, "order.submit", { signature, resolutionNotes: "تم", instructions: "مصححة" }, initial.order);
    expect(edited.record).toMatchObject({ status: "pending_approval", assigneeId: reviewer.id, data: { approvalCycle: 2, sendCount: 1 } });
    expect(productionOrderApprovalIsCurrent(edited.record!)).toBe(false);
  });
  it("files approval rejection terminally without effects, and reviewer has no filing authority", () => {
    const initial = setup();
    const rejected = command(initial.state, "order.reject", { signature, reason: "رفض" }, initial.order, reviewer);
    expect(() => command(rejected.state, "order.file", { signature, reason: "حفظ" }, initial.order, reviewer)).toThrow();
    const filed = command(rejected.state, "order.file", { signature, reason: "للاطلاع فقط" }, initial.order);
    expect(filed.record).toMatchObject({ status: "filed", data: { filingStage: "approval", filingReason: "للاطلاع فقط" } });
    expect(filed.state.movements).toEqual([]);
    for (const action of ["order.save", "order.submit", "order.send", "order.approve", "order.reject", "order.receive"])
      expect(() => command(filed.state, action, { signature }, initial.order, admin)).toThrow();
  });
  it("fails closed for forged sent/received marked records in receive, batch, group and materials paths", () => {
    const { state, order } = setup();
    const forged = state.records.find(r => r.id === order.id)!;
    forged.status = "sent"; forged.assigneeId = production.id;
    Object.assign(forged.data, { sendCount: 1, receivedSendCount: 1, receivedAt: at.toISOString(), receivedBy: production.id });
    expect(orderReceiptIsCurrent(forged)).toBe(false);
    const machine = command(state, "machine.save", { name: "M1" }, undefined, admin);
    const shift = command(machine.state, "shift.save", { name: "صباحية" }, undefined, admin);
    for (const [action, data, record] of [
      ["order.receive", { signature }, forged],
      ["batch.start", { signature, orderId: order.id, machineId: machine.record!.id, shiftId: shift.record!.id }, undefined],
      ["batch.startGroup", { signature, machineIds: [machine.record!.id], shiftId: shift.record!.id, products: [{ orderId: order.id }] }, undefined],
      ["yarn.submit", { signature, productionOrderId: order.id, warehouseManagerId: admin.id, notes: "طلب", lines: [{ name: "قطن", number: "20", color: "أبيض", grams: 100 }] }, undefined],
    ] as const) expect(() => command(shift.state, action, data, record, production)).toThrow();
  });
  it("keeps legacy approval and receipt compatibility without silently stamping an old order", () => {
    const initial = withApproval();
    const old = initial.state.records.find(r => r.id === initial.order.id)!;
    for (const field of Object.keys(old.data).filter(key => /^(approval|approved|productionAssignee)/.test(key))) delete old.data[field];
    expect(productionOrderRequiresApproval(old)).toBe(false);
    expect(productionOrderApprovalIsCurrent(old)).toBe(true);
    const received = command(initial.state, "order.receive", { signature }, old, production);
    expect(orderReceiptIsCurrent(received.record!)).toBe(true);
    const sent = command(received.state, "order.send", { signature }, old);
    expect(sent.record!.status).toBe("sent");
    expect(sent.record!.data).not.toHaveProperty("approvalWorkflowVersion");
  });
  it("filters disabled, deleted, effected, unassigned and unauthorized review inbox entries", () => {
    const { state, order } = setup();
    for (const mutation of [
      (row: OpRecord) => { row.assigneeId = 99; },
      (row: OpRecord) => { row.data.adminLifecycle = { state: "disabled" }; },
      (row: OpRecord) => { row.data.adminLifecycle = { state: "deleted" }; },
    ]) {
      const copy = structuredClone(state); mutation(copy.records.find(r => r.id === order.id)!);
      expect(pendingProductionOrderApprovals(snapshot(copy), reviewer)).toEqual([]);
    }
    expect(pendingProductionOrderApprovals(snapshot(state), owner)).toEqual([]);
    const effected = structuredClone(state);
    effected.records.push({ ...order, id: "op-99-1", kind: "batch", data: { orderId: order.id } });
    expect(pendingProductionOrderApprovals(snapshot(effected), reviewer)).toEqual([]);
  });
  it("shortage orders require approval; missing saved composition cannot be approved and filed shortages release reservation", () => {
    const state = EMPTY_OP_STATE();
    state.revision = 1;
    const sale: OpRecord = { id: "op-1-1", kind: "sales_order", reference: "SALES_ORDER-000001", status: "approved", version: 1, ownerId: owner.id, assigneeId: null, createdAt: at.toISOString(), updatedAt: at.toISOString(), data: { signature, customer: { name: "عميل", phone: "0500000000" }, attachments: [design], lines: [{ barcode: "B1", name: "جورب", size: "M", color: "أبيض", grade: "first", pairs: 36, deliveredPairs: 0 }] } };
    state.records.push(sale);
    const shortage = command(state, "sales.toProduction", { signature, index: 0, pairs: 36, type: "رياضي", dueAt: "2026-12-22T10:00:00Z" }, sale);
    const order = shortage.state.records.find(r => r.kind === "production_order")!;
    expect(order.status).toBe("pending_approval"); expect(order.data.approvalCycle).toBe(1);
    expect(() => command(shortage.state, "order.approve", { signature }, order, reviewer)).toThrow("100%");
    const rejected = command(shortage.state, "order.reject", { signature, reason: "نواقص" }, order, reviewer);
    const filed = command(rejected.state, "order.file", { signature, reason: "للاطلاع" }, order);
    expect(() => command(filed.state, "sales.toProduction", { signature, index: 0, pairs: 36, type: "رياضي", dueAt: "2026-12-22T10:00:00Z", yarnComposition: basics.yarnComposition }, sale)).not.toThrow();
  });
});
