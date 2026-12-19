import { describe, expect, it } from "vitest";
import {
  EMPTY_OP_STATE,
  type OpData,
  type OpEvent,
  type OpRecord,
  type OpSnapshot,
} from "../shared/operations-model";
import {
  buildProductionOrderTimeline,
  currentProductionOrderReceipt,
  orderLifecycleStatusLabel,
  orderTimelineDecisionValues,
} from "../shared/operations-order-timeline";
import { dailyActivityEntries } from "../shared/operations-home-activity";
import {
  buildProductionDetailReport,
  renderProductionDetailReportHtml,
} from "../shared/operations-production-detail-report";

const at = "2026-12-19T10:00:00.000Z";
const signature = "data:image/png;base64,c2ln";
const base: OpData = {
  approvalWorkflowVersion: 1,
  approvalManagerId: 3,
  productionAssigneeId: 2,
  approvalCycle: 2,
  orderNumber: "PO-REVIEW",
  orderDate: at,
  name: "جورب",
  size: "M",
  color: "أبيض",
  colorNumber: "001",
  pairs: 24,
};
function order(data: OpData = {}, status = "pending_approval"): OpRecord {
  return {
    id: "approval-order",
    reference: "PO-REVIEW",
    kind: "production_order",
    ownerId: 1,
    assigneeId: 3,
    status,
    version: 4,
    createdAt: at,
    updatedAt: at,
    data: { ...base, ...data },
  };
}
function event(action: string, data: OpData = {}, version = 4): OpEvent {
  return {
    id: `event-${action}-${version}`,
    key: `key-${action}-${version}`,
    recordId: "approval-order",
    recordKind: "production_order",
    action,
    actorId: 3,
    actorName: "مدير التسويق",
    at,
    version,
    signature,
    snapshot: { ...base, ...data },
  };
}
function snapshot(record: OpRecord, events: OpEvent[]): OpSnapshot {
  return {
    ...EMPTY_OP_STATE(),
    records: [record],
    events,
    permissions: ["orders"],
    staff: [],
    serverTime: at,
  };
}

describe("marketing approval report and immutable history", () => {
  it("names a new submission as marketing review rather than a production dispatch", () => {
    const state = snapshot(order(), [event("order.submit")]);
    const [row] = buildProductionOrderTimeline(state);
    expect(row.actionLabel).toContain("التسويق والمبيعات للتعميد");
    expect(row.decisionValues["جهة الإرسال"]).toBe(
      "مدير التسويق والمبيعات للتعميد",
    );
    expect(row.decisionValues["وقت الإرسال للتعميد"]).toBe(at);
    expect(row.decisionValues["وقت التعميد"]).toBeNull();
    expect(currentProductionOrderReceipt(state, state.records[0])).toBeNull();
  });
  it("keeps the historical direct-send label when no workflow marker exists", () => {
    const r = order();
    delete r.data.approvalWorkflowVersion;
    const e = event("order.submit");
    delete e.snapshot.approvalWorkflowVersion;
    const [row] = buildProductionOrderTimeline(snapshot(r, [e]));
    expect(row.actionLabel).toBe("إرسال أمر الإنتاج إلى المدير");
    expect(row.decisionValues["وقت الإرسال للتعميد"]).toBeNull();
  });
  it("prints the approving actor, version and notes only on that approval event", () => {
    const approved = event("order.approve", {
      approvedVersion: 3,
      approvalNotes: "المواصفات مكتملة",
    });
    const values = orderTimelineDecisionValues(approved);
    expect(values["إصدار الأمر المعتمد"]).toBe(3);
    expect(values["مسؤول التعميد"]).toBe("مدير التسويق");
    expect(values["ملاحظات التعميد"]).toBe("المواصفات مكتملة");
    expect(values["جهة الإرسال"]).toBe("مدير الإنتاج بعد التعميد");
    expect(
      orderTimelineDecisionValues(event("order.receive", approved.snapshot))[
        "ملاحظات التعميد"
      ],
    ).toBeNull();
  });
  it("reads rejected reason from its immutable snapshot, never a newer record", () => {
    const rejected = event("order.reject", {
      approvalReturnReason: "اللون غير مطابق",
      approvalReturnNotes: "إرفاق التصميم",
    });
    const state = snapshot(
      order({ approvalReturnReason: "سبب مستقبلي" }, "sent"),
      [rejected],
    );
    const [row] = buildProductionOrderTimeline(state);
    expect(row.actionLabel).toContain("رفض التسويق");
    expect(row.decisionValues["سبب رفض التسويق والمبيعات"]).toBe(
      "اللون غير مطابق",
    );
    expect(JSON.stringify(row)).not.toContain("سبب مستقبلي");
    expect(
      orderTimelineDecisionValues(event("order.send", rejected.snapshot))[
        "سبب رفض التسويق والمبيعات"
      ],
    ).toBeNull();
  });
  it("distinguishes the pending and rejected statuses without creating production or money", () => {
    expect(orderLifecycleStatusLabel("pending_approval")).toContain(
      "بانتظار تعميد",
    );
    expect(orderLifecycleStatusLabel("approval_returned")).toContain(
      "دون تنفيذ",
    );
    const state = snapshot(order({}, "approval_returned"), [
      event("order.reject"),
    ]);
    const before = structuredClone(state);
    buildProductionOrderTimeline(state);
    dailyActivityEntries(state, "2026-12-19");
    expect(state).toEqual(before);
    expect(state.movements).toHaveLength(0);
  });
  it("invalidates a stale receipt after a later approval/rejection event", () => {
    const r = order(
      { receivedAt: at, receivedSendCount: 1, sendCount: 1 },
      "sent",
    );
    const receive = event("order.receive", r.data, 2);
    const state = snapshot(r, [receive, event("order.approve", r.data, 3)]);
    expect(currentProductionOrderReceipt(state, r)).toBeNull();
    state.events[1] = event("order.reject", r.data, 3);
    expect(currentProductionOrderReceipt(state, r)).toBeNull();
  });
  it("shows approval and rejection in home activity without carrying stale reason into receipt", () => {
    const e = event("order.reject", {
      approvalReturnReason: "راجع المقاس",
      approvalReturnNotes: "ملف التصميم",
    });
    const r = order();
    const rows = dailyActivityEntries(
      snapshot(r, [e, event("order.receive", e.snapshot, 5)]),
      "2026-12-19",
    );
    const rejected = rows.find((row) => row.event.action === "order.reject")!;
    expect(rejected.fields).toContainEqual({
      label: "سبب رفض التسويق والمبيعات",
      value: "راجع المقاس",
    });
    const receipt = rows.find((row) => row.event.action === "order.receive")!;
    expect(
      receipt.fields.some(
        (field) => field.label === "سبب رفض التسويق والمبيعات",
      ),
    ).toBe(false);
    const [submitted] = dailyActivityEntries(
      snapshot(r, [event("order.submit")]),
      "2026-12-19",
    );
    expect(submitted.title).toContain("التسويق والمبيعات للتعميد");
  });
  it("includes both review decisions in compact history with escaped reasons and no repetition", () => {
    const rejection = event(
      "order.reject",
      {
        approvalReturnReason: "راجع <المقاس>",
        approvalReturnNotes: "ارفق التصميم",
      },
      2,
    );
    const approval = event(
      "order.approve",
      { approvalNotes: "اكتملت المواصفات" },
      4,
    );
    const r = order({}, "sent");
    const report = buildProductionDetailReport(
      snapshot(r, [rejection, approval]),
      r,
    );
    const html = renderProductionDetailReportHtml(report);
    expect(html).toContain("رفض التسويق والمبيعات");
    expect(html).toContain("اكتملت المواصفات");
    expect(html).toContain("راجع &lt;المقاس&gt;");
    expect(html).not.toContain("راجع <المقاس>");
    expect(report.events).toHaveLength(2);
    expect(
      report.events
        .find((row) => row.id === approval.id)!
        .notes.some((note) => note.value.includes("راجع")),
    ).toBe(false);
  });
});
