import { describe, expect, it } from "vitest";
import { applyCommand } from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpData,
  type OpRecord,
  type OpState,
} from "../shared/operations-model";
import { buildMaterialsRequestHistory } from "../shared/operations-order-timeline";
import { buildOperationsReport } from "../shared/operations-reports";

const signature = "data:image/png;base64,YQ==";
function record(kind: OpRecord["kind"], id: string, data: OpData): OpRecord {
  return {
    kind,
    id,
    data,
    reference: id,
    status: "sent",
    version: 2,
    ownerId: 1,
    assigneeId: 1,
    createdAt: "2026-12-14T08:00:00Z",
    updatedAt: "2026-12-18T08:00:00Z",
  };
}
function sharedFixture() {
  const state = EMPTY_OP_STATE();
  state.revision = 25;
  const deleted = record("production_order", "removed-order", { pairs: 20 });
  const kept = record("production_order", "kept-order", { pairs: 35 });
  const custody = record("yarn_request", "shared-custody", {
    lines: [
      { name: "قطن", grams: 1000, issuedGrams: 1000, receivedGrams: 1000 },
    ],
    materialsWorkflowVersion: 2,
    productionConsumedGrams: 550,
    productionRemainingGrams: 450,
  });
  state.records.push(deleted, kept, custody);
  const add = (id: string, action: string, day: string, snapshot: OpData) =>
    state.events.push({
      id,
      key: id,
      action,
      recordId: custody.id,
      recordKind: custody.kind,
      at: `2026-12-${day}T08:00:00Z`,
      actorId: 1,
      actorName: "مسؤول العهدة",
      version: state.events.length + 1,
      signature,
      snapshot,
    });
  add("receipt", "yarn.receive", "14", structuredClone(custody.data));
  let consumed = 0;
  for (const [id, order, pairs, day] of [
    ["kept-before", kept.id, 5, "14"],
    ["removed-batch", deleted.id, 20, "15"],
    ["kept-within", kept.id, 20, "16"],
    ["kept-after", kept.id, 10, "18"],
  ] as const) {
    const usage = pairs * 10;
    const batch = record("batch", id, {
      orderId: order,
      yarnRequestId: custody.id,
      firstPairs: pairs,
      secondPairs: 0,
      components: [{ name: "قطن", grams: 10 }],
      wasteGrams: 0,
      endedAt: `2026-12-${day}T07:00:00Z`,
      yarnUsedGrams: usage,
    });
    batch.status = "finished";
    state.records.push(batch);
    consumed += usage;
    add(`${id}-usage`, "yarn.consume", day, {
      batchId: id,
      orderId: order,
      receivedGrams: 1000,
      previousBatchConsumedGrams: 0,
      batchConsumedGrams: usage,
      deltaGrams: usage,
      consumedGrams: consumed,
      remainingGrams: 1000 - consumed,
    });
  }
  const result = applyCommand(
    state,
    {
      key: "delete-shared-custody-order",
      action: "order.deleteCascade",
      id: deleted.id,
      version: deleted.version,
      data: {
        confirmCascade: true,
        expectedRevision: state.revision,
        reason: "اختبار عهدة مشتركة معزول",
        signature,
      },
    },
    { id: 9, name: "أدمن", role: "admin", isActive: 1 },
    new Date("2026-12-19T08:00:00Z"),
  );
  return { before: state, after: result.state, custody };
}
const yarn = (state: OpState, day: string) =>
  buildOperationsReport(state, day, day).sections.find((s) => s.id === "yarn")!;

describe("shared custody historical report after actual order cascade", () => {
  it("keeps cascade recalculation administrative rather than replaying a material receipt on deletion day", () => {
    const { after } = sharedFixture();
    const report = buildOperationsReport(after, "2026-12-19", "2026-12-19");
    for (const id of [
      "orders",
      "orderTimeline",
      "yarn",
      "production",
      "stages",
    ])
      expect(report.sections.find((s) => s.id === id)!.rows).toEqual([]);
    expect(
      report.signedDocuments.some((s) => s.action === "order.deleteCascade"),
    ).toBe(true);
    expect(
      buildMaterialsRequestHistory(after).some(
        (entry) => entry.action === "order.deleteCascade",
      ),
    ).toBe(false);
  });

  it("removes only erased batch consumption while preserving exact historical balances, signed deltas and future isolation", () => {
    const { after, custody } = sharedFixture();
    const history = buildMaterialsRequestHistory(after).filter(
      (e) => e.action === "yarn.consume",
    );
    expect(history.map((e) => e.values["معرّف دفعة الخصم"])).toEqual([
      "kept-before",
      "kept-within",
      "kept-after",
    ]);
    expect(history.map((e) => e.values["دلتا خصم العهدة (جم)"])).toEqual([
      50, 200, 100,
    ]);
    expect(
      history.map((e) => e.values["المستهلك التراكمي من العهدة (جم)"]),
    ).toEqual([50, 250, 350]);
    expect(history.map((e) => e.values["المتبقي من العهدة (جم)"])).toEqual([
      950, 750, 650,
    ]);
    expect(after.records.find((r) => r.id === custody.id)!.data).toMatchObject({
      productionConsumedGrams: 350,
      productionRemainingGrams: 650,
    });
    expect(yarn(after, "2026-12-16").totals).toMatchObject({
      "دلتا خصم العهدة خلال الفترة (جم)": 200,
      "رصيد العهد قبل الفترة (جم)": 950,
      "رصيد العهد حتى نهاية الفترة (جم)": 750,
    });
    expect(yarn(after, "2026-12-18").totals).toMatchObject({
      "دلتا خصم العهدة خلال الفترة (جم)": 100,
      "رصيد العهد قبل الفترة (جم)": 750,
      "رصيد العهد حتى نهاية الفترة (جم)": 650,
    });
    const deletionDay = buildOperationsReport(
      after,
      "2026-12-19",
      "2026-12-19",
    );
    expect(deletionDay.metrics).toMatchObject({
      productionPairs: 0,
      yarnIssuedGrams: 0,
      yarnReceivedGrams: 0,
    });
    expect(
      deletionDay.sections.find((s) => s.id === "yarn")!.totals[
        "دلتا خصم العهدة خلال الفترة (جم)"
      ],
    ).toBe(0);
  });
});
