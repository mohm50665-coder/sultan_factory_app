import { describe, expect, it } from "vitest";
import { applyCommand } from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpData,
  type OpEvent,
  type OpMovement,
  type OpRecord,
  type OpState,
} from "../shared/operations-model";
import {
  buildOperationsReport,
  calculateGoalProgress,
  renderOperationsReportHtml,
} from "../shared/operations-reports";
import {
  adminLifecycleEventValues,
  buildMaterialsRequestHistory,
  buildProductionOrderTimeline,
  currentProductionOrderReceipt,
} from "../shared/operations-order-timeline";

const day = "2026-12-15";
const deletionDay = "2026-12-19";
const deletedAt = `${deletionDay}T08:00:00Z`;
const signature = "data:image/png;base64,YQ==";
const removedName = "منتج الأمر المحذوف حصريًا";
const keptName = "منتج أمر مستقل باقٍ";
function record(
  kind: OpRecord["kind"],
  id: string,
  data: OpData = {},
): OpRecord {
  return {
    id,
    kind,
    data,
    reference: `REF-${id}`,
    status: "completed",
    version: 5,
    ownerId: 1,
    assigneeId: 2,
    createdAt: `${day}T06:00:00Z`,
    updatedAt: `${day}T10:00:00Z`,
  };
}
function event(
  r: OpRecord,
  action: string,
  data: OpData = r.data,
  hour = "08",
): OpEvent {
  const id = `${r.id}:${action}`;
  return {
    id,
    key: id,
    action,
    recordId: r.id,
    recordKind: r.kind,
    at: `${day}T${hour}:00:00Z`,
    actorId: 2,
    actorName: "مسؤول الحدث",
    version: 3,
    signature,
    snapshot: structuredClone(data),
  };
}
function fixture() {
  const state = EMPTY_OP_STATE();
  state.revision = 50;
  const machine = record("machine", "machine", { name: "RS1" });
  const shift = record("shift", "shift", { name: "صباحية" });
  const goal = record("goal", "goal", {
    goalType: "production",
    target: 120,
    startDate: day,
    endDate: deletionDay,
  });
  state.records.push(machine, shift, goal);
  for (const [id, name, firstPairs, secondPairs, grams, sold] of [
    ["remove", removedName, 20, 4, 500, 4],
    ["keep", keptName, 26, 2, 800, 6],
  ] as const) {
    const identity = {
      orderId: id,
      productionOrderId: id,
      orderNumber: `REF-${id}`,
      orderDate: `${day}T06:00:00Z`,
      orderKind: "product",
      name,
      size: "M",
      color: "أبيض",
      colorNumber: "001",
      pairs: firstPairs + secondPairs,
    };
    const order = record("production_order", id, {
      ...identity,
      planId: goal.id,
      receivedAt: `${day}T07:00:00Z`,
      receivedBy: 2,
      receivedSendCount: 1,
      sendCount: 1,
    });
    const yarn = record("yarn_request", `${id}-yarn`, {
      ...identity,
      materialsWorkflowVersion: 2,
      lines: [
        { name: `خيط-${id}`, grams, issuedGrams: grams, receivedGrams: grams },
      ],
      materials: [
        {
          name: `مادة-${id}`,
          quantity: 2,
          unit: "حبة",
          issuedQuantity: 2,
          receivedQuantity: 2,
        },
      ],
    });
    const batch = record("batch", `${id}-batch`, {
      ...identity,
      machineId: machine.id,
      shiftId: shift.id,
      planId: goal.id,
      yarnRequestId: yarn.id,
      firstPairs,
      secondPairs,
      endedAt: `${day}T08:00:00Z`,
      yarnUsedGrams: grams / 2,
      wasteGrams: 5,
    });
    const rosso = record("stage", `${id}-rosso`, {
      ...identity,
      batchId: batch.id,
      stage: "rosso",
      firstPairs,
      secondPairs,
      deliveredFirstPairs: firstPairs,
      deliveredSecondPairs: secondPairs,
    });
    const storage = record("stage", `${id}-storage`, {
      ...identity,
      batchId: batch.id,
      stage: "storage",
      firstPairs,
      secondPairs,
    });
    const label = record("label", `${id}-label`, {
      ...identity,
      batchId: batch.id,
      stageId: storage.id,
      barcode: `${id}-barcode`,
    });
    const purchase = record("purchase_request", `${id}-purchase`, {
      ...identity,
      yarnRequestId: yarn.id,
      lines: [{ name: `نقص-${id}`, missingGrams: 10 }],
    });
    state.records.push(order, yarn, batch, rosso, storage, label, purchase);
    state.events.push(
      event(order, "order.receive", order.data, "07"),
      event(yarn, "yarn.issue", {
        ...yarn.data,
        lines: yarn.data.lines.map((line: OpData) => ({
          ...line,
          receivedGrams: 0,
        })),
        materials: yarn.data.materials.map((line: OpData) => ({
          ...line,
          receivedQuantity: 0,
        })),
      }),
      event(yarn, "yarn.receive", yarn.data, "09"),
      event(
        yarn,
        "yarn.consume",
        {
          ...identity,
          batchId: batch.id,
          deltaGrams: grams / 2,
          receivedGrams: grams,
          consumedGrams: grams / 2,
          remainingGrams: grams / 2,
        },
        "10",
      ),
      event(batch, "batch.finish"),
      event(rosso, "stage.receive"),
      event(rosso, "stage.deliver", rosso.data, "09"),
      event(storage, "stock.transfer", storage.data, "10"),
      event(label, "label.print", label.data, "10"),
    );
    const move = (type: OpMovement["type"], pairs: number): OpMovement => ({
      id: `${id}-${type}`,
      key: `${id}-${type}`,
      at: `${day}T10:00:00Z`,
      recordId: type === "in" ? storage.id : "mixed-invoice",
      batchId: batch.id,
      orderId: id,
      orderNumber: `REF-${id}`,
      orderDate: order.createdAt,
      barcode: `${id}-barcode`,
      name,
      size: "M",
      color: "أبيض",
      grade: "first",
      pairs,
      type,
      actorId: 2,
    });
    state.movements.push(
      move("in", firstPairs + secondPairs),
      move("sale", sold),
    );
  }
  const mixedInvoice = record("invoice", "mixed-invoice", {
    invoiceDate: day,
    invoiceNumber: "MIX-01",
    amount: 100,
    pairs: 10,
    lines: [
      {
        name: removedName,
        pairs: 4,
        amount: 40,
        allocations: [
          { movementId: "remove-sale", batchId: "remove-batch", pairs: 4 },
        ],
      },
      {
        name: keptName,
        pairs: 6,
        amount: 60,
        allocations: [
          { movementId: "keep-sale", batchId: "keep-batch", pairs: 6 },
        ],
      },
    ],
  });
  mixedInvoice.status = "issued";
  state.records.push(mixedInvoice);
  state.events.push(event(mixedInvoice, "sales.deliver"));
  return { state, goal };
}

/** The backend contract physically removes descendants, events and ledger effects,
 * retaining only a root witness and the unrelated shares of mixed documents.
 * This fixture intentionally contains no snapshots of the erased operational work.
 */
function deletedFixture() {
  const { state, goal } = fixture();
  const original = state.records.find((r) => r.id === "remove")!;
  const lifecycle = {
    state: "deleted",
    at: deletedAt,
    by: 9,
    byName: "أدمن الحذف",
    reason: "سبب حذف كامل <script>آمن</script>",
    signature,
  };
  const receipt = {
    schemaVersion: 1,
    orderId: original.id,
    ...lifecycle,
    revisionBefore: state.revision,
    counts: { records: 7, events: 9, movements: 2 },
  };
  const witness: OpRecord = {
    ...original,
    status: "deleted",
    version: original.version + 1,
    updatedAt: deletedAt,
    data: { adminLifecycle: lifecycle, orderCascadeDeletion: receipt },
  };
  state.records = state.records.filter(
    (r) => r.id !== "remove" && !r.id.startsWith("remove-"),
  );
  state.events = state.events.filter(
    (e) => e.recordId !== "remove" && !e.recordId.startsWith("remove-"),
  );
  state.movements = state.movements.filter((m) => m.orderId !== "remove");
  const invoice = state.records.find((r) => r.id === "mixed-invoice")!;
  invoice.data.amount = 60;
  invoice.data.pairs = 6;
  invoice.data.lines = invoice.data.lines.filter(
    (line: OpData) => line.name !== removedName,
  );
  const invoiceEvent = state.events.find((e) => e.recordId === invoice.id)!;
  invoiceEvent.snapshot = structuredClone(invoice.data);
  state.records.push(witness);
  state.events.push({
    ...event(witness, "order.deleteCascade"),
    id: "cascade-audit",
    key: "cascade-delete",
    at: deletedAt,
    actorId: 9,
    actorName: "أدمن الحذف",
    version: witness.version,
    snapshot: structuredClone(witness.data),
  });
  state.revision++;
  return { state, goal, witness };
}
const section = (state: OpState, id: string, from = day, to = deletionDay) =>
  buildOperationsReport(state, from, to).sections.find((s) => s.id === id)!;

describe("cascade deletion reports and timelines — isolated physical-result contract", () => {
  it("reads the actual cascade reducer output without replaying deleted events or affecting unrelated sales", () => {
    const { state, goal } = fixture();
    const invoice = state.records.find((r) => r.id === "mixed-invoice")!;
    invoice.data.lines = invoice.data.lines.filter(
      (line: OpData) => line.name === keptName,
    );
    invoice.data.pairs = 6;
    invoice.data.amount = 60;
    state.events.find((e) => e.recordId === invoice.id)!.snapshot =
      structuredClone(invoice.data);
    state.movements = state.movements.filter((m) => m.id !== "remove-sale");
    const input = structuredClone(state);
    const order = state.records.find((r) => r.id === "remove")!;
    const command = {
      key: "real-report-cascade",
      action: "order.deleteCascade",
      id: order.id,
      version: order.version,
      data: {
        confirmCascade: true,
        expectedRevision: state.revision,
        reason: "حذف أمر اختبار معزول",
        signature,
      },
    };
    const actor = { id: 9, name: "أدمن الحذف", role: "admin", isActive: 1 };
    const result = applyCommand(state, command, actor, new Date(deletedAt));
    const after = result.state;
    expect(state).toEqual(input);
    expect(
      after.records.find((r) => r.id === order.id)!.data,
    ).not.toHaveProperty("pairs");
    expect(after.records.some((r) => r.id.startsWith("remove-"))).toBe(false);
    expect(after.events.some((e) => e.recordId.startsWith("remove-"))).toBe(
      false,
    );
    expect(
      after.events.some(
        (e) => e.action === "sales.deliver" && e.recordId === "mixed-invoice",
      ),
    ).toBe(true);
    const report = buildOperationsReport(after, day, deletionDay);
    expect(report.metrics).toMatchObject({
      productionPairs: 28,
      yarnIssuedGrams: 800,
      yarnReceivedGrams: 800,
      stockInPairs: 28,
      soldPairs: 6,
      closingStockPairs: 22,
      invoiceAmount: 60,
      stageReceivedPairs: 28,
      stageDeliveredPairs: 28,
    });
    expect(
      calculateGoalProgress(goal, after, new Date(deletedAt)).achieved,
    ).toBe(28);
    expect(buildProductionOrderTimeline(after, { orderId: "remove" })).toEqual(
      [],
    );
    expect(buildMaterialsRequestHistory(after, { orderId: "remove" })).toEqual(
      [],
    );
    const today = buildOperationsReport(after, deletionDay, deletionDay);
    expect(today.metrics).toMatchObject({
      productionPairs: 0,
      soldPairs: 0,
      stockInPairs: 0,
      invoiceAmount: 0,
      stageReceivedPairs: 0,
      stageDeliveredPairs: 0,
    });
    expect(today.sections.find((s) => s.id === "orders")!.rows).toEqual([]);
    expect(renderOperationsReportHtml(report)).not.toContain(removedName);
    const retry = applyCommand(after, command, actor, new Date(deletedAt));
    expect(retry.idempotent).toBe(true);
    expect(
      buildOperationsReport(retry.state, day, deletionDay).metrics,
    ).toEqual(report.metrics);
  });

  it("rejects unresolved mixed financial allocation atomically instead of guessing a split or hiding historical corrections", () => {
    const { state } = fixture();
    const invoice = state.records.find((r) => r.id === "mixed-invoice")!;
    invoice.data.saleId = "mixed-sale";
    invoice.data.lines.forEach((line: OpData, index: number) => {
      line.index = index;
    });
    const sale = record("sales_order", "mixed-sale", {
      customer: { name: "عميل مشترك" },
      invoicedAmount: 100,
      shortages: [],
      lines: invoice.data.lines.map((line: OpData) => ({
        name: line.name,
        pairs: line.pairs,
        deliveredPairs: line.pairs,
      })),
    });
    state.records.push(sale);
    const actor = { id: 9, name: "أدمن الحذف", role: "admin", isActive: 1 };
    const corrected = applyCommand(
      state,
      {
        key: "mixed-financial-correction",
        action: "record.correct",
        id: invoice.id,
        version: invoice.version,
        data: { reason: "تصحيح مالي معزول", signature },
      },
      actor,
      new Date("2026-12-16T08:00:00Z"),
    ).state;
    const order = corrected.records.find((r) => r.id === "remove")!;
    const before = structuredClone(corrected);
    const report = buildOperationsReport(corrected, day, deletionDay);
    expect(() =>
      applyCommand(
        corrected,
        {
          key: "cascade-after-correction",
          action: "order.deleteCascade",
          id: order.id,
          version: order.version,
          data: {
            confirmCascade: true,
            expectedRevision: corrected.revision,
            reason: "حذف معزول بعد التصحيح",
            signature,
          },
        },
        actor,
        new Date(deletedAt),
      ),
    ).toThrow(/المستند المالي مشترك/);
    expect(corrected).toEqual(before);
    expect(buildOperationsReport(corrected, day, deletionDay)).toEqual(report);
    expect(
      buildOperationsReport(corrected, day, day).metrics.invoiceAmount,
    ).toBe(100);
    expect(
      buildOperationsReport(corrected, "2026-12-16", "2026-12-16").metrics
        .invoiceAmount,
    ).toBe(-100);
    expect(
      buildOperationsReport(corrected, deletionDay, deletionDay).metrics
        .invoiceAmount,
    ).toBe(0);
  });

  it("removes all production, yarn custody, stages, stock and sales effects, retaining unrelated work", () => {
    const before = fixture();
    expect(
      buildOperationsReport(before.state, day, deletionDay).metrics,
    ).toMatchObject({
      productionPairs: 52,
      yarnIssuedGrams: 1300,
      yarnReceivedGrams: 1300,
      stockInPairs: 52,
      soldPairs: 10,
      closingStockPairs: 42,
      invoiceAmount: 100,
      stageReceivedPairs: 52,
      stageDeliveredPairs: 52,
    });
    const { state, goal } = deletedFixture();
    const unchanged = structuredClone(state);
    const report = buildOperationsReport(state, day, deletionDay);
    expect(report.metrics).toMatchObject({
      productionPairs: 28,
      firstPairs: 26,
      secondPairs: 2,
      yarnIssuedGrams: 800,
      yarnReceivedGrams: 800,
      yarnDeficitGrams: 0,
      yarnUsedGrams: 400,
      wasteGrams: 5,
      stockInPairs: 28,
      soldPairs: 6,
      closingStockPairs: 22,
      invoiceAmount: 60,
      netSalesAmount: 60,
      stageReceivedPairs: 28,
      stageDeliveredPairs: 28,
    });
    expect(section(state, "yarn").totals).toMatchObject({
      "دلتا خصم العهدة خلال الفترة (جم)": 400,
      "رصيد العهد حتى نهاية الفترة (جم)": 400,
      "المواد الخام المصروفة (حبة)": 2,
    });
    expect(
      calculateGoalProgress(goal, state, new Date(deletedAt)),
    ).toMatchObject({
      achieved: 28,
      sourceIds: ["keep-batch"],
    });
    expect(
      report.sections.find((s) => s.id === "commercial")!.rows[0],
    ).toMatchObject({
      id: "mixed-invoice",
      values: { "المبلغ (ريال)": 60 },
    });
    expect(report.allMachines).toHaveLength(1);
    expect(report.allMachines[0].batchIds).toEqual(["keep-batch"]);
    expect(state).toEqual(unchanged);
  });

  it("never treats deletion time as production, order send, receipt, delivery or stock arrival", () => {
    const { state } = deletedFixture();
    const report = buildOperationsReport(state, deletionDay, deletionDay);
    expect(report.metrics).toMatchObject({
      productionPairs: 0,
      yarnIssuedGrams: 0,
      yarnReceivedGrams: 0,
      yarnUsedGrams: 0,
      stageReceivedPairs: 0,
      stageDeliveredPairs: 0,
      stockInPairs: 0,
      soldPairs: 0,
      openingStockPairs: 22,
      closingStockPairs: 22,
      invoiceAmount: 0,
    });
    for (const id of [
      "orders",
      "orderTimeline",
      "production",
      "yarn",
      "stages",
      "commercial",
    ])
      expect(report.sections.find((s) => s.id === id)!.rows).toEqual([]);
    expect(report.signedDocuments).toHaveLength(1);
    expect(report.signedDocuments[0]).toMatchObject({
      action: "order.deleteCascade",
      date: deletionDay,
      actorId: 9,
      actorName: "أدمن الحذف",
      reason: "سبب حذف كامل <script>آمن</script>",
    });
    const html = renderOperationsReportHtml(report);
    expect(html).toContain("حذف أمر الإنتاج وجميع عملياته المرتبطة");
    expect(html).toContain("&lt;script&gt;آمن&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("حذف العمل غير المنفذ | 2026-12-19");
  });

  it("excludes old command stubs attached to the witness from direct history and signed sources", () => {
    const { state, witness } = deletedFixture();
    const old = fixture().state.events.find((e) => e.recordId === witness.id)!;
    state.events.push({ ...old, id: "retained-old-key" });
    expect(
      buildProductionOrderTimeline(state, { orderId: witness.id }),
    ).toEqual([]);
    expect(
      currentProductionOrderReceipt(state, {
        ...witness,
        data: { ...witness.data, receivedAt: old.at, sendCount: 1 },
      }),
    ).toBeNull();
    const report = buildOperationsReport(state, day, deletionDay);
    expect(
      report.signedDocuments.some((s) => s.eventId === "retained-old-key"),
    ).toBe(false);
    expect(
      report.sections
        .find((s) => s.id === "orders")!
        .rows.map((r) => r.sources[0].recordId),
    ).toEqual(["keep"]);
    expect(JSON.stringify(buildProductionOrderTimeline(state))).not.toContain(
      removedName,
    );
  });

  it("does not recreate physically absent child records from stale authorized events", () => {
    const { state } = deletedFixture();
    state.events.push(
      ...fixture().state.events.filter((e) => e.recordId.startsWith("remove-")),
    );
    const report = buildOperationsReport(state, day, deletionDay);
    expect(report.metrics.productionPairs).toBe(28);
    expect(buildMaterialsRequestHistory(state, { orderId: "remove" })).toEqual(
      [],
    );
    expect(buildProductionOrderTimeline(state, { orderId: "remove" })).toEqual(
      [],
    );
    for (const id of [
      "orders",
      "production",
      "yarn",
      "stages",
      "stock",
      "commercial",
    ])
      expect(renderOperationsReportHtml(report, id)).not.toContain(removedName);
    expect(
      report.signedDocuments.some((s) => s.recordId.startsWith("remove-")),
    ).toBe(false);
  });

  it("direct material and stage history cannot resurrect descendants of an explicit cascade witness", () => {
    const { state } = deletedFixture();
    const old = fixture().state;
    state.records.push(
      ...old.records.filter((r) => r.id.startsWith("remove-")),
    );
    state.events.push(
      ...old.events.filter((e) => e.recordId.startsWith("remove-")),
    );
    expect(buildMaterialsRequestHistory(state, { orderId: "remove" })).toEqual(
      [],
    );
    expect(buildProductionOrderTimeline(state, { orderId: "remove" })).toEqual(
      [],
    );
  });

  it("preserves previously disabled orders' production, custody, stock and financial totals", () => {
    const { state } = fixture();
    const before = buildOperationsReport(state, day, deletionDay);
    for (const r of state.records.filter(
      (r) => r.id === "remove" || r.id.startsWith("remove-"),
    ))
      r.data.adminLifecycle = {
        state: "disabled",
        at: deletedAt,
        reason: "تعطيل سابق",
      };
    const after = buildOperationsReport(state, day, deletionDay);
    expect(after.metrics).toEqual(before.metrics);
    expect(
      buildProductionOrderTimeline(state, { orderId: "remove" }).length,
    ).toBeGreaterThan(0);
    expect(
      buildMaterialsRequestHistory(state, { orderId: "remove" }).length,
    ).toBeGreaterThan(0);
  });

  it("uses event-local deletion reason without borrowing stale command data or product quantities", () => {
    const { state } = deletedFixture();
    const e = state.events.find(
      (entry) => entry.action === "order.deleteCascade",
    )!;
    e.snapshot._command = {
      action: "order.send",
      id: "remove",
      data: { reason: "سبب قديم" },
    };
    expect(adminLifecycleEventValues(e)).toMatchObject({
      "الإجراء الإداري": "حذف أمر الإنتاج وجميع عملياته المرتبطة",
      "سبب الإجراء الإداري": "سبب حذف كامل <script>آمن</script>",
      "وقت الإجراء الإداري": deletedAt,
    });
    const html = renderOperationsReportHtml(
      buildOperationsReport(state, day, deletionDay),
    );
    expect(html).not.toContain(removedName);
    expect(html).not.toContain("سبب قديم");
    expect(html).toContain(keptName);
  });
});
