import { describe, expect, it } from "vitest";
import { applyCommand, visibleState } from "../shared/operations-engine";
import { EMPTY_OP_STATE, type OpActor, type OpCommand, type OpData, type OpRecord, type OpState } from "../shared/operations-model";
import { orderReceiptIsCurrent } from "../shared/operations-order-receipt";
import { orderLifecycleStatusLabel } from "../shared/operations-order-timeline";
import { operationsCommandSchema } from "../server/operations-router";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const newSignature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M2 2 L30 30"/></svg>')}`;
const admin: OpActor = { id: 1, name: "أدمن اختبار", role: "admin", isActive: 1 };
const director: OpActor = { id: 2, name: "المدير المعيّن", role: "manager", department: "production", isActive: 1 };
const otherDirector: OpActor = { ...director, id: 3, name: "مدير مطّلع" };
const owner: OpActor = { id: 4, name: "منشئ الأمر", role: "user", department: "sales", isActive: 1 };
const otherOwner: OpActor = { ...owner, id: 5 };
const basics = { name: "جورب مراجعة", size: "M", color: "أبيض", colorNumber: "001", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] };

function harness(receiver = director.id) {
  let state = EMPTY_OP_STATE();
  let sequence = 0;
  const current = (id: string) => state.records.find(row => row.id === id)!;
  const command = (action: string, data: OpData, id?: string): OpCommand => ({
    key: `review-${++sequence}`, action, data, ...(id ? { id, version: current(id).version } : {}),
  });
  const apply = (input: OpCommand, actor = owner) => {
    const result = applyCommand(state, input, actor, new Date(`2026-12-18T03:00:${String(sequence).padStart(2, "0")}.000Z`));
    state = result.state;
    return result;
  };
  const run = (action: string, data: OpData = {}, id?: string, actor = owner) => apply(command(action, data, id), actor).record!;
  const product = run("product.save", { ...basics, signature }, undefined, admin);
  const order = run("order.submit", { ...basics, productId: product.id, productVersion: product.version,
    pairs: 36, source: "warehouse", customer: { name: "عميل اختبار", phone: "0500000000" },
    dueAt: "2026-12-22T11:30:00.000Z", attachments: [{ key: "private/operations/4/review.pdf" }],
    assigneeId: receiver, signature });
  return { get state() { return state; }, set state(value: OpState) { state = value; }, order,
    current, command, apply, run,
    returnOrder: (data: OpData = {}, actor = director) => run("order.return", { reason: "راجع التعليمات", notes: "يلزم توضيح", signature, ...data }, order.id, actor),
    start: () => {
      const machine = run("machine.save", { name: `M-${sequence}` }, undefined, admin);
      const shift = run("shift.save", { name: `S-${sequence}` }, undefined, admin);
      return run("batch.start", { orderId: order.id, machineId: machine.id, shiftId: shift.id, signature }, undefined, director);
    },
  };
}

describe("production order review contract and pure reducer", () => {
  it.each(["order.return", "order.file"])("exposes %s through the protected RPC schema", action => {
    expect(operationsCommandSchema.parse({ key: "review-rpc", action, id: "op-1-1", version: 1, data: { reason: "سبب", signature } }).action).toBe(action);
  });

  it.each([undefined, "", "   ", 42, "أ".repeat(4001)])("requires a nonblank bounded return reason: %s", reason => {
    const h = harness(); const before = structuredClone(h.state);
    expect(() => h.returnOrder({ reason })).toThrow("سبب إعادة الأمر");
    expect(h.state).toEqual(before);
  });
  it.each([undefined, "", "not-a-signature", "data:image/svg+xml;charset=utf-8,%3Cscript%3Ebad%3C%2Fscript%3E"])("requires a safe return signature: %s", value => {
    const h = harness(); const before = structuredClone(h.state);
    expect(() => h.returnOrder({ signature: value })).toThrow();
    expect(h.state).toEqual(before);
  });
  it.each([null, 12, {}, "أ".repeat(4001)])("rejects malformed optional return notes: %s", notes => {
    const h = harness(); expect(() => h.returnOrder({ notes })).toThrow("ملاحظات الإعادة");
  });
  it.each([null, 12, {}, "أ".repeat(4001)])("rejects malformed optional receipt notes: %s", notes => {
    const h = harness(); expect(() => h.run("order.receive", { notes, signature }, h.order.id, director)).toThrow("ملاحظات الاستلام");
  });
  it("accepts optional or 4000-character notes and reasons without inventory or production effects", () => {
    const h = harness();
    const receipt = h.run("order.receive", { signature, notes: "  مناسب للتنفيذ  " }, h.order.id, director);
    expect(receipt.data.receiptNotes).toBe("مناسب للتنفيذ");
    expect(orderReceiptIsCurrent(receipt)).toBe(true);
    const originalEvents = structuredClone(h.state.events);
    const returned = h.returnOrder({ reason: "أ".repeat(4000), notes: "ب".repeat(4000) });
    expect(returned).toMatchObject({ ownerId: owner.id, assigneeId: director.id, status: "returned", data: {
      returnReason: "أ".repeat(4000), returnNotes: "ب".repeat(4000), returnedBy: director.id,
      returnedByName: director.name, returnedTo: owner.id, returnedSendCount: 1, returnSignature: signature,
      returnCount: 1, returnPending: true,
    } });
    expect(Number.isFinite(Date.parse(returned.data.returnedAt))).toBe(true);
    expect(orderReceiptIsCurrent(returned)).toBe(false);
    for (const field of ["receivedAt", "receivedBy", "receivedVersion", "receivedSendCount", "receiveSignature", "receiptNotes"]) expect(returned.data).not.toHaveProperty(field);
    expect(h.state.events.slice(0, originalEvents.length)).toEqual(originalEvents);
    expect(h.state.events.find(event => event.action === "order.receive")!.snapshot.receiptNotes).toBe("مناسب للتنفيذ");
    expect(visibleState(h.state, director).records.some(row => row.id === h.order.id)).toBe(true);
    expect(h.state.movements).toEqual([]);
    expect(h.state.records.some(row => ["batch", "yarn_request"].includes(row.kind))).toBe(false);
  });
  it.each([admin, otherDirector, owner, { ...director, role: "user" }, { ...director, department: "sales" }, { ...director, isActive: 0 }])("rejects unassigned or inactive receiver %s for both decisions", actor => {
    for (const action of ["order.receive", "order.return"]) {
      const h = harness(); const before = structuredClone(h.state);
      expect(() => h.run(action, { signature, reason: "سبب" }, h.order.id, actor)).toThrow();
      expect(h.state).toEqual(before);
    }
  });
  it("permits the assigned active supervisor or assigned admin only", () => {
    const h = harness(); expect(h.returnOrder({}, { ...director, role: "supervisor" }).data.returnedBy).toBe(director.id);
    const assignedAdmin = harness(admin.id);
    expect(assignedAdmin.run("order.receive", { signature }, assignedAdmin.order.id, admin).data.receivedBy).toBe(admin.id);
    expect(assignedAdmin.returnOrder({}, admin).status).toBe("returned");
  });
  it("keeps retries idempotent, rejects collisions, stale versions and a second return of the same dispatch", () => {
    const h = harness(); const command = h.command("order.return", { reason: "توضيح", signature }, h.order.id);
    const returned = h.apply(command, director); const before = structuredClone(h.state);
    expect(h.apply(command, director).idempotent).toBe(true);
    expect(h.state).toEqual(before);
    expect(() => h.apply({ ...command, data: { ...command.data, reason: "سبب مختلف" } }, director)).toThrow("مفتاح الإجراء");
    expect(() => h.apply({ ...command, key: "review-stale" }, director)).toThrow("تم تعديل السجل");
    expect(() => h.returnOrder()).toThrow("حالة السجل");
    expect(returned.record!.data.returnCount).toBe(1);
    expect(h.state.events.filter(event => event.action === "order.return")).toHaveLength(1);
  });
  it.each(["order.save", "order.submit", "order.send", "order.file"])("limits returned %s to the creator or admin", action => {
    const h = harness(); h.returnOrder();
    for (const actor of [director, otherDirector, otherOwner]) {
      expect(() => h.run(action, { signature, reason: "دون تنفيذ", resolutionNotes: "تمت المعالجة" }, h.order.id, actor)).toThrow("للمنشئ أو الأدمن");
    }
  });
  it.each(["order.submit", "order.send"])("requires fresh nonblank resolutionNotes on %s, even for a pending draft", action => {
    for (const resolutionNotes of [undefined, "", "   ", 99, "أ".repeat(4001)]) {
      const h = harness(); h.returnOrder();
      expect(() => h.run(action, { signature, resolutionNotes }, h.order.id)).toThrow("بيان معالجة");
      h.current(h.order.id).status = "draft";
      expect(() => h.run(action, { signature, resolutionNotes }, h.order.id)).toThrow("بيان معالجة");
      expect(() => h.run(action, { signature, resolutionNotes: "معالجة" }, h.order.id, director)).toThrow("للمنشئ أو الأدمن");
    }
  });
  it("covers return → signed save → resolution → new send → new receipt → start, preserving identity and all historical decisions", () => {
    const h = harness(); h.run("order.receive", { signature, notes: "الاستلام الأول" }, h.order.id, director); h.returnOrder();
    const history = structuredClone(h.state.events);
    const saved = h.run("order.save", { instructions: "تم توضيح المواصفات", signature: newSignature }, h.order.id);
    expect(saved).toMatchObject({ status: "returned", data: { returnPending: true, sendCount: 1 } });
    expect(() => h.start()).toThrow();
    expect(() => h.run("order.receive", { signature }, h.order.id, director)).toThrow();
    expect(() => h.run("order.send", { resolutionNotes: "تم التوضيح" }, h.order.id)).toThrow("التوقيع");
    const sent = h.run("order.send", { resolutionNotes: "  تم التوضيح  ", signature: newSignature }, h.order.id);
    expect(sent).toMatchObject({ id: h.order.id, reference: h.order.reference, createdAt: h.order.createdAt, ownerId: owner.id,
      data: { sendCount: 2, returnPending: false, resolutionNotes: "تم التوضيح", resolvedBy: owner.id, signature: newSignature } });
    expect(sent.data.orderNumber).toBe(h.order.reference); expect(sent.data.orderDate).toBe(h.order.createdAt);
    expect(Number.isFinite(Date.parse(sent.data.resolvedAt))).toBe(true);
    expect(() => h.start()).toThrow("استلام أمر الإنتاج");
    const receipt = h.run("order.receive", { signature: newSignature }, h.order.id, director);
    expect(receipt.data.receiptNotes).toBe(""); expect(receipt.data.receivedSendCount).toBe(2);
    expect(() => h.run("order.receive", { signature }, h.order.id, director)).toThrow("تم استلام نسخة الإرسال");
    expect(h.start().status).toBe("running");
    expect(h.state.events.slice(0, history.length)).toEqual(history);
    expect(h.state.movements).toEqual([]);
    expect(() => h.returnOrder()).toThrow("آثار إنتاج أو صرف");
  });
  it("supports atomic returned submit and increments return count for the next returned dispatch only", () => {
    const h = harness(); h.returnOrder({ notes: undefined });
    expect(h.current(h.order.id).data.returnNotes).toBe("");
    const firstReturn = structuredClone(h.state.events.find(event => event.action === "order.return")!);
    const sent = h.run("order.submit", { instructions: "معالجة أولى", resolutionNotes: "تم الإصلاح", assigneeId: 3, signature: newSignature }, h.order.id, admin);
    expect(sent).toMatchObject({ ownerId: owner.id, assigneeId: 3, status: "sent", data: { resolvedBy: admin.id, sendCount: 2, returnPending: false } });
    const returned = h.returnOrder({ reason: "معالجة ثانية" }, otherDirector);
    expect(returned.data.returnCount).toBe(2); expect(returned.data.returnedSendCount).toBe(2);
    expect(h.state.events.find(event => event.id === firstReturn.id)).toEqual(firstReturn);
    expect(() => h.run("order.send", { signature }, h.order.id)).toThrow("بيان معالجة");
  });
  it.each(["batch", "yarn-sent", "yarn-issued-draft", "movement"])("rejects review, filing or modification with existing effects: %s", effect => {
    const h = harness(); const order = h.current(h.order.id);
    if (effect === "movement") h.state.movements.push({ id: "effect", key: "effect", orderId: order.id } as any);
    else h.state.records.push({ ...order, id: "op-99-1", kind: effect === "batch" ? "batch" : "yarn_request",
      status: effect === "yarn-issued-draft" ? "draft" : "sent", data: effect === "batch" ? { orderId: order.id } :
        { productionOrderId: order.id, lines: [{ issuedGrams: effect === "yarn-issued-draft" ? 1 : 0 }] } });
    for (const action of ["order.return", "order.receive"]) expect(() => h.run(action, { reason: "سبب", signature }, order.id, director)).toThrow("آثار إنتاج أو صرف");
    for (const action of ["order.save", "order.submit", "order.send"]) expect(() => h.run(action, { signature }, order.id)).toThrow("آثار إنتاج أو صرف");
    order.status = "returned"; order.data.returnPending = true;
    expect(() => h.run("order.file", { reason: "لا ينفذ", signature }, order.id)).toThrow("آثار إنتاج أو صرف");
  });
  it("does not treat an untouched draft yarn request as an effect", () => {
    const h = harness(); h.state.records.push({ ...h.order, id: "op-99-1", kind: "yarn_request", status: "draft", data: { productionOrderId: h.order.id, lines: [{ issuedGrams: 0 }] } });
    expect(h.returnOrder().status).toBe("returned");
  });
  it("requires creator/admin authority and explicit signature to change the recipient through order.send", () => {
    const h = harness();
    expect(() => h.run("order.send", { assigneeId: 3, signature }, h.order.id, director)).toThrow("تغيير مستلم");
    expect(() => h.run("order.send", { assigneeId: 3 }, h.order.id)).toThrow("التوقيع");
    expect(h.run("order.send", { assigneeId: 3, signature: newSignature }, h.order.id).assigneeId).toBe(3);
  });
  it.each([undefined, "", "  ", 42, "أ".repeat(4001)])("requires a bounded filing reason: %s", reason => {
    const h = harness(); h.returnOrder(); expect(() => h.run("order.file", { reason, signature }, h.order.id)).toThrow("سبب حفظ الأمر");
  });
  it("saves returned → edited returned → filed as final, never completed, without operational effects", () => {
    const h = harness();
    expect(() => h.run("order.file", { reason: "سبب", signature }, h.order.id)).toThrow("حالة السجل");
    h.returnOrder(); h.run("order.save", { instructions: "لم يمكن التنفيذ", signature }, h.order.id);
    expect(() => h.run("order.file", { reason: "تعذر التنفيذ" }, h.order.id)).toThrow("التوقيع");
    const prior = structuredClone(h.state.events);
    const filed = h.run("order.file", { reason: "  تعذر التنفيذ  ", signature: newSignature }, h.order.id);
    expect(filed).toMatchObject({ status: "filed", ownerId: owner.id, assigneeId: director.id, createdAt: h.order.createdAt,
      data: { filingReason: "تعذر التنفيذ", filedBy: owner.id, filedByName: owner.name, fileSignature: newSignature } });
    expect(Number.isFinite(Date.parse(filed.data.filedAt))).toBe(true);
    expect(filed.data).not.toHaveProperty("completedAt"); expect(orderReceiptIsCurrent(filed)).toBe(false);
    for (const action of ["order.file", "order.save", "order.send", "order.submit", "order.receive", "order.return"])
      expect(() => h.run(action, { signature, reason: "سبب", resolutionNotes: "إصلاح" }, h.order.id, admin)).toThrow();
    expect(() => h.start()).toThrow();
    expect(h.state.events.slice(0, prior.length)).toEqual(prior);
    expect(h.state.movements).toEqual([]);
    expect(h.state.records.some(row => row.kind === "batch")).toBe(false);
  });
  it("lets the admin file the returned order without claiming to be its assigned director", () => {
    const h = harness(); h.returnOrder();
    expect(h.run("order.file", { reason: "تعذر التنفيذ", signature }, h.order.id, admin).data.filedBy).toBe(admin.id);
  });

  it("shows the assigned recipient's actual decision to the sender without renaming stored workflow states", () => {
    const h = harness();
    const senderLabel = () => {
      const row = visibleState(h.state, owner).records.find(item => item.id === h.order.id)!;
      return orderLifecycleStatusLabel(row.status, row.data);
    };
    expect(senderLabel()).toBe("مرسل — بانتظار الاستلام والموافقة");
    h.run("order.receive", { signature, notes: "مناسب وتمت الموافقة" }, h.order.id, director);
    expect(senderLabel()).toBe("تم الاستلام والحفظ");
    expect(h.current(h.order.id).status).toBe("sent");
    const acceptedHistory = structuredClone(h.state.events);
    h.returnOrder({ reason: "يلزم تعديل التصميم", notes: "راجع موضع الشعار" });
    expect(senderLabel()).toBe("تم الحفظ بدون تنفيذ");
    expect(h.current(h.order.id).status).toBe("returned");
    expect(h.current(h.order.id).data).toMatchObject({ returnPending: true, returnReason: "يلزم تعديل التصميم", returnNotes: "راجع موضع الشعار", returnedTo: owner.id });
    expect(() => h.start()).toThrow();
    expect(h.state.events.slice(0, acceptedHistory.length)).toEqual(acceptedHistory);
    expect(h.state.movements).toEqual([]);
    h.run("order.send", { signature: newSignature, resolutionNotes: "تعديل موضع الشعار" }, h.order.id);
    expect(senderLabel()).toBe("مرسل — بانتظار الاستلام والموافقة");
    h.run("order.receive", { signature: newSignature }, h.order.id, director);
    expect(senderLabel()).toBe("تم الاستلام والحفظ");
  });

  it("never labels a prior dispatch receipt as acceptance of a new dispatch", () => {
    const h = harness();
    const accepted = h.run("order.receive", { signature }, h.order.id, director);
    const oldData = { ...accepted.data, sendCount: accepted.data.sendCount + 1 };
    expect(orderLifecycleStatusLabel("sent", oldData)).toBe("مرسل — بانتظار الاستلام والموافقة");
    expect(orderLifecycleStatusLabel("sent")).toBe("مرسل — بانتظار الاستلام والموافقة");
    expect(orderLifecycleStatusLabel("returned", accepted.data)).toBe("تم الحفظ بدون تنفيذ");
    expect(orderLifecycleStatusLabel("filed", accepted.data)).toBe("محفوظ دون تنفيذ");
    expect(orderLifecycleStatusLabel("completed", accepted.data)).toBe("منتهي");
  });
});
