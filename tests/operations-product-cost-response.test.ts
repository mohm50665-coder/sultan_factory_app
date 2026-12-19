import { describe, expect, it } from "vitest";
import { applyCommand, permissionsFor, visibleState } from "../shared/operations-engine";
import { EMPTY_OP_STATE, type OpActor, type OpCommand, type OpSnapshot } from "../shared/operations-model";
import { isCommercialCommand, productCostProfileMatches, validateCommercialResponse } from "../shared/operations-commercial-response";

const actor: OpActor = { id: 7, name: "مسؤول تكلفة معزول", role: "manager", department: "warehouse", isActive: 1 };
const at = new Date("2026-12-19T16:00:00.000Z");
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const data = () => ({ components: [{ name: "قطن ممشط", grams: 12, unitPricePerKg: 25 }, { name: "نايلون", grams: 8, unitPricePerKg: 50 }], manufacturingCostPerPair: 0.3, signature });
function fixture() {
  const created = applyCommand(EMPTY_OP_STATE(), { key: "new-cost-master", action: "product.save", data: { name: "جورب تكلفة معزول", size: "M", color: "أبيض", colorNumber: "001", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 70 }, { name: "نايلون", percentage: 30 }], signature } }, actor, at);
  const before: OpSnapshot = { ...visibleState(created.state, actor), permissions: permissionsFor(actor), staff: [], serverTime: at.toISOString() };
  const command: OpCommand = { key: "cost-confirmed-response", action: "product.cost", id: created.record!.id, version: created.record!.version, data: data() };
  const applied = applyCommand(created.state, command, actor, at);
  const result: any = { ...applied, snapshot: { ...visibleState(applied.state, actor), permissions: permissionsFor(actor), staff: [], serverTime: at.toISOString() } };
  return { before, command, result };
}
const check = (f: ReturnType<typeof fixture>) => validateCommercialResponse(f.result, f.command, f.before, actor.id);
const records = (result: any) => [result.record, ...result.state.records.filter((r: any) => r.id === result.record.id), ...result.snapshot.records.filter((r: any) => r.id === result.record.id)];
const events = (result: any) => [result.state, result.snapshot].map(ledger => ledger.events.find((event: any) => event.action === "product.cost"));

describe("authoritative product cost response", () => {
  it("accepts a real signed engine receipt with its exact computed cost and no stock movement", () => {
    const f = fixture();
    expect(isCommercialCommand("product.cost")).toBe(true);
    expect(check(f).data.technicalProfile.totalCostPerPair).toBe(1);
    expect(f.result.snapshot.movements).toEqual(f.before.movements);
  });
  it("matches semantically identical JSON regardless of database object-key order", () => {
    const f = fixture(), profile = f.result.record.data.technicalProfile;
    const reordered = Object.fromEntries(Object.entries(profile).reverse());
    expect(productCostProfileMatches(reordered, f.command.data)).toBe(true);
    expect(productCostProfileMatches({ ...profile, totalCostPerPair: 99 }, f.command.data)).toBe(false);
  });
  it.each([
    ["fabricated total", (r: any) => { for (const row of records(r)) row.data.technicalProfile.totalCostPerPair = 99; for (const event of events(r)) event.snapshot.technicalProfile.totalCostPerPair = 99; }],
    ["fabricated pair weight", (r: any) => { for (const row of records(r)) row.data.technicalProfile.pairWeightGrams = 900; for (const event of events(r)) event.snapshot.technicalProfile.pairWeightGrams = 900; }],
    ["missing cost signature", (r: any) => { for (const row of records(r)) delete row.data.costSignature; for (const event of events(r)) delete event.snapshot.costSignature; }],
    ["wrong cost actor", (r: any) => { for (const row of records(r)) row.data.costUpdatedBy = 999; for (const event of events(r)) event.snapshot.costUpdatedBy = 999; }],
    ["wrong cost date", (r: any) => { for (const row of records(r)) row.data.costUpdatedAt = "2026-12-18T16:00:00.000Z"; for (const event of events(r)) event.snapshot.costUpdatedAt = "2026-12-18T16:00:00.000Z"; }],
    ["invalid cost date", (r: any) => { for (const row of records(r)) row.data.costUpdatedAt = "unknown"; for (const event of events(r)) event.snapshot.costUpdatedAt = "unknown"; }],
    ["unexpected movement", (r: any) => { r.snapshot.movements.push({ id: "unexpected", type: "in", pairs: 1 }); }],
    ["missing confirmed event", (r: any) => { r.snapshot.events = []; }],
    ["wrong kind", (r: any) => { r.record.kind = "invoice"; }],
    ["missing state", (r: any) => { delete r.state; }],
  ] as const)("rejects %s even if object copies otherwise agree", (_name, change) => {
    const f = fixture(); change(f.result);
    expect(() => check(f)).toThrow("لم يكتمل تأكيد الإجراء التجاري");
  });
  it("accepts retry from the original event without requiring another revision or movement", () => {
    const f = fixture(); f.before = { ...f.result.snapshot }; f.result.idempotent = true;
    expect(check(f).id).toBe(f.command.id);
  });
  it("does not fabricate a price when absent and still accepts an explicit zero", () => {
    const f = fixture(), profile = f.result.record.data.technicalProfile;
    expect(productCostProfileMatches(profile, { ...data(), manufacturingCostPerPair: null })).toBe(false);
    expect(productCostProfileMatches({ ...profile, manufacturingCostPerPair: 0, totalCostPerPair: 0.7 }, { ...data(), manufacturingCostPerPair: 0 })).toBe(true);
  });
});
