import { describe, expect, it } from "vitest";
import type {
  OpData,
  OpEvent,
  OpRecord,
  OpSnapshot,
} from "../shared/operations-model";
import { createOrderMediaSnapshot } from "../shared/operations-order-media";
import {
  buildProductionDetailReport,
  detailPairsText,
  isProductionDetailSignature,
  productionDetailTime,
  renderProductionDetailReportHtml,
} from "../shared/operations-production-detail-report";

const at = "2026-12-19T14:00:27.400Z";
const end = "2026-12-19T14:04:35.232Z";
const signature = "data:image/png;base64,c2ln";
const original = {
  key: "private/operations/1/original.png",
  mime: "image/png",
};
const actual = { key: "private/operations/1/actual.png", mime: "image/png" };
function record(id: string, kind: OpRecord["kind"], data: OpData): OpRecord {
  return {
    id,
    kind,
    data,
    reference: `${kind === "batch" ? "BATCH" : "PO"}-${id}`,
    status: kind === "batch" ? "sent" : "active",
    version: 3,
    ownerId: 1,
    assigneeId: 2,
    createdAt: at,
    updatedAt: end,
  };
}
function event(
  source: OpRecord,
  id: string,
  action: string,
  data = source.data,
  version = 3,
  when = end,
): OpEvent {
  return {
    id,
    key: id,
    action,
    recordId: source.id,
    recordKind: source.kind,
    at: when,
    actorId: 1,
    actorName: "المدير العام",
    version,
    snapshot: structuredClone(data),
    signature,
  };
}
function fixture() {
  const order = record("order-private-id", "production_order", {
    name: "loop",
    size: "L",
    color: "احمر",
    colorNumber: "00176",
    type: "رياضي",
    attachments: [original],
    pairs: 15,
    orderKind: "product",
    dueAt: "2026-12-20T12:00:00Z",
    customer: { name: "CUSTOMER_SECRET", phone: "PHONE_SECRET" },
  });
  const batch = record("batch-private-id", "batch", {
    name: "loop",
    size: "L",
    color: "احمر",
    colorNumber: "00176",
    type: "رياضي",
    orderId: order.id,
    orderNumber: order.reference,
    orderDate: order.createdAt,
    machineId: "MACHINE_INTERNAL",
    shiftId: "SHIFT_INTERNAL",
    productId: "PRODUCT_INTERNAL",
    plannedPairs: 15,
    productionAllocationVersion: 1,
    productionEntryVersion: 3,
    firstPairs: 13,
    secondPairs: 2,
    needles: 6,
    needlesUsed: 20,
    startedAt: at,
    endedAt: end,
    yarnUsedGrams: 662,
    wasteGrams: 17,
    pairWeightGrams: 43,
    image: actual,
    signature,
    components: [
      { name: "قطن ممشط", grams: 25 },
      { name: "نايلون", grams: 18 },
    ],
    yarnComposition: [
      { name: "قطن ممشط", percentage: 70 },
      { name: "نايلون", percentage: 30 },
    ],
    orderMediaSnapshot: createOrderMediaSnapshot(order),
    customer: { phone: "BATCH_CUSTOMER_SECRET" },
    _command: { secret: "COMMAND_SECRET" },
    unknownEnglishKey: "UNKNOWN_SECRET",
  });
  const started = {
    ...batch.data,
    firstPairs: 0,
    secondPairs: 0,
    endedAt: undefined,
    image: undefined,
    needles: undefined,
    needlesUsed: undefined,
    yarnUsedGrams: undefined,
    wasteGrams: undefined,
    components: undefined,
    pairWeightGrams: undefined,
    _status: "running",
  };
  const events = [
    event(batch, "evt-start", "batch.start", started, 1, at),
    event(batch, "evt-group", "batch.startGroup", started, 1, at),
    event(
      batch,
      "evt-finish",
      "batch.finish",
      { ...batch.data, _status: "finished" },
      2,
    ),
    event(batch, "evt-send", "batch.send", {
      ...batch.data,
      _status: "sent",
      receiverId: 2,
    }),
    event(batch, "evt-compound", "batch.finishAndSend", {
      ...batch.data,
      _status: "sent",
      receiverId: 2,
    }),
  ];
  const snapshot: OpSnapshot = {
    revision: 3,
    serverTime: end,
    records: [
      order,
      batch,
      record("MACHINE_INTERNAL", "machine", { name: "RS1" }),
      record("SHIFT_INTERNAL", "shift", { name: "مسائية" }),
    ],
    events,
    movements: [],
    staff: [
      { id: 1, name: "المدير العام", role: "admin" },
      { id: 2, name: "Anam Uddin", role: "user" },
    ],
    permissions: ["production"],
  };
  return { order, batch, snapshot };
}
function render(
  snapshot: OpSnapshot,
  source: OpRecord,
  options: Parameters<typeof buildProductionDetailReport>[2] = {},
) {
  const model = buildProductionDetailReport(snapshot, source, options);
  const urls = new Map(
    model.images.map((image) => [
      image.id,
      `https://files.test/${image.id.includes("original") ? "original" : image.id.includes("changed") ? "changed" : "actual"}.png`,
    ]),
  );
  return { model, html: renderProductionDetailReportHtml(model, urls) };
}

describe("compact real production detail renderer", () => {
  it("renders a compact business report without raw keys, ids, customer/command payloads or empty field avalanche", () => {
    const { batch, snapshot } = fixture();
    const before = structuredClone(snapshot);
    const { html, model } = render(snapshot, batch);
    expect(html).toContain('<html lang="ar" dir="rtl">');
    expect(html).toContain("تقرير تنفيذ الإنتاج");
    expect(html).toContain("Anam Uddin");
    expect(html).toContain("RS1 · مسائية");
    expect(html).toContain("17:04:35");
    expect(html).toContain("00176");
    for (const forbidden of [
      "machineId",
      "firstPairs",
      "orderMediaSnapshot",
      "_command",
      "UNKNOWN_SECRET",
      "CUSTOMER_SECRET",
      "PHONE_SECRET",
      "COMMAND_SECRET",
      "BATCH_CUSTOMER_SECRET",
      "MACHINE_INTERNAL",
      "SHIFT_INTERNAL",
      "PRODUCT_INTERNAL",
      "durationHours",
      "نسخة البيانات",
      "غير مسجل: غير مسجل",
    ])
      expect(html).not.toContain(forbidden);
    expect(model.events).toHaveLength(5);
    for (const entry of snapshot.events) expect(html).toContain(entry.id);
    expect(snapshot).toEqual(before);
    expect(html.match(/alt="صورة أمر الإنتاج الأصلية"/g)).toHaveLength(1);
    expect(html.match(/alt="صورة التنفيذ الفعلية"/g)).toHaveLength(1);
    expect(html).toContain("object-fit:contain");
    expect(html).toContain("display:table-header-group");
    expect(html).not.toContain("max-height:");
  });

  it("preserves all significant changes, separate signatures, revisions and original snapshots without silently dropping duplicate-looking events", () => {
    const { batch, snapshot } = fixture();
    snapshot.events[2].snapshot.notes = "نتيجة أولى <script>alert(1)</script>";
    const changedImage = { ...actual, key: "private/operations/1/changed.png" };
    const corrected = event(
      batch,
      "evt-correct",
      "batch.finish",
      {
        ...batch.data,
        firstPairs: 12,
        secondPairs: 3,
        image: changedImage,
        correctionReason: "سبب تصحيح مستقل",
        components: [{ name: "نايلون", grams: 43 }],
        _command: {
          id: batch.id,
          action: "batch.finish",
          data: { notes: "تعليمات <b>مختلفة</b>" },
        },
      },
      4,
      "2026-12-19T14:05:00Z",
    );
    snapshot.events.push(
      corrected,
      event(
        batch,
        "evt-again",
        "batch.send",
        { ...corrected.snapshot },
        5,
        "2026-12-19T14:06:00Z",
      ),
    );
    const { model, html } = render(snapshot, batch);
    expect(model.events).toHaveLength(7);
    expect(
      model.images.filter((image) => image.role === "actual"),
    ).toHaveLength(2);
    expect(html.match(/class="product-image"/g)).toHaveLength(3);
    expect(html.match(/class="signature"/g)).toHaveLength(7);
    expect(html).toContain("توثيق مجموعة البدء — سجل مرتبط مستقل");
    expect(html).toContain("إصدار 4");
    expect(html).toContain("سبب تصحيح مستقل");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;b&gt;مختلفة&lt;/b&gt;");
    expect(html).not.toContain("<script>");
    expect(
      model.events
        .find((row) => row.id === "evt-again")!
        .notes.some((note) => note.label === "مرجع الصورة"),
    ).toBe(false);
  });

  it("does not use present originals or current/sibling actual images to rewrite historical media", () => {
    const { batch, snapshot } = fixture();
    delete snapshot.events[0].snapshot.orderMediaSnapshot;
    delete snapshot.events[1].snapshot.orderMediaSnapshot;
    const sibling = record("sibling", "batch", {
      ...batch.data,
      image: { ...actual, key: "private/operations/1/future.png" },
    });
    snapshot.records.push(sibling);
    const { model, html } = render(snapshot, batch, {
      includeCurrent: false,
      currentExecutionImage: sibling.data.image,
      currentExecutionSource: sibling.reference,
    });
    expect(model.images.some((image) => image.id.includes("future.png"))).toBe(
      false,
    );
    expect(html).not.toContain("future.png");
    expect(
      model.events[0].notes.some((note) => note.label === "مرجع الصورة"),
    ).toBe(false);
  });

  it("retains explicit zeros but never fabricates output/difference at start, missing costing, needles or yarn ratio", () => {
    const { batch, snapshot } = fixture();
    batch.status = "running";
    batch.data = {
      ...snapshot.events[0].snapshot,
      firstPairs: 0,
      secondPairs: 0,
    };
    delete batch.data.needlesUsed;
    const { model, html } = render(snapshot, batch);
    expect(model.executions[0]).toMatchObject({
      first: null,
      second: null,
      total: null,
      difference: null,
      quota: 15,
      wasteRate: null,
      usedNeedles: null,
    });
    expect(model.events[0].quantity.join(" ")).not.toContain("-15");
    expect(html).not.toContain("الفرق بعد الإنهاء (زوج)</th>");
    expect(html).not.toContain("تكلفة التصنيع للزوج");
    const done = fixture();
    done.batch.data.needles = 0;
    done.batch.data.needlesUsed = undefined;
    done.batch.data.wasteGrams = 0;
    done.batch.data.yarnUsedGrams = 645;
    const result = render(done.snapshot, done.batch);
    expect(result.model.executions[0]).toMatchObject({
      damagedNeedles: 0,
      usedNeedles: null,
      wasteRate: 0,
    });
    expect(result.html).toContain("0%");
    delete done.batch.data.yarnUsedGrams;
    expect(
      render(done.snapshot, done.batch).model.executions[0].wasteRate,
    ).toBeNull();
  });

  it("calculates dozen/remainder, Riyadh seconds and weighted actual waste rather than averaging rates", () => {
    expect(detailPairsText(29)).toBe("29 زوج · 2 درزن و5 زوج");
    expect(productionDetailTime("2026-12-19T22:30:01Z")).toBe(
      "20/12/2026, 01:30:01",
    );
    expect(productionDetailTime("bad")).toBe("");
    const { order, batch, snapshot } = fixture();
    const sibling = record("sibling", "batch", {
      ...batch.data,
      firstPairs: 12,
      secondPairs: 0,
      yarnUsedGrams: 100,
      wasteGrams: 50,
    });
    snapshot.records.push(sibling);
    const { html, model } = render(snapshot, order);
    expect(model.executions).toHaveLength(2);
    const ratio = (67 / 762) * 100;
    expect(html).toContain(
      new Intl.NumberFormat("en", { maximumFractionDigits: 6 }).format(ratio) +
        "%",
    );
    expect(html).toContain("الإجمالي المرجّح");
    expect(html).toContain("13 زوج · 1 درزن و1 زوج");
    expect(model.executions[0].difference).toBe(0);
  });

  it("scopes events and media to visible related records, not foreign/absent records or nested snapshots", () => {
    const { batch, snapshot } = fixture();
    snapshot.events.push({
      ...snapshot.events[0],
      id: "FOREIGN_EVENT",
      recordId: "absent",
      snapshot: { name: "FOREIGN_SECRET" },
    });
    snapshot.records.push(
      record("unrelated", "batch", {
        name: "FOREIGN_SECRET",
        orderId: "foreign",
        image: "private/operations/1/foreign.png",
      }),
    );
    const { html } = render(snapshot, batch);
    expect(html).not.toContain("FOREIGN_");
    expect(html).not.toContain("foreign.png");
    expect(() =>
      buildProductionDetailReport({ ...snapshot, records: [] }, batch),
    ).toThrow("صلاحيات");
  });

  it("localizes components, costs, amount, status and actions without inventing missing rates", () => {
    const { batch, snapshot } = fixture();
    batch.data.costing = {
      manufacturingCostPerPair: 0,
      yarnCostPerPair: 0.5,
      totalCostPerPair: 0.5,
      currency: "SAR",
    };
    snapshot.events[2].snapshot.amount = 0;
    const { html } = render(snapshot, batch);
    for (const phrase of [
      "قطن ممشط",
      "25 جم",
      "نايلون",
      "18 جم",
      "إبر تالفة أثناء الإنتاج",
      "عدد الإبر المستخدمة في الإنتاج (تاريخي)",
      "تكلفة التصنيع للزوج (ر.س)",
      "المبلغ (ر.س)",
      "مرسل",
      "حفظ الكميات وإنهاء التشغيل",
    ])
      expect(html).toContain(phrase);
    expect(html).not.toContain("manufacturingCostPerPair");
    expect(html).not.toContain("سعر غير مسجل");
  });

  it("uses event delivery deltas and preserves damage/conversion/remaining counters, not repeated batch totals", () => {
    const { batch, snapshot } = fixture();
    const stage = record("stage", "stage", {
      ...batch.data,
      batchId: batch.id,
      stage: "rosso",
      firstPairs: 13,
      secondPairs: 2,
      deliveredFirstPairs: 12,
      deliveredSecondPairs: 1,
      remainingFirstPairs: 0,
      remainingSecondPairs: 0,
    });
    stage.status = "delivered";
    snapshot.records.push(stage);
    snapshot.events = [
      event(
        stage,
        "delivery-1",
        "stage.deliver",
        {
          ...stage.data,
          deliveredFirstPairs: 5,
          deliveredSecondPairs: 1,
          damagedPairs: 1,
          convertedPairs: 1,
          remainingFirstPairs: 6,
          remainingSecondPairs: 1,
          _command: {
            id: stage.id,
            action: "stage.deliver",
            data: {
              firstPairs: 5,
              secondPairs: 1,
              damagedFirstPairs: 1,
              convertPairs: 1,
              receiverId: 2,
            },
          },
        },
        2,
        at,
      ),
      event(
        stage,
        "delivery-2",
        "stage.deliver",
        { ...stage.data, damagedPairs: 1, convertedPairs: 1 },
        3,
      ),
    ];
    const { model, html } = render(snapshot, stage);
    expect(model.events[0].quantity.join(" ")).toContain("أول: 5 زوج");
    expect(model.events[1].quantity.join(" ")).toContain("أول: 7 زوج");
    expect(model.events[0].quantity.join(" ")).toContain("تالف نخب أول: 1 زوج");
    expect(html).toContain("Anam Uddin");
    expect(html).toContain("الروسو");
    expect(html).toContain("المتبقي أول (زوج)");
  });

  it("prints each delivery defect reason and grade under its own event without carrying it to an undamaged delivery", () => {
    const { batch, snapshot } = fixture();
    const stage = record("defect-stage", "stage", {
      ...batch.data, batchId: batch.id, stage: "rosso",
      deliveredFirstPairs: 11, deliveredSecondPairs: 1,
      damagedPairs: 3, damagedFirstPairs: 2, damagedSecondPairs: 1,
      remainingFirstPairs: 0, remainingSecondPairs: 0,
    });
    stage.status = "delivered";
    snapshot.records.push(stage);
    const delivery = (id: string, version: number, first: number, damageFirst: number,
      damageSecond: number, reason: string) => event(stage, id, "stage.deliver", {
        ...stage.data, _status: version === 2 ? "partial" : "delivered",
        damageReason: reason,
        _command: { id: stage.id, action: "stage.deliver", data: {
          firstPairs: first, secondPairs: 0,
          damagedFirstPairs: damageFirst, damagedSecondPairs: damageSecond,
          convertPairs: 0, damageReason: reason,
        } },
      }, version, version === 2 ? at : end);
    snapshot.events = [
      delivery("damage-delivery", 2, 5, 2, 1, "تمزق أثناء الروسو <تفصيل>"),
      delivery("undamaged-delivery", 3, 6, 0, 0, "تمزق أثناء الروسو <تفصيل>"),
    ];
    const { model, html } = render(snapshot, stage);
    expect(model.events[0].notes).toContainEqual({ label: "سبب التالف", value: "تمزق أثناء الروسو <تفصيل>" });
    expect(model.events[0].quantity.join(" ")).toContain("تالف نخب أول: 2 زوج");
    expect(model.events[0].quantity.join(" ")).toContain("تالف نخب ثاني: 1 زوج");
    expect(model.events[1].notes.filter((row) => row.label === "سبب التالف")).toEqual([]);
    expect(html).toContain("تمزق أثناء الروسو &lt;تفصيل&gt;");
    expect(html).not.toContain("<تفصيل>");
    expect(html).toContain("تسليم نخب أول التراكمي (زوج)");
    expect(html).toContain("تالف نخب ثاني التراكمي (زوج)");
  });

  it("renders the real inert app stroke signature, rejects executable SVG/URLs and escapes provenance and image URLs", () => {
    const path =
      '<svg xmlns="http://www.w3.org/2000/svg" width="520" height="180" viewBox="0 0 520 180"><rect width="100%" height="100%" fill="white"/><path d="M1.0 2.0 L3.0 4.0" fill="none" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const stroke = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(path)}`;
    expect(isProductionDetailSignature(stroke)).toBe(true);
    expect(
      isProductionDetailSignature(
        `data:image/svg+xml;charset=utf-8,${encodeURIComponent(path.replace("<rect", "<script>alert(1)</script><rect"))}`,
      ),
    ).toBe(false);
    expect(isProductionDetailSignature("https://evil.test/signature.png")).toBe(
      false,
    );
    const { batch, snapshot } = fixture();
    snapshot.events[0].signature = stroke;
    const model = buildProductionDetailReport(snapshot, batch, {
      sourceNote: 'نسخة من <PDF> "المصدر"',
    });
    const html = renderProductionDetailReportHtml(
      model,
      new Map(model.images.map((image) => [image.id, 'javascript:alert("x")'])),
    );
    expect(html).toContain(`src="${stroke.replace(/'/g, "&#39;")}"`);
    expect(html).not.toContain('src="javascript:');
    expect(html).toContain("نسخة من &lt;PDF&gt; &quot;المصدر&quot;");
  });

  it("preserves many legitimate events without hidden truncation, page caps or slicing", () => {
    const { batch, snapshot } = fixture();
    snapshot.events = Array.from({ length: 180 }, (_, index) =>
      event(
        batch,
        `legitimate-${index}`,
        "batch.finish",
        {
          ...batch.data,
          notes: `مراجعة تشغيل مستقلة ${index}`,
          wasteGrams: index,
        },
        index + 1,
        new Date(Date.parse(end) + index * 1000).toISOString(),
      ),
    );
    const { html, model } = render(snapshot, batch);
    expect(model.events).toHaveLength(180);
    expect(html).toContain("legitimate-179");
    expect(html).toContain("مراجعة تشغيل مستقلة 179");
    expect(model.images).toHaveLength(2);
  });
});
