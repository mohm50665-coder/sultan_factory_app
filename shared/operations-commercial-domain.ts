import type {
  OpActor,
  OpCommand,
  OpData,
  OpRecord,
  OpState,
  RecordKind,
} from "./operations-model";
import { riyadhDate } from "./operations-model";
import { ORDER_SIZE_OPTIONS } from "./operations-order-input";
import {
  operationalBlockers,
  adminLifecycleState,
} from "./operations-admin-lifecycle";
import type { OrderMediaFile } from "./operations-order-media";

export const COMMERCIAL_DOCUMENT_TYPES = [
  "commercialRegistration",
  "taxNumber",
  "nationalAddress",
  "shopLicense",
] as const;
export const COMMERCIAL_ACTIONS = [
  "customer.save",
  "customer.importBatch",
  "stock.receive",
  "invoice.save",
  "sales.sendWarehouse",
  "sales.file",
] as const;
const copy = <T>(value: T): T => structuredClone(value);
const recordObject = (value: unknown): value is OpData =>
  !!value && typeof value === "object" && !Array.isArray(value);
export const isCommercialV2 = (row?: OpRecord) =>
  row?.data.commercialWorkflowVersion === 2;
export const commercialVariantKey = (data: OpData) =>
  JSON.stringify(
    [data.name, data.size, data.color, data.colorNumber ?? ""].map((value) =>
      String(value ?? "").trim(),
    ),
  );
export function commercialCustomerCatalog(
  records: OpRecord[],
  legacy: OpRecord[] = [],
): OpRecord[] {
  return [
    ...legacy,
    ...records.filter((row) => row.kind === "customer"),
  ].filter(
    (row) =>
      row.status === "active" && operationalBlockers(records, row).length === 0,
  );
}
export function commercialLifecycleDependents(
  state: OpState,
  record: OpRecord,
): OpRecord[] {
  return record.kind === "customer"
    ? state.records.filter(
        (row) => row.id !== record.id && row.data.customerId === record.id,
      )
    : [];
}

export interface CommercialContext {
  state: OpState;
  command: OpCommand;
  actor: OpActor;
  at: string;
  record?: OpRecord;
  customerCatalog?: OpRecord[];
  productCatalog: () => OpRecord[];
  files?: ReadonlyMap<string, OrderMediaFile>;
  importSource?: { fileKey: string; fingerprint: string };
  create: (
    kind: RecordKind,
    data: OpData,
    status?: string,
    assigneeId?: number | null,
  ) => OpRecord;
  touch: (row: OpRecord) => void;
  signed: () => string;
  movement: (
    row: OpRecord,
    data: OpData,
    pairs: number,
    type: "in" | "sale" | "return" | "correction_in" | "correction_out",
    batchId?: string | null,
  ) => any;
  allocate: (sale: OpRecord, index: number, count: number) => OpData[];
  stockBalance: (identity: OpData) => number;
  deadline: (at: string) => string;
  fail: (
    message: string,
    code?: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT",
  ) => never;
}

/** Runs inside the existing reducer and repository transaction; no I/O and no public URL trust. */
export function applyCommercialCommand(ctx: CommercialContext): {
  handled: boolean;
  record?: OpRecord;
} {
  const { state, command, actor, at, create, touch, fail } = ctx;
  const d = copy(command.data),
    action = command.action;
  let row = ctx.record;
  const require: (
    value: unknown,
    message: string,
    code?: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT",
  ) => asserts value = (value, message, code) => {
    if (!value) fail(message, code);
  };
  const txt = (value: unknown, label: string, max = 255): string => {
    require(typeof value === "string" &&
      !!value.trim() &&
      value.length <= max, `حقل ${label} مطلوب وغير صالح`);
    return (value as string).trim();
  };
  const qty = (value: unknown, label: string, zero = false): number => {
    require(typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= (zero ? 0 : 1) &&
      value <=
        2_147_483_647, `كمية ${label} يجب أن تكون عددًا صحيحًا ${zero ? "غير سالب" : "موجبًا"}`);
    return value as number;
  };
  const money = (value: unknown): number => {
    require(typeof value === "number" &&
      Number.isFinite(value) &&
      value > 0 &&
      value <= 2_147_483_647 &&
      Math.abs(value * 100 - Math.round(value * 100)) <
        0.00001, "المبلغ يجب أن يكون موجبًا وبحد أقصى منزلتين عشريتين");
    return Math.round((value as number) * 100) / 100;
  };
  const day = (value: unknown, label: string): string => {
    const text = txt(value, label, 10);
    require(/^\d{4}-\d{2}-\d{2}$/.test(text) &&
      Number.isFinite(Date.parse(`${text}T00:00:00Z`)) &&
      new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) ===
        text, `تاريخ ${label} غير صالح`);
    return text;
  };
  const only = (allowed: string[], input = d) =>
    require(Object.keys(input).every((key) =>
      allowed.includes(key),
    ), "الحمولة تحتوي حقولًا غير مسموحة؛ لا يمكن تزوير الاعتماد أو مصدر البيانات");
  const voided = (id: string) =>
    state.records.some(
      (item) =>
        item.kind === "correction" &&
        item.status === "applied" &&
        item.data.targetId === id &&
        item.data.effect === "void",
    );
  const active = (item: OpRecord) => !voided(item.id);
  const operational = (item: OpRecord) =>
    require(operationalBlockers(state.records, item).length ===
      0, "المرجع محذوف أو معطل أو مرتبط بأصل محجوب", "CONFLICT");
  const own = (item: OpRecord) =>
    require(actor.role === "admin" ||
      item.ownerId === actor.id, "الإجراء لصاحب السجل فقط", "FORBIDDEN");
  const status = (values: string[]) =>
    require(row &&
      values.includes(
        row.status,
      ), "حالة السجل لا تسمح بهذا الإجراء", "CONFLICT");
  const fileList = (
    value: unknown,
    required = false,
    imageOnly = false,
  ): OrderMediaFile[] => {
    require(Array.isArray(value) &&
      value.length <= 20 &&
      (!required || value.length > 0), "المرفقات الخاصة المطلوبة غير مكتملة");
    const seen = new Set<string>();
    return (value as unknown[]).map((input) => {
      const key =
        typeof input === "string"
          ? input
          : recordObject(input)
            ? input.key
            : undefined;
      require(typeof key === "string" &&
        /^private\/operations\/[A-Za-z0-9_./-]+$/.test(key) &&
        !key.includes("..") &&
        key.length <=
          255, "ارفع ملفًا خاصًا معتمدًا؛ الروابط العامة أو البيانات الوهمية غير مقبولة");
      const file = ctx.files?.get(key as string);
      // Pure reducer tests must pass explicit authoritative metadata too; client MIME is never evidence.
      require(file &&
        typeof file.size === "number" &&
        file.size > 0 &&
        (imageOnly
          ? ["image/png", "image/jpeg", "image/webp"]
          : ["application/pdf", "image/png", "image/jpeg", "image/webp"]
        ).includes(file.mime ?? ""), imageOnly
        ? "إثبات الإيصال يجب أن يكون صورة خاصة فعلية"
        : "المستند يجب أن يكون PDF أو صورة خاصة فعلية");
      require(!seen.has(key as string), "مرفق مكرر");
      seen.add(key as string);
      return copy(file!);
    });
  };
  const customer = (id: unknown) => {
    const key = txt(id, "العميل المسجل", 100);
    const catalog = commercialCustomerCatalog(
      state.records,
      (ctx.customerCatalog ?? []).filter((item) =>
        item.id.startsWith("legacy-customer-"),
      ),
    );
    const item = catalog.find((item) => item.id === key);
    require(item, "العميل غير موجود أو غير مفعّل؛ اختر من الدليل المعتمد", "BAD_REQUEST");
    return {
      customerId: item!.id,
      customer: copy(item!.data),
      customerVersion: item!.version,
      customerSource: item!.data.directorySource ?? "manual",
    };
  };
  const monthlyPlan = (
    data: OpData,
    type: "sales" | "collection",
    businessDay: string,
    salespersonId = actor.id,
  ) => {
    const month = riyadhDate(at).slice(0, 7);
    const match = (goal: OpRecord) =>
      goal.kind === "goal" &&
      goal.status === "active" &&
      active(goal) &&
      operationalBlockers(state.records, goal).length === 0 &&
      goal.assigneeId === salespersonId &&
      goal.data.goalType === type &&
      /^\d{4}-\d{2}-\d{2}$/.test(goal.data.startDate) &&
      /^\d{4}-\d{2}-\d{2}$/.test(goal.data.endDate) &&
      goal.data.startDate.slice(0, 7) === month &&
      goal.data.endDate.slice(0, 7) === month &&
      goal.data.startDate <= businessDay &&
      goal.data.endDate >= businessDay;
    if (
      data.planId !== undefined &&
      data.planId !== null &&
      data.planId !== ""
    ) {
      const goal = state.records.find((item) => item.id === data.planId);
      require(goal &&
        match(
          goal,
        ), "الهدف المرتبط يجب أن يكون هدف الشهر الحالي النشط والمسنَد للبائع وبنوع وفترة مطابقين", "BAD_REQUEST");
      return goal!.id;
    }
    const goals = state.records.filter(match);
    require(goals.length <=
      1, "يوجد أكثر من هدف شهري مطابق؛ اختر الهدف صراحةً", "CONFLICT");
    return goals[0]?.id;
  };
  const basicLine = (input: unknown, zero = false) => {
    require(recordObject(input), "بند المنتج غير صالح");
    const data = input as OpData;
    only(
      ["name", "size", "color", "colorNumber", "barcode", "grade", "pairs"],
      data,
    );
    const basics = {
      name: txt(data.name, "المنتج"),
      size: txt(data.size, "المقاس", 100),
      color: txt(data.color, "اللون", 100),
      colorNumber:
        data.colorNumber == null
          ? ""
          : typeof data.colorNumber === "string" &&
              data.colorNumber.length <= 100
            ? data.colorNumber.trim()
            : fail("رقم اللون غير صالح"),
    };
    require(data.grade === "first" ||
      data.grade === "second", "النخب غير صالح");
    const count = qty(data.pairs, "الأزواج", zero);
    const matches = ctx
      .productCatalog()
      .filter(
        (item) =>
          commercialVariantKey(item.data) === commercialVariantKey(basics),
      );
    // A supplied barcode is a reference assertion, never authority to mint/change an identity.
    let product: OpRecord | undefined;
    if (data.barcode !== undefined && data.barcode !== "") {
      const barcode = txt(data.barcode, "الباركود", 100);
      product = matches.find((item) =>
        [item.data.barcode, item.data.legacyBarcode].includes(barcode),
      );
      require(product, "الباركود لا يطابق صنفًا معتمدًا بنفس الهوية؛ اتركه للتوليد الآلي");
    } else {
      require(matches.length <=
        1, "هوية المنتج ملتبسة بين أكثر من صنف محفوظ؛ اختر الباركود المعتمد");
      product = matches[0];
    }
    if (!product) {
      require((ORDER_SIZE_OPTIONS as readonly string[]).includes(
        basics.size,
      ), "المقاس غير معتمد للمنتج الجديد");
      product = create(
        "product",
        {
          ...basics,
          commercialBasicVersion: 2,
          directorySource: "commercial",
          signature: d.signature,
          signedBy: actor.id,
          signedAt: at,
        },
        "active",
      );
      product.data.barcode = `SC-${product.id.slice(3)}`;
    } else operational(product);
    const barcode = product.data.barcode ?? product.data.legacyBarcode;
    if (!barcode) {
      // Existing v2 production masters may predate master barcodes. Add only identity metadata,
      // never change their composition, technical profile, prices or existing execution barcodes.
      require(!product.id.startsWith(
        "legacy-product-",
      ), "باركود المرجع القديم غير صالح");
      const real = state.records.find((item) => item.id === product!.id)!;
      touch(real);
      real.data.barcode = `SC-${real.id.slice(3)}`;
      product = real;
    }
    return {
      ...basics,
      grade: data.grade,
      pairs: count,
      barcode: product.data.barcode ?? product.data.legacyBarcode,
      productId: product.id,
      productVersion: product.version,
    };
  };
  const recompute = (sale: OpRecord) => {
    touch(sale);
    const dispatches = state.records.filter(
      (item) =>
        item.kind === "sales_dispatch" &&
        item.data.saleId === sale.id &&
        active(item),
    );
    const invoices = state.records.filter(
      (item) =>
        item.kind === "invoice" && item.data.saleId === sale.id && active(item),
    );
    sale.data.lines.forEach((line: OpData, index: number) => {
      line.deliveredPairs = dispatches.reduce(
        (sum, item) =>
          sum +
          item.data.lines
            .filter((l: OpData) => l.index === index)
            .reduce((n: number, l: OpData) => n + l.pairs, 0),
        0,
      );
      line.invoicedPairs = invoices.reduce(
        (sum, item) =>
          sum +
          (item.data.lines ?? [])
            .filter((l: OpData) => l.index === index)
            .reduce((n: number, l: OpData) => n + l.pairs, 0),
        0,
      );
      require(line.invoicedPairs <= line.deliveredPairs &&
        line.deliveredPairs <=
          line.pairs, "الكميات المفوترة أو المصروفة تتجاوز الأصل", "CONFLICT");
    });
    sale.data.dispatchedPairs = sale.data.lines.reduce(
      (sum: number, line: OpData) => sum + line.deliveredPairs,
      0,
    );
    sale.data.invoicedPairs = invoices.reduce(
      (sum, item) => sum + item.data.pairs,
      0,
    );
    sale.data.invoicedAmount = invoices.reduce(
      (sum, item) => sum + item.data.amount,
      0,
    );
    sale.data.shortages = sale.data.lines
      .map((line: OpData, index: number) => ({
        ...line,
        index,
        missingPairs: line.pairs - line.deliveredPairs,
      }))
      .filter((line: OpData) => line.missingPairs > 0);
    sale.status = sale.data.shortages.length
      ? sale.data.dispatchedPairs
        ? "partial"
        : "approved"
      : "delivered";
  };
  const invoiceData = (input: OpData, salespersonId = actor.id): OpData => {
    const c = customer(input.customerId),
      invoiceNumber = txt(input.invoiceNumber, "رقم الفاتورة", 100),
      invoiceDate = day(input.invoiceDate, "الفاتورة");
    require(invoiceDate <= riyadhDate(at), "لا يمكن تسجيل فاتورة مستقبلية");
    require(!state.records.some(
      (item) =>
        item.kind === "invoice" && item.data.invoiceNumber === invoiceNumber,
    ), "رقم الفاتورة مستخدم", "CONFLICT");
    const count = qty(input.pairs, "الفاتورة"),
      amount = money(input.amount);
    require(["cash", "transfer", "credit"].includes(
      input.paymentMethod,
    ), "طريقة سداد الفاتورة غير صالحة");
    require(input.paymentMethod === "credit" ||
      input.dueDate === undefined ||
      input.dueDate === "", "تاريخ الاستحقاق للفواتير الآجلة فقط");
    const dueDate =
      input.paymentMethod === "credit"
        ? day(input.dueDate, "استحقاق الفاتورة")
        : undefined;
    require(!dueDate ||
      dueDate >= invoiceDate, "الاستحقاق لا يسبق تاريخ الفاتورة");
    const attachments = fileList(input.attachments, true),
      lines: OpData[] = [];
    let sale: OpRecord | undefined;
    if (input.saleId !== undefined && input.saleId !== "") {
      sale = state.records.find(
        (item) => item.id === input.saleId && item.kind === "sales_order",
      );
      require(sale &&
        isCommercialV2(
          sale,
        ), "اختر الطلب التجاري الجديد؛ الفواتير القديمة تعرض ولا يعاد إصدارها");
      require(sale!.ownerId === salespersonId &&
        (actor.role === "admin" ||
          actor.id ===
            sale!.ownerId), "الفاتورة لصاحب طلب البيع فقط", "FORBIDDEN");
      operational(sale!);
      require(state.records.some(
        (item) =>
          item.kind === "sales_dispatch" &&
          item.data.saleId === sale!.id &&
          active(item) &&
          riyadhDate(item.data.dispatchedAt ?? item.createdAt) <= invoiceDate,
      ), "تاريخ الفاتورة لا يسبق الصرف الفعلي", "CONFLICT");
      require(sale!.data.customerId ===
        c.customerId, "عميل الفاتورة لا يطابق طلب البيع");
      let remaining = count;
      const invoices = state.records.filter(
        (item) =>
          item.kind === "invoice" &&
          item.data.saleId === sale!.id &&
          active(item),
      );
      for (const [index, line] of (sale!.data.lines as OpData[]).entries()) {
        const used = invoices.reduce(
          (sum, item) =>
            sum +
            (item.data.lines ?? [])
              .filter((l: OpData) => l.index === index)
              .reduce((n: number, l: OpData) => n + l.pairs, 0),
          0,
        );
        const allocated = Math.min(
          remaining,
          Math.max(0, line.deliveredPairs - used),
        );
        if (allocated > 0) {
          let allocationRemaining = allocated;
          const allocations: OpData[] = [];
          const dispatches = state.records.filter(
            (item) =>
              item.kind === "sales_dispatch" &&
              item.data.saleId === sale!.id &&
              active(item),
          );
          for (const dispatch of dispatches)
            for (const dispatchedLine of (
              dispatch.data.lines as OpData[]
            ).filter((item) => item.index === index))
              for (const movement of dispatchedLine.allocations ?? []) {
                const ranges = invoices
                  .flatMap((item) =>
                    (item.data.lines ?? []).flatMap(
                      (l: OpData) => l.allocations ?? [],
                    ),
                  )
                  .filter(
                    (allocation: OpData) =>
                      allocation.movementId === movement.movementId,
                  )
                  .map((allocation: OpData) => ({
                    start: allocation.offsetPairs ?? 0,
                    end: (allocation.offsetPairs ?? 0) + allocation.pairs,
                  }))
                  .sort((a: OpData, b: OpData) => a.start - b.start);
                let cursor = 0;
                for (const range of [
                  ...ranges,
                  { start: movement.pairs, end: movement.pairs },
                ]) {
                  require(range.start >= cursor &&
                    range.end <=
                      movement.pairs, "تخصيصات الفاتورة السابقة متداخلة أو تتجاوز الصرف", "CONFLICT");
                  const amount = Math.min(
                    allocationRemaining,
                    range.start - cursor,
                  );
                  if (amount > 0)
                    allocations.push({
                      ...copy(movement),
                      dispatchId: dispatch.id,
                      offsetPairs: cursor,
                      pairs: amount,
                    });
                  allocationRemaining -= amount;
                  cursor = range.end;
                }
              }
          require(allocationRemaining ===
            0, "تعذر مطابقة الفاتورة بحركات الصرف الفعلية الأصلية", "CONFLICT");
          lines.push({
            index,
            name: line.name,
            size: line.size,
            color: line.color,
            colorNumber: line.colorNumber ?? "",
            barcode: line.barcode,
            grade: line.grade,
            pairs: allocated,
            allocations,
          });
        }
        remaining -= allocated;
      }
      require(remaining ===
        0, "كمية الفاتورة تتجاوز المصروف الفعلي غير المفوتر", "CONFLICT");
    }
    return {
      ...c,
      commercialWorkflowVersion: 2,
      invoiceNumber,
      invoiceDate,
      pairs: count,
      amount,
      paymentMethod: input.paymentMethod,
      ...(dueDate ? { dueDate } : {}),
      attachments,
      signature: d.signature,
      salespersonId,
      planId: monthlyPlan(input, "sales", invoiceDate, salespersonId),
      ...(sale
        ? { saleId: sale.id, lines, invoiceSource: "dispatched_order" }
        : {
            lines: [],
            invoiceSource: "external_actual",
            sourceLabel: "فاتورة فعلية خارجية غير مرتبطة بصرف المخزون",
          }),
      issuedAt: at,
      issuedBy: actor.id,
    };
  };
  const collectionData = (input: OpData, salespersonId = actor.id): OpData => {
    const c = customer(input.customerId),
      amount = money(input.amount);
    require(["cash", "transfer", "network", "receipt"].includes(
      input.method,
    ), "طريقة التحصيل غير صالحة");
    const receiptNumber = txt(input.receiptNumber, "رقم سند القبض", 100),
      receiptDate = day(input.receiptDate, "سند القبض");
    require(receiptDate <= riyadhDate(at), "لا يمكن تسجيل تحصيل مستقبلي");
    require(!state.records.some(
      (item) =>
        item.kind === "collection" && item.data.receiptNumber === receiptNumber,
    ), "رقم سند القبض مستخدم", "CONFLICT");
    const receiptAttachments = fileList(input.receiptAttachments, true, true),
      transferAttachments = fileList(
        input.transferAttachments ?? [],
        input.method === "transfer",
      );
    let invoice: OpRecord | undefined;
    if (input.invoiceId !== undefined && input.invoiceId !== "") {
      invoice = state.records.find(
        (item) =>
          item.id === input.invoiceId &&
          item.kind === "invoice" &&
          item.status === "issued" &&
          active(item),
      );
      require(invoice &&
        isCommercialV2(invoice), "الفاتورة المرتبطة غير متاحة أو ملغاة");
      operational(invoice!);
      require(invoice!.data.salespersonId === salespersonId &&
        (actor.role === "admin" ||
          salespersonId ===
            actor.id), "الفاتورة غير مخوّلة للتحصيل", "FORBIDDEN");
      require(invoice!.data.customerId ===
        c.customerId, "عميل التحصيل لا يطابق الفاتورة");
      require(receiptDate >=
        invoice!.data.invoiceDate, "تاريخ التحصيل يسبق الفاتورة المرتبطة");
      const collected = state.records
        .filter(
          (item) =>
            item.kind === "collection" &&
            item.data.invoiceId === invoice!.id &&
            active(item),
        )
        .reduce((sum, item) => sum + item.data.amount, 0);
      require(Math.round((collected + amount) * 100) <=
        Math.round(
          invoice!.data.amount * 100,
        ), "التحصيل يتجاوز رصيد الفاتورة المتاح", "CONFLICT");
    }
    return {
      ...c,
      commercialWorkflowVersion: 2,
      amount,
      method: input.method,
      receiptNumber,
      receiptDate,
      receiptAttachments,
      transferAttachments,
      attachments: [
        ...new Map(
          [...receiptAttachments, ...transferAttachments].map((file) => [
            file.key,
            file,
          ]),
        ).values(),
      ],
      signature: d.signature,
      salespersonId,
      ...(invoice ? { invoiceId: invoice.id } : {}),
      planId: monthlyPlan(input, "collection", receiptDate, salespersonId),
      collectedAt: at,
    };
  };
  const importSource = (source: unknown): OpData => {
    require(recordObject(source) &&
      source.type === "file" &&
      typeof source.fileKey === "string" &&
      typeof source.contentHash === "string" &&
      /^[a-f0-9]{64}$/.test(
        source.contentHash,
      ), "اختر ملف مصدر خاصًا بمعاينة معتمدة وبصمة محتوى صحيحة");
    require(ctx.importSource &&
      ctx.importSource.fileKey === source.fileKey &&
      ctx.importSource.fingerprint ===
        source.contentHash, "بصمة المصدر لا تطابق محتوى الملف الخاص الفعلي");
    const file = ctx.files?.get(source.fileKey);
    require(file &&
      Number(file.size) > 0 &&
      [
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.ms-excel",
        "application/octet-stream",
      ].includes(file.mime ?? ""), "ملف مصدر الاستيراد غير معتمد");
    const prefix = action === "customer.importBatch" ? "customers" : "stock";
    require(source.sourceKey ===
      `${prefix}-file:${source.contentHash}`, "مفتاح المصدر لا يطابق بصمة المحتوى");
    return {
      type: "file",
      fileKey: file!.key,
      contentHash: source.contentHash,
      sourceKey: source.sourceKey,
    };
  };
  const saveCustomerData = (input: OpData): OpData => {
    const data: OpData = {
      directorySource: "manual",
      sourceLabel: "مسجل يدويًا",
      commercialWorkflowVersion: 2,
    };
    for (const field of [
      "name",
      "responsible",
      "phone",
      "commercialRegistration",
      "taxNumber",
      "nationalAddress",
      "shopLicense",
    ])
      data[field] = txt(
        input[field],
        field === "name"
          ? "اسم العميل"
          : field === "responsible"
            ? "الشخص المسؤول"
            : field === "phone"
              ? "الهاتف"
              : field === "commercialRegistration"
                ? "السجل التجاري"
                : field === "taxNumber"
                  ? "الرقم الضريبي"
                  : field === "nationalAddress"
                    ? "العنوان الوطني"
                    : "رخصة المحل",
        field === "nationalAddress" ? 2000 : 255,
      );
    if (input.email !== undefined && input.email !== "") {
      const email = txt(input.email, "البريد", 320);
      require(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
        email,
      ), "البريد الإلكتروني غير صالح");
      data.email = email;
    }
    require(recordObject(input.documents), "مستندات العميل الأربعة مطلوبة");
    data.documents = Object.fromEntries(
      COMMERCIAL_DOCUMENT_TYPES.map((type) => [
        type,
        fileList(input.documents[type], true),
      ]),
    );
    data.attachments = [
      ...new Map(
        (Object.values(data.documents).flat() as OrderMediaFile[]).map(
          (file) => [file.key, file],
        ),
      ).values(),
    ];
    data.signature = d.signature;
    data.signedBy = actor.id;
    data.signedAt = at;
    return data;
  };

  if (action === "customer.save") {
    ctx.signed();
    only([
      "name",
      "responsible",
      "phone",
      "commercialRegistration",
      "taxNumber",
      "nationalAddress",
      "shopLicense",
      "email",
      "documents",
      "signature",
    ]);
    if (row) {
      status(["active", "needs_review"]);
      operational(row);
      require(!row.id.startsWith(
        "legacy-customer-",
      ), "الدليل القديم للقراءة فقط");
    }
    const data = saveCustomerData({ ...(row?.data ?? {}), ...d });
    require(!state.records.some(
      (item) =>
        item.kind === "customer" &&
        item.id !== row?.id &&
        item.data.commercialRegistration === data.commercialRegistration &&
        adminLifecycleState(item) !== "deleted",
    ), "السجل التجاري مسجل لعميل آخر", "CONFLICT");
    if (row) {
      touch(row);
      row.status = "active";
      row.data = {
        ...data,
        ...(row.data.importSource
          ? { importSource: copy(row.data.importSource) }
          : {}),
        ...(row.data.adminLifecycle
          ? { adminLifecycle: copy(row.data.adminLifecycle) }
          : {}),
      };
    } else row = create("customer", data, "active");
  } else if (action === "customer.importBatch") {
    require(!row, "الاستيراد ينشئ سجلات مراجعة جديدة فقط");
    ctx.signed();
    only([
      "rows",
      "customers",
      "source",
      "sourceFile",
      "sourceFingerprint",
      "signature",
      "reviewed",
      "confirm",
    ]);
    require(d.reviewed === true &&
      d.confirm === true, "راجع صفوف العملاء وأكد الحفظ صراحةً");
    const source = importSource(d.source),
      inputs = d.rows ?? d.customers;
    require(!state.records.some(
      (item) =>
        item.kind === "customer" &&
        item.data.importSource?.sourceKey === source.sourceKey,
    ) &&
      !state.events.some(
        (event) =>
          event.action === "customer.importBatch" &&
          event.snapshot.importSource?.sourceKey === source.sourceKey,
      ), "تم تأكيد ملف العملاء نفسه مسبقًا؛ لا يجوز تكراره بتعديل الصفوف", "CONFLICT");
    require(Array.isArray(inputs) &&
      inputs.length > 0 &&
      inputs.length <= 500, "الاستيراد يتطلب من عميل واحد إلى 500 عميل");
    const seen = new Set<string>();
    for (const input of inputs) {
      require(recordObject(input), "صف العميل غير صالح");
      only(
        [
          "name",
          "responsible",
          "phone",
          "commercialRegistration",
          "taxNumber",
          "nationalAddress",
          "shopLicense",
          "email",
          "accountCode",
          "documents",
        ],
        input,
      );
      const data: OpData = {
        name: txt(input.name, "اسم العميل"),
        commercialWorkflowVersion: 2,
        directorySource: "file_import",
        sourceLabel: "مستورد من ملف — بحاجة لمراجعة المستندات",
        signature: d.signature,
        importedAt: at,
        importedBy: actor.id,
      };
      for (const field of [
        "responsible",
        "phone",
        "commercialRegistration",
        "taxNumber",
        "nationalAddress",
        "shopLicense",
        "email",
        "accountCode",
      ])
        if (input[field] !== undefined && input[field] !== "")
          data[field] = txt(
            input[field],
            field === "email" ? "البريد" : "بيانات العميل",
            field === "nationalAddress" ? 2000 : field === "email" ? 320 : 255,
          );
      if (data.email)
        require(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
          data.email,
        ), "بريد العميل غير صالح");
      const semanticKey = JSON.stringify([
        data.name,
        data.phone ?? "",
        data.commercialRegistration ?? "",
        data.accountCode ?? "",
      ]);
      require(!seen.has(
        semanticKey,
      ), "عميل مكرر في صفوف الاستيراد", "CONFLICT");
      seen.add(semanticKey);
      require(!state.records.some(
        (item) =>
          item.kind === "customer" &&
          ((item.data.importSource?.sourceKey === source.sourceKey &&
            item.data.importSource?.semanticKey === semanticKey) ||
            (data.commercialRegistration &&
              item.data.commercialRegistration ===
                data.commercialRegistration &&
              adminLifecycleState(item) !== "deleted")),
      ), "عميل مستورد سابقًا أو سجله التجاري موجود؛ راجع السجل بدل تكراره", "CONFLICT");
      data.importSource = { ...source, semanticKey };
      const missingFields = [
        "responsible",
        "phone",
        "commercialRegistration",
        "taxNumber",
        "nationalAddress",
        "shopLicense",
      ].filter((field) => !data[field]);
      const completeDocs =
        recordObject(input.documents) &&
        COMMERCIAL_DOCUMENT_TYPES.every(
          (type) =>
            Array.isArray(input.documents[type]) &&
            input.documents[type].length > 0,
        );
      let saved: OpRecord;
      if (!missingFields.length && completeDocs)
        saved = create(
          "customer",
          { ...saveCustomerData(input), importSource: data.importSource },
          "active",
        );
      else {
        data.missingFields = [
          ...missingFields,
          ...COMMERCIAL_DOCUMENT_TYPES.filter(
            (type) => !input.documents?.[type]?.length,
          ).map((type) => `documents.${type}`),
        ];
        if (recordObject(input.documents))
          data.documents = Object.fromEntries(
            COMMERCIAL_DOCUMENT_TYPES.map((type) => [
              type,
              fileList(input.documents[type] ?? []),
            ]),
          );
        saved = create("customer", data, "needs_review");
      }
      if (!row) row = saved;
    }
  } else if (action === "stock.receive") {
    require(!row, "إدخال المخزون المنفذ لا يعدّل مباشرة؛ استخدم التصحيح الموثق", "CONFLICT");
    ctx.signed();
    only([
      "lines",
      "signature",
      "source",
      "attachments",
      "reviewed",
      "confirm",
      "sourceKey",
      "importSourceKey",
      "sourceFile",
    ]);
    require(d.reviewed === true &&
      d.confirm ===
        true, "يجب مراجعة الصفوف والتأكيد الصريح قبل إدخال المخزون");
    require(Array.isArray(d.lines) &&
      d.lines.length > 0 &&
      d.lines.length <= 500, "الإدخال يتطلب من صف واحد إلى 500 صف كحد أقصى");
    const lines = d.lines.map((line: unknown) => basicLine(line, true));
    require(new Set(
      lines.map((line: OpData) => JSON.stringify([line.barcode, line.grade])),
    ).size ===
      lines.length, "صف مخزون مكرر؛ راجع الصفوف واجمع الكمية صراحةً", "CONFLICT");
    const source = recordObject(d.source) ? importSource(d.source) : undefined;
    const sourceKey = source?.sourceKey ?? d.sourceKey ?? d.importSourceKey;
    if (sourceKey !== undefined) {
      txt(sourceKey, "مفتاح ملف المصدر", 255);
      require(source &&
        source.sourceKey ===
          sourceKey, "مفتاح المصدر يحتاج ملفًا خاصًا وبصمة محتوى موثوقة");
    }
    const semanticKey = JSON.stringify(
      lines
        .map((line: OpData) => [
          commercialVariantKey(line),
          line.grade,
          line.pairs,
        ])
        .sort((a: any, b: any) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b)),
        ),
    );
    if (sourceKey !== undefined)
      require(!state.records.some(
        (item) =>
          item.kind === "stock_entry" && item.data.sourceKey === sourceKey,
      ) &&
        !state.events.some(
          (event) =>
            event.action === "stock.receive" &&
            event.snapshot.sourceKey === sourceKey,
        ), "تم تأكيد صفوف ملف المصدر نفسها مسبقًا", "CONFLICT");
    row = create(
      "stock_entry",
      {
        commercialWorkflowVersion: 2,
        lines,
        signature: d.signature,
        reviewed: true,
        confirmedAt: at,
        confirmedBy: actor.id,
        ...(sourceKey !== undefined ? { sourceKey, semanticKey } : {}),
        ...(source
          ? { source }
          : d.source !== undefined
            ? { source: txt(d.source, "المصدر", 1000) }
            : {}),
        attachments: fileList(d.attachments ?? []),
        pairs: lines.reduce((sum: number, line: OpData) => sum + line.pairs, 0),
      },
      "received",
    );
    for (const line of lines)
      if (line.pairs > 0) ctx.movement(row, line, line.pairs, "in");
  } else if (action === "sales.save" && (!row || isCommercialV2(row))) {
    ctx.signed();
    only([
      "customerId",
      "lines",
      "signature",
      "attachments",
      "planId",
      "commercialWorkflowVersion",
    ]);
    require(d.commercialWorkflowVersion === undefined ||
      d.commercialWorkflowVersion === 2, "إصدار المسار التجاري غير صالح");
    if (row) {
      own(row);
      status(["draft"]);
      require(!state.records.some(
        (item) =>
          ["sales_dispatch", "invoice", "production_order"].includes(
            item.kind,
          ) &&
          (item.data.saleId === row!.id || item.data.salesOrderId === row!.id),
      ), "الطلب مرتبط بآثار ولا يمكن تعديله", "CONFLICT");
    }
    const c = customer(d.customerId);
    require(Array.isArray(d.lines) &&
      d.lines.length > 0 &&
      d.lines.length <= 100, "بنود الطلب مطلوبة بحد أقصى 100 بند");
    const lines = d.lines.map((line: unknown) => {
      require(recordObject(line) &&
        line.amount === undefined &&
        line.price === undefined, "لا أسعار على طلب العميل الابتدائي");
      return { ...basicLine(line), deliveredPairs: 0, invoicedPairs: 0 };
    });
    require(new Set(
      lines.map((line: OpData) => JSON.stringify([line.barcode, line.grade])),
    ).size === lines.length, "بند المنتج والنخب مكرر؛ اجمع الكمية في بند واحد");
    const data = {
      ...c,
      commercialWorkflowVersion: 2,
      lines,
      signature: d.signature,
      attachments: fileList(d.attachments ?? []),
      planId: monthlyPlan(d, "sales", riyadhDate(at)),
      salespersonId: row?.ownerId ?? actor.id,
    };
    if (row) {
      touch(row);
      row.data = {
        ...data,
        ...(row.data.adminLifecycle
          ? { adminLifecycle: copy(row.data.adminLifecycle) }
          : {}),
      };
    } else row = create("sales_order", data);
  } else if (
    [
      "sales.send",
      "sales.approve",
      "sales.reject",
      "sales.sendWarehouse",
      "sales.file",
      "sales.deliver",
    ].includes(action) &&
    isCommercialV2(row)
  ) {
    ctx.signed();
    if (action === "sales.send") {
      only(["signature"]);
      own(row!);
      status(["draft"]);
      touch(row!);
      row!.status = "sent";
      Object.assign(row!.data, {
        sentAt: at,
        sentBy: actor.id,
        sentSignature: d.signature,
        sendCount: (row!.data.sendCount ?? 0) + 1,
      });
    } else if (action === "sales.approve") {
      only(["signature", "notes"]);
      status(["sent"]);
      require(actor.id !==
        row!
          .ownerId, "اعتماد الطلب يحتاج مديرًا مستقلًا عن صاحب الطلب", "FORBIDDEN");
      touch(row!);
      row!.status = "approved_returned";
      row!.assigneeId = row!.ownerId;
      Object.assign(row!.data, {
        approvedAt: at,
        approvedBy: actor.id,
        approvedByName: actor.name,
        approvalSignature: d.signature,
        approvedVersion: row!.version,
        approvedSendCount: row!.data.sendCount,
        ...(d.notes !== undefined
          ? { approvalNotes: txt(d.notes, "ملاحظات الاعتماد", 4000) }
          : {}),
      });
    } else if (action === "sales.reject") {
      only(["signature", "reason"]);
      status(["sent"]);
      touch(row!);
      row!.status = "rejected";
      Object.assign(row!.data, {
        reason: txt(d.reason, "سبب الرفض", 2000),
        rejectedAt: at,
        rejectedBy: actor.id,
        rejectedByName: actor.name,
        rejectionSignature: d.signature,
      });
    } else if (action === "sales.file") {
      only(["signature"]);
      own(row!);
      status(["rejected"]);
      touch(row!);
      row!.status = "filed";
      Object.assign(row!.data, {
        filedAt: at,
        filedBy: actor.id,
        filingSignature: d.signature,
      });
    } else if (action === "sales.sendWarehouse") {
      only(["signature"]);
      own(row!);
      status(["approved_returned"]);
      require(state.events.some(
        (event) =>
          event.recordId === row!.id &&
          event.action === "sales.approve" &&
          event.version === row!.data.approvedVersion &&
          event.actorId === row!.data.approvedBy &&
          event.signature === row!.data.approvalSignature,
      ) &&
        row!.data.approvedSendCount === row!.data.sendCount &&
        !!row!.data.approvalSignature &&
        Number.isSafeInteger(
          row!.data.approvedBy,
        ), "الاعتماد لا يطابق إصدار الطلب الحالي", "CONFLICT");
      touch(row!);
      row!.status = "approved";
      Object.assign(row!.data, {
        warehouseReceivedAt: at,
        dueAt: ctx.deadline(at),
        warehouseForwardedBy: actor.id,
        warehouseForwardSignature: d.signature,
        warehouseForwardedApprovalVersion: row!.data.approvedVersion,
        warehouseForwardedAt: at,
      });
    } else {
      only(["lines", "mode", "signature", "notes", "attachments"]);
      status(["approved", "partial"]);
      require(state.events.some(
        (event) =>
          event.recordId === row!.id &&
          event.action === "sales.approve" &&
          event.version === row!.data.approvedVersion &&
          event.actorId === row!.data.approvedBy &&
          event.signature === row!.data.approvalSignature,
      ) &&
        row!.data.warehouseForwardedBy === row!.ownerId &&
        !!row!.data.warehouseForwardedAt &&
        !!row!.data.warehouseForwardSignature &&
        row!.data.warehouseForwardedApprovalVersion ===
          row!.data.approvedVersion &&
        row!.data.approvedSendCount === row!.data.sendCount &&
        !!row!.data
          .approvalSignature, "يجب إعادة الطلب المعتمد لصاحبه ثم إرساله صراحةً للمستودع", "CONFLICT");
      require(["full", "partial"].includes(d.mode), "نوع التسليم غير صالح");
      require(Array.isArray(d.lines) &&
        d.lines.length > 0 &&
        d.lines.length <= row!.data.lines.length, "بنود الصرف مطلوبة");
      const seen = new Set<number>(),
        sale = row!;
      const lines = d.lines.map((input: OpData) => {
        require(recordObject(input), "بند الصرف غير صالح");
        const index = qty(input.index, "رقم البند", true),
          line = sale.data.lines[index];
        require(line && !seen.has(index), "بند الصرف غير موجود أو مكرر");
        seen.add(index);
        for (const field of [
          "barcode",
          "name",
          "size",
          "color",
          "colorNumber",
          "grade",
        ])
          if (input[field] !== undefined)
            require(input[field] === line[field], "هوية بند الصرف ثابتة");
        const count = qty(input.pairs, "الصرف");
        require(count <=
          line.pairs - line.deliveredPairs, "الصرف يتجاوز المتبقي", "CONFLICT");
        return {
          index,
          name: line.name,
          size: line.size,
          color: line.color,
          colorNumber: line.colorNumber ?? "",
          barcode: line.barcode,
          grade: line.grade,
          pairs: count,
          allocations: ctx.allocate(sale, index, count),
        };
      });
      const dispatch = create(
        "sales_dispatch",
        {
          commercialWorkflowVersion: 2,
          saleId: sale.id,
          customerId: sale.data.customerId,
          customer: copy(sale.data.customer),
          salespersonId: sale.ownerId,
          planId: sale.data.planId,
          lines,
          pairs: lines.reduce(
            (sum: number, line: OpData) => sum + line.pairs,
            0,
          ),
          dispatchedAt: at,
          dispatchedBy: actor.id,
          signature: d.signature,
          mode: d.mode,
          attachments: fileList(d.attachments ?? []),
          notes:
            d.notes === undefined ? "" : txt(d.notes, "ملاحظات الصرف", 4000),
          approvedVersion: sale.data.approvedVersion,
          approvedBy: sale.data.approvedBy,
          approvalSignature: sale.data.approvalSignature,
          warehouseForwardedAt: sale.data.warehouseForwardedAt,
        },
        "dispatched",
        sale.ownerId,
      );
      for (const line of lines)
        for (const allocation of line.allocations) {
          const movement = state.movements.find(
            (item) => item.id === allocation.movementId,
          )!;
          movement.recordId = dispatch.id;
        }
      recompute(sale);
      if (d.mode === "full")
        require(!sale.data.shortages
          .length, "الصرف الكامل يجب أن يغطي كل المتبقي");
      sale.data.deliveredAt = at;
      sale.data.deliverySignature = d.signature;
      row = sale;
    }
  } else if (action === "invoice.save") {
    require(!row, "الفاتورة الفعلية لا تعدل مباشرة؛ استخدم التصحيح الموثق", "CONFLICT");
    ctx.signed();
    only([
      "customerId",
      "saleId",
      "invoiceNumber",
      "invoiceDate",
      "pairs",
      "amount",
      "paymentMethod",
      "dueDate",
      "attachments",
      "signature",
      "planId",
    ]);
    row = create("invoice", invoiceData(d), "issued");
    if (row.data.saleId)
      recompute(state.records.find((item) => item.id === row!.data.saleId)!);
  } else if (action === "collection.save") {
    require(!row, "التحصيل المنفذ لا يعدل مباشرة؛ استخدم التصحيح الموثق", "CONFLICT");
    ctx.signed();
    only([
      "customerId",
      "amount",
      "method",
      "receiptNumber",
      "receiptDate",
      "receiptAttachments",
      "transferAttachments",
      "attachments",
      "signature",
      "invoiceId",
      "planId",
    ]);
    row = create("collection", collectionData(d), "collected");
  } else if (
    action === "record.correct" &&
    isCommercialV2(row) &&
    [
      "invoice",
      "collection",
      "sales_dispatch",
      "stock_entry",
      "customer",
    ].includes(row!.kind)
  ) {
    ctx.signed();
    const original = row!,
      reason = txt(d.reason, "سبب التصحيح", 2000),
      mode = d.mode ?? "cancel";
    require(mode === "cancel" || mode === "replace", "نوع التصحيح غير صالح");
    require(!voided(original.id), "السجل مصحح بالفعل", "CONFLICT");
    const isCustomer = original.kind === "customer";
    require(isCustomer
      ? mode === "replace"
      : ["invoice", "collection"].includes(original.kind) ||
          mode === "cancel", isCustomer
      ? "العميل يصحح باستبدال حقوله الموثقة فقط؛ استخدم التعطيل لوقفه"
      : "الصرف وإدخال المخزون يدعمان إلغاءً موثقًا فقط ثم إصدار سجل جديد", "CONFLICT");
    require(mode === "replace"
      ? recordObject(d.replacement)
      : d.replacement === undefined, "بيانات البديل مطلوبة للاستبدال فقط");
    if (original.kind === "invoice" && original.data.saleId)
      require(!state.records.some(
        (item) =>
          item.kind === "return" &&
          item.status === "received" &&
          item.data.saleId === original.data.saleId &&
          active(item),
      ), "راجع وصحح المرتجعات الفعلية المرتبطة أولًا قبل تصحيح الفاتورة", "CONFLICT");
    if (original.kind === "invoice")
      require(!state.records.some(
        (item) =>
          item.kind === "collection" &&
          item.data.invoiceId === original.id &&
          active(item),
      ), "ألغ تخصيصات التحصيل المرتبطة أولًا قبل تصحيح الفاتورة", "CONFLICT");
    if (original.kind === "sales_dispatch")
      require(!state.records.some(
        (item) =>
          item.kind === "invoice" &&
          item.data.saleId === original.data.saleId &&
          active(item) &&
          (item.data.lines ?? []).some((line: OpData) =>
            (line.allocations ?? []).some(
              (allocation: OpData) => allocation.dispatchId === original.id,
            ),
          ),
      ), "ألغ الفواتير المرتبطة بالصرف أولًا قبل عكس المخزون", "CONFLICT");
    const correction = create(
      "correction",
      {
        targetId: original.id,
        targetKind: original.kind,
        originalId: original.id,
        originalKind: original.kind,
        originalVersion: original.version,
        originalSnapshot: copy(original),
        mode,
        effect: isCustomer ? "amend" : "void",
        reason,
        signature: d.signature,
        correctedAt: at,
        correctedBy: actor.id,
        invoiceAmountDelta:
          original.kind === "invoice" ? -original.data.amount : 0,
        returnAmountDelta: 0,
        collectionAmountDelta:
          original.kind === "collection" ? -original.data.amount : 0,
        stockMovementIds: [],
        financialEffects: [],
      },
      "applied",
      original.ownerId,
    );
    if (["sales_dispatch", "stock_entry"].includes(original.kind)) {
      const type = original.kind === "sales_dispatch" ? "sale" : "in";
      const movements = state.movements.filter(
        (item) => item.recordId === original.id && item.type === type,
      );
      require(movements.reduce((sum, item) => sum + item.pairs, 0) ===
        original.data
          .pairs, "حركات السجل الفعلية لا تطابق الكمية الأصلية", "CONFLICT");
      for (const movement of movements) {
        const result = ctx.movement(
          correction,
          {
            ...movement,
            correctionId: correction.id,
            originalMovementId: movement.id,
          },
          movement.pairs,
          type === "sale" ? "correction_in" : "correction_out",
          movement.batchId,
        );
        correction.data.stockMovementIds.push(result.id);
      }
    }
    let replacement: OpRecord | undefined;
    if (mode === "replace") {
      operational(original);
      if (isCustomer) {
        const data = saveCustomerData({ ...original.data, ...d.replacement });
        require(!state.records.some(
          (item) =>
            item.kind === "customer" &&
            item.id !== original.id &&
            item.data.commercialRegistration === data.commercialRegistration &&
            adminLifecycleState(item) !== "deleted",
        ), "السجل التجاري مسجل لعميل آخر", "CONFLICT");
        touch(original);
        original.data = {
          ...data,
          ...(original.data.importSource
            ? { importSource: copy(original.data.importSource) }
            : {}),
          ...(original.data.adminLifecycle
            ? { adminLifecycle: copy(original.data.adminLifecycle) }
            : {}),
        };
        correction.data.updatedFields = copy(d.replacement);
        correction.data.resultVersion = original.version;
      } else {
        const data =
          original.kind === "invoice"
            ? invoiceData(
                d.replacement,
                original.data.salespersonId ?? original.ownerId,
              )
            : collectionData(
                d.replacement,
                original.data.salespersonId ?? original.ownerId,
              );
        replacement = create(original.kind, data, original.status);
        replacement.ownerId = original.ownerId;
        replacement.data.replacesId = original.id;
        replacement.data.correctionId = correction.id;
        correction.data.replacementId = replacement.id;
      }
    }
    if (["invoice", "collection"].includes(original.kind))
      correction.data.financialEffects.push({
        account: original.kind === "invoice" ? "sales" : "collections",
        amount: -original.data.amount,
        originalRecordId: original.id,
        ...(replacement ? { replacementRecordId: replacement.id } : {}),
      });
    for (const saleId of new Set(
      [original.data.saleId, replacement?.data.saleId].filter(Boolean),
    )) {
      const sale = state.records.find(
        (item) => item.id === saleId && item.kind === "sales_order",
      );
      if (sale) recompute(sale);
    }
    row = correction;
  } else return { handled: false };
  return { handled: true, record: row };
}
