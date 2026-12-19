import { describe, expect, it } from "vitest";
import { dailyActivityEntries } from "../shared/operations-home-activity";
import { EMPTY_OP_STATE, type OpEvent, type OpRecord, type OpSnapshot } from "../shared/operations-model";

const record = (id = "op-1-1"): OpRecord => ({
  id, kind: "production_order", reference: `PO-${id}`, version: 8,
  status: "received", ownerId: 1, assigneeId: 2,
  createdAt: "2026-12-18T07:00:00Z", updatedAt: "2026-12-20T12:00:00Z",
  data: { name: "اسم لاحق لا يستبدل نسخة الحدث", pairs: 999 },
});
const event = (id = "evt-1", at = "2026-12-19T10:00:00Z"): OpEvent => ({
  id, key: id, recordId: "op-1-1", recordKind: "production_order",
  action: "order.receive", at, actorId: 2, actorName: "مدير الإنتاج", version: 3,
  snapshot: { name: "جوارب رياضية", size: "M", color: "أبيض", colorNumber: "0012", pairs: 13, notes: "ملاحظة الإجراء الفعلية" },
});
const snapshot = (events: OpEvent[], records = [record()]): OpSnapshot => ({
  ...EMPTY_OP_STATE(), records, events, staff: [], permissions: ["orders"],
  serverTime: "2026-12-19T10:00:00Z",
});

describe("home daily activity: authorized immutable event details", () => {
  it("uses the Riyadh day at both boundaries and excludes adjacent days", () => {
    const state = snapshot([
      event("before", "2026-12-18T20:59:59.999Z"),
      event("start", "2026-12-18T21:00:00.000Z"),
      event("end", "2026-12-19T20:59:59.999Z"),
      event("after", "2026-12-19T21:00:00.000Z"),
    ]);
    expect(dailyActivityEntries(state, "2026-12-19").map(row => row.event.id)).toEqual(["end", "start"]);
  });
  it("does not reveal events for records outside the authorized snapshot or mismatched kinds", () => {
    const hidden = { ...event("hidden"), recordId: "private-other-record" };
    const wrongKind = { ...event("wrong-kind"), recordKind: "collection" as const };
    expect(dailyActivityEntries(snapshot([event(), hidden, wrongKind]), "2026-12-19")).toHaveLength(1);
  });
  it("renders the event's historical fields rather than current record values", () => {
    const [row] = dailyActivityEntries(snapshot([event()]), "2026-12-19");
    expect(row.title).toBe("استلام مدير الإنتاج");
    expect(row.reference).toBe(record().reference);
    expect(row.event.actorName).toBe("مدير الإنتاج");
    expect(row.fields).toContainEqual({ label: "الاسم", value: "جوارب رياضية" });
    expect(row.fields).toContainEqual({ label: "الكمية", value: "13 زوج · 1 درزن و1 زوج" });
    expect(row.fields).toContainEqual({ label: "رقم اللون", value: "0012" });
    expect(JSON.stringify(row.fields)).not.toContain("999");
    expect(row.fields).toContainEqual({ label: "إصدار السجل عند الإجراء", value: "3" });
  });
  it("retains all matching entries without a silent ten-item cap and never mutates the ledger", () => {
    const state = snapshot(Array.from({ length: 145 }, (_, index) => event(`evt-${index}`)));
    const before = structuredClone(state);
    expect(dailyActivityEntries(state, "2026-12-19")).toHaveLength(145);
    expect(state).toEqual(before);
  });
  it("handles empty data and invalid event dates without inventing actions or values", () => {
    const bad = { ...event("bad", "not-a-date"), snapshot: {} };
    expect(dailyActivityEntries(snapshot([bad]), "2026-12-19")).toEqual([]);
    expect(dailyActivityEntries(snapshot([]), "2026-12-19")).toEqual([]);
    const [row] = dailyActivityEntries(snapshot([{ ...event(), snapshot: {} }]), "2026-12-19");
    expect(row.fields.some(field => field.label === "الكمية" || field.label === "المبلغ")).toBe(false);
    expect(row.fields).toContainEqual({ label: "التوقيع", value: "غير مسجل" });
  });
  it("preserves explicit zero quantities and money but ignores nonnumeric or missing values", () => {
    const [row] = dailyActivityEntries(snapshot([{ ...event(), snapshot: { pairs: 0, amount: 0, wasteGrams: null, needles: "" } }]), "2026-12-19");
    expect(row.fields).toContainEqual({ label: "الكمية", value: "0 زوج · 0 درزن و0 زوج" });
    expect(row.fields).toContainEqual({ label: "المبلغ", value: "0 ريال" });
    expect(row.fields.some(field => ["الهدر", "الإبر التالفة أثناء الإنتاج"].includes(field.label))).toBe(false);
  });
  it("whitelists private files and inline raster signatures without exposing command payloads", () => {
    const signature = "data:image/png;base64,iVBORw0KGgo=";
    const saved = { ...event(), signature, snapshot: {
      ...event().snapshot, _command: { key: "secret-retry", data: { secret: "hidden" } },
      attachments: [{ key: "private/operations/1/design.pdf", name: "التصميم.pdf" }, { key: "private/operations/1/design.pdf", name: "مكرر" }, { key: "https://other/file", name: "خارجي" }, { key: "private/operations/../secret", name: "غير مسموح" }],
      image: "private/operations/1/photo.png",
    } };
    const [row] = dailyActivityEntries(snapshot([saved]), "2026-12-19");
    expect(row.files).toEqual([{ key: "private/operations/1/design.pdf", name: "التصميم.pdf" }, { key: "private/operations/1/photo.png", name: "صورة المنتج" }]);
    expect(row.signature).toBe(signature);
    expect(JSON.stringify(row.fields)).not.toMatch(/_command|secret-retry|hidden/);
  });
  it("keeps original and execution media from the event snapshot without resolving newer record media", () => {
    const original = { key: "private/operations/1/original.png", name: "الأصل.png" };
    const document = { key: "private/operations/1/design.pdf", name: "التصميم.pdf" };
    const saved = { ...event(), snapshot: {
      image: { key: "private/operations/2/execution.png" },
      orderMediaSnapshot: { version: 1, image: original, document },
    } };
    const current = { ...record(), data: {
      image: "private/operations/2/later.png",
      orderMediaSnapshot: { version: 1, image: { key: "private/operations/1/later-original.png" } },
    } };
    const state = snapshot([saved], [current]);
    const before = structuredClone(state);
    expect(dailyActivityEntries(state, "2026-12-19")[0].files).toEqual([
      { key: "private/operations/2/execution.png", name: "صورة المنتج" },
      { key: original.key, name: "صورة أمر الإنتاج الأصلية — الأصل.png" },
      { key: document.key, name: "مرفق أمر الإنتاج الأصلي — التصميم.pdf" },
    ]);
    expect(state).toEqual(before);
  });
  it("does not leak invalid or duplicate inherited media references", () => {
    const key = "private/operations/1/photo.png";
    const saved = { ...event(), snapshot: {
      attachments: [{ key, name: "صورة خاصة" }], image: key,
      orderMediaSnapshot: { version: 1, image: { key }, document: { key: "https://other/private.pdf" } },
    } };
    expect(dailyActivityEntries(snapshot([saved]), "2026-12-19")[0].files).toEqual([{ key, name: "صورة خاصة" }]);
    saved.snapshot.orderMediaSnapshot.document.key = "private/operations/../hidden.pdf";
    expect(dailyActivityEntries(snapshot([saved]), "2026-12-19")[0].files).toHaveLength(1);
  });
  it.each(["https://other/signature.png", "data:image/svg+xml;base64,PHN2Zz4="])("does not render untrusted signature %s", signature => {
    expect(dailyActivityEntries(snapshot([{ ...event(), signature }]), "2026-12-19")[0].signature).toBeUndefined();
  });
  it("shows Arabic labels for commercial, reference and administrative actions, including cascade deletion", () => {
    for (const action of ["collection.save", "sales.deliver", "machine.save", "shift.save", "order.deleteCascade", "record.correct", "yarn.consume"]) {
      const [row] = dailyActivityEntries(snapshot([{ ...event(), action }]), "2026-12-19");
      expect(row.title).toMatch(/[\u0600-\u06ff]/);
      expect(row.title).not.toContain(action);
    }
  });
});


describe("monthly goal actions in daily activity", () => {
  const monthly = (action = "goal.save") => {
    const goal = { ...record(), kind: "goal" as const, reference: "GOAL-000001", data: { name: "نسخة لاحقة", lines: [{ name: "اسم لاحق" }] } };
    const saved = { ...event(), recordKind: "goal" as const, action, snapshot: {
      goalWorkflowVersion: 2, goalType: "production", startAt: "2026-12-19T07:00:00Z", endAt: "2026-12-31T16:00:00Z",
      preparerName: "معدّ الخطة", generalManagerName: "المدير العام", executionContact: { name: "مسؤول التنفيذ", phone: "0500000000", position: "مدير الإنتاج" },
      lines: [{ name: "منتج الحدث", type: "رياضي", size: "M", color: "أبيض", colorNumber: "001-A", pairs: 13 }],
      notes: "توجيه موثق", _command: { key: "private-command-key", data: { neverExpose: "hidden" } },
    } };
    return { goal, saved };
  };
  it("shows the historical line identity, explicit period and assigned contact without reading a newer goal", () => {
    const { goal, saved } = monthly();
    const [entry] = dailyActivityEntries(snapshot([saved], [goal]), "2026-12-19");
    expect(entry.title).toBe("إعداد الهدف الشهري وإرساله للمدير العام");
    expect(entry.fields).toContainEqual({ label: "الصنف 1", value: "منتج الحدث" });
    expect(entry.fields).toContainEqual({ label: "رقم لون الصنف 1", value: "001-A" });
    expect(entry.fields).toContainEqual({ label: "كمية الصنف 1", value: "13 زوج · 1 درزن و1 زوج" });
    expect(entry.fields).toContainEqual({ label: "جوال مسؤول التنفيذ", value: "0500000000" });
    expect(entry.fields.filter(field => field.label.includes("تحقيق الهدف"))).toHaveLength(2);
    expect(JSON.stringify(entry.fields)).not.toMatch(/اسم لاحق|private-command-key|neverExpose|hidden/);
  });
  it.each([
    ["goal.approve", "اعتماد المدير العام"], ["goal.return", "إعادة الهدف الشهري"],
    ["goal.dispute", "رفع ملاحظات التسويق"], ["goal.resolve", "حسم المدير العام"], ["goal.receive", "الحفظ"],
  ])("names the signed %s decision", (action, title) => {
    const { goal, saved } = monthly(action);
    const [entry] = dailyActivityEntries(snapshot([saved], [goal]), "2026-12-19");
    expect(entry.title).not.toBe("إجراء موثق على السجل");
    if (action === "goal.receive") expect(entry.title).toContain("حفظ الهدف");
    else expect(entry.title).toContain(title);
    expect(entry.fields).toContainEqual({ label: "الملاحظات", value: "توجيه موثق" });
  });
  it("preserves zero-valued payment splits and explicit custom planning placeholders", () => {
    const { goal, saved } = monthly();
    const data: any = { ...saved.snapshot, goalType: "custom", targetCollectionAmount: 100, cashCollectionAmount: 0, transferCollectionAmount: 100,
      lines: [{ name: "تصنيع مخصص", type: "تصنيع خاص", size: "مقاسات مختلفة", color: "ألوان مختلفة", colorNumber: "", pairs: 24 }] };
    const [entry] = dailyActivityEntries(snapshot([{ ...saved, snapshot: data }], [goal]), "2026-12-19");
    expect(entry.fields).toContainEqual({ label: "رقم لون الصنف 1", value: "بدون رقم" });
    expect(entry.fields).toContainEqual({ label: "تحصيل نقدي مستهدف", value: "0 ريال" });
  });
  it("uses authoritative executionName and decision metadata rather than later directory values", () => {
    const { goal, saved } = monthly("goal.resolve");
    const data = { ...saved.snapshot, executionName: "المنفذ المسجل عند الإجراء", contentVersion: 2, targetPairs: 24,
      generalApprovalNotes: "رأي المدير الفعلي", disputeNotes: "اعتراض التسويق الفعلي", correctionReason: "معالجة الفترة" };
    const [entry] = dailyActivityEntries(snapshot([{ ...saved, snapshot: data }], [goal]), "2026-12-19");
    expect(entry.fields).toContainEqual({ label: "مسؤول التنفيذ", value: "المنفذ المسجل عند الإجراء" });
    expect(entry.fields).toContainEqual({ label: "نسخة محتوى الهدف", value: "2" });
    expect(entry.fields).toContainEqual({ label: "كمية المبيعات المستهدفة", value: "24 زوج · 2 درزن و0 زوج" });
    expect(entry.fields).toContainEqual({ label: "رأي المدير العام في الهدف", value: "رأي المدير الفعلي" });
    expect(entry.fields).toContainEqual({ label: "ملاحظات اعتراض التسويق", value: "اعتراض التسويق الفعلي" });
  });
});
