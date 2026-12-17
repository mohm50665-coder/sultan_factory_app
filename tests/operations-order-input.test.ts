import { describe, expect, it } from "vitest";
import { applyCommand } from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpData,
} from "../shared/operations-model";
import {
  orderReceiptAt,
  orderReceiptParts,
  validateOrderReceiptAt,
} from "../shared/operations-order-input";
import { buildOperationsReport } from "../shared/operations-reports";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const actor: OpActor = {
  id: 1,
  name: "مدير اختبار",
  role: "admin",
  isActive: 1,
};
const now = new Date("2026-12-17T13:00:00.000Z");
const design = {
  key: "private/operations/1/order-design.pdf",
  name: "تصميم.pdf",
  mime: "application/pdf",
};
function data(overrides: OpData = {}): OpData {
  return {
    name: "منتج",
    size: "M",
    color: "أبيض",
    pairs: 36,
    type: "رياضي",
    source: "warehouse",
    orderKind: "sample",
    customer: { name: "عميل طالب الإنتاج", phone: "0500000000" },
    dueAt: orderReceiptAt("2026-12-22", "14:30"),
    signature,
    attachments: [design],
    ...overrides,
  };
}
const save = (overrides: OpData = {}, action = "order.submit") =>
  applyCommand(
    EMPTY_OP_STATE(),
    { key: "input-check", action, data: data(overrides) },
    actor,
    now,
    { productionReceiverId: 2 },
  );

describe("requested receipt date and time", () => {
  it.each([
    ["2026-12-22", "14:30", "2026-12-22T11:30:00.000Z"],
    ["2026-12-22", "00:00", "2026-12-21T21:00:00.000Z"],
    ["2028-02-29", "23:59", "2028-02-29T20:59:00.000Z"],
  ])("keeps %s %s as the chosen Riyadh civil time", (date, time, expected) => {
    expect(orderReceiptAt(date, time)).toBe(expected);
    expect(orderReceiptParts(expected)).toEqual({ date, time });
  });
  it.each([
    ["2026-02-29", "10:00"],
    ["2026-02-30", "10:00"],
    ["2026-13-01", "10:00"],
    ["", "10:00"],
    ["2026-12-22", ""],
    ["2026-12-22", "24:00"],
    ["2026-12-22", "12:60"],
  ])("rejects impossible or missing selection %s %s", (date, time) =>
    expect(() => orderReceiptAt(date, time)).toThrow(),
  );
  it.each([
    "2026-12-22",
    "2026-12-22T14:30",
    "2026-02-30T14:30:00Z",
    "2026-12-22T24:00:00Z",
    "2026-12-22T12:61:00Z",
    "",
  ])(
    "rejects API receipt without a valid explicit clock and timezone: %s",
    (value) => expect(() => validateOrderReceiptAt(value)).toThrow(),
  );
  it("preserves old date-only input without guessing a clock or using the action date", () => {
    expect(orderReceiptParts("2026-12-22")).toEqual({
      date: "2026-12-22",
      time: "",
    });
    expect(orderReceiptParts(undefined)).toEqual({ date: "", time: "" });
    expect(orderReceiptParts("invalid")).toEqual({ date: "", time: "" });
  });
});

describe("production order required customer and design", () => {
  it.each(["order.save", "order.submit"])(
    "saves %s with the chosen customer, PDF and receipt and no duration",
    (action) => {
      const result = save({}, action);
      expect(result.record?.data).toMatchObject({
        customer: data().customer,
        dueAt: "2026-12-22T11:30:00.000Z",
        attachments: [design],
      });
      expect(result.record?.data.durationHours).toBeUndefined();
      expect(result.record?.createdAt).toBe(now.toISOString());
      expect(result.state.movements).toEqual([]);
    },
  );
  it.each([
    undefined,
    {},
    { name: "", phone: "0500000000" },
    { name: "عميل", phone: "" },
  ])(
    "rejects missing requester data even for the warehouse source: %j",
    (customer) => expect(() => save({ customer })).toThrow(),
  );
  it.each([undefined, [], [{ key: "https://example.invalid/design.pdf" }]])(
    "rejects missing or public design attachment: %j",
    (attachments) => expect(() => save({ attachments })).toThrow(),
  );
  it.each(["image/png", "image/jpeg", "image/webp", "application/pdf"])(
    "keeps uploaded design metadata for supported %s",
    (mime) => {
      expect(
        save({ attachments: [{ ...design, mime }] }).record?.data.attachments[0]
          .mime,
      ).toBe(mime);
    },
  );
  it("cannot partially save when required data are invalid", () => {
    const state = EMPTY_OP_STATE();
    expect(() =>
      applyCommand(
        state,
        {
          key: "failed",
          action: "order.submit",
          data: data({ attachments: [] }),
        },
        actor,
        now,
        { productionReceiverId: 2 },
      ),
    ).toThrow();
    expect(state).toEqual(EMPTY_OP_STATE());
  });
  it("preserves legacy duration only for backward-compatible callers, not as a required field", () => {
    expect(save({ durationHours: 48 }).record?.data.durationHours).toBe(48);
    const original = save().record!;
    const initial = save().state;
    const changed = applyCommand(
      initial,
      {
        key: "edit-order",
        action: "order.submit",
        id: original.id,
        version: original.version,
        data: data({ dueAt: orderReceiptAt("2026-12-23", "09:15") }),
      },
      actor,
      now,
      { productionReceiverId: 2 },
    );
    expect(changed.record?.reference).toBe(original.reference);
    expect(changed.record?.createdAt).toBe(original.createdAt);
    expect(changed.record?.data.dueAt).toBe("2026-12-23T06:15:00.000Z");
  });
  it("retains requester and receipt in the period report without using the receipt as the action date", () => {
    const result = save();
    const report = buildOperationsReport(
      result.state,
      "2026-12-17",
      "2026-12-17",
    );
    const orders = report.sections.find((s) => s.id === "orders")!;
    expect(orders.rows).toHaveLength(1);
    expect(orders.rows[0].values["العميل طالب الإنتاج"]).toBe(
      "عميل طالب الإنتاج",
    );
    expect(orders.rows[0].values["جوال العميل"]).toBe("0500000000");
    expect(orders.rows[0].values["موعد الاستلام المطلوب"]).toBeTruthy();
    const future = buildOperationsReport(
      result.state,
      "2026-12-22",
      "2026-12-22",
    );
    expect(future.sections.find((s) => s.id === "orders")!.rows).toHaveLength(
      0,
    );
  });
});

describe("sales shortage production receipt and design", () => {
  function shortage(attachments: unknown = [], overrides: OpData = {}) {
    const state = EMPTY_OP_STATE();
    state.records.push({
      id: "sales-input-test",
      kind: "sales_order",
      reference: "SALE-TEST-1",
      status: "approved",
      version: 1,
      ownerId: actor.id,
      assigneeId: actor.id,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      data: {
        customer: data().customer,
        attachments,
        signature,
        lines: [
          {
            name: "منتج",
            size: "M",
            color: "أبيض",
            barcode: "TEST-L",
            grade: "first",
            pairs: 36,
            deliveredPairs: 0,
          },
        ],
      },
    });
    return applyCommand(
      state,
      {
        key: "sales-production-input",
        action: "sales.toProduction",
        id: "sales-input-test",
        version: 1,
        data: {
          index: 0,
          pairs: 12,
          type: "رياضي",
          dueAt: orderReceiptAt("2026-12-22", "14:30"),
          signature,
          ...overrides,
        },
      },
      actor,
      now,
    );
  }
  it("requires a real design when the sales order has none", () =>
    expect(() => shortage()).toThrow("المرفقات"));
  it("inherits the original sales customer's design and selected receipt without inventing duration", () => {
    const result = shortage([design]);
    const order = result.state.records.find(
      (record) => record.kind === "production_order",
    )!;
    expect(order.data).toMatchObject({
      attachments: [design],
      customer: data().customer,
      dueAt: "2026-12-22T11:30:00.000Z",
      salesOrderId: "sales-input-test",
    });
    expect(order.data.durationHours).toBeUndefined();
    expect(result.state.movements).toEqual([]);
  });
  it("accepts a newly uploaded design for the shortage", () => {
    const result = shortage([], { attachments: [design] });
    expect(
      result.state.records.find((record) => record.kind === "production_order")!
        .data.attachments,
    ).toEqual([design]);
  });
  it("does not replace the chosen time with an invented end-of-day clock", () =>
    expect(() => shortage([design], { dueAt: "2026-12-22" })).toThrow(
      "الاستلام",
    ));
  it("does not accept an explicitly removed design even when the sales order had one", () =>
    expect(() => shortage([design], { attachments: [] })).toThrow("المرفقات"));
});
