import { describe, expect, it } from "vitest";
import { isCommercialCommand, validateCommercialResponse } from "../shared/operations-commercial-response";
import type { OpCommand, OpRecord, OpSnapshot } from "../shared/operations-model";
const at = "2026-12-19T10:00:00.000Z";
const signature = "data:image/png;base64,c2ln";
function fixture(action = "sales.approve") {
  const command: OpCommand = { action, key: "commercial-receipt-1", id: "op-1-1", version: 1, data: { signature } };
  const record: OpRecord = { id: "op-1-1", kind: "sales_order", reference: "SO-1", version: 2, ownerId: 5, assigneeId: 5,
    status: "approved_returned", createdAt: at, updatedAt: at,
    data: { commercialWorkflowVersion: 2, approvedAt: at, approvalSignature: signature, lines: [{ name: "جورب", size: "M", color: "أبيض", barcode: "SOCK-1", grade: "first", pairs: 12 }] } };
  const event = { id: "event-2-1", key: command.key, action, recordId: record.id, recordKind: record.kind, at, actorId: 7, actorName: "مدير التسويق", version: 2, signature, snapshot: { ...record.data, _command: structuredClone(command) } };
  const before: OpSnapshot = { revision: 1, records: [{ ...record, version: 1, status: "sent", data: { commercialWorkflowVersion: 2 } }], events: [], movements: [], permissions: ["sales"], staff: [], serverTime: at };
  const state = { revision: 2, records: [structuredClone(record)], events: [event], movements: [] };
  const result: any = { idempotent: false, record, state, snapshot: { ...structuredClone(state), permissions: ["sales"], staff: [], serverTime: at } };
  return { command, before, result };
}
const check = (f: ReturnType<typeof fixture>) => validateCommercialResponse(f.result, f.command, f.before, 7);

describe("commercial confirmed command receipts", () => {
  it("recognizes commercial writes without affecting production commands", () => {
    expect(isCommercialCommand("customer.importBatch")).toBe(true);
    expect(isCommercialCommand("stock.receive")).toBe(true);
    expect(isCommercialCommand("stage.deliver")).toBe(false);
  });
  it("accepts a complete signed matching authorized receipt without changing inputs", () => {
    const f = fixture(), before = structuredClone(f);
    expect(check(f)).toEqual(f.result.record);
    expect(f).toEqual(before);
  });
  it.each([
    ["missing snapshot", (r: any) => { delete r.snapshot; }],
    ["missing idempotence", (r: any) => { delete r.idempotent; }],
    ["wrong record", (r: any) => { r.record.id = "another"; }],
    ["wrong kind", (r: any) => { r.record.kind = "invoice"; }],
    ["wrong version", (r: any) => { r.record.version = 1; }],
    ["invalid time", (r: any) => { r.record.updatedAt = "unknown"; }],
    ["revision contradiction", (r: any) => { r.snapshot.revision++; }],
    ["no new revision", (r: any) => { r.state.revision = r.snapshot.revision = 1; }],
    ["missing event", (r: any) => { r.snapshot.events = []; }],
    ["wrong event actor", (r: any) => { r.state.events[0].actorId = 99; }],
    ["wrong signature", (r: any) => { r.snapshot.events[0].signature = "other"; }],
    ["wrong action", (r: any) => { r.snapshot.events[0].action = "sales.sendWarehouse"; }],
    ["wrong command", (r: any) => { r.state.events[0].snapshot._command.data.signature = "other"; }],
    ["duplicate event", (r: any) => { r.snapshot.events.push(structuredClone(r.snapshot.events[0])); }],
    ["inconsistent record", (r: any) => { r.snapshot.records[0].status = "approved"; }],
  ] as const)("rejects %s", (_name, change) => {
    const f = fixture(); change(f.result);
    expect(() => check(f)).toThrow("لم يكتمل تأكيد الإجراء التجاري");
  });
  it("rejects synchronized approval that leaked to warehouse before forwarding", () => {
    const f = fixture();
    for (const r of [f.result.record, ...f.result.state.records, ...f.result.snapshot.records]) r.data.warehouseReceivedAt = at;
    expect(() => check(f)).toThrow();
  });
  it("rejects synchronized but wrong manager-return status", () => {
    const f = fixture();
    for (const r of [f.result.record, ...f.result.state.records, ...f.result.snapshot.records]) r.status = "approved";
    expect(() => check(f)).toThrow();
  });
  it("requires approval and warehouse server dates for explicit forwarding", () => {
    const f = fixture("sales.sendWarehouse");
    for (const r of [f.result.record, ...f.result.state.records, ...f.result.snapshot.records]) {
      r.status = "approved"; r.data.warehouseReceivedAt = at; r.data.dueAt = "2026-12-22T10:00:00Z";
    }
    expect(check(f).status).toBe("approved");
    for (const r of [f.result.record, ...f.result.state.records, ...f.result.snapshot.records]) delete r.data.approvedAt;
    expect(() => check(f)).toThrow();
  });
  it("never accepts inventory effects from approval alone", () => {
    const f = fixture();
    f.result.snapshot.movements = [{ id: "unexpected-movement" }];
    expect(() => check(f)).toThrow();
  });
  it("accepts an idempotent receipt from its original event without requiring another revision", () => {
    const f = fixture(); f.result.idempotent = true; f.before.revision = 2;
    expect(check(f).id).toBe("op-1-1");
  });
});
