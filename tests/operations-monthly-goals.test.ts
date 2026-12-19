import { describe, expect, it } from "vitest";
import { applyCommand, permissionsFor, visibleState } from "../shared/operations-engine";
import { EMPTY_OP_STATE, type OpActor, type OpCommand, type OpData, type OpRecord } from "../shared/operations-model";
import { goalApprovalIsCurrent, goalReceiptIsCurrent, isGoalGeneralManager, monthlyGoalActions, monthlyGoalWriter } from "../shared/operations-goals";
import { productionPlanIsAvailable, productionPlanLineRecord, productionSourceIdentity, resolveProductionSource } from "../shared/operations-production-source";
import { productionSourceUnallocatedPairs } from "../shared/operations-production-allocation";
import { sharedExecutionImageForRecord } from "../shared/operations-order-media";
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "إدارة اختبار", role: "admin", isActive: 1 };
const preparer: OpActor = { id: 2, name: "معد حقيقي", role: "user", department: "planning", isActive: 1 };
const executor: OpActor = { id: 3, name: "مدير التنفيذ الحقيقي", role: "manager", department: "production", position: "مدير الإنتاج", phone: "050000003", isActive: 1, toolPermissions: { operations_configured: true, production: true } };
const gm: OpActor = { id: 4, name: "مدير عام حقيقي", role: "manager", department: "upper_management", position: "المدير العام", isActive: 1 };
const marketing: OpActor = { id: 5, name: "مدير التسويق", role: "manager", department: "sales", isActive: 1 };
const outsider: OpActor = { ...executor, id: 6, name: "غير معين" };
const seller: OpActor = { id: 7, name: "مندوب حقيقي", role: "user", department: "sales", isActive: 1, phone: "050000007", position: "مندوب" };
const stages = ["rosso", "qalb", "kawiya", "inspection", "packing", "storage"];
const workers: OpActor[] = stages.map((department, index) => ({ id: 20 + index, name: department, role: "user", department, isActive: 1 }));
const staff = [admin, preparer, executor, gm, marketing, outsider, seller, ...workers];
const basics = { name: "صنف محفوظ", type: "رياضي", size: "M", color: "أبيض", colorNumber: "0003", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] };
export function fixture(type = "production") {
  let state = EMPTY_OP_STATE(), seq = 0;
  const now = new Date("2026-12-19T10:00:00Z");
  const current = (id: string) => state.records.find(row => row.id === id)!;
  const run = (action: string, data: OpData, row?: OpRecord, actor = admin, version?: number) => {
    const command: OpCommand = { key: `monthly-domain-${++seq}`, action, data, ...(row ? { id: row.id, version: version ?? current(row.id).version } : {}) };
    now.setSeconds(now.getSeconds() + 1);
    const result = applyCommand(state, command, actor, now, { staff }); state = result.state;
    return { ...result, command };
  };
  const product = run("product.save", { ...basics, signature }).record!;
  const otherProduct = run("product.save", { ...basics, name: "صنف ثان", color: "أسود", signature }).record!;
  const data: OpData = { goalWorkflowVersion: 2, goalType: type, name: "هدف شهر ديسمبر", preparerId: preparer.id, generalManagerId: gm.id,
    assigneeId: ["sales", "collection"].includes(type) ? seller.id : executor.id, executionContact: { phone: "مدخل مزور", position: "مدخل مزور" },
    startAt: "2026-12-01T00:00:00+03:00", endAt: "2026-12-31T23:59:59+03:00", signature,
    ...(type === "production" ? { lines: [{ id: "regular-1", kind: "regular", ...basics, pairs: 24, productId: product.id, productVersion: product.version },
      { id: "regular-2", kind: "regular", ...otherProduct.data, pairs: 12, productId: otherProduct.id, productVersion: otherProduct.version }] }
      : type === "custom" ? { lines: [{ id: "custom-1", name: "طلب خاص", type: "تصنيع خاص", pairs: 120 }] }
      : type === "sales" ? { targetPairs: 120, cashSalesAmount: 500, creditSalesAmount: 700, targetSalesAmount: 1200 }
      : { cashCollectionAmount: 500, transferCollectionAmount: 700, targetCollectionAmount: 1200 }) };
  const save = (patch: OpData = {}) => run("goal.save", { ...data, ...patch }, undefined, preparer).record!;
  const machine = run("machine.save", { name: "آلة اختبار" }).record!;
  const shift = run("shift.save", { name: "صباحية" }).record!;
  const start = (plan: OpRecord, lineId?: string, patch: OpData = {}, actor = executor) => run("batch.start", { sourceKind: "plan", planId: plan.id,
    ...(lineId ? { planLineId: lineId } : {}), machineId: machine.id, shiftId: shift.id, signature, ...patch }, undefined, actor);
  const complete = (plan: OpRecord) => { run("goal.approve", { signature }, plan, gm); return run("goal.receive", { signature }, plan, ["sales", "collection"].includes(type) ? seller : executor).record!; };
  return { run, current, data, save, complete, start, machine, shift, product, otherProduct, get state() { return state; }, set state(v) { state = v; } };
}
describe("monthly goals strict real-identity lifecycle", () => {
  it.each(["production", "custom", "sales", "collection"])("requires independent preparation, GM and executor for %s", type => {
    const f = fixture(type), plan = f.save(), who = ["sales", "collection"].includes(type) ? seller : executor;
    expect(plan.status).toBe("pending_general_approval"); expect(plan.assigneeId).toBe(who.id);
    expect(plan.data.executionName).toBe(who.name); expect(plan.data.executionContact).toEqual({ phone: who.phone, position: who.position });
    expect(plan.data.finalSavedAt).toBeUndefined(); expect(goalApprovalIsCurrent(plan)).toBe(false);
    expect(monthlyGoalActions(plan, who, staff)).toEqual([]);
    expect(() => f.run("goal.receive", { signature }, plan, who)).toThrow();
    const approved = f.run("goal.approve", { signature, notes: "رأي المدير العام" }, plan, gm).record!;
    expect(approved.status).toBe("pending_executor_receipt"); expect(goalApprovalIsCurrent(approved)).toBe(true);
    expect(approved.data.finalSavedAt).toBeNull(); expect(goalReceiptIsCurrent(approved)).toBe(false);
    const received = f.run("goal.receive", { signature }, plan, who).record!;
    expect(received.status).toBe("received"); expect(goalReceiptIsCurrent(received)).toBe(true);
    expect(received.data.generalApprovedContentVersion).toBe(1); expect(received.data.receiptContentVersion).toBe(1);
    expect(received.version).toBe(3); expect(received.data.finalSavedAt).toBe(received.updatedAt);
    expect(f.state.events.filter(e => e.recordId === plan.id).map(e => e.actorId)).toEqual([preparer.id, gm.id, who.id]);
  });
  it("returns, edits, invalidates all old approvals, reapproves and receives new content", () => {
    const f = fixture(), plan = f.save(); f.run("goal.approve", { signature }, plan, gm);
    const returned = f.run("goal.return", { signature, notes: "تعديل كمية البند الثاني" }, plan, executor).record!;
    expect(returned.status).toBe("returned_to_preparer");
    expect(() => f.run("goal.receive", { signature }, plan, executor)).toThrow();
    const next = f.run("goal.save", { ...f.data, lines: f.data.lines.map((line: OpData, i: number) => ({ ...line, pairs: i ? 36 : 24 })), correctionReason: "تعديل الكمية" }, plan, preparer).record!;
    expect(next.data.contentVersion).toBe(2); expect(next.data.generalApprovedContentVersion).toBeNull(); expect(next.data.receiptContentVersion).toBeNull();
    expect(goalApprovalIsCurrent(next)).toBe(false); expect(next.status).toBe("pending_general_approval");
    f.complete(plan); expect(goalReceiptIsCurrent(f.current(plan.id))).toBe(true);
    expect(f.state.events.some(e => e.action === "goal.return" && e.snapshot.returnNotes === "تعديل كمية البند الثاني")).toBe(true);
  });
  it.each(["revise", "execute"])("records marketing dispute and GM %s decision without stale or automatic acceptance", decision => {
    const f = fixture(), plan = f.save(); f.run("goal.approve", { signature }, plan, gm);
    f.run("goal.return", { signature, notes: "تعذر التنفيذ" }, plan, executor);
    expect(() => f.run("goal.dispute", { signature, notes: "اعتراض" }, plan, outsider)).toThrow();
    f.run("goal.dispute", { signature, notes: "الملاحظات غير وجيهة" }, plan, marketing);
    expect(f.current(plan.id).status).toBe("pending_general_resolution");
    expect(() => f.run("goal.resolve", { signature, notes: "قرار", decision }, plan, admin)).toThrow();
    const resolved = f.run("goal.resolve", { signature, notes: "التوجيه الموثق", decision }, plan, gm).record!;
    expect(resolved.status).toBe(decision === "execute" ? "pending_executor_receipt" : "returned_to_preparer");
    expect(resolved.data.contentVersion).toBe(1); expect(resolved.data.resolvedBy).toBe(gm.id);
    if (decision === "execute") expect(goalReceiptIsCurrent(f.run("goal.receive", { signature }, plan, executor).record!)).toBe(true);
    else expect(() => f.run("goal.receive", { signature }, plan, executor)).toThrow();
  });
  it("keeps contentVersion on a same-content signed resubmission but resets approvals", () => {
    const f = fixture(), plan = f.save(); f.complete(plan);
    const saved = f.run("goal.save", { ...f.data, correctionReason: "مراجعة وإعادة إرسال نفس المحتوى" }, plan, preparer).record!;
    expect(saved.data.contentVersion).toBe(1); expect(saved.version).toBe(4);
    expect(saved.data.generalApprovedContentVersion).toBeNull(); expect(goalReceiptIsCurrent(saved)).toBe(false);
  });
  it("has no 24-hour auto-pass and ties approval to semantic versions", () => {
    const f = fixture(), plan = f.save();
    expect(() => applyCommand(f.state, { key: "no-auto", action: "goal.receive", id: plan.id, version: plan.version, data: { signature } }, executor, new Date("2027-12-31T12:00:00Z"), { staff })).toThrow();
    f.complete(plan); const received = f.current(plan.id);
    expect(goalReceiptIsCurrent({ ...received, version: received.version + 10 })).toBe(true);
    expect(goalReceiptIsCurrent({ ...received, data: { ...received.data, contentVersion: 2 } })).toBe(false);
    expect(goalApprovalIsCurrent({ ...received, data: { ...received.data, generalManagerSignatureActorId: executor.id } })).toBe(false);
  });
  it("allows assigned read and receipt without planning, hides unrelated goals, never grants write", () => {
    const f = fixture(), plan = f.save(); expect(permissionsFor(executor)).toEqual(["production"]);
    for (const who of [preparer, executor, gm, marketing]) expect(visibleState(f.state, who).records.some(r => r.id === plan.id)).toBe(true);
    expect(visibleState(f.state, outsider).records.some(r => r.id === plan.id)).toBe(false);
    expect(monthlyGoalWriter(executor)).toBe(false);
    expect(() => f.run("goal.save", { ...f.data, preparerId: executor.id }, undefined, executor)).toThrow();
    expect(() => f.run("goal.save", { ...f.data, correctionReason: "تغيير شخص آخر" }, plan, admin)).toThrow();
  });
  it.each([
    { preparerId: marketing.id }, { generalManagerId: marketing.id }, { generalManagerId: preparer.id }, { generalManagerId: executor.id },
    { assigneeId: preparer.id }, { executorId: outsider.id }, { startAt: "2026-12-01" }, { endAt: "2026-11-30T12:00:00+03:00" },
    { signature: "old-image-url" }, { signature: "" }, { assigneeId: 9999 }, { executionContact: null }, { lines: [] },
  ])("rejects incomplete/forged participants, timestamps and signatures %j", patch => {
    const f = fixture(), before = structuredClone(f.state); expect(() => f.save(patch)).toThrow(); expect(f.state).toEqual(before);
  });
  it.each(["goal.approve", "goal.return", "goal.dispute", "goal.resolve", "goal.receive"])("requires fresh signature on %s", action => {
    const f = fixture(), plan = f.save();
    if (action !== "goal.approve") f.run("goal.approve", { signature }, plan, gm);
    if (["goal.dispute", "goal.resolve"].includes(action)) f.run("goal.return", { signature, notes: "ملاحظات" }, plan, executor);
    if (action === "goal.resolve") f.run("goal.dispute", { signature, notes: "اعتراض" }, plan, marketing);
    const who = action === "goal.approve" || action === "goal.resolve" ? gm : action === "goal.dispute" ? marketing : executor;
    const before = structuredClone(f.state); expect(() => f.run(action, { notes: "قرار", decision: "execute" }, plan, who)).toThrow("التوقيع"); expect(f.state).toEqual(before);
  });
  it("rejects stale record version, forged decision metadata and repeated non-idempotent decisions", () => {
    const f = fixture(), plan = f.save(), accepted = f.run("goal.approve", { signature }, plan, gm);
    expect(applyCommand(f.state, accepted.command, gm, new Date(), { staff }).idempotent).toBe(true);
    expect(() => f.run("goal.receive", { signature }, plan, executor, plan.version)).toThrow("تعديل");
    expect(() => f.run("goal.receive", { signature, receiptActorId: outsider.id }, plan, executor)).toThrow();
    const received = f.run("goal.receive", { signature }, plan, executor); expect(() => f.run("goal.receive", { signature }, plan, executor)).toThrow();
    expect(applyCommand(f.state, received.command, executor, new Date(), { staff }).idempotent).toBe(true);
    expect(() => f.run("goal.signManager", { signature }, plan, admin)).toThrow("المدير العام");
  });
  it.each(["sales", "collection"])("validates exact financial breakdown, zero/missing/fractional quantities for %s", type => {
    const f = fixture(type), total = type === "sales" ? "targetSalesAmount" : "targetCollectionAmount";
    for (const patch of [{ [total]: 1201 }, { [total]: -1 }, { [total]: undefined }, type === "sales" ? { targetPairs: 1.5 } : { transferCollectionAmount: undefined }, type === "sales" ? { cashSalesAmount: 0, creditSalesAmount: 0, targetSalesAmount: 0 } : { cashCollectionAmount: 0, transferCollectionAmount: 0, targetCollectionAmount: 0 }]) expect(() => f.save(patch)).toThrow();
    expect(f.save().data.target).toBe(1200);
  });
  it("normalizes custom planning without invented product or composition and forbids it as a direct source", () => {
    const f = fixture("custom"), plan = f.save(); f.complete(plan);
    expect(plan.data.lines[0]).toMatchObject({ size: "مقاسات مختلفة", color: "ألوان مختلفة", colorNumber: "", pairs: 120 });
    expect(plan.data.lines[0].productId).toBeUndefined(); expect(plan.data.lines[0].yarnComposition).toBeUndefined();
    expect(() => f.start(plan, "custom-1")).toThrow();
    expect(() => f.save({ lines: [{ ...f.data.lines[0], productId: f.product.id }] })).toThrow();
  });
  it("does not infer GM from the first marketing manager and permits only explicitly designated admin", () => {
    expect(isGoalGeneralManager(marketing)).toBe(false); expect(isGoalGeneralManager(gm)).toBe(true);
    const f = fixture(), plan = f.save({ generalManagerId: admin.id });
    expect(() => f.run("goal.approve", { signature }, plan, gm)).toThrow();
    expect(f.run("goal.approve", { signature }, plan, admin).record!.status).toBe("pending_executor_receipt");
  });
});
describe("monthly multi-line production source quotas and immutable metadata", () => {
  it("requires GM plus executor receipt and explicit line for multiple products", () => {
    const f = fixture(), plan = f.save(); expect(() => f.start(plan, "regular-1")).toThrow();
    f.run("goal.approve", { signature }, plan, gm); expect(() => f.start(plan, "regular-1")).toThrow();
    f.run("goal.receive", { signature }, plan, executor);
    expect(productionPlanIsAvailable(f.state.records, f.current(plan.id), executor, true)).toBe(true);
    expect(() => f.start(plan)).toThrow("بند"); expect(productionSourceUnallocatedPairs(f.state.records, f.current(plan.id))).toBeNull();
    const batch = f.start(plan, "regular-2").record!;
    expect(batch.data).toMatchObject({ planId: plan.id, planLineId: "regular-2", plannedPairs: 12, name: "صنف ثان", productId: f.otherProduct.id, planContentVersion: 1, planReceiptContentVersion: 1 });
    expect(batch.data.planLineSnapshot.id).toBe("regular-2"); expect(batch.data.planApprovalSnapshot.receiptActorId).toBe(executor.id);
    expect(productionSourceUnallocatedPairs(f.state.records, f.current(plan.id), "regular-1")).toBe(24);
    expect(productionSourceUnallocatedPairs(f.state.records, f.current(plan.id), "regular-2")).toBe(0);
    expect(() => f.start(plan, "regular-2")).toThrow("متبقية");
    expect(() => f.run("goal.save", { ...f.data, correctionReason: "تغيير مصدر منفذ" }, plan, preparer)).toThrow("آثار");
  });
  it("validates line binding and rejects duplicates, missing catalog, composition and quantity mismatches", () => {
    const f = fixture(), a = f.data.lines[0];
    for (const lines of [[{ ...a, pairs: -1 }], [{ ...a, pairs: 1.1 }], [{ ...a, pairs: 0 }], [a, a], [{ ...a, productId: undefined }], [{ ...a, productVersion: 999 }], [{ ...a, name: "اختلاق" }], [{ ...a, yarnComposition: [{ name: "قطن ممشط", percentage: 99 }] }]]) expect(() => f.save({ lines })).toThrow();
  });
  it("reserves exact grouped line quantities atomically and rejects conflicting top-level line", () => {
    const f = fixture(), plan = f.save(); f.complete(plan);
    const machine = f.run("machine.save", { name: "آلة ثانية" }).record!;
    const data = { sourceKind: "plan", planId: plan.id, planLineId: "regular-1", products: [{ planId: plan.id, planLineId: "regular-1" }],
      machineIds: [f.machine.id, machine.id], machineAllocations: [{ machineId: f.machine.id, plannedPairs: 13 }, { machineId: machine.id, plannedPairs: 11 }], shiftId: f.shift.id, signature };
    const before = structuredClone(f.state);
    for (const patch of [{ planLineId: "regular-2" }, { machineAllocations: [{ machineId: f.machine.id, plannedPairs: 12 }, { machineId: machine.id, plannedPairs: 11 }] }, { machineAllocations: [{ machineId: f.machine.id, plannedPairs: 13 }, { machineId: machine.id, plannedPairs: 12 }] }]) { expect(() => f.run("batch.startGroup", { ...data, ...patch }, undefined, executor)).toThrow(); expect(f.state).toEqual(before); }
    const started = f.run("batch.startGroup", data, undefined, executor);
    expect(started.records!.map(row => row.data.plannedPairs)).toEqual([13, 11]);
    expect(started.records!.every(row => row.data.planLineId === "regular-1")).toBe(true);
    expect(productionSourceUnallocatedPairs(f.state.records, f.current(plan.id), "regular-2")).toBe(12);
    expect(applyCommand(f.state, started.command, executor, new Date(), { staff }).idempotent).toBe(true);
  });
  it("never shares execution image across different plan lines or reserves a linked order twice", () => {
    const f = fixture(), plan = f.save(); f.complete(plan);
    const a = f.start(plan, "regular-1").record!, b = f.start(plan, "regular-2").record!;
    const stored = f.current(a.id); Object.assign(stored, { status: "finished" });
    Object.assign(stored.data, { productionEntryVersion: 3, firstPairs: 24, secondPairs: 0, endedAt: "2026-12-19T12:00:00Z", image: "private/operations/3/actual.png", signature });
    expect(sharedExecutionImageForRecord(f.state.records, b)).toBeUndefined();
    const tracking = { ...a, id: "order-sourced", data: { ...a.data, sourceKind: "order", orderId: "order-1" } };
    expect(productionSourceUnallocatedPairs([tracking], f.current(plan.id), "regular-1")).toBe(24);
    const selected = productionPlanLineRecord(f.current(plan.id), "regular-1");
    expect(productionSourceIdentity(selected).planLineId).toBe("regular-1");
    expect(resolveProductionSource(f.state.records, { planId: plan.id, planLineId: "regular-1" }, executor, { productionAllowed: true, canSee: () => true }).record.data.target).toBe(24);
  });
  it("carries plan line and approval metadata through every stage, label and stock movement", () => {
    const f = fixture(), plan = f.save(); f.complete(plan);
    const batch = f.start(plan, "regular-1").record!;
    f.run("batch.finishAndSend", { firstPairs: 24, secondPairs: 0, components: [{ name: "قطن ممشط", grams: 10 }], needles: 0,
      wasteGrams: 0, signature, image: "private/operations/3/actual-first.png", attachments: [], receiverId: workers[0].id,
      reviewedTechnicalProductVersion: f.current(f.product.id).version }, batch, executor);
    let stage = f.state.records.find(row => row.kind === "stage" && row.data.batchId === batch.id)!;
    for (const [index, name] of stages.entries()) {
      expect(stage.data).toMatchObject({ planId: plan.id, planLineId: "regular-1", planContentVersion: 1, planReceiptContentVersion: 1 });
      expect(stage.data.planLineSnapshot.id).toBe("regular-1");
      f.run("stage.receive", { signature }, stage, workers[index]);
      if (name === "storage") break;
      f.run("stage.deliver", { signature, firstPairs: 24, secondPairs: 0, receiverId: workers[index + 1].id }, stage, workers[index]);
      stage = f.state.records.find(row => row.kind === "stage" && row.data.sourceId === stage.id)!;
    }
    const label = f.run("label.create", { packPairs: 12, price: 10, grade: "first", count: 2 }, stage, workers[5]).record!;
    expect(label.data).toMatchObject({ planId: plan.id, planLineId: "regular-1", planContentVersion: 1 });
    f.run("stock.transfer", { signature, labelsAttached: true }, stage, workers[5]);
    expect(f.state.movements.reduce((sum, row) => sum + row.pairs, 0)).toBe(24);
    for (const movement of f.state.movements) expect(movement).toMatchObject({ planId: plan.id, planLineId: "regular-1", planReceiptContentVersion: 1 });
    expect(goalReceiptIsCurrent(f.current(plan.id))).toBe(true);
  });
  it("allows explicit detailed approved custom order after goal receipt without using the custom quota as a direct source", () => {
    const f = fixture("custom"), plan = f.save();
    const order = f.run("order.submit", { ...basics, pairs: 144, source: "custom", customer: { name: "عميل خاص", responsible: "مسؤول", phone: "0500000000" },
      dueAt: "2026-12-23T12:00:00+03:00", signature, attachments: [{ key: "private/operations/1/design.pdf" }],
      planId: plan.id, planLineId: "custom-1", productionAssigneeId: admin.id, approvalManagerId: marketing.id }).record!;
    f.run("order.approve", { signature }, order, marketing); f.run("order.receive", { signature }, order, admin);
    const start = () => f.run("batch.start", { orderId: order.id, machineId: f.machine.id, shiftId: f.shift.id, signature }, undefined, admin);
    expect(() => start()).toThrow("الهدف المرتبط");
    f.complete(plan);
    const batch = start().record!;
    expect(batch.data).toMatchObject({ sourceKind: "order", orderId: order.id, planId: plan.id, planLineId: "custom-1", plannedPairs: 144, planReceiptContentVersion: 1 });
    expect(batch.data.planLineSnapshot).toMatchObject({ id: "custom-1", kind: "custom", pairs: 120 });
    expect(productionSourceUnallocatedPairs(f.state.records, f.current(order.id))).toBe(0);
    expect(productionSourceUnallocatedPairs(f.state.records, f.current(plan.id), "custom-1")).toBeNull();
    expect(() => start()).toThrow("متبقية");
  });

});
