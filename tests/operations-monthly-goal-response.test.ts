import { describe, expect, it } from "vitest";
import { applyCommand, permissionsFor, visibleState } from "../shared/operations-engine";
import { EMPTY_OP_STATE, type OpActor, type OpCommand, type OpSnapshot } from "../shared/operations-model";
import { isMonthlyGoalCommand, monthlyGoalReceiptMatches, validateMonthlyGoalResponse } from "../shared/operations-goal-response";

const at = new Date("2026-12-19T16:00:00.000Z");
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "أدمن اصطناعي", role: "admin", isActive: 1 };
const preparer: OpActor = { id: 2, name: "معد الهدف", role: "manager", department: "sales", isActive: 1,
  toolPermissions: { operations_configured: true, planning: true, sales: true, orders: true } };
const general: OpActor = { id: 3, name: "المدير العام", role: "manager", department: "management", position: "المدير العام", isActive: 1,
  toolPermissions: { operations_configured: true, planning: true } };
const executor: OpActor = { id: 4, name: "منفذ الإنتاج", role: "manager", department: "production", position: "مدير الإنتاج", isActive: 1,
  toolPermissions: { operations_configured: true, production: true, orders: true } };
const staff = [admin, preparer, general, executor];
function fixture() {
  const product = applyCommand(EMPTY_OP_STATE(), { action: "product.save", key: "goal-response-product", data: {
    name: "جورب هدف", size: "M", color: "أبيض", colorNumber: "001", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }], signature,
  } }, admin, at, { staff });
  const before: OpSnapshot = { ...visibleState(product.state, preparer), staff, permissions: permissionsFor(preparer), serverTime: at.toISOString() };
  const command: OpCommand = { key: "monthly-goal-response-create", action: "goal.save", data: {
    goalWorkflowVersion: 2, goalType: "production", name: "هدف إنتاج شهري", startAt: "2026-12-19T07:00:00.000Z", endAt: "2026-12-31T16:00:00.000Z",
    preparerId: preparer.id, generalManagerId: general.id, assigneeId: executor.id,
    executionContact: { phone: "0500000000", position: "مدير الإنتاج" },
    lines: [{ id: "line-1", productId: product.record!.id, productVersion: product.record!.version, name: "جورب هدف", type: "رياضي", size: "M", color: "أبيض", colorNumber: "001", pairs: 24 }], signature,
  } };
  const applied = applyCommand(product.state, command, preparer, at, { staff, productCatalog: product.state.records.filter(row => row.kind === "product") });
  const result: any = { ...applied, snapshot: { ...visibleState(applied.state, preparer), staff, permissions: permissionsFor(preparer), serverTime: at.toISOString() } };
  return { before, command, result };
}
const check = (input: ReturnType<typeof fixture>) => validateMonthlyGoalResponse(input.result, input.command, input.before, preparer.id);

describe("monthly goal authoritative response", () => {
  it("recognizes new workflow commands without changing legacy goal saves", () => {
    expect(isMonthlyGoalCommand({ action: "goal.save", key: "old", data: {} })).toBe(false);
    for (const action of ["goal.approve", "goal.return", "goal.dispute", "goal.resolve", "goal.receive"])
      expect(isMonthlyGoalCommand({ action, key: "new", data: {} })).toBe(true);
  });
  it("accepts the real signed engine receipt, matching both copies without stock effects", () => {
    const f = fixture();
    expect(check(f).status).toBe("pending_general_approval");
    expect(monthlyGoalReceiptMatches(f.result, f.command.action, f.command.data)).toBe(true);
    expect(f.result.snapshot.movements).toEqual(f.before.movements);
  });
  it.each([
    ["missing snapshot", (r: any) => { delete r.snapshot; }],
    ["missing state", (r: any) => { delete r.state; }],
    ["wrong record kind", (r: any) => { r.record.kind = "invoice"; }],
    ["false success status", (r: any) => { r.record.status = "received"; }],
    ["missing signed event", (r: any) => { r.snapshot.events = []; }],
    ["wrong event actor", (r: any) => { r.snapshot.events.at(-1).actorId = 999; }],
    ["wrong signature", (r: any) => { r.snapshot.events.at(-1).signature = "different"; }],
    ["changed input receipt", (r: any) => { r.snapshot.events.at(-1).snapshot._command.data.startAt = "2026-12-18T07:00:00Z"; }],
    ["wrong event status", (r: any) => { r.snapshot.events.at(-1).snapshot._status = "received"; }],
    ["wrong event assignee", (r: any) => { r.snapshot.events.at(-1).snapshot._assigneeId = 999; }],
    ["unexpected stock", (r: any) => { r.snapshot.movements.push({ id: "unexpected", type: "in", pairs: 24 }); }],
    ["inconsistent content", (r: any) => { r.snapshot.records.find((row: any) => row.kind === "goal").data.target = 99; }],
  ] as const)("rejects %s without clearing the signed form", (_name, mutate) => {
    const f = fixture(); mutate(f.result);
    expect(() => check(f)).toThrow("لم يكتمل تأكيد إجراء الهدف الشهري");
  });
  it("accepts the same signed receipt on idempotent retry", () => {
    const f = fixture(); f.before = structuredClone(f.result.snapshot); f.result.idempotent = true;
    expect(check(f).id).toBe(f.result.record.id);
  });
  it("does not accept a signed receipt for different form input", () => {
    const f = fixture();
    expect(monthlyGoalReceiptMatches(f.result, f.command.action, { ...f.command.data, assigneeId: 999 })).toBe(false);
  });
  it("confirms real approval, return, dispute, resolution and final executor receipt in order", () => {
    const f = fixture();
    let state = f.result.state;
    for (const [index, [action, actor, data]] of ([
      ["goal.approve", general, { notes: "اعتماد المدير العام" }],
      ["goal.return", executor, { notes: "يرجى مراجعة الوقت" }],
      ["goal.dispute", preparer, { notes: "الفترة مناسبة وفق الالتزام" }],
      ["goal.resolve", general, { notes: "تنفيذ الهدف بعد الحسم", decision: "execute" }],
      ["goal.receive", executor, { notes: "تم قبول التنفيذ" }],
    ] as const).entries()) {
      const record = state.records.find((row: any) => row.id === f.result.record.id)!;
      const before: OpSnapshot = { ...visibleState(state, actor), staff, permissions: permissionsFor(actor), serverTime: at.toISOString() };
      const command: OpCommand = { key: `goal-response-step-${index}`, action, id: record.id, version: record.version, data: { ...data, signature } };
      const next = applyCommand(state, command, actor, new Date(at.getTime() + (index + 1) * 1000), { staff });
      const result = { ...next, snapshot: { ...visibleState(next.state, actor), staff, permissions: permissionsFor(actor), serverTime: at.toISOString() } };
      expect(validateMonthlyGoalResponse(result, command, before, actor.id).id).toBe(record.id);
      expect(monthlyGoalReceiptMatches(result, action, command.data, record)).toBe(true);
      state = next.state;
    }
    expect(state.records.find((row: any) => row.id === f.result.record.id)!.status).toBe("received");
  });
});
