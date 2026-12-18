import { describe, expect, it } from "vitest";
import { applyCommand } from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpData,
} from "../shared/operations-model";
import {
  ORDER_SIZE_OPTIONS,
  orderSizeOptions,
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
    yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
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
  it.each(["order.save", "order.submit"])(
    "accepts three-field custom customer without commercial or email requirements: %s",
    (action) => {
      const chosen = {
        name: "شركة العميل",
        responsible: "مسؤول العميل",
        phone: "0500000000",
      };
      const result = save({ source: "custom", customer: chosen }, action);
      expect(result.record?.data.customer).toEqual(chosen);
      expect(result.state.events[0].snapshot.customer).toEqual(chosen);
      const orders = buildOperationsReport(
        result.state,
        "2026-12-17",
        "2026-12-17",
      ).sections.find((section) => section.id === "orders")!;
      expect(orders.columns).toContain("الشخص المسؤول");
      expect(orders.rows[0].values["الشخص المسؤول"]).toBe(chosen.responsible);
    },
  );
  it.each(["warehouse", "representative", "custom"])(
    "stores only requested customer fields for %s",
    (source) => {
      const chosen = {
        name: "عميل",
        responsible: "مسؤول",
        phone: "0500000000",
      };
      const result = save({
        source,
        customer: {
          ...chosen,
          commercialName: "محذوف",
          registration: "123",
          taxNumber: "456",
          email: "not-an-email",
        },
      });
      expect(result.record?.data.customer).toEqual(chosen);
    },
  );
  it("keeps historical audit data while pruning removed customer fields on an explicit edit", () => {
    const original = save();
    const legacy = {
      ...data().customer,
      responsible: "مسؤول قديم",
      registration: "قديم",
      email: "old@example.com",
    };
    original.state.records.find(
      (record) => record.id === original.record!.id,
    )!.data.customer = { ...legacy };
    original.state.events[0].snapshot.customer = { ...legacy };
    const updated = applyCommand(
      original.state,
      {
        key: "customer-edit",
        action: "order.submit",
        id: original.record!.id,
        version: original.record!.version,
        data: { signature },
      },
      actor,
      now,
      { productionReceiverId: 2 },
    );
    expect(updated.record?.data.customer).toEqual({
      name: legacy.name,
      responsible: legacy.responsible,
      phone: legacy.phone,
    });
    expect(updated.state.events[0].snapshot.customer).toEqual(legacy);
    expect(updated.record?.reference).toBe(original.record?.reference);
    expect(updated.record?.createdAt).toBe(original.record?.createdAt);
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
  function shortage(
    attachments: unknown = [],
    overrides: OpData = {},
    sourceCustomer: OpData = data().customer,
  ) {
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
        customer: sourceCustomer,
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
  it("restricts only the generated production order and leaves the sales customer unchanged", () => {
    const chosen = {
      ...data().customer,
      responsible: "مسؤول",
      registration: "123",
      taxNumber: "456",
      email: "customer@example.com",
    };
    const result = shortage([design], {}, chosen);
    expect(
      result.state.records.find((record) => record.kind === "production_order")
        ?.data.customer,
    ).toEqual({
      name: chosen.name,
      responsible: chosen.responsible,
      phone: chosen.phone,
    });
    expect(
      result.state.records.find((record) => record.kind === "sales_order")?.data
        .customer,
    ).toEqual(chosen);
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

describe("order composition server validation", () => {
  it.each(["order.save", "order.submit"])(
    "stores normalized proportions and derives specifications for %s",
    (action) => {
      const result = save(
        {
          yarnComposition: [
            { name: "قطن ممشط", percentage: "٨٠" },
            { name: "نايلون", percentage: "١٥" },
            { name: "اسباندكس 70/40", percentage: "٥" },
          ],
          technicalSpecifications: "FORGED",
        },
        action,
      );
      expect(result.record?.data.yarnComposition).toEqual([
        { name: "قطن ممشط", percentage: 80 },
        { name: "نايلون", percentage: 15 },
        { name: "اسباندكس 70/40", percentage: 5 },
      ]);
      expect(result.record?.data.technicalSpecifications).toBe(
        "قطن ممشط 80% + نايلون 15% + اسباندكس 70/40 5%",
      );
      const orders = buildOperationsReport(
        result.state,
        "2026-12-17",
        "2026-12-17",
      ).sections.find((section) => section.id === "orders")!;
      expect(orders.rows[0].values["المواصفات الفنية"]).toBe(
        result.record?.data.technicalSpecifications,
      );
    },
  );
  it.each([
    undefined,
    [],
    [{ name: "قطن ممشط", percentage: 99 }],
    [
      { name: "قطن ممشط", percentage: 100 },
      { name: "نايلون", percentage: 1 },
    ],
    [
      { name: "قطن ممشط", percentage: 50 },
      { name: "قطن ممشط", percentage: 50 },
    ],
  ])(
    "rejects API composition omission or invalid total without any write: %j",
    (yarnComposition) => {
      const state = EMPTY_OP_STATE();
      expect(() =>
        applyCommand(
          state,
          {
            key: "invalid-composition",
            action: "order.submit",
            data: data({ yarnComposition }),
          },
          actor,
          now,
          { productionReceiverId: 2 },
        ),
      ).toThrow();
      expect(state).toEqual(EMPTY_OP_STATE());
    },
  );
  it("requires explicit composition when saving a legacy order, never inventing it from actual production weights", () => {
    const original = save();
    const stored = original.state.records.find(
      (record) => record.id === original.record!.id,
    )!;
    delete stored.data.yarnComposition;
    delete stored.data.technicalSpecifications;
    const incompleteMaster = original.state.records.find(record => record.kind === "product")!;
    delete incompleteMaster.data.yarnComposition;
    delete incompleteMaster.data.technicalSpecifications;
    const command = {
      key: "legacy-composition",
      action: "order.submit",
      id: stored.id,
      version: stored.version,
      data: { signature },
    };
    expect(() =>
      applyCommand(original.state, command, actor, now, {
        productionReceiverId: 2,
      }),
    ).toThrow("100%");
    const updated = applyCommand(
      original.state,
      {
        ...command,
        data: {
          signature,
          yarnComposition: [{ name: "بامبو", percentage: 100 }],
        },
      },
      actor,
      now,
      { productionReceiverId: 2 },
    );
    expect(updated.record?.data.technicalSpecifications).toBe("بامبو 100%");
    expect(updated.record?.reference).toBe(stored.reference);
    expect(updated.record?.createdAt).toBe(stored.createdAt);
    expect(
      original.state.records.find((record) => record.id === stored.id)?.data
        .yarnComposition,
    ).toBeUndefined();
  });
});

describe("order size choices and separate color number", () => {
  it("uses the corrected FREE SIZE spelling and all requested choices once", () => {
    expect(ORDER_SIZE_OPTIONS).toEqual([
      "FREE SIZE",
      "M",
      "S",
      "FLAT",
      "XXS",
      "XS",
      "L",
      "XL",
      "طويل فوق الركبة",
      "طويل تحت الركبة",
      "طويل فوق الركبة مقصوص",
      "طويل تحت الركبة مقصوص",
      "رياضي تمارين (FREE SIZE)",
    ]);
    expect(new Set(ORDER_SIZE_OPTIONS).size).toBe(ORDER_SIZE_OPTIONS.length);
    expect(orderSizeOptions()).toHaveLength(ORDER_SIZE_OPTIONS.length);
    expect(orderSizeOptions("M")).toHaveLength(ORDER_SIZE_OPTIONS.length);
    expect(orderSizeOptions("مقاس قديم").at(-1)).toEqual({
      label: "مقاس قديم (مقاس محفوظ سابقًا)",
      value: "مقاس قديم",
    });
  });
  it.each(ORDER_SIZE_OPTIONS)(
    "saves the selected size %s with an independent textual color code",
    (size) => {
      const result = save({ size, color: "كحلي", colorNumber: "0012-A" });
      expect(result.record?.data).toMatchObject({
        size,
        color: "كحلي",
        colorNumber: "0012-A",
      });
      expect(result.state.events[0].snapshot.colorNumber).toBe("0012-A");
      expect(result.state.movements).toEqual([]);
    },
  );
  it("permits a safe pre-production edit without changing the original number or prior event", () => {
    const original = save({
      color: "كحلي",
      colorNumber: "0012",
      size: "FREE SIZE",
    });
    const record = original.record!;
    const changed = applyCommand(
      original.state,
      {
        key: "edit-order-color",
        action: "order.submit",
        id: record.id,
        version: record.version,
        data: data({ color: "أبيض", colorNumber: "0003", size: "XS" }),
      },
      actor,
      now,
      { productionReceiverId: 2 },
    );
    expect(changed.record?.data).toMatchObject({
      color: "أبيض",
      colorNumber: "0003",
      size: "XS",
    });
    expect(changed.record?.reference).toBe(record.reference);
    expect(changed.record?.createdAt).toBe(record.createdAt);
    expect(changed.state.events[0].snapshot.colorNumber).toBe("0012");
  });
  it.each([12, {}, null, "x".repeat(101)])(
    "rejects a malformed color code rather than losing its original text: %j",
    (colorNumber) => expect(() => save({ colorNumber })).toThrow("رقم اللون"),
  );
  it("does not invent a color number for legacy-compatible callers", () => {
    expect(save().record?.data.colorNumber).toBe("");
    expect(save({ colorNumber: "" }).record?.data.colorNumber).toBe("");
  });
  it("prints separate color name and number in the order report from its actual event", () => {
    const result = save({ color: "كحلي", colorNumber: "0012" });
    const orders = buildOperationsReport(
      result.state,
      "2026-12-17",
      "2026-12-17",
    ).sections.find((section) => section.id === "orders")!;
    expect(orders.columns).toContain("اسم اللون");
    expect(orders.columns).toContain("رقم اللون");
    expect(orders.rows[0].values).toMatchObject({
      "اسم اللون": "كحلي",
      "رقم اللون": "0012",
    });
  });
});
