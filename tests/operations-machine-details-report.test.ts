import { describe, expect, it } from "vitest";
import type {
  OpData,
  OpEvent,
  OpRecord,
  OpState,
} from "../shared/operations-model";
import {
  buildOperationsReport,
  operationsPeriod,
  renderOperationsReportHtml,
  type ReportDetail,
} from "../shared/operations-reports";

const day = "2026-12-15";
const at = (hour: string, date = day) => `${date}T${hour}:00:00Z`;
const record = (
  kind: OpRecord["kind"],
  id: string,
  data: OpData = {},
): OpRecord => ({
  id,
  kind,
  data,
  reference: `REF-${id}`,
  status: kind === "batch" ? "finished" : "active",
  version: 1,
  ownerId: 1,
  assigneeId: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2030-01-01T00:00:00Z",
});
function fixture(): OpState {
  return {
    revision: 1,
    movements: [],
    events: [],
    records: [
      record("machine", "m1", { name: "RS1" }),
      record("machine", "m2", { name: "RS2" }),
      record("shift", "s1", { name: "صباحية" }),
      record("shift", "s2", { name: "مسائية" }),
    ],
  };
}
function addRun(
  state: OpState,
  id: string,
  input: OpData = {},
  finishAt?: string,
) {
  const data = {
    machineId: "m1",
    shiftId: "s1",
    orderId: "order",
    orderNumber: "ORDER-001",
    orderDate: "2026-11-01T08:00:00Z",
    orderKind: "product",
    name: "جوارب التشغيل",
    size: "M",
    color: "أزرق",
    colorNumber: "001A",
    firstPairs: 25,
    secondPairs: 4,
    needlesUsed: 8,
    needles: 2,
    startedAt: at("05"),
    endedAt: at("08"),
    yarnComposition: [
      { name: "قطن ممشط", percentage: 80 },
      { name: "نايلون", percentage: 20 },
    ],
    components: [
      { name: "قطن ممشط", grams: 8 },
      { name: "نايلون", grams: 2 },
    ],
    yarnUsedGrams: 300,
    wasteGrams: 10,
    ...input,
  };
  const batch = record("batch", id, data);
  state.records.push(batch);
  const event: OpEvent = {
    id: `finish-${id}`,
    key: `finish-${id}`,
    action: "batch.finish",
    at: finishAt ?? data.endedAt,
    recordId: batch.id,
    recordKind: "batch",
    version: 1,
    actorId: 2,
    actorName: "مدير الإنتاج",
    signature: "data:image/png;base64,YQ==",
    snapshot: structuredClone(data),
  };
  state.events.push(event);
  return { batch, event };
}
const section = (state: OpState, from = day, to = day, filters = {}) =>
  buildOperationsReport(state, from, to, filters).sections.find(
    (section) => section.id === "machines",
  )!;
const machine = (
  state: OpState,
  id = "m1",
  from = day,
  to = day,
  filters = {},
) =>
  section(state, from, to, filters).details!.find(
    (detail) => detail.id === `machine-summary:${id}`,
  )!;
const run = (state: OpState) => machine(state).children![0];
const product = (state: OpState) => run(state).children![0];
const flatten = (details: ReportDetail[] = []): ReportDetail[] =>
  details.flatMap((detail) => [detail, ...flatten(detail.children)]);

describe("تفاصيل كل ماكينة من صورة التشغيل الفعلية", () => {
  it("يعرض حصة الماكينة المعتمدة ومطابقتها للإنتاج من لقطة الحدث لا أحدث سجل", () => {
    const state = fixture();
    const { batch } = addRun(state, "allocated", {
      productionAllocationVersion: 1,
      plannedPairs: 29,
    });
    batch.data.plannedPairs = 999;
    expect(run(state).values).toMatchObject({
      "حصة الماكينة المعتمدة (زوج)": 29,
      "حصة الماكينة (درزن وباقي)": "2 درزن و5 زوج",
      "فرق الإنتاج عن الحصة (زوج)": 0,
    });
    const html = renderOperationsReportHtml(buildOperationsReport(state, day, day), "machines");
    expect(html).toContain("حصة الماكينة المعتمدة (زوج)");
    expect(html).toContain("فرق الإنتاج عن الحصة (زوج)");
    expect(html).not.toContain(">999<");
  });

  it("يبين فرقًا محفوظًا غير مطابق دون إخفائه أو تعديل بياناته", () => {
    const state = fixture();
    addRun(state, "mismatch", {
      productionAllocationVersion: 1,
      plannedPairs: 30,
    });
    const before = structuredClone(state);
    expect(run(state).values["فرق الإنتاج عن الحصة (زوج)"]).toBe(-1);
    expect(state).toEqual(before);
  });

  it("لا يعتبر plannedPairs تاريخيًا بلا نسخة تخصيص معتمدة حصة موثقة", () => {
    const state = fixture();
    addRun(state, "legacy", { plannedPairs: 29 });
    expect(run(state).values).toMatchObject({
      "حصة الماكينة المعتمدة (زوج)": null,
      "حصة الماكينة (درزن وباقي)": null,
      "فرق الإنتاج عن الحصة (زوج)": null,
    });
  });

  it("يعرض حصة البدء المحفوظة ولا يختلق فرق إنتاج قبل إنهائه", () => {
    const state = fixture();
    addRun(state, "future-allocation", { endedAt: at("08", "2026-12-16") });
    state.events.unshift({
      ...state.events[0],
      id: "start-allocated",
      action: "batch.start",
      at: at("05"),
      snapshot: {
        machineId: "m1",
        shiftId: "s1",
        name: "بدأ بحصة موثقة",
        startedAt: at("05"),
        productionAllocationVersion: 1,
        plannedPairs: 29,
      },
    });
    expect(run(state).values).toMatchObject({
      "حصة الماكينة المعتمدة (زوج)": 29,
      "فرق الإنتاج عن الحصة (زوج)": null,
      "إنهاء التشغيل": null,
    });
    expect(product(state).values["المجموع (زوج)"]).toBeNull();
  });

  it("يعرض الهوية والمسؤول والنخبين بالدرازن والباقي والإبر والمدة والمكونات دون تعديل الحالة", () => {
    const state = fixture();
    addRun(state, "b1");
    const before = structuredClone(state);
    const summary = machine(state);
    expect(summary.values).toMatchObject({
      الماكينة: "RS1",
      "أول (زوج)": 25,
      "ثانٍ (زوج)": 4,
      "المجموع (زوج)": 29,
      "أول (درزن وباقي)": "2 درزن و1 زوج",
      "المجموع (درزن وباقي)": "2 درزن و5 زوج",
      "اتحاد المدة المسجلة داخل الفترة (ساعة)": 3,
      "عدد الإبر المستخدمة في الإنتاج": 8,
      "إبر تالفة أثناء الإنتاج": 2,
      "الخيوط المستخدمة (جم)": 300,
      "الهدر (جم)": 10,
    });
    expect(run(state).values).toMatchObject({
      الدفعة: "REF-b1",
      "تاريخ الحدث الفعلي": day,
      "رقم الطلب": "ORDER-001",
      "تاريخ الطلب": "2026-11-01",
      الوردية: "صباحية",
      المسؤول: "مدير الإنتاج",
      "مدة الفترة المسجلة (ساعة)": 3,
      "الخيوط المستخدمة للدفعة (جم)": 300,
      "هدر الدفعة (جم)": 10,
    });
    expect(run(state).values["بدء التشغيل"]).toContain("08:00:00");
    expect(product(state).values).toMatchObject({
      المنتج: "جوارب التشغيل",
      المقاس: "M",
      "اسم اللون": "أزرق",
      "رقم اللون": "001A",
      "المواصفات الفنية": "قطن ممشط 80% + نايلون 20%",
      "وزن الزوج من المكونات (جم)": 10,
      "وزن المنتج دون الهدر (جم)": 290,
      "ثانٍ (درزن وباقي)": "0 درزن و4 زوج",
    });
    expect(product(state).children![0].values).toMatchObject({
      "نوع الخيط": "قطن ممشط",
      "النسبة المطلوبة في التركيبة %": 80,
      "نسبة الوزن الفعلية %": 80,
      "وزن المكون لكل زوج (جم)": 8,
      "استهلاك المكون في المنتج دون الهدر (جم)": 232,
      "هدر هذا النوع (جم)": null,
    });
    expect(
      product(state).children![1].values[
        "استهلاك المكون في المنتج دون الهدر (جم)"
      ],
    ).toBe(58);
    expect(state).toEqual(before);
    expect(buildOperationsReport(state, day, day).sections).toHaveLength(9);
  });

  it("لا يتبع أحدث ملف كتالوج أو حقول الدفعة الحالية ولا يغير حدث الإنهاء التاريخي", () => {
    const state = fixture();
    const { batch, event } = addRun(state, "b1", {
      productId: "p1",
      productVersion: 1,
    });
    state.records.push(
      record("product", "p1", {
        name: "اسم كتالوج لا يجوز ظهوره",
        technicalProfile: { components: [{ name: "خيط جديد", grams: 100 }] },
      }),
    );
    batch.data = {
      ...batch.data,
      name: "اسم حديث ممنوع",
      needlesUsed: 999,
      components: [{ name: "خيط حديث", grams: 77 }],
      yarnUsedGrams: 9999,
    };
    const detail = machine(state);
    expect(JSON.stringify(detail)).not.toMatch(
      /اسم كتالوج|اسم حديث|خيط حديث|خيط جديد|9999/,
    );
    expect(detail.children![0].sources[0]).toMatchObject({
      eventId: event.id,
      actorId: 2,
      version: 1,
      date: day,
    });
    expect(detail.values["الخيوط المستخدمة (جم)"]).toBe(300);
  });

  it("يدمج التداخل بين منتجات ودفعات الماكينة نفسها ولا يدمج مكينتين", () => {
    const state = fixture();
    addRun(state, "a", { startedAt: at("05"), endedAt: at("08") });
    addRun(state, "b", {
      name: "منتج ثان",
      startedAt: at("05"),
      endedAt: at("08"),
    });
    addRun(state, "c", { startedAt: at("07"), endedAt: at("10") });
    addRun(state, "d", {
      machineId: "m2",
      startedAt: at("05"),
      endedAt: at("08"),
    });
    expect(
      machine(state).values["اتحاد المدة المسجلة داخل الفترة (ساعة)"],
    ).toBe(5);
    expect(
      machine(state, "m2").values["اتحاد المدة المسجلة داخل الفترة (ساعة)"],
    ).toBe(3);
    expect(machine(state).values["الخيوط المستخدمة (جم)"]).toBe(900);
  });

  it("يقص اتحاد الوقت بحدود يوم الرياض مع إبقاء مدة التشغيل الأصلية مستقلة", () => {
    const state = fixture();
    addRun(state, "overnight", {
      startedAt: "2026-12-14T19:00:00Z",
      endedAt: "2026-12-14T23:00:00Z",
    });
    expect(run(state).values["مدة الفترة المسجلة (ساعة)"]).toBe(4);
    expect(
      machine(state).values["اتحاد المدة المسجلة داخل الفترة (ساعة)"],
    ).toBe(2);
  });

  it.each([undefined, null, "", "  ", "invalid", -1, false])(
    "القيمة الناقصة أو غير الصالحة %s لا تصبح صفرًا",
    (missing) => {
      const state = fixture();
      addRun(state, "missing", {
        needlesUsed: missing,
        needles: missing,
        yarnUsedGrams: missing,
        wasteGrams: missing,
        startedAt: missing,
        components: [{ name: "قطن ممشط", grams: missing }],
      });
      expect(run(state).values).toMatchObject({
        "عدد الإبر المستخدمة في الإنتاج": null,
        "إبر تالفة أثناء الإنتاج": null,
        "الخيوط المستخدمة للدفعة (جم)": null,
        "هدر الدفعة (جم)": null,
        "نسبة هدر الدفعة %": null,
        "مدة الفترة المسجلة (ساعة)": null,
      });
      expect(
        machine(state).values["اتحاد المدة المسجلة داخل الفترة (ساعة)"],
      ).toBeNull();
      expect(product(state).values["وزن المنتج دون الهدر (جم)"]).toBeNull();
      expect(
        product(state).children!.find(
          (d) => d.values["نوع الخيط"] === "نايلون",
        )!.values["وزن المكون لكل زوج (جم)"],
      ).toBeNull();
    },
  );

  it("يبقي الصفر الصريح الصحيح ولا يختلق نسبة هدر بمقام صفري", () => {
    const state = fixture();
    addRun(state, "zero", {
      firstPairs: 0,
      secondPairs: 0,
      needlesUsed: 0,
      needles: 0,
      yarnUsedGrams: 0,
      wasteGrams: 0,
      startedAt: at("08"),
    });
    expect(machine(state).values).toMatchObject({
      "المجموع (زوج)": 0,
      "عدد الإبر المستخدمة في الإنتاج": 0,
      "إبر تالفة أثناء الإنتاج": 0,
      "الخيوط المستخدمة (جم)": 0,
      "الهدر (جم)": 0,
      "نسبة الهدر %": null,
      "اتحاد المدة المسجلة داخل الفترة (ساعة)": 0,
    });
    expect(product(state).values["وزن المنتج دون الهدر (جم)"]).toBe(0);
  });

  it("العدد الكسري للإبر أو الأزواج أو الوقت المعكوس يظل غير مسجل ولا يقلم", () => {
    const state = fixture();
    addRun(state, "invalid", {
      firstPairs: 1.5,
      needlesUsed: 2.5,
      startedAt: at("09"),
    });
    expect(run(state).values["عدد الإبر المستخدمة في الإنتاج"]).toBeNull();
    expect(run(state).values["مدة الفترة المسجلة (ساعة)"]).toBeNull();
    expect(product(state).values["المجموع (زوج)"]).toBeNull();
  });

  it("تشغيل لم ينته لا يعرض كميات أو هدرًا من الإنهاء المستقبلي أو من updatedAt", () => {
    const state = fixture();
    const { batch } = addRun(state, "future", {
      endedAt: at("08", "2026-12-16"),
    });
    state.events.unshift({
      ...state.events[0],
      id: "start",
      action: "batch.start",
      at: at("05"),
      snapshot: {
        machineId: "m1",
        shiftId: "s1",
        name: "بدأ اليوم",
        startedAt: at("05"),
      },
    });
    expect(machine(state).values).toMatchObject({
      "المجموع (زوج)": null,
      "الخيوط المستخدمة (جم)": null,
      "بدايات دون إنهاء مسجل في الفترة": 1,
      "تشغيلات بإنهاء مسجل": 0,
    });
    expect(
      section(state).rows.find((row) => row.values["الماكينة"] === "RS1")!
        .values,
    ).toMatchObject({
      "المجموع (زوج)": null,
      "درزن كامل": null,
      الحالة: "بدء مسجل — الإنتاج غير مسجل حتى نهاية الفترة",
    });
    expect(run(state).values).toMatchObject({
      "إنهاء التشغيل": null,
      "مدة الفترة المسجلة (ساعة)": null,
      "الخيوط المستخدمة للدفعة (جم)": null,
    });
    expect(product(state).values["المجموع (زوج)"]).toBeNull();
    batch.updatedAt = at("09");
    state.events = state.events.filter((e) => e.action !== "batch.start");
    delete batch.data.startedAt;
    expect(machine(state).children).toHaveLength(0);
  });

  it("انتهاء داخل الفترة دون وقت نهاية لا يفترض أن وقت الحدث نهاية التشغيل", () => {
    const state = fixture();
    addRun(state, "missing-end", { endedAt: undefined }, at("08"));
    expect(run(state).values).toMatchObject({
      "إنهاء التشغيل": null,
      "مدة الفترة المسجلة (ساعة)": null,
    });
    expect(run(state).values["وقت الحدث الفعلي"]).toContain("11:00:00");
  });

  it("استهلاك متعدد المنتجات حسب مكونات كل منتج فقط ولا يوزع الهدر أو المكونات المشتركة", () => {
    const state = fixture();
    addRun(state, "mixed", {
      products: [
        {
          name: "منتج أ",
          firstPairs: 12,
          secondPairs: 1,
          components: [{ name: "قطن", grams: 1.25 }],
        },
        { name: "منتج ب", firstPairs: 6, secondPairs: 0 },
      ],
      yarnUsedGrams: 50,
      wasteGrams: 5,
    });
    const details = run(state).children!;
    expect(details).toHaveLength(2);
    expect(details[0].values["وزن المنتج دون الهدر (جم)"]).toBe(16.25);
    expect(details[1].values["وزن المنتج دون الهدر (جم)"]).toBeNull();
    expect(details[1].children).toHaveLength(0);
    expect(machine(state).values["الخيوط المستخدمة (جم)"]).toBe(50);
    expect(run(state).values["هدر الدفعة (جم)"]).toBe(5);
  });

  it("خمسة منتجات بنفس الوقت داخل دفعة واحدة لا تضاعف الوقت أو إجمالي الخيوط والإبر", () => {
    const state = fixture();
    addRun(state, "five", {
      products: Array.from({ length: 5 }, (_, i) => ({
        name: `منتج ${i}`,
        firstPairs: i + 1,
        secondPairs: 0,
      })),
    });
    expect(machine(state).values).toMatchObject({
      "المجموع (زوج)": 15,
      "اتحاد المدة المسجلة داخل الفترة (ساعة)": 3,
      "عدد الإبر المستخدمة في الإنتاج": 8,
      "الخيوط المستخدمة (جم)": 300,
      "الهدر (جم)": 10,
    });
    expect(run(state).children).toHaveLength(5);
  });

  it.each([4, 5, 6])(
    "نسبة الهدر المحفوظة تعتمد وزن الدفعة لا عهدة أو نسبة قديمة %s",
    (waste) => {
      const state = fixture();
      addRun(state, "waste", {
        yarnUsedGrams: 100,
        wasteGrams: waste,
        wastePercentage: 999,
        yarnRequestId: "shared",
      });
      state.records.push(
        record("yarn_request", "shared", { receivedGrams: 10000 }),
      );
      expect(run(state).values["نسبة هدر الدفعة %"]).toBe(waste);
      expect(String(run(state).values["حالة الهدر"])).toContain(
        waste > 5 ? "تجاوز 5%" : waste === 5 ? "يساوي 5%" : "أقل من 5%",
      );
    },
  );

  it("منتجان بنفس اللون والوردية بأرقام لون مختلفة لا يندمجان", () => {
    const state = fixture();
    addRun(state, "a", { colorNumber: "001" });
    addRun(state, "b", { colorNumber: "002" });
    expect(
      section(state).rows.filter((row) => row.values["الماكينة"] === "RS1"),
    ).toHaveLength(2);
  });

  it.each(["daily", "weekly", "monthly", "custom"] as const)(
    "تفاصيل فترة %s لا تضيف نشاطًا خارج حدود التاريخ",
    (period) => {
      const range = operationsPeriod(period, new Date(at("08")), {
        from: "2026-12-10",
        to: "2026-12-12",
      });
      const state = fixture();
      addRun(state, "inside", {
        startedAt: at("05", range.from),
        endedAt: at("08", range.from),
      });
      addRun(state, "outside", {
        name: "منتج خارج الفترة",
        endedAt: "2026-11-30T08:00:00Z",
      });
      const report = buildOperationsReport(state, range.from, range.to);
      const all = flatten(
        report.sections.find((s) => s.id === "machines")!.details,
      );
      expect(all.filter((d) => d.id.startsWith("machine-run:"))).toHaveLength(
        1,
      );
      expect(renderOperationsReportHtml(report, "machines")).not.toContain(
        "منتج خارج الفترة",
      );
      expect(renderOperationsReportHtml(report, "machines")).toContain(
        "REF-inside",
      );
    },
  );

  it("الفلاتر تمنع تفاصيل مكائن وورديات خارج الاختيار وتبقي صفر الخاملة دون استهلاك مختلق", () => {
    const state = fixture();
    addRun(state, "a");
    addRun(state, "b", { shiftId: "s2", name: "منتج مسائي" });
    addRun(state, "c", { machineId: "m2", name: "منتج ماكينة أخرى" });
    const chosen = section(state, day, day, {
      machineId: "m1",
      shiftId: "s1",
      machineStatus: "worked",
    });
    expect(chosen.details).toHaveLength(1);
    expect(chosen.details![0].children).toHaveLength(1);
    expect(JSON.stringify(chosen.details)).not.toMatch(
      /منتج مسائي|منتج ماكينة أخرى/,
    );
    const empty = fixture();
    expect(machine(empty).values).toMatchObject({
      "المجموع (زوج)": 0,
      "عدد الإبر المستخدمة في الإنتاج": null,
      "الخيوط المستخدمة (جم)": null,
    });
  });

  it("نواقص بعض التشغيلات تمنع إجماليًا مزيفًا وتعلن تغطية الوقت الجزئية", () => {
    const state = fixture();
    addRun(state, "a");
    addRun(state, "b", {
      needlesUsed: undefined,
      wasteGrams: undefined,
      startedAt: undefined,
    });
    expect(machine(state).values).toMatchObject({
      "عدد الإبر المستخدمة في الإنتاج": null,
      "الهدر (جم)": null,
      "نسبة الهدر %": null,
      "اتحاد المدة المسجلة داخل الفترة (ساعة)": 3,
    });
    expect(machine(state).values["حالة تغطية الوقت"]).toContain("1 من 2");
  });

  it("يقرأ الملف الفني المحفوظ ضمن الحدث بدقة عشرية دون ملء مكون ناقص", () => {
    const state = fixture();
    addRun(state, "profile", {
      components: undefined,
      yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
      technicalProfile: { components: [{ name: "قطن ممشط", grams: 0.125 }] },
      firstPairs: 13,
      secondPairs: 0,
    });
    expect(product(state).values["وزن الزوج من المكونات (جم)"]).toBe(0.125);
    expect(product(state).values["وزن المنتج دون الهدر (جم)"]).toBe(1.625);
    expect(
      product(state).children![0].values[
        "استهلاك المكون في المنتج دون الهدر (جم)"
      ],
    ).toBe(1.625);
  });

  it("تاريخ الحدث يحكم إدراج التشغيل لا createdAt ولا endedAt المخالف داخل الصورة", () => {
    const state = fixture();
    addRun(
      state,
      "event-outside",
      { endedAt: at("08") },
      "2026-12-14T20:59:59Z",
    );
    expect(machine(state).children).toHaveLength(0);
    const other = fixture();
    addRun(
      other,
      "event-inside",
      { startedAt: "2026-12-14T18:00:00Z", endedAt: "2026-12-14T19:00:00Z" },
      at("08"),
    );
    expect(run(other).values["تاريخ الحدث الفعلي"]).toBe(day);
    expect(
      machine(other).values["اتحاد المدة المسجلة داخل الفترة (ساعة)"],
    ).toBeNull();
  });

  it("الطباعة تشمل التفاصيل المغلقة وكل المكونات والتوقيع وتحمي HTML", () => {
    const state = fixture();
    addRun(state, "safe", { name: '<script>alert("x")</script>' });
    const report = buildOperationsReport(state, day, day);
    for (const id of [undefined, "machines"]) {
      const html = renderOperationsReportHtml(report, id);
      expect(html).toContain("ملخص كل ماكينة وتفاصيل التشغيل");
      expect(html).toContain("استهلاك المكون في المنتج دون الهدر (جم)");
      expect(html).toContain("232");
      expect(html).toContain("اتحاد المدة المسجلة داخل الفترة (ساعة)");
      expect(html).toContain("غير محسوب / غير مسجل");
      expect(html).toContain("حدث finish-safe");
      expect(html).toContain('src="data:image/png;base64,YQ=="');
      expect(html).toContain("&lt;script&gt;");
      expect(html).not.toContain("<script>");
    }
  });
});
