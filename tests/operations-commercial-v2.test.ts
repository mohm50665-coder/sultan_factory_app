import { describe, expect, it } from "vitest";
import {
  applyCommand,
  stockBalance,
  visibleState,
  permissionsFor,
} from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpRecord,
  type OpState,
  type OpData,
  type OpCommand,
} from "../shared/operations-model";
import {
  commercialCustomerCatalog,
  COMMERCIAL_DOCUMENT_TYPES,
} from "../shared/operations-commercial-domain";
import { recordAdminPolicy } from "../shared/operations-admin-lifecycle";
import { mapLegacyOperationCustomer } from "../server/operations-repository";
import { operationsCommandSchema } from "../server/operations-router";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "أدمن", role: "admin", isActive: 1 };
const seller: OpActor = {
  id: 2,
  name: "مندوب",
  role: "user",
  department: "sales",
  isActive: 1,
};
const manager: OpActor = {
  id: 3,
  name: "مدير التسويق",
  role: "manager",
  department: "sales",
  isActive: 1,
};
const warehouse: OpActor = {
  id: 4,
  name: "المستودع",
  role: "user",
  department: "warehouse",
  isActive: 1,
};
const service: OpActor = {
  id: 5,
  name: "خدمة العملاء",
  role: "user",
  department: "customer_service",
  isActive: 1,
};
const other: OpActor = { ...seller, id: 6 };
const production: OpActor = {
  id: 7,
  name: "الإنتاج",
  role: "manager",
  department: "production",
  isActive: 1,
};
const at = new Date("2026-12-19T09:00:00Z");
const file = {
  key: "private/operations/2/invoice.pdf",
  name: "فاتورة.pdf",
  mime: "application/pdf",
  size: 80,
};
const image = {
  key: "private/operations/2/receipt.png",
  name: "إيصال.png",
  mime: "image/png",
  size: 50,
};
const sourceFile = {
  key: "private/operations/4/import.xlsx",
  name: "ملف.xlsx",
  mime: "application/octet-stream",
  size: 100,
};
const files = new Map([file, image, sourceFile].map((f) => [f.key, f]));
const fingerprint = "a".repeat(64);
const source = (mode = "customers") => ({
  type: "file",
  fileKey: sourceFile.key,
  contentHash: fingerprint,
  sourceKey: `${mode}-file:${fingerprint}`,
});
const line = {
  name: "جورب",
  size: "M",
  color: "أبيض",
  colorNumber: "01",
  grade: "first",
  pairs: 24,
};
const customerData = () => ({
  name: "شركة أصلية",
  responsible: "المسؤول",
  phone: "0500000000",
  commercialRegistration: "CR-1",
  taxNumber: "VAT-1",
  nationalAddress: "الرياض",
  shopLicense: "SHOP-1",
  documents: Object.fromEntries(
    COMMERCIAL_DOCUMENT_TYPES.map((k) => [k, [file]]),
  ),
  signature,
});
function harness(initial = EMPTY_OP_STATE()) {
  let state = initial,
    n = 0;
  const execute = (command: OpCommand, actor = seller, options: any = {}) => {
    const result = applyCommand(state, command, actor, at, {
      staff: [admin, seller, manager, warehouse, service, production, other],
      orderMediaFiles: files,
      commercialImportSource: { fileKey: sourceFile.key, fingerprint },
      productionReceiverId: production.id,
      ...options,
    });
    state = result.state;
    return result;
  };
  const run = (
    action: string,
    data: OpData,
    record?: OpRecord,
    actor = seller,
  ) =>
    execute(
      {
        key: `commercial-${++n}`,
        action,
        data,
        ...(record
          ? {
              id: record.id,
              version: state.records.find((r) => r.id === record.id)!.version,
            }
          : {}),
      },
      actor,
    ).record!;
  const customer = () =>
    run("customer.save", customerData(), undefined, service);
  const sale = (c = customer(), pairs = 24) =>
    run("sales.save", {
      customerId: c.id,
      lines: [{ ...line, pairs }],
      signature,
    });
  const dispatch = (sale: OpRecord, pairs = 24) => {
    run("sales.send", { signature }, sale);
    run("sales.approve", { signature }, sale, manager);
    run("sales.sendWarehouse", { signature }, sale);
    return run(
      "sales.deliver",
      { signature, mode: "partial", lines: [{ index: 0, pairs }] },
      sale,
      warehouse,
    );
  };
  const invoice = (
    sale?: OpRecord,
    c?: OpRecord,
    count = 12,
    number = "INV-1",
  ) =>
    run("invoice.save", {
      customerId: c?.id ?? sale!.data.customerId,
      ...(sale ? { saleId: sale.id } : {}),
      invoiceNumber: number,
      invoiceDate: "2026-12-19",
      pairs: count,
      amount: 100,
      paymentMethod: "credit",
      dueDate: "2027-01-19",
      attachments: [file],
      signature,
    });
  return {
    execute,
    run,
    customer,
    sale,
    dispatch,
    invoice,
    get state() {
      return state;
    },
  };
}
function goal(id: string, type = "sales", overrides: OpData = {}): OpRecord {
  return {
    id,
    reference: id,
    kind: "goal",
    status: "active",
    version: 1,
    ownerId: manager.id,
    assigneeId: seller.id,
    createdAt: at.toISOString(),
    updatedAt: at.toISOString(),
    data: {
      goalType: type,
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      ...overrides,
    },
  };
}

describe("commercial v2 real reducer", () => {
  it("requires registered authoritative customers, forbids master creation by seller and never trusts fake docs", () => {
    const h = harness();
    expect(() => h.run("customer.save", customerData())).toThrow(/صلاحية/);
    expect(() =>
      h.run("sales.save", {
        customerId: "invented",
        customer: { name: "مزور" },
        lines: [line],
        signature,
      }),
    ).toThrow();
    expect(() =>
      h.execute(
        { key: "fake", action: "customer.save", data: customerData() },
        service,
        { orderMediaFiles: new Map() },
      ),
    ).toThrow(/المستند/);
    const c = h.customer();
    expect(() =>
      h.run("sales.save", {
        customerId: c.id,
        customer: { name: "مزور" },
        lines: [line],
        signature,
      }),
    ).toThrow(/حقول/);
    const sale = h.sale(c);
    expect(sale.data.customer.name).toBe(c.data.name);
    expect(sale.data.commercialWorkflowVersion).toBe(2);
    expect(h.state.records.filter((r) => r.kind === "product")).toHaveLength(1);
    expect(h.state.movements).toHaveLength(0);
    const second = h.sale(c);
    expect(second.data.lines[0].barcode).toBe(sale.data.lines[0].barcode);
    expect(() => h.run("product.save", { ...line, signature })).toThrow(
      /إدارة المنتجات/,
    );
  });
  it("returns manager approval to owner, hides from warehouse, requires signed explicit forwarding and resists spoofed provenance", () => {
    const h = harness(),
      sale = h.sale();
    h.run("sales.send", { signature }, sale);
    expect(() =>
      h.run("sales.approve", { signature, approvedBy: 999 }, sale, manager),
    ).toThrow(/حقول/);
    expect(() =>
      h.run("sales.approve", { signature }, sale, warehouse),
    ).toThrow(/صلاحية/);
    const approved = h.run("sales.approve", { signature }, sale, manager);
    expect(approved.status).toBe("approved_returned");
    expect(approved.assigneeId).toBe(seller.id);
    expect(approved.data.approvedBy).toBe(manager.id);
    expect(approved.data.dueAt).toBeUndefined();
    expect(
      visibleState(h.state, warehouse).records.some((r) => r.id === sale.id),
    ).toBe(false);
    expect(() =>
      h.run(
        "sales.deliver",
        { signature, mode: "full", lines: [{ index: 0, pairs: 24 }] },
        sale,
        warehouse,
      ),
    ).toThrow();
    expect(() =>
      h.run("sales.sendWarehouse", { signature }, sale, other),
    ).toThrow(/صلاحية/);
    expect(() => h.run("sales.sendWarehouse", {}, sale)).toThrow(/توقيع/);
    const forwarded = h.run("sales.sendWarehouse", { signature }, sale);
    expect(forwarded.data.approvedAt).toBe(approved.data.approvedAt);
    expect(forwarded.data.warehouseReceivedAt).toBe(at.toISOString());
    expect(forwarded.data.dueAt).toBeTruthy();
    expect(
      visibleState(h.state, warehouse).records.some((r) => r.id === sale.id),
    ).toBe(true);
  });
  it("rejects stale version and exact-key altered payload, retries without duplicate effects", () => {
    const h = harness(),
      c = h.customer(),
      command = {
        key: "retry",
        action: "sales.save",
        data: { customerId: c.id, lines: [line], signature },
      };
    const first = h.execute(command),
      revision = h.state.revision;
    expect(h.execute(command).idempotent).toBe(true);
    expect(h.state.revision).toBe(revision);
    expect(() =>
      h.execute({
        ...command,
        data: { ...command.data, lines: [{ ...line, pairs: 12 }] },
      }),
    ).toThrow(/مفتاح/);
    h.run("sales.send", { signature }, first.record);
    expect(() =>
      h.execute(
        {
          key: "stale",
          action: "sales.approve",
          id: first.record!.id,
          version: 1,
          data: { signature },
        },
        manager,
      ),
    ).toThrow(/حدّث/);
  });
  it("warehouse receives reviewed rows once; zero registers catalog but no fake movement and cannot reset existing balance", () => {
    const h = harness();
    expect(() =>
      h.run(
        "stock.receive",
        { lines: [line], signature, confirm: true },
        undefined,
        warehouse,
      ),
    ).toThrow(/مراجعة/);
    expect(() =>
      h.run("stock.receive", {
        lines: [line],
        signature,
        reviewed: true,
        confirm: true,
      }),
    ).toThrow(/صلاحية/);
    const stock = h.run(
      "stock.receive",
      {
        lines: [line, { ...line, name: "صنف صفري", pairs: 0 }],
        reviewed: true,
        confirm: true,
        source: source("stock"),
        signature,
      },
      undefined,
      warehouse,
    );
    expect(stock.data.lines).toHaveLength(2);
    expect(h.state.movements).toHaveLength(1);
    expect(() =>
      h.run(
        "stock.receive",
        {
          lines: [line, { ...line, name: "صنف صفري", pairs: 0 }],
          reviewed: true,
          confirm: true,
          source: source("stock"),
          signature,
        },
        undefined,
        warehouse,
      ),
    ).toThrow(/مسبقًا/);
    expect(h.state.movements).toHaveLength(1);
    expect(stockBalance(h.state, stock.data.lines[0])).toBe(24);
    h.run(
      "stock.receive",
      {
        lines: [{ ...line, pairs: 0 }],
        reviewed: true,
        confirm: true,
        signature,
      },
      undefined,
      warehouse,
    );
    expect(stockBalance(h.state, stock.data.lines[0])).toBe(24);
  });
  it("dispatch consumes actual stock without invoice; seller invoice uses immutable original movement ranges and no second stock effect", () => {
    const h = harness();
    h.run(
      "stock.receive",
      { lines: [line], reviewed: true, confirm: true, signature },
      undefined,
      warehouse,
    );
    const sale = h.sale();
    h.dispatch(sale);
    const dispatch = h.state.records.find((r) => r.kind === "sales_dispatch")!;
    expect(h.state.records.filter((r) => r.kind === "invoice")).toHaveLength(0);
    expect(
      h.state.movements
        .filter((m) => m.type === "sale")
        .every((m) => m.recordId === dispatch.id && !m.invoiceId),
    ).toBe(true);
    const movements = structuredClone(h.state.movements),
      first = h.invoice(sale),
      second = h.invoice(sale, undefined, 12, "INV-2");
    const a = first.data.lines[0].allocations[0],
      b = second.data.lines[0].allocations[0];
    expect(a).toMatchObject({
      movementId: dispatch.data.lines[0].allocations[0].movementId,
      dispatchId: dispatch.id,
      offsetPairs: 0,
      pairs: 12,
    });
    expect(b).toMatchObject({
      movementId: a.movementId,
      offsetPairs: 12,
      pairs: 12,
    });
    expect(h.state.movements).toEqual(movements);
    expect(() => h.invoice(sale, undefined, 1, "INV-3")).toThrow(/تتجاوز/);
    expect(() => h.invoice(sale, undefined, 1, "INV-2")).toThrow(/مستخدم/);
  });
  it("insufficient stock rolls back all effects and cannot spoof dispatch before forwarding", () => {
    const h = harness(),
      sale = h.sale();
    const before = structuredClone(h.state);
    expect(() => h.dispatch(sale)).toThrow(/غير كاف/);
    expect(h.state.movements).toHaveLength(0);
    expect(h.state.records.some((r) => r.kind === "sales_dispatch")).toBe(
      false,
    );
    expect(h.state.revision).toBeGreaterThan(before.revision);
  });
  it("rejects seller/customer spoof and validates invoice documents, due date and optional external invoice", () => {
    const h = harness(),
      c = h.customer(),
      sale = h.sale(c);
    const payload = {
      customerId: c.id,
      saleId: sale.id,
      invoiceNumber: "INV",
      invoiceDate: "2026-12-19",
      pairs: 1,
      amount: 1,
      paymentMethod: "credit",
      attachments: [file],
      signature,
    };
    expect(() => h.run("invoice.save", payload)).toThrow(/تاريخ|استحقاق/);
    expect(() =>
      h.run(
        "invoice.save",
        { ...payload, dueDate: "2026-12-20" },
        undefined,
        other,
      ),
    ).toThrow(/صاحب/);
    expect(() =>
      h.run("invoice.save", {
        ...payload,
        saleId: undefined,
        paymentMethod: "cash",
        attachments: [{ url: "https://bad.example/file.pdf" }],
      }),
    ).toThrow(/خاص/);
    const invoice = h.invoice(undefined, c);
    expect(invoice.data.invoiceSource).toBe("external_actual");
    expect(invoice.data.lines).toEqual([]);
    expect(h.state.movements).toHaveLength(0);
  });
  it("requires receipt image plus transfer evidence, preserves group fields and enforces explicit matching allocation balance", () => {
    const h = harness(),
      c = h.customer(),
      invoice = h.invoice(undefined, c);
    const payload = {
      customerId: c.id,
      invoiceId: invoice.id,
      receiptNumber: "R-1",
      receiptDate: "2026-12-19",
      amount: 70,
      method: "transfer",
      receiptAttachments: [image],
      signature,
    };
    expect(() => h.run("collection.save", payload)).toThrow(/مرفقات/);
    expect(() =>
      h.run("collection.save", {
        ...payload,
        transferAttachments: [file],
        receiptAttachments: [file],
      }),
    ).toThrow(/صورة/);
    const collected = h.run("collection.save", {
      ...payload,
      transferAttachments: [file],
    });
    expect(collected.data.attachments).toHaveLength(2);
    expect(collected.data.customer.name).toBe(c.data.name);
    expect(() =>
      h.run("collection.save", {
        ...payload,
        receiptNumber: "R-2",
        transferAttachments: [file],
        amount: 31,
      }),
    ).toThrow(/رصيد/);
    expect(() =>
      h.run(
        "record.correct",
        { mode: "cancel", reason: "تصحيح", signature },
        invoice,
        admin,
      ),
    ).toThrow(/التحصيل/);
    h.run(
      "record.correct",
      { mode: "cancel", reason: "تصحيح", signature },
      collected,
      admin,
    );
    h.run(
      "record.correct",
      { mode: "cancel", reason: "تصحيح", signature },
      invoice,
      admin,
    );
    expect(h.state.movements).toHaveLength(0);
  });
  it("auto-links current assigned monthly goal, rejects old/unassigned/wrong-type and ambiguous periods", () => {
    const state = EMPTY_OP_STATE();
    state.records.push(goal("goal-1"));
    const h = harness(state),
      c = h.customer();
    expect(h.sale(c).data.planId).toBe("goal-1");
    for (const target of [
      goal("old", "sales", { startDate: "2026-11-01", endDate: "2026-11-30" }),
      goal("wrong", "collection"),
      { ...goal("other"), assigneeId: other.id },
    ]) {
      const x = harness({ ...EMPTY_OP_STATE(), records: [target] }),
        customer = x.customer();
      expect(() =>
        x.run("sales.save", {
          customerId: customer.id,
          planId: target.id,
          lines: [line],
          signature,
        }),
      ).toThrow(/الهدف/);
    }
    const ambiguous = harness({
        ...EMPTY_OP_STATE(),
        records: [goal("a"), goal("b")],
      }),
      customer = ambiguous.customer();
    expect(() => ambiguous.sale(customer)).toThrow(/أكثر/);
    expect(
      ambiguous.run("sales.save", {
        customerId: customer.id,
        planId: "a",
        lines: [line],
        signature,
      }).data.planId,
    ).toBe("a");
  });
  it("files rejected orders readonly and routes actual shortages without required product image, keeping other-order media strict", () => {
    const h = harness(),
      sale = h.sale();
    h.run(
      "sales.toProduction",
      {
        index: 0,
        pairs: 12,
        dueAt: "2026-12-23T12:00:00Z",
        type: "رياضي",
        yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
        signature,
      },
      sale,
    );
    const productionOrder = h.state.records.find(
      (r) => r.kind === "production_order",
    )!;
    expect(productionOrder.data.commercialShortageVersion).toBe(2);
    expect(productionOrder.data.attachments).toEqual([]);
    h.run("order.approve", { signature }, productionOrder, manager);
    expect(() =>
      h.run(
        "sales.toProduction",
        {
          index: 0,
          pairs: 13,
          dueAt: "2026-12-23T12:00:00Z",
          type: "رياضي",
          signature,
        },
        sale,
      ),
    ).toThrow(/مكرر/);
    h.run("sales.send", { signature }, sale);
    h.run("sales.reject", { signature, reason: "مرفوض" }, sale, manager);
    expect(() => h.run("sales.send", { signature }, sale)).toThrow();
    expect(() =>
      h.run(
        "sales.save",
        { customerId: sale.data.customerId, lines: [line], signature },
        sale,
      ),
    ).toThrow();
    const filed = h.run("sales.file", { signature }, sale);
    expect(filed.status).toBe("filed");
    expect(() => h.run("sales.toProduction", { signature }, sale)).toThrow();
    expect(() =>
      h.run(
        "order.save",
        {
          name: "جورب",
          size: "M",
          color: "أبيض",
          type: "رياضي",
          source: "warehouse",
          customer: { name: "عميل", phone: "0500" },
          pairs: 12,
          yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
          dueAt: "2026-12-23T12:00:00Z",
          signature,
        },
        undefined,
        production,
      ),
    ).toThrow(/مرفقات/);
  });
  it("imports partial customer rows readonly from verified source and activates only after four required documents", () => {
    const h = harness(),
      command = {
        key: "customers-import",
        action: "customer.importBatch",
        data: {
          rows: [{ name: "عميل ناقص", accountCode: "A-1" }],
          source: source(),
          reviewed: true,
          confirm: true,
          signature,
        },
      };
    expect(() =>
      h.execute(command, service, {
        commercialImportSource: {
          fileKey: sourceFile.key,
          fingerprint: "b".repeat(64),
        },
      }),
    ).toThrow(/بصمة/);
    const imported = h.execute(command, service).record!;
    expect(imported.status).toBe("needs_review");
    expect(imported.data.phone).toBeUndefined();
    expect(commercialCustomerCatalog(h.state.records)).toHaveLength(0);
    expect(
      visibleState(h.state, seller).records.some((r) => r.id === imported.id),
    ).toBe(false);
    expect(() => h.sale(imported)).toThrow(/العميل/);
    expect(() =>
      h.run(
        "customer.save",
        { name: "عميل ناقص", signature },
        imported,
        service,
      ),
    ).toThrow();
    expect(
      h.run("customer.save", customerData(), imported, service).status,
    ).toBe("active");
  });
  it("compensates dispatch/stock separately, refuses deletion of effectful records and keeps historical invoice stock untouched", () => {
    const h = harness(),
      entry = h.run(
        "stock.receive",
        { lines: [line], reviewed: true, confirm: true, signature },
        undefined,
        warehouse,
      ),
      sale = h.sale();
    h.dispatch(sale);
    const dispatch = h.state.records.find((r) => r.kind === "sales_dispatch")!,
      invoice = h.invoice(sale);
    expect(recordAdminPolicy(h.state, dispatch).canDelete).toBe(false);
    expect(recordAdminPolicy(h.state, entry).canDelete).toBe(false);
    expect(() =>
      h.run(
        "record.correct",
        { signature, mode: "cancel", reason: "عكس الصرف" },
        dispatch,
        admin,
      ),
    ).toThrow(/الفواتير/);
    h.run(
      "record.correct",
      { signature, mode: "cancel", reason: "إلغاء الفاتورة" },
      invoice,
      admin,
    );
    expect(stockBalance(h.state, entry.data.lines[0])).toBe(0);
    h.run(
      "record.correct",
      { signature, mode: "cancel", reason: "عكس الصرف" },
      dispatch,
      admin,
    );
    expect(stockBalance(h.state, entry.data.lines[0])).toBe(24);
    h.run(
      "record.correct",
      { signature, mode: "cancel", reason: "إلغاء الإدخال" },
      entry,
      admin,
    );
    expect(stockBalance(h.state, entry.data.lines[0])).toBe(0);
  });
  it("maps valid legacy customers honestly, without inventing missing fields or writing historical rows", () => {
    const legacy = mapLegacyOperationCustomer({
      id: 9,
      customerCode: "OLD-9",
      name: "عميل قديم",
      isActive: 1,
      createdAt: at,
      updatedAt: at,
      contactName: "مسؤول قديم",
      contactPhone: "0501",
    });
    expect(legacy.id).toBe("legacy-customer-9");
    expect(legacy.data.taxNumber).toBeUndefined();
    expect(legacy.data.readOnly).toBe(true);
    const h = harness(),
      result = h.execute(
        {
          key: "legacy-select",
          action: "sales.save",
          data: { customerId: legacy.id, lines: [line], signature },
        },
        seller,
        { customerCatalog: [legacy] },
      );
    expect(result.record!.data.customer.name).toBe("عميل قديم");
    expect(h.state.records.some((r) => r.kind === "customer")).toBe(false);
  });
  it("accepts new command routing but keeps virtual legacy masters out of write IDs", () => {
    for (const action of [
      "customer.save",
      "customer.importBatch",
      "stock.receive",
      "sales.file",
      "sales.sendWarehouse",
      "invoice.save",
    ])
      expect(
        operationsCommandSchema.safeParse({ key: "route", action, data: {} })
          .success,
      ).toBe(true);
    expect(
      operationsCommandSchema.safeParse({
        key: "route",
        action: "customer.save",
        id: "legacy-customer-1",
        version: 1,
        data: {},
      }).success,
    ).toBe(false);
  });
  it("preserves persisted unmarked historical sales dispatch/invoice and collection correction semantics", () => {
    const initial = EMPTY_OP_STATE();
    const legacySale: OpRecord = {
      id: "op-1-1",
      kind: "sales_order",
      reference: "SALES_ORDER-000001",
      status: "sent",
      version: 2,
      ownerId: seller.id,
      assigneeId: null,
      createdAt: at.toISOString(),
      updatedAt: at.toISOString(),
      data: {
        customer: { name: "عميل تاريخي", phone: "0500" },
        lines: [{ ...line, barcode: "OLD-LOT", deliveredPairs: 0 }],
        signature,
        sendCount: 1,
      },
    };
    const legacyCollection: OpRecord = {
      ...legacySale,
      id: "op-1-2",
      kind: "collection",
      reference: "COLLECTION-000001",
      status: "collected",
      version: 1,
      data: {
        customer: { name: "عميل تاريخي", phone: "0500" },
        amount: 10,
        method: "receipt",
        signature,
        attachments: [file],
      },
    };
    initial.revision = 1;
    initial.records.push(legacySale, legacyCollection);
    initial.movements.push({
      id: "old-stock",
      key: "old-stock",
      at: at.toISOString(),
      recordId: "old-production",
      batchId: null,
      ...line,
      barcode: "OLD-LOT",
      grade: "first",
      type: "in",
      actorId: warehouse.id,
    });
    const h = harness(initial);
    const approved = h.run("sales.approve", { signature }, legacySale, manager);
    expect(approved.status).toBe("approved");
    expect(approved.data.warehouseReceivedAt).toBe(at.toISOString());
    h.run(
      "sales.deliver",
      {
        signature,
        mode: "full",
        lines: [{ index: 0, pairs: 24 }],
        invoiceNumber: "OLD-INV",
        invoiceDate: "2026-12-19",
        amount: 100,
      },
      legacySale,
      warehouse,
    );
    expect(
      h.state.records.filter((item) => item.kind === "sales_dispatch"),
    ).toHaveLength(0);
    const oldInvoice = h.state.records.find((item) => item.kind === "invoice")!;
    expect(oldInvoice.data.commercialWorkflowVersion).toBeUndefined();
    expect(
      h.state.movements.some((item) => item.invoiceId === oldInvoice.id),
    ).toBe(true);
    h.run(
      "record.correct",
      { signature, reason: "تصحيح تاريخي", mode: "cancel" },
      oldInvoice,
      admin,
    );
    expect(stockBalance(h.state, { ...line, barcode: "OLD-LOT" })).toBe(24);
    const correction = h.run(
      "record.correct",
      {
        signature,
        reason: "تصحيح تاريخي",
        mode: "replace",
        replacement: {
          customer: { name: "عميل تاريخي", phone: "0500" },
          amount: 8,
          method: "receipt",
          attachments: [file],
        },
      },
      legacyCollection,
      admin,
    );
    expect(correction.data.collectionAmountDelta).toBe(-10);
    expect(correction.data.replacementId).toBeTruthy();
    expect(() =>
      h.run("sales.sendWarehouse", { signature }, legacySale),
    ).toThrow(/التاريخي/);
  });
  it("derives separate warehouse icon only from authorized warehouse sales capability, honoring explicit false", () => {
    expect(permissionsFor(warehouse)).toContain("warehouse");
    expect(permissionsFor(seller)).not.toContain("warehouse");
    expect(
      permissionsFor({
        ...warehouse,
        toolPermissions: { operations_configured: true, sales: true },
      }),
    ).toEqual(expect.arrayContaining(["sales", "warehouse"]));
    expect(
      permissionsFor({
        ...warehouse,
        toolPermissions: {
          operations_configured: true,
          sales: false,
          warehouse: true,
        },
      }),
    ).not.toContain("warehouse");
    expect(
      permissionsFor({
        ...warehouse,
        toolPermissions: {
          operations_configured: true,
          sales: true,
          warehouse: false,
        },
      }),
    ).not.toContain("warehouse");
    expect(
      permissionsFor({ ...seller, allowedSections: ["warehouse"] }),
    ).not.toContain("warehouse");
  });
  it("reuses freed invoice portions after a correction without overlapping the remaining partial invoice", () => {
    const h = harness();
    h.run(
      "stock.receive",
      { lines: [line], reviewed: true, confirm: true, signature },
      undefined,
      warehouse,
    );
    const sale = h.sale();
    h.dispatch(sale);
    const first = h.invoice(sale),
      second = h.invoice(sale, undefined, 12, "I-2");
    h.run(
      "record.correct",
      { signature, reason: "تصحيح الفاتورة الأولى", mode: "cancel" },
      first,
      admin,
    );
    const replacement = h.invoice(sale, undefined, 12, "I-3");
    expect(replacement.data.lines[0].allocations[0].offsetPairs).toBe(0);
    expect(second.data.lines[0].allocations[0].offsetPairs).toBe(12);
    expect(
      h.state.movements.filter((item) => item.type === "sale"),
    ).toHaveLength(1);
  });
});


describe("received monthly goal financial binding", () => {
  function monthly(type = "sales", patch: OpData = {}, status = "received"): OpRecord {
    return { ...goal(`monthly-${type}`, type), status, version: 3, data: {
      goalWorkflowVersion: 2, goalType: type, name: "هدف مالي معتمد", startDate: "2026-12-19", endDate: "2026-12-19",
      startAt: "2026-12-19T08:00:00Z", endAt: "2026-12-19T10:00:00Z", contentVersion: 1,
      preparerId: manager.id, signatureActorId: manager.id, preparerSignature: signature, preparedAt: "2026-12-19T07:00:00Z", preparedContentVersion: 1,
      generalManagerId: admin.id, generalManagerSignatureActorId: admin.id, generalManagerSignature: signature, generalApprovedAt: "2026-12-19T07:10:00Z", generalApprovedContentVersion: 1,
      executorId: seller.id, assigneeId: seller.id, receiptActorId: seller.id, receiptSignature: signature, receivedAt: "2026-12-19T07:20:00Z", finalSavedAt: "2026-12-19T07:20:00Z", receiptContentVersion: 1,
      ...patch,
    } };
  }
  const receipt = (customerId: string, planId?: string) => ({ customerId, amount: 80, method: "cash", receiptNumber: "MONTHLY-R-1", receiptDate: "2026-12-19", receiptAttachments: [image], signature, ...(planId ? { planId } : {}) });
  it("auto-links actual issued invoice and actual collection to received v2 goals without stock writes", () => {
    const state = EMPTY_OP_STATE(); state.records.push(monthly(), monthly("collection"));
    const h = harness(state), customer = h.customer();
    expect(h.invoice(undefined, customer).data.planId).toBe("monthly-sales");
    expect(h.run("collection.save", receipt(customer.id)).data.planId).toBe("monthly-collection");
    expect(h.state.movements).toEqual([]);
  });
  it.each([
    ["pending", {}, "pending_executor_receipt"],
    ["stale", { receiptContentVersion: 0 }, "received"],
    ["too early", { startAt: "2026-12-19T09:01:00Z" }, "received"],
    ["too late", { endAt: "2026-12-19T08:59:00Z" }, "received"],
    ["not yet received", { receivedAt: "2026-12-19T09:01:00Z", finalSavedAt: "2026-12-19T09:01:00Z" }, "received"],
  ])("rejects explicit %s goal binding atomically", (_label, patch, status) => {
    const state = EMPTY_OP_STATE(); state.records.push(monthly("collection", patch as OpData, String(status)));
    const h = harness(state), customer = h.customer(), before = structuredClone(h.state);
    expect(() => h.run("collection.save", receipt(customer.id, "monthly-collection"))).toThrow("الهدف المرتبط");
    expect(h.state).toEqual(before);
  });
  it("accepts a precise period crossing month boundaries, not only a current-month day-only legacy plan", () => {
    const state = EMPTY_OP_STATE(); state.records.push(monthly("collection", { startAt: "2026-11-30T08:00:00Z", endAt: "2027-01-02T10:00:00Z" }));
    const h = harness(state), customer = h.customer();
    expect(h.run("collection.save", receipt(customer.id, "monthly-collection")).data.planId).toBe("monthly-collection");
  });
});
