import { describe, expect, it } from "vitest";
import { applyCommand } from "../shared/operations-engine";
import type { OpActor, OpCommand } from "../shared/operations-model";
import { EMPTY_OP_STATE } from "../shared/operations-model";
import type { OpData, OpEvent, OpRecord, OpState, RecordKind } from "../shared/operations-model";
import { buildOperationsReport, calculateGoalProgress, renderOperationsReportHtml } from "../shared/operations-reports";
import { buildCommercialReports, goalProgressMetric } from "../shared/operations-commercial-reports";

const signature = "data:image/png;base64,YQ==";
const start = "2026-12-19T10:00:00+03:00";
const end = "2026-12-19T11:00:00+03:00";
const now = new Date("2026-12-19T12:00:00+03:00");
const identity = { name: "رياضي", type: "رجالي", size: "42", color: "أزرق", colorNumber: "007", productId: "product-a" };
const line = { ...identity, id: "line-a", kind: "regular", pairs: 24 };
function record(kind: RecordKind, id: string, data: OpData = {}, status = "active"): OpRecord {
  return { kind, id, data, status, reference: `REF-${id}`, version: 3, ownerId: 7, assigneeId: 7,
    createdAt: "2026-12-01T06:00:00Z", updatedAt: "2026-12-19T06:00:00Z" };
}
function goal(type = "production", data: OpData = {}) {
  const r = record("goal", "goal", { goalWorkflowVersion: 2, goalType: type, startAt: start, endAt: end,
    startDate: "2026-12-19", endDate: "2026-12-19", contentVersion: 1, assigneeId: 7, executorId: 7,
    preparerId: 8, signatureActorId: 8, preparerSignature: signature, preparedAt: "2026-12-18T11:00:00+03:00", preparedContentVersion: 1, generalManagerId: 9, generalManagerSignatureActorId: 9, generalApprovedContentVersion: 1,
    generalApprovedAt: "2026-12-18T12:00:00+03:00", generalManagerSignature: signature, receiptActorId: 7,
    receiptContentVersion: 1, receivedAt: "2026-12-18T13:00:00+03:00", receiptSignature: signature, finalSavedAt: "2026-12-18T13:00:00+03:00",
    lines: [line], target: 24, targetPairs: 24, targetSalesAmount: 200, cashSalesAmount: 100, creditSalesAmount: 100,
    targetCollectionAmount: 200, cashCollectionAmount: 100, transferCollectionAmount: 100, ...data }, "received");
  r.ownerId = 8;
  return r;
}
function event(r: OpRecord, action: string, at: string, snapshot = r.data, actorId = 7): OpEvent {
  return { id: `${r.id}-${action}-${at}`, key: `${r.id}-${action}`, recordId: r.id, recordKind: r.kind,
    action, at, snapshot: structuredClone(snapshot), actorId, actorName: `actor-${actorId}`, signature: "signed", version: r.version };
}
function state(records: OpRecord[], events: OpEvent[] = []): OpState {
  return { records, events, movements: [], revision: 1 };
}
function batch(id: string, at: string, data: OpData = {}, actor = 7) {
  const r = record("batch", id, { ...identity, planId: "goal", planLineId: "line-a", planContentVersion: 1,
    firstPairs: 12, secondPairs: 0, endedAt: at, ...data }, "finished");
  return { r, e: event(r, "batch.finish", at, r.data, actor) };
}
function invoice(id: string, at: string, data: OpData = {}) {
  const r = record("invoice", id, { commercialWorkflowVersion: 2, salespersonId: 7, invoiceDate: at,
    issuedAt: at, pairs: 12, amount: 100, paymentMethod: "cash", lines: [], ...data }, "issued");
  return { r, e: event(r, "invoice.save", at) };
}
function receipt(id: string, at: string, data: OpData = {}) {
  const r = record("collection", id, { commercialWorkflowVersion: 2, salespersonId: 7, receiptDate: at,
    collectedAt: at, amount: 100, method: "cash", ...data }, "collected");
  return { r, e: event(r, "collection.save", at) };
}
const metrics = (g: OpRecord, s: OpState) => Object.fromEntries(calculateGoalProgress(g, s, now).metrics!.map(m => [m.key, m]));

describe("monthly goal v2 exact actual metrics", () => {
  it.each(["production", "custom", "sales", "collection"])("keeps the common metric contract for %s", type => {
    const g = goal(type, type === "custom" ? { lines: [{ ...line, kind: "custom", size: "مقاسات مختلفة", color: "ألوان مختلفة", colorNumber: "" }] } : {});
    const p = calculateGoalProgress(g, state([g]), now);
    expect(p.metrics!.length).toBeGreaterThan(0);
    expect(p).toMatchObject({ achieved: 0, remaining: p.target, difference: -p.target, excess: 0, excessPercent: 0 });
    for (const m of p.metrics!) expect(m).toMatchObject({ achieved: 0, remaining: m.target, difference: -m.target, excess: 0, sources: [], sourceIds: [] });
  });
  it("does not clip achievement or excess percent and rounds money to cents", () => {
    expect(goalProgressMetric("m", "m", 100, 150.125, "ريال")).toMatchObject({ achieved: 150.13, remaining: 0,
      excess: 50.13, difference: 50.13, percent: 150.13, excessPercent: 50.13 });
    expect(goalProgressMetric("m", "m", 0, 12, "زوج")).toMatchObject({ excess: 12, percent: null, excessPercent: null });
    expect(goalProgressMetric("m", "m", 100, -20, "ريال")).toMatchObject({ remaining: 120, difference: -120, percent: -20 });
  });
  it.each(["production", "sales", "collection"])("includes exact start/end and excludes one second on either side (%s)", type => {
    const g = goal(type);
    const times = ["2026-12-19T09:59:59+03:00", start, end, "2026-12-19T11:00:01+03:00"];
    const facts = times.map((at, i) => type === "production" ? batch(`b${i}`, at) : type === "sales" ? invoice(`i${i}`, at) : receipt(`r${i}`, at));
    const p = calculateGoalProgress(g, state([g, ...facts.map(x => x.r)], facts.map(x => x.e)), now);
    expect(p.achieved).toBe(type === "production" ? 24 : 200);
    expect(p.sourceIds).toEqual([facts[1].r.id, facts[2].r.id]);
    expect(p.sources.map(s => s.at)).toEqual([start, end]);
  });
  it("compares UTC offsets as instants and caps exact computation at now", () => {
    const g = goal(); const b = batch("utc", "2026-12-19T07:00:00Z"); const later = batch("later", end);
    const p = calculateGoalProgress(g, state([g, b.r, later.r], [b.e, later.e]), new Date("2026-12-19T07:00:01Z"));
    expect(p.achieved).toBe(12); expect(p.status).toBe("active");
    expect(calculateGoalProgress(g, state([g]), new Date("2026-12-19T06:59:59Z")).status).toBe("notStarted");
    expect(calculateGoalProgress(goal("production", { startAt: "2026-12-19" }), state([]), now).status).toBe("invalid");
  });
  it("counts batch finish once, not start, sends, stages, labels, or stock", () => {
    const g = goal(); const b = batch("batch", start);
    const stage = record("stage", "stage", { planId: g.id, batchId: b.r.id, firstPairs: 12 });
    const s = state([g, b.r, stage], [event(b.r, "batch.start", start), b.e, event(b.r, "batch.send", end), event(stage, "stage.deliver", end)]);
    s.movements.push({ id: "move", key: "move", at: end, actorId: 7, recordId: stage.id, batchId: b.r.id,
      pairs: 12, barcode: "barcode", ...identity, type: "in", grade: "first" });
    expect(calculateGoalProgress(g, s, now).achieved).toBe(12);
    expect(calculateGoalProgress(g, state([g, b.r], [event(b.r, "batch.start", start)]), now).achieved).toBe(0);
  });
  it("matches multiple product IDs and planLineId without name-only fallback", () => {
    const g = goal("production", { lines: [line, { ...line, id: "line-b", productId: "product-b", pairs: 12 }] });
    const a = batch("a", start, { firstPairs: 30 });
    const b = batch("b", start, { productId: "product-b", planLineId: "line-b", firstPairs: 24 });
    const wrong = batch("wrong", start, { productId: "other", firstPairs: 100 });
    const noLine = batch("missing-line", start, { planLineId: undefined, firstPairs: 100 });
    const p = calculateGoalProgress(g, state([g, a.r, b.r, wrong.r, noLine.r], [a.e, b.e, wrong.e, noLine.e]), now);
    expect(p).toMatchObject({ target: 36, achieved: 54, percent: 150, excess: 18, excessPercent: 50 });
    expect(p.items!.map(i => [i.id, i.achieved, i.excess])).toEqual([["line-a", 30, 6], ["line-b", 24, 12]]);
    expect(p.sourceIds).toEqual(["a", "b"]);
  });
  it("supports explicit order tracking without counting the order quantity or reserving goal twice", () => {
    const g = goal(); const order = record("production_order", "order", { planId: g.id, planLineId: "line-a", planContentVersion: 1, pairs: 120 });
    const a = batch("a", start, { planId: undefined, planLineId: undefined, planContentVersion: undefined, orderId: order.id });
    const b = batch("b", end, { planId: undefined, planLineId: undefined, planContentVersion: undefined, orderId: order.id, firstPairs: 24 });
    const p = calculateGoalProgress(g, state([g, order, a.r, b.r], [a.e, b.e]), now);
    expect(p).toMatchObject({ target: 24, achieved: 36, excess: 12, percent: 150 });
  });
  it("requires the same executor and saved semantic goal version", () => {
    const g = goal(); const other = batch("other", start, {}, 8); const version = batch("old-version", start, { planContentVersion: 2 });
    const missing = batch("missing-version", start, { planContentVersion: undefined, planApprovedVersion: undefined });
    expect(calculateGoalProgress(g, state([g, other.r, version.r, missing.r], [other.e, version.e, missing.e]), now).achieved).toBe(0);
  });
  it.each(["pending_general_approval", "pending_executor_receipt", "returned_to_preparer", "pending_general_resolution"])("does not credit execution before received (%s)", status => {
    const g = { ...goal(), status }; const b = batch("b", start);
    expect(calculateGoalProgress(g, state([g, b.r], [b.e]), now).achieved).toBe(0);
  });
  it("requires actual current GM and executor receipt metadata", () => {
    const b = batch("b", start);
    for (const change of [{ receiptContentVersion: 2 }, { generalApprovedContentVersion: 2 }, { receiptSignature: "" }, { generalManagerSignatureActorId: 5 }, { receivedAt: end }]) {
      const g = goal("production", change);
      expect(calculateGoalProgress(g, state([g, b.r], [b.e]), now).achieved).toBe(0);
    }
  });
  it("uses custom wildcards only for an explicitly custom line", () => {
    const custom = { ...line, productId: undefined, kind: "custom", size: "مقاسات مختلفة", color: "ألوان مختلفة", colorNumber: "" };
    const b = batch("b", start, { size: "38", color: "أحمر", colorNumber: "90" });
    const g = goal("custom", { lines: [custom] });
    expect(calculateGoalProgress(g, state([g, b.r], [b.e]), now).achieved).toBe(12);
    const regular = goal("production", { lines: [{ ...custom, kind: "regular" }] });
    expect(calculateGoalProgress(regular, state([regular, b.r], [b.e]), now).achieved).toBe(0);
  });
  it("excludes deleted and cascade-deleted batches but preserves disabled facts", () => {
    const g = goal(); const a = batch("a", start, { adminLifecycle: { state: "deleted" } });
    const b = batch("b", start, { adminLifecycle: { state: "disabled" } });
    expect(calculateGoalProgress(g, state([g, a.r, b.r], [a.e, b.e]), now).achieved).toBe(12);
  });
  it("does not double count dispatch plus invoice; shows real cash/transfer and credit splits", () => {
    const g = goal("sales"); const cash = invoice("cash", start, { amount: 50.25 });
    const transfer = invoice("transfer", start, { amount: 60.5, paymentMethod: "transfer" });
    const credit = invoice("credit", end, { amount: 100.25, paymentMethod: "credit" });
    const dispatch = record("sales_dispatch", "dispatch", { pairs: 36, amount: 211, dispatchedAt: start }, "dispatched");
    const s = state([g, cash.r, transfer.r, credit.r, dispatch], [cash.e, transfer.e, credit.e, event(dispatch, "sales.deliver", start)]);
    const m = metrics(g, s);
    expect(m.salesPairs.achieved).toBe(36); expect(m.salesAmount.achieved).toBe(211);
    expect(m.cashSalesAmount).toMatchObject({ achieved: 110.75, excess: 10.75 });
    expect(m.creditSalesAmount.achieved).toBe(100.25);
    expect(m.cashSalesAmount.label).toContain("تحويل");
  });
  it("includes unlinked general monthly actuals but never another actor or explicitly another goal", () => {
    const g = goal("sales"); const a = invoice("a", start); const b = invoice("b", start, { salespersonId: 8 });
    const c = invoice("c", start, { goalId: "other-goal" });
    expect(metrics(g, state([g, a.r, b.r, c.r], [a.e, b.e, c.e])).salesAmount.achieved).toBe(100);
    const other = { ...goal("sales"), id: "other-goal" };
    const ambiguous = calculateGoalProgress(g, state([g, other, a.r], [a.e]), now);
    expect(ambiguous.achieved).toBe(0); expect(ambiguous.notes.join()).toContain("أكثر من هدف");
    a.r.data.goalId = g.id; a.e.snapshot.goalId = g.id;
    expect(calculateGoalProgress(g, state([g, other, a.r], [a.e]), now).achieved).toBe(100);
  });
  it("calculates real collection splits, leaves other methods in total, and does not use invoices as receipts", () => {
    const g = goal("collection"); const cash = receipt("cash", start, { amount: 60.1 });
    const transfer = receipt("transfer", end, { amount: 90.2, method: "transfer" });
    const network = receipt("network", end, { amount: 5, method: "network" });
    const inv = invoice("invoice", start);
    const m = metrics(g, state([g, cash.r, transfer.r, network.r, inv.r], [cash.e, transfer.e, network.e, inv.e]));
    expect(m.collectionAmount.achieved).toBe(155.3); expect(m.cashCollectionAmount.achieved).toBe(60.1);
    expect(m.transferCollectionAmount.achieved).toBe(90.2);
  });
  it("preserves original business history and applies full reversal at correction time with actual quantities", () => {
    const g = goal("sales"); const old = invoice("old", "2026-12-18T12:00:00+03:00");
    const correction = record("correction", "fix", { originalId: old.r.id, originalSnapshot: structuredClone(old.r), correctedAt: start,
      financialEffects: [{ account: "sales", amount: -100, originalRecordId: old.r.id }] }, "applied");
    old.r.status = "void";
    const fixEvent = event(correction, "record.correct", start, correction.data, 99);
    const p = calculateGoalProgress(g, state([g, old.r, correction], [old.e, fixEvent]), now);
    expect(p.achieved).toBe(-100); expect(p.sourceIds).toEqual(["fix"]);
    expect(p.metrics!.find(m => m.key === "salesPairs")!.achieved).toBe(-12);
    const otherGoal = goal("sales", { executorId: 99, assigneeId: 99, receiptActorId: 99 });
    expect(calculateGoalProgress(otherGoal, state([otherGoal, old.r, correction], [old.e, fixEvent]), now).achieved).toBe(0);
  });
  it("does not infer pairs or pro-rate an actual partial mixed-invoice correction", () => {
    const g = goal("sales"); const original = invoice("original", "2026-12-18T12:00:00+03:00", { pairs: 36, amount: 1000,
      lines: [{ name: "أ", pairs: 12 }, { name: "ب", pairs: 24 }] });
    const correction = record("correction", "fix", { originalId: original.r.id, originalSnapshot: structuredClone(original.r), correctedAt: start,
      financialEffects: [{ account: "sales", amount: -125.75, originalRecordId: original.r.id }] }, "applied");
    const p = calculateGoalProgress(g, state([g, original.r, correction], [original.e, event(correction, "record.correct", start)]), now);
    expect(p.achieved).toBe(-125.75); expect(p.metrics!.find(m => m.key === "salesPairs")!.achieved).toBe(0);
    expect(p.notes.join()).toContain("تصحيح مالي جزئي"); expect(p.notes.join()).toContain("لا توزيع مبالغ");
  });
  it("return reduces only its original responsible actual sales on receipt, not invoice day", () => {
    const g = goal("sales"); const original = invoice("original", "2026-12-18T12:00:00+03:00", { paymentMethod: "credit" });
    const returned = record("return", "returned", { invoiceId: original.r.id, invoiceDate: "2026-12-18", receivedAt: start, amount: 25.5, pairs: 3 }, "received");
    returned.ownerId = 99;
    const p = metrics(g, state([g, original.r, returned], [original.e, event(returned, "return.receive", start, returned.data, 99)]));
    expect(p.salesAmount.achieved).toBe(-25.5); expect(p.creditSalesAmount.achieved).toBe(-25.5); expect(p.salesPairs.achieved).toBe(-3);
    returned.data.receivedAt = "2026-12-19T11:00:01+03:00";
    expect(metrics(g, state([g, original.r, returned])).salesAmount.achieved).toBe(0);
  });
  it("never fabricates a time from createdAt when actual date-only financial data straddles an exact boundary", () => {
    const g = goal("sales"); const unknown = invoice("unknown", start, { invoiceDate: "2026-12-19", issuedAt: undefined });
    unknown.r.createdAt = start;
    const p = calculateGoalProgress(g, state([g, unknown.r]), now);
    expect(p.achieved).toBe(0); expect(p.notes.join()).toContain("بلا وقت موثق");
    const whole = goal("sales", { startAt: "2026-12-19T00:00:00+03:00", endAt: "2026-12-19T23:59:59.999+03:00" });
    expect(calculateGoalProgress(whole, state([whole, unknown.r]), new Date("2026-12-20T00:00:00+03:00")).achieved).toBe(100);
  });
  it("does not use current createdAt if a real financial event exists outside the exact interval", () => {
    const g = goal("collection"); const a = receipt("late", "2026-12-19T11:00:01+03:00", { receiptDate: "2026-12-19" });
    a.r.createdAt = start;
    expect(calculateGoalProgress(g, state([g, a.r], [a.e]), now).achieved).toBe(0);
  });
  it("reports selected actual day with detailed lines/approval events and no createdAt fallback for external events", () => {
    const g = goal(); const b = batch("batch", start);
    const old = event(g, "goal.approve", "2026-12-18T10:00:00+03:00", g.data, 9);
    const receive = event(g, "goal.receive", "2026-12-19T09:00:00+03:00");
    const s = state([g, b.r], [old, receive, b.e]);
    const r = buildOperationsReport(s, "2026-12-19", "2026-12-19");
    const section = r.sections.find(s => s.id === "plansQuality")!;
    expect(section.title).toContain("الأهداف الشهرية");
    expect(section.rows.find(r => r.id === g.id)!.goalProgress!.achieved).toBe(12);
    expect(section.rows.some(r => r.id === `${g.id}:line:line-a`)).toBe(true);
    expect(section.rows.some(r => r.id === `${g.id}:event:${old.id}`)).toBe(false);
    expect(section.rows.some(r => r.id === `${g.id}:event:${receive.id}`)).toBe(true);
    const html = renderOperationsReportHtml(r, "plansQuality");
    expect(html).toContain("بند هدف شهري"); expect(html).toContain("استلام مسؤول التنفيذ"); expect(html).toContain("نسبة التجاوز");
  });
  it("rejects createdAt-only collection/correction sources even when a whole day is covered", () => {
    const g = goal("collection", { startAt: "2026-12-19T00:00:00+03:00", endAt: "2026-12-19T23:59:59.999+03:00" });
    const bare = record("collection", "bare", { amount: 100, salespersonId: 7, method: "cash" }, "collected");
    bare.createdAt = start;
    const correction = record("correction", "fix-no-time", { originalId: bare.id, originalSnapshot: structuredClone(bare),
      financialEffects: [{ account: "collections", originalRecordId: bare.id, amount: -100 }] }, "applied");
    correction.createdAt = start;
    const p = calculateGoalProgress(g, state([g, bare, correction]), new Date("2026-12-20T00:00:00+03:00"));
    expect(p.achieved).toBe(0); expect(p.notes.join()).toContain("createdAt");
  });
  it("uses a real collectedAt without a receipt business day instead of creation", () => {
    const g = goal("collection"); const actual = receipt("actual", start, { receiptDate: undefined });
    actual.r.createdAt = "2026-12-01T00:00:00Z";
    expect(calculateGoalProgress(g, state([g, actual.r]), now).achieved).toBe(100);
  });
  it("rejects malformed explicit business dates instead of substituting event time", () => {
    const g = goal("sales"); const actual = invoice("actual", start, { invoiceDate: "invalid" });
    expect(calculateGoalProgress(g, state([g, actual.r], [actual.e]), now).achieved).toBe(0);
  });
  it("integrates real save/GM/receipt/start/finish events and source metadata without counting start", () => {
    const admin: OpActor = { id: 1, name: "أدمن", role: "admin", isActive: 1 };
    const preparer: OpActor = { id: 8, name: "المعدّ", role: "user", department: "planning", isActive: 1 };
    const executor: OpActor = { id: 7, name: "المنفذ", role: "manager", department: "production", phone: "0500000007", position: "مدير إنتاج", isActive: 1 };
    const gm: OpActor = { id: 9, name: "المدير العام", role: "manager", position: "المدير العام", isActive: 1 };
    const staff = [admin, preparer, executor, gm];
    let s = EMPTY_OP_STATE(), seq = 0;
    const run = (action: string, data: OpData, actor = admin, r?: OpRecord) => {
      const command: OpCommand = { key: `metrics-integration-${++seq}`, action, data,
        ...(r ? { id: r.id, version: s.records.find(x => x.id === r.id)!.version } : {}) };
      const response = applyCommand(s, command, actor, new Date(`2026-12-19T07:00:${String(seq).padStart(2, "0")}Z`), { staff });
      s = response.state; return response.record!;
    };
    const product = run("product.save", { name: "منتج فعلي", type: "رياضي", size: "M", color: "أبيض", colorNumber: "003",
      yarnComposition: [{ name: "قطن ممشط", percentage: 100 }], signature });
    const machine = run("machine.save", { name: "آلة المقاييس", signature });
    const shift = run("shift.save", { name: "وردية المقاييس", signature });
    const saved = run("goal.save", { goalWorkflowVersion: 2, goalType: "production", name: "هدف مقاييس فعلي", startAt: start, endAt: end,
      preparerId: preparer.id, generalManagerId: gm.id, assigneeId: executor.id, executionContact: { phone: executor.phone, position: executor.position },
      lines: [{ id: "actual-line", kind: "regular", productId: product.id, pairs: 12 }], signature }, preparer);
    const approved = run("goal.approve", { signature }, gm, saved);
    const received = run("goal.receive", { signature }, executor, approved);
    const started = run("batch.start", { sourceKind: "plan", planId: received.id, planLineId: "actual-line", machineId: machine.id, shiftId: shift.id, signature }, executor);
    expect(calculateGoalProgress(received, s, now).achieved).toBe(0);
    const finished = run("batch.finish", { firstPairs: 10, secondPairs: 2, components: [{ name: "قطن ممشط", grams: 10 }], wasteGrams: 0, yarnUsedGrams: 120, needles: 0,
      image: "private/operations/7/actual.png", signature }, executor, started);
    const p = calculateGoalProgress(received, s, now);
    expect(finished.data.planContentVersion).toBe(1);
    expect(p).toMatchObject({ target: 12, achieved: 12, remaining: 0, percent: 100 });
    expect(p.items![0]).toMatchObject({ id: "actual-line", productId: product.id, achieved: 12 });
    expect(p.sources).toHaveLength(1); expect(p.sources[0].action).toBe("batch.finish");
  });
  it("does not treat another explicit plan as an unlinked invoice for this goal", () => {
    const g = goal("sales"), inv = invoice("elsewhere", start, { planId: "other-goal" });
    expect(calculateGoalProgress(g, state([g, inv.r], [inv.e]), now).achieved).toBe(0);
  });
  it("a re-saved batch finish does not make old completed production new in this interval", () => {
    const g = goal(), b = batch("edited", start);
    const old = event(b.r, "batch.finish", "2026-12-19T09:59:59+03:00");
    const p = calculateGoalProgress(g, state([g, b.r], [old, b.e]), now);
    expect(p.achieved).toBe(0); expect(p.notes.join()).toContain("إعادة حفظ الإنهاء");
  });
  it("uses authorized server totals for a visible goal without exposing hidden record sources", () => {
    const g = goal(), b = batch("private-batch", start);
    const full = calculateGoalProgress(g, state([g, b.r], [b.e]), now);
    const sanitized = { ...full, sources: [], sourceIds: [], metrics: full.metrics!.map(m => ({ ...m, sources: [], sourceIds: [] })),
      items: full.items!.map(m => ({ ...m, sources: [], sourceIds: [] })) };
    const snapshot = { ...state([g]), goalProgressById: { [g.id]: { version: g.version, contentVersion: g.data.contentVersion, startAt: g.data.startAt, endAt: g.data.endAt, asOf: now.toISOString(), progress: sanitized } } };
    const p = calculateGoalProgress(g, snapshot, now);
    expect(p.achieved).toBe(12); expect(p.sources).toEqual([]); expect(p.notes.join()).toContain("دفتر العمليات الكامل");
    expect(calculateGoalProgress(g, snapshot, new Date(now.getTime() + 1)).achieved).toBe(0);
    expect(calculateGoalProgress({ ...g, version: g.version + 1 }, snapshot, now).achieved).toBe(0);
    expect(calculateGoalProgress({ ...g, data: { ...g.data, contentVersion: 2 } }, snapshot, now).achieved).toBe(0);
    const clipped = { ...g, data: { ...g.data, startAt: "2026-12-19T10:30:00+03:00" } };
    expect(calculateGoalProgress(clipped, snapshot, now).achieved).toBe(0);
    expect(calculateGoalProgress(clipped, snapshot, now).evidenceComplete).toBe(false);
    const report = buildOperationsReport(snapshot, "2026-12-19", "2026-12-19");
    const goalRow = report.sections.find(s => s.id === "plansQuality")!.rows.find(r => r.id === g.id)!;
    expect(goalRow.values["المتحقق بفترة التقرير"]).toBeNull();
    expect(goalRow.values["الملاحظات"]).toContain("يتطلب أدلة الفترة");
  });
  it("commercial monthly v2 metrics preserve exact goal bounds instead of day-only helper", () => {
    const g = goal("sales"); const before = invoice("before", "2026-12-19T09:59:59+03:00"); const inside = invoice("inside", start);
    const s = state([g, before.r, inside.r], [before.e, inside.e]);
    const r = buildCommercialReports(s, "2026-12-19", "2026-12-19", { now });
    expect(r.monthlyGoals[0]).toMatchObject({ goalId: g.id, achieved: 100, remaining: 100, difference: -100, excess: 0 });
    expect(r.monthlyGoals[0].metrics!.find(m => m.key === "salesPairs")!.achieved).toBe(12);
  });
});
