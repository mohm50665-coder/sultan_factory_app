import { describe, expect, it } from "vitest";
import { applyCommand, visibleState } from "../shared/operations-engine";
import {
  MAX_MATERIAL_REQUEST_LINES,
  MATERIAL_UNITS,
  MATERIALS_REQUEST_TERMS,
  materialsDeadline,
} from "../shared/operations-materials";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpCommand,
  type OpData,
  type OpRecord,
  type OpState,
} from "../shared/operations-model";
import { recordAdminPolicy } from "../shared/operations-admin-lifecycle";
import { operationsCommandSchema } from "../server/operations-router";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "أدمن", role: "admin", isActive: 1 };
const production: OpActor = {
  id: 2,
  name: "مدير إنتاج",
  role: "manager",
  department: "production",
  isActive: 1,
};
const warehouse: OpActor = {
  id: 3,
  name: "مدير مستودعات",
  role: "supervisor",
  department: "المستودعات",
  isActive: 1,
};
const staff = [admin, production, warehouse];
const now = new Date("2026-12-20T15:00:00.123Z");
const notes = "الملاحظات والإجراءات الفعلية";
const line = {
  name: "قطن",
  number: "001",
  color: "أبيض",
  colorNumber: "00A",
  grams: 1,
};
const raw = { name: "عبوة", number: "002", quantity: 2, unit: "حبة" };
const shortageDueAt = "2027-01-04T16:00:00+03:00";
function fixture(overrides: OpData = {}, people = staff) {
  let state = EMPTY_OP_STATE(),
    sequence = 0;
  state.revision = 1;
  const order: OpRecord = {
    id: "op-1-1",
    kind: "production_order",
    reference: "PRODUCTION_ORDER-000001",
    ownerId: 1,
    assigneeId: 2,
    status: "sent",
    version: 2,
    createdAt: "2026-12-18T10:00:00.001Z",
    updatedAt: now.toISOString(),
    data: {
      name: "منتج أصلي",
      size: "M",
      color: "أبيض",
      colorNumber: "0012",
      pairs: 36,
      type: "رياضي",
      productSnapshot: { name: "منتج أصلي", version: 1 },
      sendCount: 1,
      sentAt: now.toISOString(),
      receivedAt: now.toISOString(),
      receivedBy: 2,
      receivedSendCount: 1,
      ...overrides,
    },
  };
  state.records.push(order);
  const current = (row: OpRecord) =>
    state.records.find((r) => r.id === row.id)!;
  const run = (
    action: string,
    data: OpData = {},
    row?: OpRecord,
    actor = production,
    at = now,
  ) => {
    const result = applyCommand(
      state,
      {
        key: `materials-${++sequence}`,
        action,
        data,
        ...(row ? { id: row.id, version: current(row).version } : {}),
      },
      actor,
      at,
      { staff: people },
    );
    state = result.state;
    return result.record!;
  };
  return {
    order,
    current,
    run,
    get state() {
      return state;
    },
    submit: (data: OpData = {}) =>
      run("yarn.submit", {
        productionOrderId: order.id,
        warehouseManagerId: 3,
        lines: [line],
        materials: [raw],
        notes,
        signature,
        ...data,
      }),
    ready: (data: OpData = {}) => {
      const row = run("yarn.submit", {
        productionOrderId: order.id,
        warehouseManagerId: 3,
        lines: [line],
        materials: [raw],
        notes,
        signature,
        ...data,
      });
      return run("yarn.warehouseReceive", { notes, signature }, row, warehouse);
    },
  };
}

describe("materials working-hour contract", () => {
  it("exports the agreed constants only", () => {
    expect(MAX_MATERIAL_REQUEST_LINES).toBe(15);
    expect(MATERIAL_UNITS).toEqual(["حبة", "كرتون", "جالون", "أخرى"]);
    expect(MATERIALS_REQUEST_TERMS).toHaveLength(2);
  });
  it.each([
    ["2026-12-20T18:00:00+03:00", "2026-12-21T17:00:00+03:00"],
    ["2026-12-24T18:00:00+03:00", "2026-12-27T17:00:00+03:00"],
    ["2026-12-25T23:44:01+03:00", "2026-12-27T18:00:00+03:00"],
    ["2026-12-26T15:00:00+03:00", "2026-12-27T18:00:00+03:00"],
    ["2026-12-20T10:00:00+03:00", "2026-12-20T18:00:00+03:00"],
    ["2026-12-20T09:59:59.999+03:00", "2026-12-20T18:00:00+03:00"],
    ["2026-12-20T11:00:00+03:00", "2026-12-20T19:00:00+03:00"],
    ["2026-12-20T19:00:00+03:00", "2026-12-21T18:00:00+03:00"],
    ["2026-12-20T18:00:00.123+03:00", "2026-12-21T17:00:00.123+03:00"],
    ["2026-12-24T18:59:59.999+03:00", "2026-12-27T17:59:59.999+03:00"],
  ])("counts only Riyadh working windows from %s", (input, output) => {
    expect(materialsDeadline(input)).toBe(new Date(output).toISOString());
    expect(materialsDeadline(new Date(input))).toBe(
      new Date(output).toISOString(),
    );
  });
  it("is process-timezone independent and rejects invalid inputs", () => {
    const saved = process.env.TZ;
    try {
      for (const zone of [
        "UTC",
        "Asia/Riyadh",
        "America/Los_Angeles",
        "Asia/Tokyo",
      ]) {
        process.env.TZ = zone;
        expect(materialsDeadline(now)).toBe("2026-12-21T14:00:00.123Z");
      }
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
    for (const value of ["", "invalid", new Date(NaN)])
      expect(() => materialsDeadline(value)).toThrow();
  });
});

describe("materials request v2 reducer", () => {
  it("submits atomically using server order/staff identity and optional real private attachments", () => {
    const h = fixture(),
      row = h.submit({
        name: "مزور",
        productionManagerName: "مزور",
        warehouseManagerName: "مزور",
        sentAt: "fake",
        supplyDeadlineAt: "fake",
      });
    expect(row).toMatchObject({
      status: "sent",
      assigneeId: 3,
      data: {
        materialsWorkflowVersion: 2,
        name: "منتج أصلي",
        pairs: 36,
        productionManagerId: 2,
        productionManagerName: production.name,
        warehouseManagerName: warehouse.name,
        orderNumber: h.order.reference,
        orderDate: h.order.createdAt,
        requestNotes: notes,
        sentAt: now.toISOString(),
        supplyDeadlineAt: "2026-12-21T14:00:00.123Z",
        responseCount: 0,
        receivedResponseCount: 0,
      },
    });
    expect(row.data.lines[0]).toEqual({
      ...line,
      issuedGrams: 0,
      receivedGrams: 0,
    });
    expect(h.state.events).toHaveLength(1);
    expect(h.state.movements).toEqual([]);
  });
  it.each(["yarn.save", "yarn.submit", "yarn.send", "yarn.warehouseReceive"])(
    "RPC accepts %s",
    (action) => {
      expect(
        operationsCommandSchema.safeParse({
          key: "valid",
          action,
          data: { notes, signature },
        }).success,
      ).toBe(true);
    },
  );
  it("allows raw-only, yarn-only and exactly 15 total items without auto color-number", () => {
    const h = fixture();
    const noColor = { ...line, colorNumber: undefined };
    expect(
      h.submit({ lines: [noColor], materials: [] }).data.lines[0].colorNumber,
    ).toBeUndefined();
    expect(h.submit({ lines: [], materials: [raw] }).data.lines).toEqual([]);
    expect(
      h.submit({
        lines: Array.from({ length: 7 }, () => line),
        materials: Array.from({ length: 8 }, () => raw),
      }).data.materials,
    ).toHaveLength(8);
    expect(
      h.submit({
        lines: [],
        materials: [{ ...raw, unit: "أخرى", otherUnit: "متر" }],
      }).data.materials[0].otherUnit,
    ).toBe("متر");
  });
  it.each([
    { lines: [], materials: [] },
    {
      lines: Array.from({ length: 8 }, () => line),
      materials: Array.from({ length: 8 }, () => raw),
    },
    { lines: [{}] },
    { lines: [{ ...line, grams: 0 }] },
    { materials: [{ ...raw, quantity: -1 }] },
    { lines: [{ ...line, grams: 0.0001 }] },
    { materials: [{ ...raw, quantity: NaN }] },
    { lines: [{ ...line, colorNumber: 12 }] },
    { lines: [{ ...line, color: "" }] },
    { materials: [{ ...raw, unit: "kg" }] },
    { materials: [{ ...raw, unit: "أخرى" }] },
    { notes: "" },
    { notes: "أ".repeat(4001) },
    { signature: "unsafe" },
    { warehouseManagerId: undefined },
    { productionOrderId: undefined },
    { attachments: ["https://public.example/a.png"] },
  ])("rejects invalid new save without changing input: %j", (data) => {
    const h = fixture(),
      before = structuredClone(h.state);
    expect(() => h.submit(data)).toThrow();
    expect(h.state).toEqual(before);
  });
  it("prevents old save/send bypasses, requires current receipt, and blocks unassigned or disabled managers", () => {
    for (const action of ["yarn.save", "yarn.submit"]) {
      const h = fixture();
      expect(() =>
        h.run(action, { lines: [line], notes, signature }),
      ).toThrow();
      expect(h.state.records).toHaveLength(1);
    }
    for (const change of [{ receivedAt: undefined }, { receivedSendCount: 0 }])
      expect(() => fixture(change).submit()).toThrow();
    for (const person of [
      { ...production, id: 9 },
      admin,
      { ...production, role: "user" },
      { ...production, isActive: 0 },
    ]) {
      const h = fixture();
      expect(() =>
        h.run(
          "yarn.submit",
          {
            productionOrderId: h.order.id,
            warehouseManagerId: 3,
            lines: [line],
            notes,
            signature,
          },
          undefined,
          person,
        ),
      ).toThrow();
    }
    for (const person of [
      { ...warehouse, isActive: 0 },
      { ...warehouse, role: "user" },
      {
        ...warehouse,
        toolPermissions: { operations_configured: true, orders: false },
      },
    ])
      expect(() => fixture({}, [admin, production, person]).submit()).toThrow();
    const h = fixture(),
      draft = h.run("yarn.save", {
        productionOrderId: h.order.id,
        warehouseManagerId: 3,
        lines: [line],
        notes,
        signature,
      });
    expect(draft.status).toBe("draft");
    expect(() => h.run("yarn.send", { signature }, draft)).toThrow();
    expect(h.run("yarn.send", { notes, signature }, draft).status).toBe("sent");
  });
  it("preserves the original deadline, notes, sender and send count on resend", () => {
    const h = fixture(),
      row = h.submit(),
      before = structuredClone(row.data);
    const resent = h.run(
      "yarn.send",
      { notes: "تذكير", signature },
      row,
      production,
      new Date("2026-12-21T11:00:00Z"),
    );
    for (const key of [
      "sentAt",
      "sentBy",
      "sentByName",
      "sendCount",
      "requestNotes",
      "supplyDeadlineAt",
    ])
      expect(resent.data[key]).toEqual(before[key]);
    expect(resent.data.resendNotes).toBe("تذكير");
    expect(() =>
      h.run("yarn.send", { notes, signature, lines: [line] }, row),
    ).toThrow();
  });
  it("requires initial assigned warehouse receipt before issue and prevents admin impersonation", () => {
    const h = fixture(),
      row = h.submit();
    expect(() =>
      h.run("yarn.issue", { mode: "full", notes, signature }, row, warehouse),
    ).toThrow();
    for (const actor of [
      admin,
      { ...warehouse, id: 9 },
      { ...warehouse, role: "user" },
    ])
      expect(() =>
        h.run("yarn.warehouseReceive", { notes, signature }, row, actor),
      ).toThrow();
    expect(() =>
      h.run("yarn.warehouseReceive", { signature }, row, warehouse),
    ).toThrow();
    const receipt = h.run(
      "yarn.warehouseReceive",
      { notes, signature },
      row,
      warehouse,
    );
    expect(receipt.status).toBe("warehouse_received");
    expect(recordAdminPolicy(h.state, receipt).hasEffects).toBe(false);
    expect(recordAdminPolicy(h.state, receipt).canDelete).toBe(true);
    expect(() =>
      h.run("yarn.warehouseReceive", { notes, signature }, row, warehouse),
    ).toThrow();
  });
  it("keeps a zero-availability response, one purchase, mandatory future promise and per-round acknowledgement", () => {
    const h = fixture(),
      row = h.ready();
    const partial = {
      mode: "partial",
      lines: [{ index: 0, issuedGrams: 0 }],
      materials: [{ index: 0, issuedQuantity: 0 }],
      notes,
      signature,
      shortageDueAt,
    };
    for (const due of [
      undefined,
      "2027-01-04",
      "2027-02-30T10:00:00Z",
      "2020-01-01T10:00:00Z",
      "2027-01-04T10:00:00",
    ])
      expect(() =>
        h.run("yarn.issue", { ...partial, shortageDueAt: due }, row, warehouse),
      ).toThrow();
    const issued = h.run("yarn.issue", partial, row, warehouse);
    expect(issued).toMatchObject({
      status: "partial",
      assigneeId: 2,
      data: {
        responseCount: 1,
        receivedResponseCount: 0,
        lastResponse: {
          lines: [{ issuedGrams: 0 }],
          materials: [{ issuedQuantity: 0 }],
        },
      },
    });
    expect(recordAdminPolicy(h.state, issued).canDelete).toBe(false);
    expect(() => h.run("yarn.issue", partial, row, warehouse)).toThrow();
    expect(() =>
      h.run("yarn.receive", { notes, signature }, row, admin),
    ).toThrow();
    const received = h.run("yarn.receive", { notes, signature }, row);
    expect(received).toMatchObject({
      status: "partial",
      assigneeId: 3,
      data: { receivedGrams: 0, receivedResponseCount: 1 },
    });
    expect(() => h.run("yarn.receive", { notes, signature }, row)).toThrow();
    const purchaseId = received.data.purchaseRequestId;
    h.run("yarn.issue", { mode: "full", notes, signature }, row, warehouse);
    const completed = h.run("yarn.receive", { notes, signature }, row);
    expect(completed.status).toBe("received");
    expect(completed.data.receivedResponseCount).toBe(2);
    expect(completed.data.materials[0].receivedQuantity).toBe(2);
    expect(completed.data.receivedGrams).toBe(1);
    expect(
      h.state.records.filter((r) => r.kind === "purchase_request"),
    ).toHaveLength(1);
    expect(h.state.records.find((r) => r.id === purchaseId)).toMatchObject({
      status: "fulfilled",
      data: { lines: [], materials: [], preparedBy: 3, signature },
    });
    expect(
      h.state.events
        .filter((e) => e.recordId === row.id && e.action === "yarn.issue")
        .map((e) => e.snapshot.lastResponse.responseCount),
    ).toEqual([1, 2]);
    expect(h.state.movements).toEqual([]);
  });
  it("applies exact thousandth deltas without drift and verifies full and partial modes", () => {
    const h = fixture(),
      row = h.ready({
        lines: [{ ...line, grams: 0.3 }],
        materials: [{ ...raw, quantity: 0.3 }],
      });
    for (const delta of [0.1, 0.1, 0.1]) {
      const full = h.current(row).data.responseCount === 2;
      h.run(
        "yarn.issue",
        {
          mode: full ? "full" : "partial",
          lines: [{ index: 0, issuedGrams: delta }],
          materials: [{ index: 0, issuedQuantity: delta }],
          shortageDueAt,
          notes,
          signature,
        },
        row,
        warehouse,
      );
      h.run("yarn.receive", { notes, signature }, row);
    }
    expect(h.current(row).data.lines[0]).toMatchObject({
      grams: 0.3,
      issuedGrams: 0.3,
      receivedGrams: 0.3,
    });
    expect(h.current(row).status).toBe("received");
    const other = fixture(),
      pending = other.ready();
    for (const data of [
      {
        mode: "full",
        lines: [{ index: 0, issuedGrams: 0 }],
        materials: [{ index: 0, issuedQuantity: 2 }],
      },
      {
        mode: "partial",
        lines: [{ index: 0, issuedGrams: 1 }],
        materials: [{ index: 0, issuedQuantity: 2 }],
        shortageDueAt,
      },
      {
        mode: "partial",
        lines: [{ index: 1, issuedGrams: 0 }],
        materials: [{ index: 0, issuedQuantity: 0 }],
        shortageDueAt,
      },
    ])
      expect(() =>
        other.run(
          "yarn.issue",
          { notes, signature, ...data },
          pending,
          warehouse,
        ),
      ).toThrow();
  });
  it("accepts raw-only receipt for linked batch start even when no grams were issued", () => {
    const h = fixture(),
      row = h.ready({ lines: [], materials: [raw] });
    h.run("yarn.issue", { mode: "full", notes, signature }, row, warehouse);
    const machine = h.run("machine.save", { name: "M" }, undefined, production),
      shift = h.run("shift.save", { name: "S" }, undefined, production);
    const data = {
      orderId: h.order.id,
      machineId: machine.id,
      shiftId: shift.id,
      yarnRequestId: row.id,
      signature,
    };
    expect(() => h.run("batch.start", data)).toThrow();
    h.run("yarn.receive", { notes, signature }, row);
    expect(h.run("batch.start", data).data.orderId).toBe(h.order.id);
  });
  it("retains signed snapshots, protects correction and disabled ancestors, and keeps idempotency/stale conflict", () => {
    const h = fixture(),
      row = h.ready();
    h.run("yarn.issue", { mode: "full", notes, signature }, row, warehouse);
    const before = structuredClone(h.state);
    expect(() =>
      h.run(
        "record.correct",
        {
          mode: "replace",
          reason: "لا يمسح المواد",
          replacement: { lines: [line] },
          signature,
        },
        row,
        admin,
      ),
    ).toThrow();
    expect(h.state).toEqual(before);
    const command = h.state.events.find(
      (e) => e.recordId === row.id && e.action === "yarn.submit",
    )!.snapshot._command as OpCommand;
    expect(
      applyCommand(h.state, command, production, now, { staff }).idempotent,
    ).toBe(true);
    expect(() =>
      applyCommand(
        h.state,
        { ...command, key: "stale", id: row.id, version: 1 },
        production,
        now,
        { staff },
      ),
    ).toThrow();
    h.run("record.disable", { reason: "إيقاف", signature }, h.order, admin);
    expect(() => h.run("yarn.receive", { notes, signature }, row)).toThrow(
      h.order.reference,
    );
    expect(
      visibleState(h.state, warehouse).records.some((r) => r.id === row.id),
    ).toBe(true);
    expect(
      h.state.events.find((e) => e.action === "yarn.issue")!.signature,
    ).toBe(signature);
  });
  it("preserves legacy records verbatim on reads and refuses oversized amend without truncation", () => {
    const h = fixture();
    const legacy: OpRecord = {
      ...h.order,
      id: "op-2-1",
      kind: "yarn_request",
      status: "partial",
      data: {
        lines: Array.from({ length: 16 }, () => ({
          ...line,
          issuedGrams: 0.5,
        })),
        materials: [raw],
        rawNotes: "قديم",
        receivedGrams: 0,
      },
    };
    const state: OpState = {
      ...h.state,
      records: [...h.state.records, legacy],
    };
    expect(
      visibleState(state, admin).records.find((r) => r.id === legacy.id)!.data,
    ).toEqual(legacy.data);
    expect(() =>
      applyCommand(
        state,
        {
          key: "legacy-correct",
          action: "record.correct",
          id: legacy.id,
          version: legacy.version,
          data: {
            mode: "replace",
            reason: "تصحيح",
            signature,
            replacement: { lines: legacy.data.lines },
          },
        },
        admin,
        now,
        { staff },
      ),
    ).toThrow();
    expect(state.records.at(-1)!.data.lines).toHaveLength(16);
  });
});
