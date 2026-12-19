import { isGoalV2, monthlyGoalCanRead, monthlyGoalTransition, MonthlyGoalError, MONTHLY_GOAL_ACTIONS } from "./operations-goals";
import {
  applyCommercialCommand,
  isCommercialV2,
  commercialLifecycleDependents,
} from "./operations-commercial-domain";
import {
  MAX_MATERIAL_REQUEST_LINES,
  MATERIAL_UNITS,
  materialsDeadline,
} from "./operations-materials";
import {
  applyProductionCompoundCommand,
  PRODUCTION_COMPOUND_ACTIONS,
  type ProductionCommandResult,
  type ProductionCommandOptions,
} from "./operations-production-commands";
import { calculateProductionYarnUsage } from "./operations-production-calculations";
import { productionOrderUnallocatedPairs, productionSourceUnallocatedPairs } from "./operations-production-allocation";
import { resolveProductionSource, productionPlanIsAvailable, productionPlanHasEffects, productionPlanProductBinding, productionSourceIdentity, batchUsesProductionSource, productionPlanLineRecord } from "./operations-production-source";
import {
  canonicalBatchYarnUsage,
  getYarnCustodyBalance,
  hasProductionYarnEffect,
} from "./operations-yarn-custody";
import {
  productionOrderIdentity,
  storedProductionOrderPairs,
  productionOrderStorageIsFinished,
} from "./operations-order-tracking";
import { validateOrderReceiptAt } from "./operations-order-input";
import {
  createOrderMediaSnapshot,
  imageReference,
  isOrderOrProductReferenceImage,
  orderMediaForRecord,
  sharedExecutionImageForRecord,
  type SharedExecutionImage,
  type OrderMediaFile,
} from "./operations-order-media";
import {
  adminLifecycleState,
  commandOperationalBlockers,
  isRecordLifecycleAction,
  operationalBlockers,
  operationalBlockerMessage,
  recordAdminPolicy,
} from "./operations-admin-lifecycle";
import { orderReceiptIsCurrent } from "./operations-order-receipt";
import {
  isSalesApprovalManager,
  productionOrderRequiresApproval,
  productionOrderApprovalIsCurrent,
  SALES_APPROVAL_DEPARTMENT_ALIASES,
  operationsSignatureError,
} from "./operations-order-approval";
import {
  executeProductionOrderDeletion,
  isProductionOrderCascadeDeleted,
  isRetiredProductionOrderCommand,
  productionOrderDeletionPlan,
} from "./operations-order-cascade";
import {
  buildProductCatalog,
  canManageProducts,
  canManageProductCosts,
  compatibleProductProfile,
  normalizeProductBasics,
  normalizeProductCostProfile,
  normalizeTechnicalProfile,
  PRODUCT_BASIC_FIELDS,
  PRODUCT_IDENTITY_FIELDS,
  sameProductIdentity,
  sameYarnComposition,
} from "./operations-products";
import {
  validateOrderComposition,
  orderTechnicalSpecifications,
} from "./operations-order-composition";
import {
  OP_MODULES,
  PRODUCT_TYPES,
  STAGE_NAMES,
  riyadhDate,
  type OpActor,
  type OpCommand,
  type OpData,
  type OpEvent,
  type OpModule,
  type OpMovement,
  type OpRecord,
  type OpState,
  type RecordKind,
} from "./operations-model";

const PRODUCTION_SOURCE_FIELDS = ["sourceKind", "productionSourceId", "sourceReference", "sourceDate", "sourceVersion", "sourcePairs", "planId", "planReference", "planDate", "planLineId", "planLineSnapshot", "planContentVersion", "planReceiptContentVersion", "planApprovedVersion", "planApprovalSnapshot", "sourceMediaSnapshot"];

/** This module has no I/O. IDs, signatures, timestamps and every quantity effect are server-owned. */
export class OperationsError extends Error {
  constructor(
    public code: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT",
    message: string,
  ) {
    super(message);
    this.name = "OperationsError";
  }
}
function fail(
  message: string,
  code: OperationsError["code"] = "BAD_REQUEST",
): never {
  throw new OperationsError(code, message);
}
function check(
  value: unknown,
  message: string,
  code: OperationsError["code"] = "BAD_REQUEST",
): asserts value {
  if (!value) fail(message, code);
}
const clone = <T>(value: T): T => structuredClone(value);
const aliases: Record<string, string> = {
  الإنتاج: "production",
  machines: "production",
  المكائن: "production",
  ...SALES_APPROVAL_DEPARTMENT_ALIASES,
  المستودع: "warehouse",
  المستودعات: "warehouse",
  التخزين: "storage",
  الروسو: "rosso",
  القلب: "qalb",
  "مانع الانزلاق": "antislip",
  الكاوية: "kawiya",
  الفحص: "inspection",
  التغليف: "packing",
  التخطيط: "planning",
  "خدمة العملاء": "customer_service",
  "خدمات العملاء": "customer_service",
  customerService: "customer_service",
  customers_service: "customer_service",
  customer_services: "customer_service",
  service: "customer_service",
};
export function operationDepartment(actor: OpActor): string {
  const d = String(actor.department ?? "").trim();
  return aliases[d] ?? d;
}
const admin = (a: OpActor) => a.role === "admin";
const manager = (a: OpActor) => ["manager", "supervisor"].includes(a.role);
const productionManager = (a: OpActor) =>
  manager(a) && operationDepartment(a) === "production";
const salesManager = (a: OpActor) =>
  manager(a) && operationDepartment(a) === "sales";
const warehouse = (a: OpActor) =>
  ["warehouse", "storage"].includes(operationDepartment(a));
const stageWorker = (a: OpActor) =>
  Object.hasOwn(STAGE_NAMES, operationDepartment(a));
function permissionList(value: unknown): string[] {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return Array.isArray(value)
    ? value.filter((x): x is string => typeof x === "string")
    : [];
}
function permissionTools(actor: OpActor): OpData {
  let value = actor.toolPermissions;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as OpData)
    : {};
}
const boardReader = (a: OpActor) =>
  [
    "upper_management",
    "board_representative",
    "board_chair",
    "executive_management",
  ].includes(operationDepartment(a));
export function permissionsFor(actor: OpActor): OpModule[] {
  if (actor.isActive === 0) return [];
  if (admin(actor)) return [...OP_MODULES];
  const configured = permissionTools(actor);
  if (configured.operations_configured === true)
    return OP_MODULES.filter((p) =>
      p === "warehouse"
        ? warehouse(actor) &&
          configured.sales === true &&
          configured.warehouse !== false
        : configured[p] === true,
    );
  const d = operationDepartment(actor),
    result = new Set<OpModule>();
  if (d === "production") {
    result.add("orders");
    result.add("production");
  }
  if (productionManager(actor)) result.add("stages");
  if (stageWorker(actor) || warehouse(actor)) result.add("stages");
  if (d === "customer_service") {
    result.add("sales");
  }
  if (d === "sales") {
    result.add("orders");
    result.add("sales");
    result.add("returns");
  }
  if (warehouse(actor)) {
    result.add("production");
    result.add("orders");
    result.add("sales");
    result.add("returns");
  }
  if (boardReader(actor)) {
    result.add("reports");
    result.add("kpis");
  }
  if (d === "planning" || manager(actor)) result.add("planning");
  for (const p of permissionList(actor.allowedSections))
    if (OP_MODULES.includes(p as OpModule)) result.add(p as OpModule);
  let tools = actor.toolPermissions;
  if (typeof tools === "string") {
    try {
      tools = JSON.parse(tools);
    } catch {
      tools = null;
    }
  }
  if (tools && typeof tools === "object" && !Array.isArray(tools))
    for (const p of ["reports", "kpis"] as const)
      if ((tools as OpData)[p] === true) result.add(p);
  if (result.size) {
    result.add("reports");
    result.add("kpis");
  }
  if (warehouse(actor) && result.has("sales") && permissionTools(actor).warehouse !== false) result.add("warehouse");
  else result.delete("warehouse");
  return OP_MODULES.filter((p) => result.has(p));
}
const modules: Record<RecordKind, OpModule> = {
  product: "orders",
  production_order: "orders",
  yarn_request: "orders",
  purchase_request: "orders",
  batch: "production",
  stage: "stages",
  label: "stages",
  sales_order: "sales",
  sales_dispatch: "sales",
  customer: "sales",
  stock_entry: "sales",
  invoice: "sales",
  collection: "sales",
  return: "returns",
  goal: "planning",
  machine: "production",
  shift: "production",
  correction: "reports",
};
function canSee(r: OpRecord, a: OpActor): boolean {
  if (a.isActive === 0) return false;
  if (admin(a)) return true;
  if (isGoalV2(r)) return adminLifecycleState(r) !== "deleted" && monthlyGoalCanRead(r, a);
  if (adminLifecycleState(r) === "deleted") return false;
  if (
    boardReader(a) &&
    permissionsFor(a).some((p) => p === "reports" || p === "kpis")
  )
    return true;
  if (r.kind === "goal" && productionPlanIsAvailable([r], r, a, permissionsFor(a).includes("production"))) return true;
  // Assigned goals are a narrow KPI read, not permission to enter or write planning.
  if (r.kind === "goal" && (r.ownerId === a.id || r.assigneeId === a.id))
    return permissionsFor(a).some((p) => p === "planning" || p === "kpis");
  if (r.kind === "correction")
    return (
      !!r.data.originalSnapshot &&
      r.data.originalSnapshot.kind !== "correction" &&
      canSee(r.data.originalSnapshot, a)
    );
  if (r.kind === "product")
    return permissionsFor(a).some(
      (p) => p === "orders" || p === "production" || p === "sales",
    );
  if (!permissionsFor(a).includes(modules[r.kind])) return false;
  if (r.kind === "production_order" && productionOrderRequiresApproval(r)) {
    if (
      r.ownerId === a.id ||
      (r.data.approvalManagerId === a.id && isSalesApprovalManager(a))
    )
      return true;
    if (
      !productionOrderApprovalIsCurrent(r) ||
      r.status === "filed" ||
      ["pending_approval", "approval_returned"].includes(r.status)
    )
      return false;
  }
  if (r.kind === "customer")
    return (
      permissionsFor(a).includes("sales") &&
      (r.status === "active" ||
        warehouse(a) ||
        operationDepartment(a) === "customer_service")
    );
  if (
    r.kind === "sales_order" &&
    isCommercialV2(r) &&
    warehouse(a) &&
    !salesManager(a) &&
    r.ownerId !== a.id
  )
    return (
      !!r.data.warehouseForwardedAt &&
      ["approved", "partial", "delivered"].includes(r.status)
    );
  if (r.kind === "sales_dispatch")
    return (
      salesManager(a) ||
      warehouse(a) ||
      r.ownerId === a.id ||
      r.data.salespersonId === a.id
    );
  if (r.kind === "stock_entry") return warehouse(a);
  if (r.kind === "machine" || r.kind === "shift") return true;
  if (r.ownerId === a.id || r.assigneeId === a.id) return true;
  if (r.kind === "stage" || r.kind === "label") return productionManager(a);
  if (r.kind === "production_order")
    return productionManager(a) && r.status !== "draft";
  if (r.kind === "yarn_request" || r.kind === "purchase_request")
    return (warehouse(a) && r.status !== "draft") || productionManager(a);
  if (r.kind === "batch") return productionManager(a);
  if (r.kind === "sales_order" || r.kind === "invoice")
    return (
      salesManager(a) ||
      (warehouse(a) &&
        ["approved", "partial", "delivered", "issued"].includes(r.status))
    );
  if (r.kind === "return")
    return salesManager(a) || (warehouse(a) && r.status !== "draft");
  if (r.kind === "collection") return salesManager(a);
  if (r.kind === "goal")
    return manager(a) && operationDepartment(a) === r.data.signingDepartment;
  return false;
}
export function visibleState(state: OpState, actor: OpActor): OpState {
  const records = state.records
      .filter((r) => canSee(r, actor))
      .map((r) => {
        const identity = productionOrderIdentity(state.records, r);
        return identity ? { ...r, data: { ...r.data, ...identity } } : r;
      }),
    ids = new Set(records.map((r) => r.id));
  // Warehouse and sales staff need the complete grade-aware ledger to see actual available stock;
  // movement metadata is redacted unless the source document is independently authorized.
  const stockAccess =
    actor.isActive !== 0 &&
    (admin(actor) ||
      (boardReader(actor) &&
        permissionsFor(actor).some((p) => p === "reports" || p === "kpis")) ||
      (warehouse(actor) && permissionsFor(actor).includes("sales")) ||
      (operationDepartment(actor) === "sales" &&
        permissionsFor(actor).includes("sales")));
  return clone({
    revision: state.revision,
    records,
    events: state.events.filter((e) => ids.has(e.recordId)),
    movements: state.movements
      .filter((m) => stockAccess || ids.has(m.recordId))
      .map((m) =>
        ids.has(m.recordId)
          ? m
          : {
              ...m,
              recordId: "",
              batchId: null,
              actorId: 0,
              salesOrderId: undefined,
              salesLineIndex: undefined,
              invoiceId: undefined,
              correctionId: undefined,
              originalMovementId: undefined,
              orderId: undefined,
              orderNumber: undefined,
              orderDate: undefined,
              orderKind: undefined,
            ...Object.fromEntries(PRODUCTION_SOURCE_FIELDS.map(field => [field, undefined])),
            },
      ),
  });
}

/** Count 48 exact elapsed working hours, skipping Friday in Asia/Riyadh (UTC+03, no DST). */
export function warehouseDeadline(approvedAt: string | Date): string {
  let t = new Date(approvedAt).getTime();
  check(Number.isFinite(t), "وقت الاعتماد غير صالح");
  let remaining = 48 * 60 * 60 * 1000;
  while (remaining > 0) {
    const local = new Date(t + 3 * 60 * 60 * 1000);
    const midnight =
      Date.UTC(
        local.getUTCFullYear(),
        local.getUTCMonth(),
        local.getUTCDate() + 1,
      ) -
      3 * 60 * 60 * 1000;
    if (local.getUTCDay() === 5) t = midnight;
    else {
      const used = Math.min(remaining, midnight - t);
      t += used;
      remaining -= used;
    }
  }
  return new Date(t).toISOString();
}
function text(value: unknown, field: string, max = 255): string {
  check(
    typeof value === "string" && value.trim().length > 0 && value.length <= max,
    `حقل ${field} مطلوب وغير صالح`,
  );
  return value.trim();
}
function orderNotes(value: unknown, field: string): string {
  if (value === undefined) return "";
  check(
    typeof value === "string" && value.length <= 4000,
    `${field} يجب أن تكون نصًا لا يتجاوز 4000 حرف`,
  );
  return value.trim();
}
function number(value: unknown, field: string, integer = false): number {
  check(
    typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= 2_147_483_647 &&
      (!integer || Number.isSafeInteger(value)),
    `كمية ${field} يجب أن تكون رقمًا ${integer ? "صحيحًا " : ""}غير سالب`,
  );
  return value;
}
const pairs = (v: unknown, field = "الأزواج") => number(v, field, true);
function positiveId(value: unknown): number {
  check(
    typeof value === "number" && Number.isSafeInteger(value) && value > 0,
    "يجب اختيار موظف مستلم صحيح",
  );
  return value;
}
function date(value: unknown, field: string): string {
  const v = text(value, field, 60);
  check(
    /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(v) &&
      Number.isFinite(new Date(v).getTime()),
    `تاريخ ${field} غير صالح`,
  );
  if (/^\d{4}-\d{2}-\d{2}$/.test(v))
    check(
      new Date(v).toISOString().slice(0, 10) === v,
      `تاريخ ${field} غير صالح`,
    );
  return v;
}
export function validateOperationsSignature(value: unknown): string {
  const error = operationsSignatureError(value);
  if (error) fail(error);
  return (value as string).trim();
}
/** Same raster signatures as the private upload service; no SVG, URLs or MIME-only masquerading. */
export function isSafeOperationsInlineRaster(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2_000_000) return false;
  const match =
    /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[2].length % 4 !== 0) return false;
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes: number[] = [];
  let bits = 0,
    buffer = 0;
  for (const character of match[2].slice(0, 24)) {
    if (character === "=") break;
    buffer = (buffer << 6) | alphabet.indexOf(character);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 255);
    }
  }
  if (match[1] === "png")
    return [137, 80, 78, 71, 13, 10, 26, 10].every(
      (byte, i) => bytes[i] === byte,
    );
  if (match[1] === "jpeg")
    return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  return (
    [82, 73, 70, 70].every((byte, i) => bytes[i] === byte) &&
    [87, 69, 66, 80].every((byte, i) => bytes[i + 8] === byte)
  );
}
export function validateOperationsProductImage(value: unknown): void {
  if (isSafeOperationsInlineRaster(value)) return;
  check(
    !!imageReference(value),
    "صورة المنتج مطلوبة: ارفع صورة raster خاصة معتمدة، وليس PDF أو رابطًا عامًا",
  );
  // Ownership and authoritative op_files MIME are repository checks under the same DB lock.
}

/** Server-owned resolution shared by the locked file validator and pure finish reducer. */
export function resolveExecutionImageForFinish(
  records: readonly OpRecord[],
  batch: OpRecord,
  suppliedImage: unknown,
  actor: OpActor,
): { image: unknown; shared?: SharedExecutionImage } {
  // Keep ancestors available to the eligibility/reference checks even when their
  // contents are not visible to the actor. Only visible, unblocked batches may source media.
  const visible = records.filter(
    (row) =>
      row.kind !== "batch" ||
      (canSee(row, actor) &&
        operationalBlockers([...records], row).length === 0),
  );
  const keyOf = (value: unknown) =>
    typeof value === "string" ? value : (value as OpData | null)?.key;
  let image = suppliedImage !== undefined ? suppliedImage : batch.data.image;
  let shared: SharedExecutionImage | undefined;
  if (image === undefined) {
    shared = sharedExecutionImageForRecord(visible, batch);
    image = shared?.file.key;
  }
  // An explicit empty/invalid value never falls through to a valid sibling image.
  validateOperationsProductImage(image);
  check(
    !isOrderOrProductReferenceImage(records, batch, image),
    "صورة أمر الإنتاج الأصلية أو دليل المنتج ليست صورة تنفيذ فعلية",
  );
  const key = keyOf(image);
  if (
    typeof key === "string" &&
    key.startsWith("private/operations/") &&
    key !== keyOf(batch.data.image)
  ) {
    const referenced = records.some(
      (row) =>
        row.kind === "batch" &&
        row.id !== batch.id &&
        keyOf(row.data.image) === key,
    );
    if (referenced) {
      // Re-check the selected key, not just the default earliest sibling. Ignore client provenance.
      shared = sharedExecutionImageForRecord(
        visible.filter(
          (row) =>
            row.kind !== "batch" ||
            row.id === batch.id ||
            keyOf(row.data.image) === key,
        ),
        { ...batch, data: { ...batch.data, image: undefined } },
      );
      check(
        shared?.file.key === key,
        "صورة التنفيذ المشتركة يجب أن تكون من دفعة منتهية مخوّلة لنفس أمر الإنتاج",
      );
    }
  }
  return { image, ...(shared ? { shared } : {}) };
}
function attachments(data: OpData, required = false) {
  const values = data.attachments ?? [];
  check(
    Array.isArray(values) &&
      values.length <= 20 &&
      (!required || values.length > 0),
    "المرفقات مطلوبة أو غير صالحة",
  );
  for (const v of values) {
    const url = typeof v === "string" ? v : (v?.key ?? v?.url);
    check(
      typeof url === "string" &&
        (url.startsWith("/api/op-files/") ||
          url.startsWith("private/operations/")) &&
        !url.includes("..") &&
        url.length <= 2048,
      "المرفق يجب أن يكون ملفًا خاصًا معتمدًا",
    );
  }
  data.attachments = clone(values);
}
function product(data: OpData, withType = true) {
  data.name = text(data.name, "المنتج");
  data.size = text(data.size, "المقاس", 100);
  data.color = text(data.color, "اللون", 100);
  if (withType) check(PRODUCT_TYPES.includes(data.type), "نوع المنتج غير صالح");
}
function customer(data: OpData) {
  check(
    data.customer &&
      typeof data.customer === "object" &&
      !Array.isArray(data.customer),
    "بيانات العميل مطلوبة",
  );
  data.customer.name = text(data.customer.name, "العميل");
  data.customer.phone = text(data.customer.phone, "الهاتف", 50);
}
function productionOrderCustomer(data: OpData) {
  customer(data);
  data.customer = fields(data.customer, ["name", "responsible", "phone"]);
  if (data.customer.responsible !== undefined) {
    check(
      typeof data.customer.responsible === "string" &&
        data.customer.responsible.length <= 200,
      "الشخص المسؤول يجب أن يكون نصًا لا يتجاوز 200 حرف",
    );
    data.customer.responsible = data.customer.responsible.trim();
  }
  if (data.source === "custom")
    data.customer.responsible = text(
      data.customer.responsible,
      "الشخص المسؤول",
    );
}
function requestedReceiptAt(value: unknown): string {
  try {
    return validateOrderReceiptAt(value);
  } catch (error) {
    return fail(
      error instanceof Error ? error.message : "موعد الاستلام المطلوب غير صالح",
    );
  }
}
function grade(value: unknown): "first" | "second" {
  check(value === "first" || value === "second", "النخب غير صالح");
  return value;
}
function fields(data: OpData, names: string[]): OpData {
  return Object.fromEntries(
    names
      .filter((name) => data[name] !== undefined)
      .map((name) => [name, clone(data[name])]),
  );
}
function stable(value: any): string {
  if (Array.isArray(value))
    return `[${value.map((v) => stable(v ?? null)).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(value[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
// Fixed-point thousandths prevent cumulative floating-point drift across partial rounds.
const materialInteger = (value: number) => Math.round(value * 1000);
const materialDifference = (left: number, right: number) =>
  (materialInteger(left) - materialInteger(right)) / 1000;
function materialQuantity(
  value: unknown,
  field: string,
  positive = false,
): number {
  const amount = number(value, field);
  check(
    Math.abs(amount * 1000 - Math.round(amount * 1000)) < 0.0001,
    `كمية ${field} تقبل ثلاث خانات عشرية كحد أقصى`,
  );
  const result = materialInteger(amount) / 1000;
  check(!positive || result > 0, `كمية ${field} يجب أن تكون موجبة`);
  return result;
}
function normalizeMaterialRequest(data: OpData): OpData {
  const lines = data.lines ?? [],
    materials = data.materials ?? [];
  check(
    Array.isArray(lines) &&
      Array.isArray(materials) &&
      lines.length + materials.length > 0 &&
      lines.length + materials.length <= MAX_MATERIAL_REQUEST_LINES,
    "يلزم من 1 إلى 15 صنفًا بإجمالي الخيوط والمواد الخام",
  );
  const row = (line: unknown): OpData => {
    check(
      line && typeof line === "object" && !Array.isArray(line),
      "بند الطلب غير صالح",
    );
    return line as OpData;
  };
  return {
    lines: lines.map((input: unknown) => {
      const line = row(input);
      const colorNumber = line.colorNumber;
      check(
        colorNumber === undefined ||
          (typeof colorNumber === "string" && colorNumber.length <= 100),
        "رقم اللون غير صالح",
      );
      return {
        name: text(line.name, "الخيط"),
        number: text(line.number, "رقم الخيط", 100),
        color: text(line.color, "اللون", 100),
        ...(colorNumber === undefined
          ? {}
          : { colorNumber: colorNumber.trim() }),
        grams: materialQuantity(line.grams, "الخيوط المطلوبة", true),
        issuedGrams: 0,
        receivedGrams: 0,
      };
    }),
    materials: materials.map((input: unknown) => {
      const line = row(input);
      check(
        (MATERIAL_UNITS as readonly unknown[]).includes(line.unit),
        "وحدة المواد الخام غير معتمدة",
      );
      return {
        name: text(line.name, "المادة الخام"),
        number: text(line.number, "رقم المادة الخام", 100),
        quantity: materialQuantity(line.quantity, "المواد المطلوبة", true),
        unit: line.unit,
        ...(line.unit === "أخرى"
          ? { otherUnit: text(line.otherUnit, "اسم الوحدة الأخرى", 100) }
          : {}),
        issuedQuantity: 0,
        receivedQuantity: 0,
      };
    }),
  };
}
function materialShortageDate(value: unknown, now: Date): string {
  check(
    typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
        value,
      ),
    "موعد توفير النواقص يتطلب تاريخًا ووقتًا صريحين ومنطقة زمنية",
  );
  // Reuse calendar validation (rejects Feb 30, date-only, missing time and invalid zones).
  const valid = requestedReceiptAt(value);
  check(
    new Date(valid).getTime() > now.getTime(),
    "موعد توفير النواقص يجب أن يكون في المستقبل",
  );
  return new Date(valid).toISOString();
}
function applyMaterialIssue(
  rows: OpData[],
  inputs: unknown,
  requested: string,
  issued: string,
  mode: string,
): OpData[] {
  if (inputs === undefined && (mode === "full" || rows.length === 0))
    inputs = rows.map((line, index) => ({
      index,
      [issued]: materialDifference(line[requested], line[issued]),
    }));
  check(
    Array.isArray(inputs) && inputs.length === rows.length,
    "بنود الصرف لا تطابق الطلب",
  );
  return rows.map((line, index) => {
    const input = inputs[index];
    check(
      input &&
        typeof input === "object" &&
        !Array.isArray(input) &&
        input.index === index,
      "ترتيب بنود الصرف غير صالح",
    );
    for (const field of [
      "name",
      "number",
      "color",
      "colorNumber",
      "unit",
      "otherUnit",
    ])
      if (input[field] !== undefined)
        check(input[field] === line[field], "هوية بنود الطلب ثابتة");
    const amount = materialQuantity(input[issued], "المصروف");
    const remaining = materialDifference(line[requested], line[issued]);
    check(
      materialInteger(amount) <= materialInteger(remaining),
      "الصرف يتجاوز المطلوب",
    );
    if (mode === "full")
      check(
        materialInteger(amount) === materialInteger(remaining),
        "الصرف الكامل يجب أن يغطي جميع المتبقي",
      );
    line[issued] =
      (materialInteger(line[issued]) + materialInteger(amount)) / 1000;
    return {
      ...clone(line),
      index,
      [issued]: amount,
      [issued === "issuedGrams"
        ? "cumulativeIssuedGrams"
        : "cumulativeIssuedQuantity"]: line[issued],
    };
  });
}

export function stockBalance(state: OpState, identity: OpData): number {
  return state.movements
    .filter(
      (m) =>
        m.barcode === identity.barcode &&
        m.name === identity.name &&
        m.size === identity.size &&
        m.color === identity.color &&
        m.grade === identity.grade,
    )
    .reduce(
      (sum, m) =>
        sum +
        (m.type === "sale" || m.type === "correction_out" ? -m.pairs : m.pairs),
      0,
    );
}
/** Financial originals remain immutable. Reports may use this instead of double-counting reversal deltas. */
export function isRecordVoided(state: OpState, id: string): boolean {
  return state.records.some(
    (r) =>
      r.kind === "correction" &&
      r.status === "applied" &&
      r.data.targetId === id &&
      r.data.effect === "void",
  );
}
const actionKinds: Record<string, RecordKind> = {
  "product.save": "product",
  "product.cost": "product",
  "product.delete": "product",
  "order.save": "production_order",
  "order.submit": "production_order",
  "order.send": "production_order",
  "order.approve": "production_order",
  "order.reject": "production_order",
  "order.deleteCascade": "production_order",
  "order.receive": "production_order",
  "order.return": "production_order",
  "order.file": "production_order",
  "yarn.submit": "yarn_request",
  "yarn.warehouseReceive": "yarn_request",
  "yarn.save": "yarn_request",
  "yarn.send": "yarn_request",
  "yarn.issue": "yarn_request",
  "yarn.receive": "yarn_request",
  "machine.save": "machine",
  "machine.syncApproved": "machine",
  "shift.save": "shift",
  "batch.start": "batch",
  "batch.startGroup": "batch",
  "batch.finish": "batch",
  "batch.finishAndSend": "batch",
  "batch.send": "batch",
  "stage.receive": "stage",
  "stage.deliver": "stage",
  "label.create": "stage",
  "label.print": "label",
  "stock.transfer": "stage",
  "customer.save": "customer",
  "customer.importBatch": "customer",
  "stock.receive": "stock_entry",
  "invoice.save": "invoice",
  "sales.sendWarehouse": "sales_order",
  "sales.file": "sales_order",
  "sales.save": "sales_order",
  "sales.send": "sales_order",
  "sales.approve": "sales_order",
  "sales.reject": "sales_order",
  "sales.deliver": "sales_order",
  "sales.toProduction": "sales_order",
  "collection.save": "collection",
  "return.save": "return",
  "return.send": "return",
  "return.receive": "return",
  "return.reject": "return",
  "goal.save": "goal",
  "goal.signManager": "goal",
  "goal.approve": "goal",
  "goal.return": "goal",
  "goal.dispute": "goal",
  "goal.resolve": "goal",
  "goal.receive": "goal",
  "record.correct": "correction",
  "record.delete": "correction",
  "record.disable": "correction",
  "record.restore": "correction",
};
function authorize(action: string, r: OpRecord | undefined, a: OpActor) {
  check(
    a.isActive !== 0 && Number.isSafeInteger(a.id) && a.id > 0,
    "الحساب غير مفعّل",
    "FORBIDDEN",
  );
  if ((r && isGoalV2(r) && action.startsWith("goal.")) || (MONTHLY_GOAL_ACTIONS as readonly string[]).includes(action)) return;
  if (isRecordLifecycleAction(action) || action === "order.deleteCascade") {
    check(
      admin(a) && a.isActive === 1,
      "إدارة الحذف والتعطيل وإعادة التفعيل للأدمن النشط فقط",
      "FORBIDDEN",
    );
    return;
  }
  if (action === "order.approve" || action === "order.reject") {
    check(
      !!r &&
        productionOrderRequiresApproval(r) &&
        r.status === "pending_approval" &&
        r.assigneeId === a.id &&
        r.data.approvalManagerId === a.id &&
        isSalesApprovalManager(a),
      "اعتماد أو رفض أمر الإنتاج لمدير التسويق والمبيعات النشط المعيّن والمخوّل فقط",
      "FORBIDDEN",
    );
    return;
  }
  if (
    r &&
    productionOrderRequiresApproval(r) &&
    ["order.save", "order.submit", "order.send"].includes(action)
  ) {
    check(
      admin(a) || r.ownerId === a.id,
      "تعديل وإعادة إرسال أمر الاعتماد للمنشئ أو الأدمن فقط",
      "FORBIDDEN",
    );
    check(
      permissionsFor(a).includes("orders"),
      "الوحدة غير مخوّلة لهذا الحساب",
      "FORBIDDEN",
    );
    return;
  }
  if (action === "order.receive" || action === "order.return") {
    check(
      !!r && r.assigneeId === a.id && (admin(a) || productionManager(a)),
      "قرار استلام أو إعادة أمر الإنتاج للمدير المعيّن فقط",
      "FORBIDDEN",
    );
    if (!admin(a))
      check(
        permissionsFor(a).includes("orders"),
        "الوحدة غير مخوّلة لهذا الحساب",
        "FORBIDDEN",
      );
    return;
  }
  if (
    action === "order.file" ||
    (r &&
      (r.status === "returned" || r.data.returnPending === true) &&
      ["order.save", "order.submit", "order.send"].includes(action))
  ) {
    check(
      !!r && (admin(a) || r.ownerId === a.id),
      "معالجة الأمر المعاد أو حفظه دون تنفيذ للمنشئ أو الأدمن فقط",
      "FORBIDDEN",
    );
    if (!admin(a))
      check(
        permissionsFor(a).includes("orders"),
        "الوحدة غير مخوّلة لهذا الحساب",
        "FORBIDDEN",
      );
    return;
  }
  if (action.startsWith("product.")) {
    check(
      action === "product.cost" ? canManageProductCosts(a) : canManageProducts(a),
      "إدارة المنتجات وتكلفتها للأدمن أو المستودعات المخولة أو مدير الإنتاج فقط",
      "FORBIDDEN",
    );
    if (!admin(a))
      check(
        permissionsFor(a).includes(warehouse(a) ? "warehouse" : "orders"),
        "الوحدة غير مخوّلة لهذا الحساب",
        "FORBIDDEN",
      );
    return;
  }
  if (
    action.startsWith("yarn.") &&
    ([
      "yarn.save",
      "yarn.submit",
      "yarn.send",
      "yarn.warehouseReceive",
    ].includes(action) ||
      r?.data.materialsWorkflowVersion === 2)
  ) {
    const storeAction =
      action === "yarn.issue" || action === "yarn.warehouseReceive";
    const permitted =
      admin(a) ||
      (manager(a) && (storeAction ? warehouse(a) : productionManager(a)));
    check(
      a.isActive === 1 && permitted && permissionsFor(a).includes("orders"),
      "الإجراء للمدير أو المشرف النشط المخوّل والمعيّن فقط",
      "FORBIDDEN",
    );
    if (
      r &&
      (storeAction ||
        action === "yarn.receive" ||
        r.data.materialsWorkflowVersion === 2)
    )
      check(
        a.id ===
          (storeAction
            ? r.data.warehouseManagerId
            : r.data.productionManagerId),
        "الإجراء للمستلم المعيّن فقط؛ لا توقيع نيابة عن آخر",
        "FORBIDDEN",
      );
    return;
  }
  if (
    [
      "customer.save",
      "customer.importBatch",
      "stock.receive",
      "invoice.save",
      "sales.sendWarehouse",
      "sales.file",
    ].includes(action) ||
    (r &&
      isCommercialV2(r) &&
      [
        "sales.save",
        "sales.send",
        "sales.toProduction",
        "sales.approve",
        "sales.reject",
        "sales.deliver",
      ].includes(action))
  ) {
    check(
      permissionsFor(a).includes("sales") && !boardReader(a),
      "الوحدة غير مخولة لهذا الحساب",
      "FORBIDDEN",
    );
    const own = !r || r.ownerId === a.id;
    const allowed = ["customer.save", "customer.importBatch"].includes(action)
      ? admin(a) ||
        warehouse(a) ||
        operationDepartment(a) === "customer_service"
      : ["stock.receive", "sales.deliver"].includes(action)
        ? admin(a) || warehouse(a)
        : ["sales.approve", "sales.reject"].includes(action)
          ? salesManager(a)
          : (admin(a) || operationDepartment(a) === "sales") && own;
    check(
      allowed,
      "لا تملك صلاحية الإجراء التجاري أو لست صاحب السجل",
      "FORBIDDEN",
    );
    return;
  }
  if (admin(a)) return;
  check(action !== "record.correct", "التصحيح للأدمن فقط", "FORBIDDEN");
  check(
    permissionsFor(a).includes(modules[actionKinds[action]]),
    "الوحدة غير مخوّلة لهذا الحساب",
    "FORBIDDEN",
  );
  check(
    !boardReader(a),
    "صلاحية الإدارة العليا قراءة التقارير فقط",
    "FORBIDDEN",
  );
  const d = operationDepartment(a),
    own = !r || r.ownerId === a.id;
  let allowed = false;
  if (action.startsWith("order."))
    allowed =
      permissionsFor(a).includes("orders") && (own || productionManager(a));
  if (["yarn.save", "yarn.send"].includes(action))
    allowed = d === "production" && own;
  if (action === "yarn.issue") allowed = warehouse(a);
  if (action === "yarn.receive")
    allowed = d === "production" && (own || r?.assigneeId === a.id);
  if (["machine.save", "shift.save"].includes(action))
    allowed = productionManager(a);
  if (action.startsWith("batch."))
    allowed = d === "production" && (own || productionManager(a));
  if (
    action.startsWith("stage.") ||
    action === "label.create" ||
    action === "stock.transfer"
  )
    allowed =
      !!r &&
      r.assigneeId === a.id &&
      (d === r.data.stage || (r.data.stage === "storage" && warehouse(a)));
  if (action === "label.print")
    allowed =
      !!r && (own || r.assigneeId === a.id) && (stageWorker(a) || warehouse(a));
  if (
    [
      "sales.save",
      "sales.send",
      "sales.toProduction",
      "collection.save",
    ].includes(action)
  )
    allowed = d === "sales" && (own || salesManager(a));
  if (["sales.approve", "sales.reject"].includes(action))
    allowed = salesManager(a);
  if (action === "sales.deliver") allowed = warehouse(a);
  if (["return.save", "return.send"].includes(action))
    allowed = d === "sales" && (own || salesManager(a));
  if (["return.receive", "return.reject"].includes(action))
    allowed = warehouse(a);
  if (action === "goal.save") allowed = (manager(a) || d === "planning") && own;
  if (action === "goal.signManager")
    allowed = manager(a) && !!r && r.ownerId !== a.id;
  check(
    allowed,
    "لا تملك صلاحية هذا الإجراء أو لست المستلم المعيّن",
    "FORBIDDEN",
  );
}

export function applyCommand(
  input: OpState,
  command: OpCommand,
  actor: OpActor,
  now: Date = new Date(),
  options: ProductionCommandOptions & {
    /** Authoritative private-file metadata supplied only by the locked repository. */
    orderMediaFiles?: ReadonlyMap<string, OrderMediaFile>;
    /** Resolved from the authoritative directory inside the repository transaction. */
    approvalManagerId?: number;
    customerCatalog?: OpRecord[];
    commercialImportSource?: { fileKey: string; fingerprint: string };
  } = {},
): ProductionCommandResult {
  check(command && typeof command === "object", "الأمر غير صالح");
  const internalKey =
    typeof options.productionCompoundRoot === "string" &&
    command.key?.startsWith(`${options.productionCompoundRoot}#production-`) &&
    command.key.length <= 200 &&
    /^[A-Za-z0-9._:#-]+$/.test(command.key);
  check(
    typeof command.key === "string" &&
      (/^[A-Za-z0-9._:-]{1,128}$/.test(command.key) || internalKey),
    "مفتاح الإجراء غير صالح",
  );
  if (command.action === "goal.save" && command.data?.goalWorkflowVersion !== undefined)
    check(command.data.goalWorkflowVersion === 2, "إصدار دورة الأهداف غير صالح");
  const kind = actionKinds[command.action];
  check(kind, "إجراء غير معروف");
  check(
    command.data &&
      typeof command.data === "object" &&
      !Array.isArray(command.data),
    "بيانات الأمر غير صالحة",
  );
  const previous = input.events.find((e) => e.key === command.key);
  const cascadeRetry =
    previous?.action === "order.deleteCascade" &&
    (command.action === "order.deleteCascade" ||
      command.action === "record.delete");
  check(
    !isRetiredProductionOrderCommand(input, command.key) || cascadeRetry,
    "مفتاح الإجراء متقاعد بعد حذف أمر الإنتاج؛ لا يمكن إعادة تنفيذ العملية المحذوفة",
    "CONFLICT",
  );
  if (previous) {
    if (command.action === "product.cost")
      authorize(command.action, undefined, actor);
    if (
      isRecordLifecycleAction(command.action) ||
      command.action === "order.deleteCascade"
    )
      authorize(command.action, undefined, actor);
    if (command.action === "record.correct")
      check(
        admin(actor) && actor.isActive !== 0,
        "التصحيح للأدمن فقط",
        "FORBIDDEN",
      );
    check(
      previous.actorId === actor.id &&
        actor.isActive !== 0 &&
        stable(previous.snapshot._command) === stable(command),
      "مفتاح الإجراء مستخدم لأمر آخر",
      "CONFLICT",
    );
    const record = input.records.find((r) => r.id === previous.recordId);
    check(record, "السجل غير موجود", "NOT_FOUND");
    // A successful command remains retryable after a tombstone without leaking it.
    const deletedRetry =
      adminLifecycleState(record) === "deleted" && !admin(actor);
    check(
      deletedRetry || canSee(record, actor),
      "السجل غير مخوّل",
      "FORBIDDEN",
    );
    const ids = previous.snapshot._compoundRecordIds;
    const records = Array.isArray(ids)
      ? ids.flatMap((id) => {
          const row = input.records.find((item) => item.id === id);
          return row &&
            canSee(row, actor) &&
            (admin(actor) || adminLifecycleState(row) !== "deleted")
            ? [clone(row)]
            : [];
        })
      : undefined;
    return {
      state: clone(input),
      record: deletedRetry ? undefined : clone(record),
      ...(records ? { records } : {}),
      idempotent: true,
    };
  }
  if (
    (PRODUCTION_COMPOUND_ACTIONS as readonly string[]).includes(command.action)
  )
    return applyProductionCompoundCommand(input, command, actor, now, options, {
      apply: applyCommand,
      error: (code, message) => new OperationsError(code, message),
      authorizeMachines: () => authorize("machine.save", undefined, actor),
      sourceAccess: { productionAllowed: permissionsFor(actor).includes("production"), canSee: record => canSee(record, actor) },
    });
  const state = clone(input),
    at = now.toISOString(),
    d = clone(command.data);
  let record = command.id
    ? state.records.find((r) => r.id === command.id)
    : undefined;
  if (!record && command.id && command.action.startsWith("product."))
    record = buildProductCatalog(
      state.records,
      (options.productCatalog ?? []).filter((r) =>
        /^legacy-product-\d+$/.test(r.id),
      ),
    ).find((r) => r.id === command.id);
  if (command.id) {
    check(record, "السجل غير موجود", "NOT_FOUND");
    check(
      command.action === "record.correct" ||
        isRecordLifecycleAction(command.action) ||
        record.kind === kind,
      "نوع السجل لا يطابق الإجراء",
    );
    check(
      Number.isSafeInteger(command.version) &&
        command.version === record.version,
      "تم تعديل السجل؛ حدّث الصفحة وحاول مجددًا",
      "CONFLICT",
    );
  } else
    check(
      [
        "product.save",
        "product.cost",
        "product.delete",
        "order.save",
        "order.submit",
        "yarn.save",
        "yarn.submit",
        "machine.save",
        "shift.save",
        "batch.start",
        "sales.save",
        "customer.save",
        "customer.importBatch",
        "stock.receive",
        "invoice.save",
        "collection.save",
        "return.save",
        "goal.save",
      ].includes(command.action),
      "معرّف السجل مطلوب",
    );
  authorize(command.action, record, actor);
  if (["sales.sendWarehouse", "sales.file"].includes(command.action))
    check(
      isCommercialV2(record),
      "هذا الإجراء خاص بالمسار التجاري الجديد؛ الطلب القديم يحتفظ بمساره التاريخي",
      "CONFLICT",
    );
  if (record?.kind === "batch" && command.action.startsWith("batch.")) {
    for (const field of ["plannedPairs", "productionAllocationVersion", ...PRODUCTION_SOURCE_FIELDS, "orderId", "planId"])
      check(
        d[field] === undefined || d[field] === record.data[field],
        "حصة الماكينة المعتمدة ثابتة ولا تتغير بعد بدء الإنتاج",
      );
  }
  if (
    command.action === "order.deleteCascade" ||
    (command.action === "record.delete" && record?.kind === "production_order")
  ) {
    check(
      record?.kind === "production_order",
      "أمر الإنتاج غير موجود",
      "NOT_FOUND",
    );
    check(
      Object.keys(d).every((key) =>
        [
          "reason",
          "signature",
          "confirmCascade",
          "expectedRevision",
          "financialAdjustments",
        ].includes(key),
      ),
      "حمولة حذف الأمر تقبل السبب والتوقيع والتأكيد وإصدار المراجعة والتخصيصات المالية فقط",
    );
    check(
      d.confirmCascade === true,
      "حذف أمر الإنتاج وتوابعه يتطلب تأكيدًا صريحًا؛ استخدم order.deleteCascade مع confirmCascade:true",
    );
    check(
      Number.isSafeInteger(d.expectedRevision) && d.expectedRevision >= 0,
      "إصدار مراجعة النطاق expectedRevision مطلوب",
    );
    check(
      d.expectedRevision === input.revision,
      "تغيرت بيانات العمليات بعد المراجعة؛ حدّث الصفحة وراجع نطاق الحذف مجددًا",
      "CONFLICT",
    );
    check(
      !isProductionOrderCascadeDeleted(record),
      "أمر الإنتاج محذوف بالفعل",
      "CONFLICT",
    );
    const reason = text(d.reason, "سبب حذف أمر الإنتاج", 4000);
    check(
      !/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(reason),
      "سبب الحذف يحتوي محتوى غير آمن",
    );
    const signature = validateOperationsSignature(d.signature);
    try {
      const plan = productionOrderDeletionPlan(input, record.id, {
        financialAdjustments: d.financialAdjustments,
      });
      return executeProductionOrderDeletion(
        input,
        plan,
        command,
        actor,
        at,
        reason,
        signature,
      );
    } catch (error) {
      if (error instanceof OperationsError) throw error;
      return fail(
        error instanceof Error
          ? error.message
          : "تعذر مراجعة روابط أمر الإنتاج",
        "CONFLICT",
      );
    }
  }
  const guardedOperation =
    command.action !== "record.correct" &&
    !isRecordLifecycleAction(command.action);
  const requireOperational = (row: OpRecord) => {
    if (!guardedOperation) return;
    const blocked = operationalBlockers(state.records, row);
    check(blocked.length === 0, operationalBlockerMessage(blocked), "CONFLICT");
  };
  if (guardedOperation) {
    if (record) requireOperational(record);
    const blocked = commandOperationalBlockers(state.records, d);
    check(blocked.length === 0, operationalBlockerMessage(blocked), "CONFLICT");
  }
  if (record && guardedOperation)
    check(
      !isRecordVoided(state, record.id),
      "السجل ملغى بتصحيح موثق",
      "CONFLICT",
    );
  const touched = new Set<string>();
  let yarnConsumptionEvent: { requestId: string; snapshot: OpData } | undefined;
  let seq = 0;
  const get = (id: unknown, expected: RecordKind): OpRecord => {
    check(typeof id === "string", "المرجع المرتبط مطلوب");
    const v = state.records.find((x) => x.id === id && x.kind === expected);
    check(v, "المرجع المرتبط غير موجود", "NOT_FOUND");
    requireOperational(v);
    return v;
  };
  const create = (
    k: RecordKind,
    data: OpData,
    status = "draft",
    assigneeId: number | null = null,
  ): OpRecord => {
    const id = `op-${state.revision + 1}-${++seq}`;
    // Cascades physically remove children; counting records would reuse surviving references.
    const n =
      state.records
        .filter((x) => x.kind === k)
        .reduce((max, row) => {
          const suffix = Number(row.reference.match(/-(\d+)$/)?.[1] ?? 0);
          return Math.max(max, suffix);
        }, 0) + 1;
    const v: OpRecord = {
      id,
      kind: k,
      reference: `${k.toUpperCase()}-${String(n).padStart(6, "0")}`,
      status,
      version: 1,
      ownerId: actor.id,
      assigneeId,
      createdAt: at,
      updatedAt: at,
      data: clone(data),
    };
    if (
      guardedOperation ||
      (command.action === "record.correct" && k !== "correction")
    ) {
      const blocked = commandOperationalBlockers(state.records, v.data);
      check(
        blocked.length === 0,
        operationalBlockerMessage(blocked),
        "CONFLICT",
      );
    }
    state.records.push(v);
    touched.add(id);
    return v;
  };
  const touch = (r: OpRecord) => {
    requireOperational(r);
    if (!touched.has(r.id)) {
      r.version++;
      r.updatedAt = at;
      touched.add(r.id);
    }
  };
  const status = (r: OpRecord, values: string[]) =>
    check(
      values.includes(r.status),
      "حالة السجل لا تسمح بهذا الإجراء",
      "CONFLICT",
    );
  const signed = () => validateOperationsSignature(d.signature);
  const assign = () => positiveId(d.receiverId);
  const materialStaff = (
    id: unknown,
    department: "production" | "warehouse",
  ): OpActor => {
    const person = options.staff?.find(
      (row) => row.id === id && row.isActive === 1,
    );
    check(
      person &&
        permissionsFor(person).includes("orders") &&
        (admin(person) ||
          (manager(person) &&
            (department === "warehouse"
              ? warehouse(person)
              : productionManager(person)))),
      department === "warehouse"
        ? "اختر مدير أو مشرف مستودعات مفعّلًا ومخوّلًا"
        : "مدير الإنتاج المعيّن غير مفعّل أو غير مخوّل",
      "FORBIDDEN",
    );
    return person;
  };
  const validateMaterialsParticipants = (data: OpData) => {
    const order = get(data.productionOrderId, "production_order");
    check(
      order.status === "sent" &&
        orderReceiptIsCurrent(order) &&
        order.assigneeId === data.productionManagerId,
      "أمر الإنتاج غير مستلم حاليًا من المدير المعيّن",
      "CONFLICT",
    );
    materialStaff(data.productionManagerId, "production");
    materialStaff(data.warehouseManagerId, "warehouse");
  };
  const linkPlan = (data: OpData) => {
    if (data.planId) {
      const plan = get(data.planId, "goal");
      check(
        admin(actor) ||
          plan.ownerId === actor.id ||
          plan.assigneeId === actor.id,
        "الخطة غير مخوّلة",
        "FORBIDDEN",
      );
      if (isGoalV2(plan) && ["production", "custom"].includes(plan.data.goalType)) {
        const lines = plan.data.lines;
        check(Array.isArray(lines) && lines.length > 0, "الهدف المرتبط لا يحتوي بنودًا");
        const lineId = data.planLineId ?? (lines.length === 1 ? lines[0].id : undefined);
        check(typeof lineId === "string" && lines.some((line: OpData) => line.id === lineId), "اختر بند الهدف المرتبط صراحة");
        data.planLineId = lineId;
      }
    }
  };
  const save = (k: RecordKind, data: OpData): OpRecord => {
    if (!record) return create(k, data);
    touch(record);
    const lifecycle = record.data.adminLifecycle;
    record.data = {
      ...clone(data),
      ...(lifecycle ? { adminLifecycle: clone(lifecycle) } : {}),
    };
    return record;
  };
  const productCatalog = () =>
    buildProductCatalog(
      state.records,
      (options.productCatalog ?? []).filter((r) =>
        /^legacy-product-\d+$/.test(r.id),
      ),
    );
  const selectedProduct = (id: unknown, version: unknown) => {
    check(typeof id === "string" && !!id, "اختر منتجًا صحيحًا");
    const selected = productCatalog().find((r) => r.id === id);
    check(selected, "المنتج غير موجود أو محذوف", "NOT_FOUND");
    check(
      Number.isSafeInteger(version) && selected.version === version,
      "تم تعديل المنتج؛ حدّث الصفحة وحاول مجددًا",
      "CONFLICT",
    );
    return selected;
  };
  const snapshotProduct = (r: OpRecord) => ({
    id: r.id,
    version: r.version,
    ...clone(r.data),
  });
  const saveProductBasics = (basics: OpData, selected?: OpRecord) => {
    const virtual = !!selected && /^legacy-product-\d+$/.test(selected.id);
    const matches =
      !selected || sameProductIdentity(selected.data, basics, virtual);
    if (!matches) {
      check(
        canManageProducts(actor),
        "تغيير هوية المنتج يتطلب صلاحية إدارة المنتجات",
        "FORBIDDEN",
      );
      selected = undefined;
    }
    if (!selected) {
      selected = productCatalog().find((r) =>
        sameProductIdentity(r.data, basics),
      );
    }
    if (!selected)
      return create(
        "product",
        {
          ...basics,
          signature: d.signature,
          signedAt: at,
          signedBy: actor.id,
        },
        "active",
      );
    if (!canManageProducts(actor) && selected.data.yarnComposition != null)
      check(
        sameYarnComposition(
          selected.data.yarnComposition,
          basics.yarnComposition,
        ),
        "تغيير تركيبة منتج محفوظ للأدمن أو مدير الإنتاج فقط",
        "FORBIDDEN",
      );
    const profile = compatibleProductProfile(
      selected.data,
      basics.yarnComposition,
    );
    const data: OpData = {
      ...selected.data,
      ...basics,
      signature: d.signature,
      signedAt: at,
      signedBy: actor.id,
    };
    delete data.technicalProfile;
    if (profile) data.technicalProfile = profile;
    if (/^legacy-product-\d+$/.test(selected.id))
      return create("product", data, "active");
    const real = get(selected.id, "product");
    touch(real);
    real.data = clone(data);
    return real;
  };
  const invalidateOrderReceipt = (data: OpData) => {
    for (const field of [
      "receivedAt",
      "receivedBy",
      "receivedByName",
      "receivedVersion",
      "receiveSignature",
      "receivedSendCount",
      "receiptNotes",
    ])
      delete data[field];
  };
  const orderHasEffects = (orderId: string) =>
    state.records.some(
      (x) =>
        (x.kind === "batch" && x.data.orderId === orderId) ||
        (x.kind === "yarn_request" &&
          x.data.productionOrderId === orderId &&
          (x.status !== "draft" ||
            x.data.receivedGrams > 0 ||
            (Array.isArray(x.data.lines) &&
              x.data.lines.some((line: OpData) => line.issuedGrams > 0)))),
    ) ||
    state.movements.some(
      (x) => x.orderId === orderId || x.recordId === orderId,
    );
  const orderNeedsResolution = (r: OpRecord) =>
    r.status === "returned" ||
    r.status === "approval_returned" ||
    r.data.returnPending === true;
  const resolveOrderReturn = (data: OpData, notes: string) => {
    Object.assign(data, {
      resolutionNotes: notes,
      resolvedAt: at,
      resolvedBy: actor.id,
      returnPending: false,
    });
  };
  const authorizeOrderRecipientChange = (r: OpRecord, receiverId: number) => {
    check(
      r.assigneeId === null ||
        r.assigneeId === receiverId ||
        admin(actor) ||
        r.ownerId === actor.id,
      "تغيير مستلم أمر الإنتاج للمنشئ أو الأدمن فقط",
      "FORBIDDEN",
    );
  };
  const invalidateOrderApproval = (data: OpData) => {
    for (const field of [
      "approvedAt",
      "approvedBy",
      "approvedByName",
      "approvalSignature",
      "approvalNotes",
      "approvedCycle",
      "approvedVersion",
    ])
      delete data[field];
  };
  const submitOrderApproval = (order: OpRecord) => {
    const candidates = (options.staff ?? []).filter(isSalesApprovalManager);
    const requested =
      d.approvalManagerId ??
      options.approvalManagerId ??
      order.data.approvalManagerId;
    const target =
      requested !== undefined
        ? candidates.find((person) => person.id === requested)
        : candidates.length === 1
          ? candidates[0]
          : undefined;
    check(
      target,
      candidates.length > 1 && requested === undefined
        ? "يوجد أكثر من مدير تسويق ومبيعات مؤهل؛ اختر مدير الاعتماد"
        : "لا يوجد مدير تسويق ومبيعات مفعّل ومخوّل؛ اختر مدير اعتماد صالحًا",
    );
    const requestedProduction =
      d.productionAssigneeId ??
      d.assigneeId ??
      d.receiverId ??
      options.productionReceiverId ??
      order.data.productionAssigneeId ??
      null;
    if (requestedProduction !== null) {
      positiveId(requestedProduction);
      const receiver = options.staff?.find(
        (person) =>
          person.id === requestedProduction &&
          person.isActive === 1 &&
          permissionsFor(person).includes("orders") &&
          (admin(person) || productionManager(person)),
      );
      check(receiver, "مدير الإنتاج المقصود غير مفعّل أو غير مخوّل");
    }
    invalidateOrderReceipt(order.data);
    invalidateOrderApproval(order.data);
    Object.assign(order.data, {
      approvalWorkflowVersion: 1,
      approvalCycle: (order.data.approvalCycle ?? 0) + 1,
      approvalManagerId: target.id,
      productionAssigneeId: requestedProduction,
      approvalSubmittedAt: at,
      approvalSubmittedBy: actor.id,
      approvalSubmittedByName: actor.name,
    });
    order.status = "pending_approval";
    order.assigneeId = target.id;
  };
  const validateApprovalOrder = (order: OpRecord) => {
    const actual = clone(order.data);
    product(actual);
    check(pairs(actual.pairs) > 0, "كمية الأمر مطلوبة");
    check(
      ["warehouse", "representative", "custom"].includes(actual.source),
      "مصدر الطلب غير صالح",
    );
    check(
      ["product", "sample"].includes(actual.orderKind),
      "نوع أمر الإنتاج غير صالح",
    );
    requestedReceiptAt(actual.dueAt);
    productionOrderCustomer(actual);
    validateOperationsSignature(actual.signature);
    const sourceSale = state.records.find(
      (item) => item.id === actual.salesOrderId && item.kind === "sales_order",
    );
    attachments(
      actual,
      !(actual.commercialShortageVersion === 2 && isCommercialV2(sourceSale)),
    );
    try {
      validateOrderComposition(actual.yarnComposition);
    } catch (error) {
      fail(
        error instanceof Error ? error.message : "استكمل تركيبة الخيوط 100%",
      );
    }
    if (actual.colorNumber !== undefined)
      check(
        typeof actual.colorNumber === "string" &&
          actual.colorNumber.length <= 100,
        "رقم اللون غير صالح",
      );
    if (actual.instructions !== undefined)
      check(
        typeof actual.instructions === "string" &&
          actual.instructions.length <= 4000,
        "تعليمات التنفيذ غير صالحة",
      );
  };
  const movement = (
    r: OpRecord,
    data: OpData,
    count: number,
    type: OpMovement["type"],
    batchId: string | null = null,
  ) => {
    check(count > 0, "الحركة تتطلب كمية موجبة");
    if (guardedOperation) {
      const blocked = commandOperationalBlockers(state.records, {
        ...data,
        ...(batchId ? { batchId } : {}),
      });
      check(
        blocked.length === 0,
        operationalBlockerMessage(blocked),
        "CONFLICT",
      );
    }
    if (type === "sale" || type === "correction_out")
      check(
        stockBalance(state, data) >= count,
        "رصيد المخزون التام غير كافٍ",
        "CONFLICT",
      );
    const index = state.movements.length + 1;
    state.movements.push({
      id: `move-${state.revision + 1}-${index}`,
      key: `${command.key}#movement-${index}`,
      at,
      recordId: r.id,
      batchId,
      barcode: data.barcode,
      name: data.name,
      size: data.size,
      color: data.color,
      grade: grade(data.grade),
      pairs: count,
      type,
      actorId: actor.id,
      ...(batchId
        ? { ...(productionOrderIdentity(state.records, get(batchId, "batch")) ?? {}), ...fields(get(batchId, "batch").data, PRODUCTION_SOURCE_FIELDS) }
        : {}),
      ...fields(data, [
        "colorNumber",
        "salesOrderId",
        "salesLineIndex",
        "invoiceId",
        "correctionId",
        "originalMovementId",
      ]),
    });
    return state.movements.at(-1)!;
  };
  const orderSnapshot = (order: OpRecord) =>
    createOrderMediaSnapshot({
      ...order,
      data: {
        ...order.data,
        attachments: Array.isArray(order.data.attachments)
          ? order.data.attachments.map((file: unknown) => {
              const key =
                typeof file === "string" ? file : (file as OpData | null)?.key;
              return options.orderMediaFiles?.get(key) ?? file;
            })
          : [],
      },
    });
  const inheritedOrderMedia = (row: OpRecord) => {
    if (Object.hasOwn(row.data, "orderMediaSnapshot"))
      return orderMediaForRecord(state.records, row);
    const batch = state.records.find(
      (r) => r.kind === "batch" && r.id === row.data.batchId,
    );
    if (batch && Object.hasOwn(batch.data, "orderMediaSnapshot"))
      return orderMediaForRecord(state.records, row);
    const order = state.records.find(
      (r) =>
        r.kind === "production_order" &&
        r.id === (row.data.orderId ?? batch?.data.orderId),
    );
    return order
      ? orderSnapshot(order)
      : orderMediaForRecord(state.records, row);
  };
  const stage = (
    batch: OpRecord,
    name: string,
    first: number,
    second: number,
    receiver: number,
    sourceId?: string,
  ) =>
    create(
      "stage",
      {
        batchId: batch.id,
        ...(sourceId ? { sourceId } : {}),
        ...productionOrderIdentity(state.records, batch),
        stage: name,
        barcode: batch.data.barcode,
        name: batch.data.name,
        size: batch.data.size,
        color: batch.data.color,
        ...fields(batch.data, ["colorNumber"]),
        type: batch.data.type,
        image: batch.data.image,
        orderMediaSnapshot: clone(
          inheritedOrderMedia(
            sourceId
              ? (state.records.find(
                  (row) => row.id === sourceId && row.kind === "stage",
                ) ?? batch)
              : batch,
          ),
        ),
        ...fields(batch.data, PRODUCTION_SOURCE_FIELDS),
        planId: batch.data.planId,
        planLineId: batch.data.planLineId,
        firstPairs: first,
        secondPairs: second,
        deliveredFirstPairs: 0,
        deliveredSecondPairs: 0,
        damagedPairs: 0,
        damagedFirstPairs: 0,
        damagedSecondPairs: 0,
        convertedPairs: 0,
        remainingFirstPairs: first,
        remainingSecondPairs: second,
      },
      "pending",
      receiver,
    );
  const identity = (data: OpData) =>
    fields(data, ["barcode", "name", "size", "color", "grade"]);
  const sameIdentity = (x: OpData, y: OpData) =>
    stable(identity(x)) === stable(identity(y));
  const sameVariant = (x: OpData, y: OpData) =>
    ["name", "size", "color", "grade"].every((k) => x[k] === y[k]);
  const activeInvoices = (sale: OpRecord) =>
    state.records.filter(
      (r) =>
        r.kind === "invoice" &&
        r.data.saleId === sale.id &&
        !isRecordVoided(state, r.id),
    );
  const recomputeSale = (sale: OpRecord) => {
    touch(sale);
    const invoices = activeInvoices(sale);
    sale.data.lines.forEach((line: OpData, index: number) => {
      line.deliveredPairs = invoices.reduce(
        (sum, invoice) =>
          sum +
          invoice.data.lines
            .filter((l: OpData) => l.index === index)
            .reduce((n: number, l: OpData) => n + l.pairs, 0),
        0,
      );
      check(
        line.deliveredPairs <= line.pairs,
        "الفواتير تتجاوز طلب البيع",
        "CONFLICT",
      );
    });
    sale.data.invoicedAmount = invoices.reduce(
      (sum, invoice) => sum + invoice.data.amount,
      0,
    );
    sale.data.shortages = sale.data.lines
      .map((l: OpData, index: number) => ({
        ...l,
        index,
        missingPairs: l.pairs - l.deliveredPairs,
      }))
      .filter((l: OpData) => l.missingPairs > 0);
    const delivered = sale.data.lines.reduce(
      (sum: number, l: OpData) => sum + l.deliveredPairs,
      0,
    );
    sale.status = sale.data.shortages.length
      ? delivered
        ? "partial"
        : "approved"
      : "delivered";
  };
  const allocate = (sale: OpRecord, index: number, count: number) => {
    const line = sale.data.lines[index];
    const candidates: OpData[] = [identity(line)];
    for (const m of state.movements.filter(
      (m) => m.type === "in" && sameVariant(m, line),
    )) {
      const batch = state.records.find(
        (r) => r.kind === "batch" && r.id === m.batchId,
      );
      if (
        batch &&
        batch.data.salesOrderId === sale.id &&
        batch.data.salesLineIndex === index &&
        sameIdentity(batch.data.targetIdentity ?? {}, line) &&
        !candidates.some((c) => sameIdentity(c, m))
      )
        candidates.push({ ...identity(m), batchId: batch.id });
    }
    const allocations: OpData[] = [];
    let remaining = count;
    for (const lot of candidates) {
      const quantity = Math.min(
        remaining,
        Math.max(0, stockBalance(state, lot)),
      );
      if (quantity > 0) {
        const m = movement(
          sale,
          { ...lot, salesOrderId: sale.id, salesLineIndex: index },
          quantity,
          "sale",
          lot.batchId ?? null,
        );
        allocations.push({
          ...identity(lot),
          pairs: quantity,
          batchId: m.batchId,
          movementId: m.id,
        });
        remaining -= quantity;
      }
      if (!remaining) break;
    }
    check(
      remaining === 0,
      "رصيد المخزون التام المرتبط ببند البيع غير كافٍ؛ لا يجوز استبدال دفعة غير مرتبطة",
      "CONFLICT",
    );
    return allocations;
  };
  const dispatchInvoice = (sale: OpRecord, data: OpData): OpRecord => {
    check(["full", "partial"].includes(data.mode), "نوع التسليم غير صالح");
    text(data.invoiceNumber, "رقم الفاتورة", 100);
    date(data.invoiceDate, "الفاتورة");
    number(data.amount, "قيمة المفوتر");
    check(
      !state.records.some(
        (r) =>
          r.kind === "invoice" && r.data.invoiceNumber === data.invoiceNumber,
      ),
      "رقم الفاتورة مستخدم",
      "CONFLICT",
    );
    check(
      Array.isArray(data.lines) &&
        data.lines.length > 0 &&
        data.lines.length <= sale.data.lines.length,
      "بنود التسليم مطلوبة",
    );
    const seen = new Set<number>();
    const lines = data.lines.map((l: OpData) => {
      const index = pairs(l.index, "البند");
      check(!seen.has(index), "بند مكرر");
      seen.add(index);
      const line = sale.data.lines[index];
      check(line, "بند غير موجود");
      for (const f of ["barcode", "name", "size", "color", "grade"])
        if (l[f] !== undefined)
          check(l[f] === line[f], "هوية بند البيع المرسل ثابتة");
      const count = pairs(l.pairs);
      check(
        count > 0 && count <= line.pairs - line.deliveredPairs,
        "كمية التسليم تتجاوز المتبقي",
      );
      return {
        ...identity(line),
        pairs: count,
        index,
        allocations: allocate(sale, index, count),
      };
    });
    const invoice = create(
      "invoice",
      {
        saleId: sale.id,
        customer: sale.data.customer,
        planId: sale.data.planId,
        salespersonId: sale.ownerId,
        invoiceNumber: data.invoiceNumber,
        invoiceDate: data.invoiceDate,
        amount: data.amount,
        pairs: lines.reduce((sum: number, l: OpData) => sum + l.pairs, 0),
        lines,
        signature: data.signature,
      },
      "issued",
      sale.ownerId,
    );
    for (const line of lines)
      for (const allocation of line.allocations) {
        const m = state.movements.find((m) => m.id === allocation.movementId)!;
        m.recordId = invoice.id;
        m.invoiceId = invoice.id;
      }
    recomputeSale(sale);
    if (data.mode === "full")
      check(
        !sale.data.shortages.length,
        "التسليم الكامل يجب أن يغطي كل المتبقي",
      );
    sale.data.deliveredAt = at;
    sale.data.deliverySignature = data.signature;
    return invoice;
  };
  const invoiceMovements = (invoice: OpRecord): OpMovement[] => {
    if (isCommercialV2(invoice)) {
      const portions: OpMovement[] = [];
      for (const line of invoice.data.lines ?? [])
        for (const allocation of line.allocations ?? []) {
          const source = state.movements.find(
            (item) => item.id === allocation.movementId && item.type === "sale",
          );
          check(
            source &&
              Number.isSafeInteger(allocation.pairs) &&
              allocation.pairs > 0 &&
              Number.isSafeInteger(allocation.offsetPairs) &&
              allocation.offsetPairs >= 0 &&
              allocation.offsetPairs + allocation.pairs <= source.pairs,
            "تخصيص الفاتورة لا يطابق جزءًا موثقًا من الصرف الفعلي",
            "CONFLICT",
          );
          portions.push({ ...source, pairs: allocation.pairs });
        }
      check(
        portions.reduce((sum, item) => sum + item.pairs, 0) ===
          invoice.data.pairs,
        "كمية الفاتورة لا تطابق تخصيصات الصرف الفعلي",
        "CONFLICT",
      );
      return portions;
    }
    const ids = invoice.data.lines.flatMap((l: OpData) =>
      (l.allocations ?? []).map((a: OpData) => a.movementId),
    );
    const event = state.events.find(
      (e) =>
        e.snapshot._command?.data?.invoiceNumber ===
          invoice.data.invoiceNumber &&
        e.snapshot._command?.action === "sales.deliver",
    );
    const movements = state.movements.filter(
      (m) =>
        m.type === "sale" &&
        (ids.includes(m.id) ||
          m.invoiceId === invoice.id ||
          m.recordId === invoice.id ||
          (event &&
            m.recordId === invoice.data.saleId &&
            m.key.startsWith(`${event.key}#movement-`))),
    );
    check(
      movements.reduce((sum, m) => sum + m.pairs, 0) === invoice.data.pairs,
      "لا يمكن التصحيح: آثار الفاتورة الفعلية غير متطابقة",
      "CONFLICT",
    );
    return movements;
  };
  const activeReturns = (saleId: string) =>
    state.records.filter(
      (r) =>
        r.kind === "return" &&
        r.status === "received" &&
        r.data.saleId === saleId &&
        !isRecordVoided(state, r.id),
    );
  const validateLinkedReturns = (sale: OpRecord, extra?: OpData) => {
    const returns = activeReturns(sale.id).map((r) => r.data);
    if (extra) returns.push(extra);
    const sold = activeInvoices(sale).flatMap((invoice) =>
      invoiceMovements(invoice),
    );
    for (const ret of returns) {
      const returnedPairs = returns
        .filter((r) => sameIdentity(r, ret))
        .reduce((sum, r) => sum + r.pairs, 0);
      const soldPairs = sold
        .filter((m) => sameIdentity(m, ret))
        .reduce((sum, m) => sum + m.pairs, 0);
      check(
        returnedPairs <= soldPairs,
        "المرتجع يتجاوز الكمية المباعة فعليًا من الدفعة",
        "CONFLICT",
      );
    }
    check(
      returns.reduce((sum, r) => sum + r.amount, 0) <= sale.data.invoicedAmount,
      "قيمة المرتجعات تتجاوز المفوتر فعليًا",
      "CONFLICT",
    );
  };
  const validateReturn = (data: OpData) => {
    product(data, false);
    customer(data);
    text(data.barcode, "الباركود", 100);
    grade(data.grade);
    check(pairs(data.pairs) > 0, "كمية المرتجع مطلوبة");
    text(data.reason, "سبب المرتجع", 2000);
    text(data.invoiceNumber, "فاتورة المرتجع", 100);
    date(data.invoiceDate, "فاتورة المرتجع");
    number(data.amount, "قيمة المرتجع");
    check(
      !state.records.some(
        (r) =>
          r.kind === "return" &&
          r.status === "received" &&
          r.data.invoiceNumber === data.invoiceNumber,
      ),
      "فاتورة المرتجع مستخدمة",
      "CONFLICT",
    );
    if (data.saleId) {
      const sale = get(data.saleId, "sales_order");
      check(
        sale.data.customer.name === data.customer.name,
        "عميل المرتجع لا يطابق البيع",
      );
      validateLinkedReturns(sale, data);
    }
  };
  const a = command.action;
  const commercial = applyCommercialCommand({
    state,
    command,
    actor,
    at,
    record,
    customerCatalog: options.customerCatalog,
    productCatalog,
    files: options.orderMediaFiles,
    importSource: options.commercialImportSource,
    create,
    touch,
    signed,
    movement,
    allocate,
    stockBalance: (identity) => stockBalance(state, identity),
    deadline: warehouseDeadline,
    fail,
  });
  if (commercial.handled) {
    record = commercial.record;
  } else if (isRecordLifecycleAction(a)) {
    const reason = text(d.reason, "سبب الإجراء الإداري", 4000);
    const signature = signed();
    const policy = recordAdminPolicy(state, record!);
    const previousState = adminLifecycleState(record!);
    if (a === "record.delete")
      check(
        commercialLifecycleDependents(state, record!).length === 0,
        "العميل مرتبط بمعاملات محفوظة؛ اختر التعطيل بدل الحذف",
        "CONFLICT",
      );
    if (a === "record.delete")
      check(
        policy.canDelete,
        policy.blockers.join("؛ ") || "لا يمكن حذف السجل؛ اختر التعطيل",
        "CONFLICT",
      );
    if (a === "record.disable")
      check(policy.canDisable, "السجل محذوف أو معطل بالفعل", "CONFLICT");
    if (a === "record.restore")
      check(
        policy.canRestore,
        policy.blockers.join("؛ ") ||
          "إعادة التفعيل للمعطل فقط؛ المحذوف لا يستعاد",
        "CONFLICT",
      );
    const before = clone(record!);
    touch(record!);
    record!.data.adminLifecycle = {
      state:
        a === "record.delete"
          ? "deleted"
          : a === "record.disable"
            ? "disabled"
            : "active",
      reason,
      at,
      by: actor.id,
      byName: actor.name,
      signature,
      previousState,
    };
    d._adminLifecycleBefore = before;
  } else if (a === "product.save") {
    signed();
    if (record) status(record, ["active"]);
    const selected =
      record ??
      (d.productId
        ? selectedProduct(d.productId, d.productVersion)
        : undefined);
    let basics: OpData;
    try {
      basics = normalizeProductBasics({
        ...(selected?.data ?? {}),
        ...fields(d, [...PRODUCT_BASIC_FIELDS]),
      });
    } catch (error) {
      return fail(
        error instanceof Error ? error.message : "بيانات المنتج غير صالحة",
      );
    }
    if (!selected)
      check(
        !productCatalog().some((r) => sameProductIdentity(r.data, basics)),
        "المنتج موجود بالفعل؛ اختره وعدّل بالإصدار الحالي",
        "CONFLICT",
      );
    record = saveProductBasics(basics, selected);
  } else if (a === "product.cost") {
    signed();
    const allowedFields = command.id
      ? ["components", "manufacturingCostPerPair", "signature"]
      : ["components", "manufacturingCostPerPair", "signature", "productId", "productVersion"];
    check(Object.keys(d).every(key => allowedFields.includes(key)),
      "التكلفة تقبل المكونات وأسعارها وتكلفة التصنيع والتوقيع فقط؛ الهوية والإجماليات خادمية");
    check(command.id ? /^op-\d+-\d+$/.test(command.id)
      : /^legacy-product-\d+$/.test(d.productId) && command.version === undefined,
      "اختر معرّف المنتج الحقيقي وإصداره أو مرجع المنتج القديم وإصداره داخل البيانات فقط");
    check(d.manufacturingCostPerPair === null || typeof d.manufacturingCostPerPair === "number",
      "تكلفة التصنيع يجب أن تكون رقمًا أو null عند غيابها");
    check(Array.isArray(d.components) && d.components.every((row: unknown) => row && typeof row === "object" && !Array.isArray(row) &&
      Object.keys(row).every(key => ["name", "grams", "unitPricePerKg"].includes(key)) &&
      ((row as OpData).unitPricePerKg === null || typeof (row as OpData).unitPricePerKg === "number")),
      "مكونات التكلفة تقبل الاسم والجرامات والسعر الصريح أو null فقط");
    const selected = record ?? selectedProduct(d.productId, d.productVersion);
    status(selected, ["active"]);
    requireOperational(selected);
    let profile: ReturnType<typeof normalizeTechnicalProfile>;
    try {
      profile = normalizeProductCostProfile(selected.data, d.components, d.manufacturingCostPerPair);
    } catch (error) {
      return fail(error instanceof Error ? error.message : "بيانات تكلفة المنتج غير صالحة");
    }
    const data = { ...selected.data, technicalProfile: clone(profile),
      costUpdatedAt: at, costUpdatedBy: actor.id, costUpdatedByName: actor.name, costSignature: d.signature };
    if (/^legacy-product-\d+$/.test(selected.id)) record = create("product", data, "active");
    else {
      record = get(selected.id, "product");
      touch(record);
      record.data = clone(data);
    }
  } else if (a === "product.delete") {
    fail(
      "حذف المنتج انتقل إلى الإدارة الموحدة للأدمن: اختر الحذف لغير المنفذ أو التعطيل مع حفظ الآثار",
      "CONFLICT",
    );
  } else if (a === "order.save" || a === "order.submit") {
    const needsResolution = !!record && orderNeedsResolution(record);
    const requiresApproval = !record || productionOrderRequiresApproval(record);
    if (record) {
      status(record, [
        "draft",
        "sent",
        "returned",
        "pending_approval",
        "approval_returned",
      ]);
      check(
        !orderHasEffects(record.id),
        "لا يمكن تعديل أمر له آثار إنتاج أو صرف",
        "CONFLICT",
      );
    }
    signed();
    const resolutionNotes =
      needsResolution && (a === "order.submit" || requiresApproval)
        ? text(d.resolutionNotes, "بيان معالجة الأمر المعاد", 4000)
        : undefined;
    check(
      d.amount === undefined && d.price === undefined,
      "لا مبالغ في أمر الإنتاج الابتدائي",
    );
    const productId =
      d.productId === undefined
        ? record?.data.productId
        : d.productId || undefined;
    const selected =
      productId !== undefined
        ? selectedProduct(
            productId,
            d.productVersion ??
              (d.productId === undefined
                ? record?.data.productVersion
                : undefined),
          )
        : undefined;
    check(
      selected || canManageProducts(actor),
      "إضافة منتج جديد للأدمن أو مدير الإنتاج فقط",
      "FORBIDDEN",
    );
    const data = {
      ...(record?.data ?? {}),
      ...(selected ? fields(selected.data, [...PRODUCT_BASIC_FIELDS]) : {}),
      ...fields(d, [
        "name",
        "size",
        "color",
        "colorNumber",
        "yarnComposition",
        "pairs",
        "type",
        "source",
        "customer",
        "dueAt",
        "durationHours",
        "signature",
        "attachments",
        "planId",
        "planLineId",
        "orderKind",
        "instructions",
      ]),
    };
    data.orderKind = data.orderKind ?? "product";
    check(
      ["product", "sample"].includes(data.orderKind),
      "نوع أمر الإنتاج يجب أن يكون منتجًا أو عينة",
    );
    if (data.instructions !== undefined) {
      check(
        typeof data.instructions === "string" &&
          data.instructions.length <= 4000,
        "تعليمات التنفيذ يجب ألا تتجاوز 4000 حرف",
      );
      data.instructions = data.instructions.trim();
    }
    product(data);
    if (data.colorNumber !== undefined) {
      check(
        typeof data.colorNumber === "string" && data.colorNumber.length <= 100,
        "رقم اللون يجب أن يكون نصًا لا يتجاوز 100 حرف",
      );
      data.colorNumber = data.colorNumber.trim();
    }
    try {
      data.yarnComposition = validateOrderComposition(data.yarnComposition);
      data.technicalSpecifications = orderTechnicalSpecifications(
        data.yarnComposition,
      );
    } catch (error) {
      fail(
        error instanceof Error
          ? error.message
          : "تركيب الخيوط غير صالح؛ المجموع المطلوب 100%",
      );
    }
    pairs(data.pairs);
    check(data.pairs > 0, "كمية الأمر مطلوبة");
    check(
      ["warehouse", "representative", "custom"].includes(data.source),
      "مصدر الطلب غير صالح",
    );
    data.dueAt = requestedReceiptAt(data.dueAt);
    if (data.durationHours !== undefined)
      number(data.durationHours, "مدة التنفيذ القديمة");
    validateOperationsSignature(data.signature);
    const shortageSale = state.records.find(
      (item) =>
        item.kind === "sales_order" && item.id === record?.data.salesOrderId,
    );
    attachments(
      data,
      !(
        record?.data.commercialShortageVersion === 2 &&
        isCommercialV2(shortageSale)
      ),
    );
    data.attachments = data.attachments.map((file: unknown) => {
      const key =
        typeof file === "string" ? file : (file as OpData | null)?.key;
      return options.orderMediaFiles?.get(key) ?? file;
    });
    linkPlan(data);
    productionOrderCustomer(data);
    if (record && !canManageProducts(actor))
      check(
        sameProductIdentity(record.data, data),
        "تغيير هوية المنتج يتطلب صلاحية إدارة المنتجات",
        "FORBIDDEN",
      );
    let basics: OpData;
    try {
      basics = normalizeProductBasics(data);
    } catch (error) {
      return fail(
        error instanceof Error ? error.message : "بيانات المنتج غير صالحة",
      );
    }
    const master = saveProductBasics(basics, selected);
    Object.assign(data, basics, {
      productId: master.id,
      productVersion: master.version,
      productSnapshot: snapshotProduct(master),
    });
    invalidateOrderReceipt(data);
    record = save("production_order", data);
    record.data.orderNumber = record.reference;
    record.data.orderDate = record.createdAt;
    if (requiresApproval) {
      if (resolutionNotes !== undefined)
        resolveOrderReturn(record.data, resolutionNotes);
      submitOrderApproval(record);
    } else if (a === "order.submit") {
      const receiverId = positiveId(
        d.assigneeId ?? d.receiverId ?? options.productionReceiverId,
      );
      authorizeOrderRecipientChange(record, receiverId);
      record.assigneeId = receiverId;
      if (resolutionNotes !== undefined)
        resolveOrderReturn(record.data, resolutionNotes);
      record.status = "sent";
      record.data.sentAt = at;
      record.data.sendCount = (record.data.sendCount ?? 0) + 1;
    } else if (needsResolution) record.data.returnPending = true;
    record.data.orderMediaSnapshot = orderSnapshot(record);
  } else if (a === "order.send") {
    status(record!, [
      "draft",
      "sent",
      "returned",
      "pending_approval",
      "approval_returned",
    ]);
    check(
      !orderHasEffects(record!.id),
      "لا يمكن إعادة إرسال أمر له آثار إنتاج أو صرف",
      "CONFLICT",
    );
    signed();
    const resolutionNotes = orderNeedsResolution(record!)
      ? text(d.resolutionNotes, "بيان معالجة الأمر المعاد", 4000)
      : undefined;
    const requiresApproval = productionOrderRequiresApproval(record!);
    const receiverId = requiresApproval
      ? undefined
      : positiveId(
          d.assigneeId ??
            d.receiverId ??
            options.productionReceiverId ??
            record!.assigneeId,
        );
    if (receiverId !== undefined)
      authorizeOrderRecipientChange(record!, receiverId);
    touch(record!);
    invalidateOrderReceipt(record!.data);
    if (resolutionNotes !== undefined)
      resolveOrderReturn(record!.data, resolutionNotes);
    record!.data.signature = d.signature;
    if (requiresApproval) submitOrderApproval(record!);
    else {
      record!.data.sentAt = at;
      record!.data.sendCount = (record!.data.sendCount ?? 0) + 1;
      record!.status = "sent";
      record!.assigneeId = receiverId!;
    }
    record!.data.orderMediaSnapshot = orderSnapshot(record!);
  } else if (a === "order.approve" || a === "order.reject") {
    status(record!, ["pending_approval"]);
    check(
      record!.data.approvalWorkflowVersion === 1 &&
        Number.isSafeInteger(record!.data.approvalCycle) &&
        record!.data.approvalCycle > 0,
      "دورة اعتماد أمر الإنتاج غير صالحة",
      "CONFLICT",
    );
    check(
      !orderHasEffects(record!.id),
      "لا يمكن اتخاذ قرار اعتماد لأمر له آثار إنتاج أو صرف",
      "CONFLICT",
    );
    check(
      Object.keys(d).every((key) =>
        (a === "order.approve"
          ? ["signature", "notes"]
          : ["signature", "reason", "notes"]
        ).includes(key),
      ),
      "قرار الاعتماد يقبل التوقيع والملاحظات وسبب الرفض فقط",
    );
    signed();
    const notes = orderNotes(d.notes, "ملاحظات الاعتماد");
    if (a === "order.approve") {
      validateApprovalOrder(record!);
      const receiverId = positiveId(
        options.productionReceiverId ?? record!.data.productionAssigneeId,
      );
      const receiver = options.staff?.find(
        (person) =>
          person.id === receiverId &&
          person.isActive === 1 &&
          permissionsFor(person).includes("orders") &&
          (admin(person) || productionManager(person)),
      );
      check(receiver, "مستلم أمر الإنتاج ليس مدير إنتاج مفعّلًا ومخوّلًا");
      const approvedVersion = record!.version;
      touch(record!);
      Object.assign(record!.data, {
        approvedAt: at,
        approvedBy: actor.id,
        approvedByName: actor.name,
        approvalSignature: d.signature,
        approvalNotes: notes,
        approvedCycle: record!.data.approvalCycle,
        approvedVersion,
        productionAssigneeId: receiverId,
        sentAt: at,
        sendCount: (record!.data.sendCount ?? 0) + 1,
      });
      invalidateOrderReceipt(record!.data);
      record!.status = "sent";
      record!.assigneeId = receiverId;
      record!.data.orderMediaSnapshot = orderSnapshot(record!);
    } else {
      const reason = text(d.reason, "سبب رفض اعتماد أمر الإنتاج", 4000);
      touch(record!);
      invalidateOrderApproval(record!.data);
      invalidateOrderReceipt(record!.data);
      Object.assign(record!.data, {
        approvalReturnReason: reason,
        approvalReturnNotes: notes,
        approvalReturnedAt: at,
        approvalReturnedBy: actor.id,
        approvalReturnedByName: actor.name,
        approvalReturnSignature: d.signature,
        approvalReturnedCycle: record!.data.approvalCycle,
      });
      record!.status = "approval_returned";
      record!.assigneeId = record!.ownerId;
    }
  } else if (a === "order.receive") {
    status(record!, ["sent"]);
    check(
      productionOrderApprovalIsCurrent(record!),
      "يلزم اعتماد التسويق والمبيعات لنسخة الأمر الحالية قبل استلام الإنتاج",
      "CONFLICT",
    );
    check(
      !orderNeedsResolution(record!),
      "يجب معالجة الأمر المعاد وإعادة إرساله قبل الاستلام",
      "CONFLICT",
    );
    check(
      !orderHasEffects(record!.id),
      "لا يمكن اتخاذ قرار استلام بعد آثار إنتاج أو صرف",
      "CONFLICT",
    );
    signed();
    const receiptNotes = orderNotes(d.notes, "ملاحظات الاستلام");
    check(
      !orderReceiptIsCurrent(record!),
      "تم استلام نسخة الإرسال بالفعل",
      "CONFLICT",
    );
    check(
      !state.events.some(
        (event) =>
          event.recordId === record!.id &&
          event.action === "order.receive" &&
          event.snapshot.receivedSendCount === record!.data.sendCount,
      ),
      "تم استلام نسخة الإرسال بالفعل؛ أعد إرسال المواصفات المعدلة",
      "CONFLICT",
    );
    check(
      Number.isSafeInteger(record!.data.sendCount) &&
        record!.data.sendCount > 0,
      "أمر الإنتاج غير مرسل",
      "CONFLICT",
    );
    if (
      !productionOrderRequiresApproval(record!) &&
      (!record!.data.productId ||
        /^legacy-product-\d+$/.test(record!.data.productId))
    ) {
      for (const field of PRODUCT_IDENTITY_FIELDS)
        if (d[field] !== undefined && record!.data[field] !== undefined)
          check(
            d[field] === record!.data[field],
            "هوية أمر الإنتاج ثابتة عند الاستلام",
          );
      const existing = productCatalog().find((r) =>
        record!.data.productId
          ? r.id === record!.data.productId
          : sameProductIdentity(r.data, record!.data),
      );
      if (
        existing ||
        d.yarnComposition !== undefined ||
        record!.data.yarnComposition !== undefined
      ) {
        let basics: OpData;
        try {
          basics = normalizeProductBasics({
            ...(existing?.data ?? {}),
            ...record!.data,
            ...fields(d, ["yarnComposition", "colorNumber", "type"]),
          });
        } catch (error) {
          return fail(
            error instanceof Error ? error.message : "استكمل مواصفات المنتج",
          );
        }
        const master = saveProductBasics(basics, existing);
        Object.assign(record!.data, basics, {
          productId: master.id,
          productVersion: master.version,
          productSnapshot: snapshotProduct(master),
        });
      }
    }
    touch(record!);
    Object.assign(record!.data, {
      receivedAt: at,
      receivedBy: actor.id,
      receivedByName: actor.name,
      receivedVersion: record!.version,
      receiveSignature: d.signature,
      receivedSendCount: record!.data.sendCount,
      receiptNotes,
    });
  } else if (a === "order.return") {
    status(record!, ["sent"]);
    check(
      productionOrderApprovalIsCurrent(record!),
      "يلزم اعتماد التسويق والمبيعات لنسخة الأمر الحالية",
      "CONFLICT",
    );
    check(
      !orderNeedsResolution(record!),
      "تمت إعادة الإرسال الحالي بالفعل",
      "CONFLICT",
    );
    check(
      !orderHasEffects(record!.id),
      "لا يمكن إعادة أمر له آثار إنتاج أو صرف",
      "CONFLICT",
    );
    check(
      Number.isSafeInteger(record!.data.sendCount) &&
        record!.data.sendCount > 0,
      "أمر الإنتاج غير مرسل",
      "CONFLICT",
    );
    const returnReason = text(d.reason, "سبب إعادة الأمر", 4000);
    const returnNotes = orderNotes(d.notes, "ملاحظات الإعادة");
    signed();
    touch(record!);
    invalidateOrderReceipt(record!.data);
    record!.status = "returned";
    Object.assign(record!.data, {
      returnReason,
      returnNotes,
      returnedAt: at,
      returnedBy: actor.id,
      returnedByName: actor.name,
      returnedTo: record!.ownerId,
      returnedSendCount: record!.data.sendCount,
      returnSignature: d.signature,
      returnCount: (record!.data.returnCount ?? 0) + 1,
      returnPending: true,
    });
  } else if (a === "order.file") {
    status(record!, ["returned", "approval_returned"]);
    check(
      !orderHasEffects(record!.id),
      "لا يمكن حفظ أمر له آثار إنتاج أو صرف دون تنفيذ",
      "CONFLICT",
    );
    const filingReason = text(d.reason, "سبب حفظ الأمر دون تنفيذ", 4000);
    signed();
    touch(record!);
    invalidateOrderReceipt(record!.data);
    if (record!.status === "approval_returned") {
      record!.data.filingStage = "approval";
      invalidateOrderApproval(record!.data);
    }
    record!.status = "filed";
    Object.assign(record!.data, {
      filingReason,
      filedAt: at,
      filedBy: actor.id,
      filedByName: actor.name,
      fileSignature: d.signature,
    });
  } else if (["yarn.save", "yarn.submit", "yarn.send"].includes(a)) {
    const sending = a !== "yarn.save";
    if (record)
      status(record, a === "yarn.send" ? ["draft", "sent"] : ["draft"]);
    signed();
    const requestNotes = text(
      d.notes ?? d.requestNotes,
      "الملاحظات والإجراءات",
      4000,
    );
    if (record?.status === "sent") {
      check(
        record.data.materialsWorkflowVersion === 2 &&
          !record.data.warehouseReceivedAt,
        "لا يمكن إعادة إرسال طلب قديم أو مستلم؛ احتفظ بالآثار التاريخية",
        "CONFLICT",
      );
      check(
        Object.keys(d).every((key) =>
          ["notes", "requestNotes", "signature"].includes(key),
        ),
        "هوية بنود الطلب ثابتة بعد الإرسال",
        "CONFLICT",
      );
      validateMaterialsParticipants(record.data);
      touch(record);
      Object.assign(record.data, {
        resendNotes: requestNotes,
        resendAt: at,
        resendBy: actor.id,
        resendByName: actor.name,
        resendSignature: d.signature,
        resendCount: (record.data.resendCount ?? 0) + 1,
      });
    } else {
      check(
        !record ||
          (!(record.data.lines ?? []).some(
            (line: OpData) => Number(line.issuedGrams) > 0,
          ) &&
            !(record.data.materials ?? []).some(
              (line: OpData) => Number(line.issuedQuantity) > 0,
            ) &&
            !record.data.receivedAt &&
            !record.data.warehouseReceivedAt),
        "لا يجوز استبدال بنود لها آثار صرف أو استلام",
        "CONFLICT",
      );
      const input = { ...(record?.data ?? {}), ...d };
      const order = get(input.productionOrderId, "production_order");
      check(
        order.status === "sent" && orderReceiptIsCurrent(order),
        "يلزم أمر إنتاج مرسل ومستلم حاليًا قبل طلب المواد",
        "CONFLICT",
      );
      check(
        actor.id === order.assigneeId,
        "إنشاء طلب المواد لمدير الإنتاج المعيّن على الأمر فقط",
        "FORBIDDEN",
      );
      const productionPerson = materialStaff(order.assigneeId, "production");
      const warehousePerson = materialStaff(
        positiveId(input.warehouseManagerId),
        "warehouse",
      );
      const data: OpData = {
        materialsWorkflowVersion: 2,
        productionOrderId: order.id,
        ...productionOrderIdentity(state.records, order),
        ...fields(order.data, [
          "name",
          "size",
          "color",
          "colorNumber",
          "pairs",
          "type",
          "orderKind",
          "productId",
          "productVersion",
          "productSnapshot",
          "yarnComposition",
          "instructions",
        ]),
        productionManagerId: productionPerson.id,
        productionManagerName: productionPerson.name,
        warehouseManagerId: warehousePerson.id,
        warehouseManagerName: warehousePerson.name,
        requestNotes,
        signature: d.signature,
        attachments: input.attachments ?? [],
        ...normalizeMaterialRequest(input),
        responseCount: 0,
        receivedResponseCount: 0,
        receivedGrams: 0,
      };
      attachments(data);
      record = save("yarn_request", data);
      if (sending) {
        record.status = "sent";
        record.assigneeId = warehousePerson.id;
        Object.assign(record.data, {
          sentAt: at,
          sentBy: actor.id,
          sentByName: productionPerson.name,
          sendCount: 1,
          supplyDeadlineAt: materialsDeadline(at),
        });
      }
    }
  } else if (a === "yarn.warehouseReceive") {
    check(
      record!.data.materialsWorkflowVersion === 2,
      "استلام المستودع متاح للدورة الجديدة فقط",
      "CONFLICT",
    );
    status(record!, ["sent"]);
    validateMaterialsParticipants(record!.data);
    check(
      !record!.data.warehouseReceivedAt,
      "تم استلام الطلب بالمستودع بالفعل",
      "CONFLICT",
    );
    const notes = text(d.notes, "الملاحظات والإجراءات", 4000);
    signed();
    touch(record!);
    record!.status = "warehouse_received";
    Object.assign(record!.data, {
      warehouseReceiptNotes: notes,
      warehouseReceivedAt: at,
      warehouseReceivedBy: actor.id,
      warehouseReceivedByName: actor.name,
      warehouseReceiveSignature: d.signature,
    });
  } else if (
    a === "yarn.issue" &&
    record!.data.materialsWorkflowVersion === 2
  ) {
    status(record!, ["warehouse_received", "partial"]);
    validateMaterialsParticipants(record!.data);
    check(
      record!.data.warehouseReceivedAt,
      "يجب استلام المستودع للطلب أولًا",
      "CONFLICT",
    );
    check(
      (record!.data.responseCount ?? 0) ===
        (record!.data.receivedResponseCount ?? 0),
      "يجب استلام الإنتاج للرد السابق قبل صرف رد جديد",
      "CONFLICT",
    );
    const notes = text(d.notes, "الملاحظات والإجراءات", 4000);
    signed();
    check(d.mode === "full" || d.mode === "partial", "نوع الصرف غير صالح");
    const responseLines = applyMaterialIssue(
      record!.data.lines,
      d.lines,
      "grams",
      "issuedGrams",
      d.mode,
    );
    const responseMaterials = applyMaterialIssue(
      record!.data.materials,
      d.materials,
      "quantity",
      "issuedQuantity",
      d.mode,
    );
    const missingLines = record!.data.lines
      .filter(
        (line: OpData) =>
          materialInteger(line.issuedGrams) < materialInteger(line.grams),
      )
      .map((line: OpData) => ({
        ...line,
        missingGrams: materialDifference(line.grams, line.issuedGrams),
      }));
    const missingMaterials = record!.data.materials
      .filter(
        (line: OpData) =>
          materialInteger(line.issuedQuantity) < materialInteger(line.quantity),
      )
      .map((line: OpData) => ({
        ...line,
        missingQuantity: materialDifference(line.quantity, line.issuedQuantity),
      }));
    const missing = missingLines.length + missingMaterials.length > 0;
    check(
      d.mode === "partial" ? missing : !missing,
      d.mode === "partial"
        ? "الصرف الجزئي يجب أن يترك نقصًا فعليًا"
        : "الصرف الكامل يجب أن يغطي جميع المتبقي",
    );
    const shortageDueAt = missing
      ? materialShortageDate(d.shortageDueAt, now)
      : null;
    touch(record!);
    record!.status = missing ? "partial" : "issued";
    record!.assigneeId = record!.data.productionManagerId;
    const responseCount = (record!.data.responseCount ?? 0) + 1;
    Object.assign(record!.data, {
      warehouseNotes: notes,
      respondedAt: at,
      respondedBy: actor.id,
      respondedByName: actor.name,
      issuedAt: at,
      issueSignature: d.signature,
      shortageDueAt,
      responseCount,
      lastResponse: {
        responseCount,
        mode: d.mode,
        notes,
        at,
        by: actor.id,
        byName: actor.name,
        signature: d.signature,
        shortageDueAt,
        lines: responseLines,
        materials: responseMaterials,
      },
    });
    let purchase = state.records.find(
      (row) =>
        row.kind === "purchase_request" &&
        row.data.yarnRequestId === record!.id,
    );
    if (purchase || missing) {
      const purchaseData = {
        ...(purchase?.data ?? {}),
        yarnRequestId: record!.id,
        productionOrderId: record!.data.productionOrderId,
        ...productionOrderIdentity(state.records, record!),
        lines: missingLines,
        materials: missingMaterials,
        ...fields(record!.data, [
          "name",
          "size",
          "color",
          "colorNumber",
          "pairs",
          "productSnapshot",
          "productionManagerId",
          "productionManagerName",
          "warehouseManagerId",
          "warehouseManagerName",
        ]),
        notes,
        shortageDueAt,
        preparedAt: at,
        preparedBy: actor.id,
        preparedByName: actor.name,
        signature: d.signature,
        responseCount,
      };
      if (purchase) {
        touch(purchase);
        purchase.data = purchaseData;
        purchase.status = missing ? "pending" : "fulfilled";
      } else
        purchase = create(
          "purchase_request",
          purchaseData,
          "pending",
          record!.data.warehouseManagerId,
        );
      record!.data.purchaseRequestId = purchase.id;
    }
  } else if (
    a === "yarn.receive" &&
    record!.data.materialsWorkflowVersion === 2
  ) {
    status(record!, ["partial", "issued"]);
    validateMaterialsParticipants(record!.data);
    const responseCount = record!.data.responseCount ?? 0;
    check(
      responseCount > (record!.data.receivedResponseCount ?? 0),
      "تم استلام الرد بالفعل أو لا يوجد رد",
      "CONFLICT",
    );
    const notes = text(d.notes, "الملاحظات والإجراءات", 4000);
    signed();
    touch(record!);
    for (const line of record!.data.lines)
      line.receivedGrams = line.issuedGrams;
    for (const line of record!.data.materials)
      line.receivedQuantity = line.issuedQuantity;
    const total =
      record!.data.lines.reduce(
        (sum: number, line: OpData) =>
          sum + materialInteger(line.receivedGrams),
        0,
      ) / 1000;
    Object.assign(record!.data, {
      receivedGrams: total,
      receiptNotes: notes,
      receivedAt: at,
      receivedBy: actor.id,
      receivedByName: actor.name,
      receiveSignature: d.signature,
      receivedResponseCount: responseCount,
      lastReceipt: {
        responseCount,
        notes,
        at,
        by: actor.id,
        byName: actor.name,
        signature: d.signature,
        lines: clone(record!.data.lines),
        materials: clone(record!.data.materials),
      },
    });
    const complete =
      record!.data.lines.every(
        (line: OpData) =>
          materialInteger(line.receivedGrams) === materialInteger(line.grams),
      ) &&
      record!.data.materials.every(
        (line: OpData) =>
          materialInteger(line.receivedQuantity) ===
          materialInteger(line.quantity),
      );
    record!.status = complete ? "received" : "partial";
    record!.assigneeId = complete
      ? record!.data.productionManagerId
      : record!.data.warehouseManagerId;
  } else if (a === "yarn.issue") {
    status(record!, ["sent", "partial"]);
    signed();
    check(["full", "partial"].includes(d.mode), "نوع الصرف غير صالح");
    check(
      Array.isArray(d.lines) && d.lines.length === record!.data.lines.length,
      "بنود الصرف لا تطابق الطلب",
    );
    let total = 0;
    record!.data.lines.forEach((line: OpData, index: number) => {
      if (d.lines[index].index !== undefined)
        check(d.lines[index].index === index, "ترتيب بنود الصرف غير صالح");
      for (const f of ["name", "number", "color"])
        if (d.lines[index][f] !== undefined)
          check(
            d.lines[index][f] === line[f],
            "بيانات بند الخيط لا تطابق الطلب",
          );
      const issued = number(d.lines[index].issuedGrams, "المصروف");
      check(issued <= line.grams - line.issuedGrams, "الصرف يتجاوز المطلوب");
      line.issuedGrams += issued;
      total += issued;
    });
    check(total > 0, "لا توجد كمية للصرف");
    const missing = record!.data.lines
      .filter((l: OpData) => l.issuedGrams < l.grams)
      .map((l: OpData) => ({ ...l, missingGrams: l.grams - l.issuedGrams }));
    if (d.mode === "full")
      check(!missing.length, "الصرف الكامل يجب أن يغطي الطلب");
    touch(record!);
    record!.status = missing.length ? "partial" : "issued";
    record!.data.issueSignature = d.signature;
    record!.data.issuedAt = at;
    record!.assigneeId = record!.ownerId;
    let purchase = state.records.find(
      (x) =>
        x.kind === "purchase_request" && x.data.yarnRequestId === record!.id,
    );
    if (purchase) {
      touch(purchase);
      purchase.data.lines = missing;
      purchase.status = missing.length ? "pending" : "fulfilled";
    } else if (missing.length) {
      purchase = create(
        "purchase_request",
        {
          yarnRequestId: record!.id,
          productionOrderId: record!.data.productionOrderId,
          ...productionOrderIdentity(state.records, record!),
          lines: missing,
        },
        "pending",
      );
      record!.data.purchaseRequestId = purchase.id;
    }
  } else if (a === "yarn.receive") {
    status(record!, ["partial", "issued"]);
    signed();
    const total = record!.data.lines.reduce(
      (sum: number, l: OpData) => sum + l.issuedGrams,
      0,
    );
    check(
      total > (record!.data.receivedGrams ?? 0),
      "تم استلام المصروف بالفعل",
      "CONFLICT",
    );
    touch(record!);
    record!.data.receivedGrams = total;
    record!.data.receivedAt = at;
    record!.data.receiveSignature = d.signature;
    if (record!.status === "issued") record!.status = "received";
  } else if (a === "machine.save" || a === "shift.save") {
    const name = text(d.name, "الاسم", 100);
    check(
      !state.records.some(
        (x) => x.kind === kind && x.id !== record?.id && x.data.name === name,
      ),
      "الاسم موجود بالفعل",
      "CONFLICT",
    );
    record = save(kind, { name });
    record.status = "active";
  } else if (a === "batch.start") {
    check(!record, "لا يمكن إعادة بدء الدفعة", "CONFLICT");
    let source: ReturnType<typeof resolveProductionSource>;
    try {
      source = resolveProductionSource(state.records, d, actor, {
        productionAllowed: permissionsFor(actor).includes("production"), canSee: row => canSee(row, actor),
      });
    } catch (error) { fail(error instanceof Error ? error.message : "مصدر الإنتاج غير صالح"); }
    const order = source.record;
    const isPlan = source.input.sourceKind === "plan";
    const machine = get(d.machineId, "machine");
    status(machine, ["active"]);
    status(get(d.shiftId, "shift"), ["active"]);
    for (const field of [...PRODUCT_IDENTITY_FIELDS, "productId"])
      if (d[field] !== undefined)
        check(
          d[field] === order.data[field],
          "بيانات المنتج لا تطابق أمر الإنتاج",
        );
    const currentProduct = state.records.find(
      (r) => r.kind === "product" && r.id === order.data.productId,
    );
    const compatible =
      currentProduct?.status === "active" &&
      sameProductIdentity(currentProduct.data, order.data) &&
      sameYarnComposition(
        currentProduct.data.yarnComposition,
        order.data.yarnComposition,
      );
    const productSnapshot = !isPlan && compatible
      ? snapshotProduct(currentProduct!)
      : clone(order.data.productSnapshot);
    const technicalProfile = productSnapshot
      ? compatibleProductProfile(productSnapshot, order.data.yarnComposition)
      : undefined;
    const running = state.records.filter(
      (x) =>
        x.kind === "batch" &&
        x.status === "running" &&
        x.data.machineId === d.machineId &&
        x.data.shiftId === d.shiftId,
    );
    check(running.length < 5, "الحد خمسة منتجات في التشغيل الحالي", "CONFLICT");
    const variant = (data: OpData) =>
      stable([data.name, data.size, data.color, data.type]);
    const variants = new Set(
      state.records
        .filter(
          (x) =>
            x.kind === "batch" &&
            x.data.machineId === d.machineId &&
            x.data.shiftId === d.shiftId &&
            riyadhDate(x.data.startedAt) === riyadhDate(now),
        )
        .map((x) => variant(x.data)),
    );
    variants.add(variant(order.data));
    check(
      variants.size <= 5,
      "الحد خمسة منتجات مختلفة للماكينة والوردية في اليوم التشغيلي بتوقيت الرياض",
      "CONFLICT",
    );
    const remaining = productionSourceUnallocatedPairs(state.records, order);
    check(
      remaining !== null,
      "حصة التشغيل التاريخي غير موثقة؛ أنهِ التشغيل القديم بتوقيع وكمياته الفعلية قبل توزيع الباقي",
      "CONFLICT",
    );
    check(remaining > 0, "لا توجد كمية متبقية آمنة للتوزيع", "CONFLICT");
    const plannedPairs = pairs(d.plannedPairs ?? remaining, "حصة الماكينة");
    check(
      plannedPairs > 0 && plannedPairs <= remaining,
      "حصة الماكينة يجب أن تكون موجبة ولا تتجاوز المتبقي من أمر الإنتاج",
    );
    check(
      internalKey || plannedPairs === remaining,
      "يجب توزيع كامل المتبقي؛ استخدم البدء الجماعي لتحديد حصص المكائن",
    );
    check(
      d.productionAllocationVersion === undefined ||
        d.productionAllocationVersion === 1,
      "إصدار حصص الإنتاج غير صالح",
    );
    if (d.yarnRequestId) {
      check(!isPlan, "عهدة مواد أمر الإنتاج لا تستخدم كمصدر لخطة مستقلة");
      const yarn = get(d.yarnRequestId, "yarn_request");
      check(
        (yarn.data.materialsWorkflowVersion === 2
          ? yarn.data.receivedResponseCount > 0 && !!yarn.data.receiveSignature
          : yarn.data.receivedGrams > 0) &&
          (!yarn.data.productionOrderId ||
            yarn.data.productionOrderId === order.id),
        "عهدة الخيوط غير مستلمة أو غير مرتبطة بالأمر",
      );
    }
    linkPlan(d);
    attachments(d);
    signed();
    check(
      d.productionEntryVersion === undefined || d.productionEntryVersion === 3,
      "إصدار نموذج التنفيذ غير صالح",
    );
    record = create(
      "batch",
      {
        machineId: d.machineId,
        plannedPairs,
        productionAllocationVersion: 1,
        ...(d.productionEntryVersion === 3
          ? { productionEntryVersion: 3 }
          : {}),
        ...productionSourceIdentity(order, state.records),
        ...(!isPlan ? productionOrderIdentity(state.records, order) : {}),
        ...(!isPlan ? { orderKind: order.data.orderKind ?? "product" } : {}),
        instructions: order.data.instructions ?? "",
        shiftId: d.shiftId,
        ...(!isPlan ? { orderId: order.id } : {}),
        productId: order.data.productId,
        productVersion: productSnapshot?.version ?? order.data.productVersion,
        productSnapshot,
        technicalProfile,
        technicalProductVersion: compatible ? currentProduct!.version : null,
        yarnComposition: clone(order.data.yarnComposition),
        technicalSpecifications: order.data.technicalSpecifications,
        ...fields(order.data, [
          "colorNumber",
          "salesOrderId",
          "salesLineIndex",
          "targetIdentity",
        ]),
        planId: isPlan ? order.id : order.data.planId,
        planLineId: order.data.planLineId,
        yarnRequestId: d.yarnRequestId,
        name: order.data.name,
        size: order.data.size,
        color: order.data.color,
        type: order.data.type,
        image: d.image,
        ...(isPlan ? { sourceMediaSnapshot: clone({ version: 1, sourceKind: "plan", sourceId: order.id, reference: order.reference, sourceVersion: order.version, productSnapshot: order.data.productSnapshot, image: order.data.productSnapshot?.image ?? null, attachments: order.data.productSnapshot?.attachments ?? [] }) } : { orderMediaSnapshot: clone(Object.hasOwn(order.data, "orderMediaSnapshot") ? order.data.orderMediaSnapshot : orderSnapshot(order)) }),
        signature: d.signature,
        attachments: d.attachments,
        startedAt: at,
        firstPairs: 0,
        secondPairs: 0,
      },
      "running",
    );
    record.data.barcode = `SF2-${record.id.toUpperCase()}`;
  } else if (a === "batch.finish") {
    status(record!, ["running", "finished"]);
    check(
      !state.records.some(
        (x) => x.kind === "stage" && x.data.batchId === record!.id,
      ) && !state.movements.some((x) => x.batchId === record!.id),
      "لا يمكن تعديل دفعة لها آثار مراحل أو مخزون",
      "CONFLICT",
    );
    signed();
    check(
      d.productionEntryVersion === undefined || d.productionEntryVersion === 3,
      "إصدار نموذج التنفيذ غير صالح",
    );
    const entryV3 =
      d.productionEntryVersion === 3 ||
      record!.data.productionEntryVersion === 3;
    let executionImage:
      | ReturnType<typeof resolveExecutionImageForFinish>
      | undefined;
    for (const f of ["firstPairs", "secondPairs"]) pairs(d[f], f);
    if (
      Object.hasOwn(record!.data, "plannedPairs") ||
      Object.hasOwn(record!.data, "productionAllocationVersion")
    ) {
      const planned = pairs(record!.data.plannedPairs, "حصة الماكينة");
      check(
        record!.data.productionAllocationVersion === 1 && planned > 0,
        "حصة الماكينة المسجلة غير صالحة",
        "CONFLICT",
      );
      check(
        d.firstPairs + d.secondPairs === planned,
        "مجموع النخب الأول والثاني يجب أن يساوي حصة الماكينة دون زيادة أو نقص؛ لا يتجاوزها ولا يقل عنها",
      );
    }
    if (!entryV3 || d.needles !== undefined) pairs(d.needles, "الإبر التالفة");
    if (d.needlesUsed !== undefined) pairs(d.needlesUsed, "الإبر المستخدمة");
    number(d.wasteGrams, "الهدر");
    if (d.attachments !== undefined) attachments(d);
    const linkedCustody = !!record!.data.yarnRequestId;
    const canonicalUsage =
      entryV3 ||
      linkedCustody ||
      d.yarnUsageCalculation === "production_components";
    if (!canonicalUsage) number(d.yarnUsedGrams, "الخيوط المستخدمة");
    check(d.firstPairs + d.secondPairs > 0, "كمية الإنتاج مطلوبة");
    let profile: ReturnType<typeof normalizeTechnicalProfile>;
    try {
      profile = normalizeTechnicalProfile(
        d.components,
        d.manufacturingCostPerPair,
      );
    } catch (error) {
      return fail(
        error instanceof Error ? error.message : "مكونات الزوج غير صالحة",
      );
    }
    const components = profile.components,
      weight = profile.pairWeightGrams;
    const automaticUsage = canonicalUsage
      ? calculateProductionYarnUsage(
          d.firstPairs,
          d.secondPairs,
          components,
          d.wasteGrams,
        )
      : undefined;
    if (automaticUsage) d.yarnUsedGrams = automaticUsage.yarnUsedGrams ?? 0;
    if (entryV3) {
      check(
        automaticUsage?.yarnUsedGrams != null && weight > 0,
        "أوزان خيوط الزوج الموجبة مطلوبة لحساب الاستهلاك",
      );
      for (const yarn of record!.data.yarnComposition ?? [])
        if (yarn.percentage > 0)
          check(
            components.some(
              (component) =>
                component.name === yarn.name && component.grams > 0,
            ),
            `وزن موجب مطلوب للخيط ${yarn.name} في تركيبة الأمر`,
          );
      executionImage = resolveExecutionImageForFinish(
        state.records,
        record!,
        d.image,
        actor,
      );
    }
    const planSource = record!.data.sourceKind === "plan";
    const rawSource = get(planSource ? record!.data.planId : record!.data.orderId, planSource ? "goal" : "production_order");
    let order = rawSource;
    if (planSource) {
      try { order = productionPlanLineRecord(rawSource, record!.data.planLineId); }
      catch (error) { fail(error instanceof Error ? error.message : "بند الخطة غير صالح"); }
    }
    if (linkedCustody) {
      check(!planSource, "عهدة مواد الأمر لا تستخدم لخطة مستقلة");
      const request = get(record!.data.yarnRequestId, "yarn_request");
      check(
        !request.data.productionOrderId ||
          request.data.productionOrderId === order.id,
        "عهدة الخيوط غير مرتبطة بأمر الإنتاج",
      );
      const balance = getYarnCustodyBalance(state, request.id, record!.id);
      const usage = automaticUsage?.yarnUsedGrams;
      const previous = hasProductionYarnEffect(state, record!)
        ? canonicalBatchYarnUsage(record!)
        : 0;
      check(
        balance.receivedGrams !== null &&
          balance.consumedGrams !== null &&
          balance.remainingGrams !== null &&
          usage != null &&
          previous !== null,
        "أثر استهلاك عهدة الخيوط غير محسوب؛ استكمل الأوزان أو راجع السجل التاريخي قبل الخصم",
        "CONFLICT",
      );
      check(
        usage <= balance.remainingGrams,
        "استهلاك الخيوط يتجاوز المتبقي المستلم فعليًا من العهدة",
        "CONFLICT",
      );
      const consumedGrams =
        Math.round((balance.consumedGrams + usage) * 1_000_000) / 1_000_000;
      const remainingGrams =
        Math.round((balance.receivedGrams - consumedGrams) * 1_000_000) /
        1_000_000;
      touch(request);
      Object.assign(request.data, {
        productionConsumedGrams: consumedGrams,
        productionRemainingGrams: remainingGrams,
      });
      yarnConsumptionEvent = {
        requestId: request.id,
        snapshot: {
          batchId: record!.id,
          previousBatchConsumedGrams: previous,
          batchConsumedGrams: usage,
          deltaGrams: Math.round((usage - previous) * 1_000_000) / 1_000_000,
          receivedGrams: balance.receivedGrams,
          consumedGrams,
          remainingGrams,
        },
      };
    }
    const completed = state.records
      .filter(
        (x) =>
          x.kind === "batch" &&
          x.id !== record!.id &&
          batchUsesProductionSource(x, order) &&
          x.status !== "running",
      )
      .reduce((sum, x) => sum + x.data.firstPairs + x.data.secondPairs, 0);
    check(
      completed + d.firstPairs + d.secondPairs <= (planSource ? order.data.target : order.data.pairs),
      "الإنتاج يتجاوز كمية مصدر الإنتاج",
    );
    check(
      d.barcode === undefined || d.barcode === record!.data.barcode,
      "باركود التتبع ثابت",
    );
    const endedAt = record!.data.endedAt ?? at;
    check(
      weight === 0 || !!record!.data.productId,
      "استكمل مواصفات المنتج في أمر الإنتاج قبل حفظ أوزان الزوج",
      "CONFLICT",
    );
    if (weight > 0 && record!.data.productId) {
      const master = state.records.find(
        (r) => r.kind === "product" && r.id === record!.data.productId,
      );
      if (
        master?.status === "active" &&
        sameProductIdentity(master.data, record!.data) &&
        sameYarnComposition(
          master.data.yarnComposition,
          record!.data.yarnComposition,
        )
      ) {
        const reviewed = d.reviewedTechnicalProductVersion;
        const expected =
          reviewed === undefined
            ? record!.data.technicalProductVersion
            : reviewed;
        check(
          Number.isSafeInteger(expected) && master.version === expected,
          "تم تعديل المواصفات الفنية للمنتج؛ راجع أحدث إصدار ووقّع قبل حفظ نتائج الدفعة",
          "CONFLICT",
        );
        if (reviewed !== undefined)
          Object.assign(record!.data, {
            reviewedTechnicalProductVersion: reviewed,
            technicalReviewedAt: at,
            technicalReviewedBy: actor.id,
          });
        touch(master);
        Object.assign(master.data, {
          technicalProfile: clone(profile),
          technicalRevision: (master.data.technicalRevision ?? 0) + 1,
          technicalSavedAt: at,
          technicalSavedBy: actor.id,
          technicalSignature: d.signature,
        });
        // Only this batch advances its optimistic base. Other running batches must not overwrite it.
        record!.data.technicalProductVersion = master.version;
      }
    }
    touch(record!);
    Object.assign(record!.data, {
      technicalProfile: weight > 0 ? clone(profile) : undefined,
      costing: fields(profile, [
        "manufacturingCostPerPair",
        "yarnCostPerPair",
        "totalCostPerPair",
        "currency",
      ]),
      components: components.map((c: OpData) => ({
        ...c,
        percentage: weight ? (c.grams / weight) * 100 : null,
      })),
      pairWeightGrams: weight,
      firstPairs: d.firstPairs,
      secondPairs: d.secondPairs,
      ...(d.needles !== undefined ? { needles: d.needles } : {}),
      ...(d.needlesUsed !== undefined ? { needlesUsed: d.needlesUsed } : {}),
      ...(entryV3 ? { productionEntryVersion: 3 } : {}),
      ...(executionImage
        ? {
            image: clone(executionImage.image),
            ...(executionImage.shared
              ? {
                  executionImageSource: {
                    sourceBatchId: executionImage.shared.sourceBatchId,
                    sourceBatchReference:
                      executionImage.shared.sourceBatchReference,
                  },
                }
              : d.image !== undefined &&
                  (typeof d.image === "string" ? d.image : d.image?.key) !==
                    (typeof record!.data.image === "string"
                      ? record!.data.image
                      : record!.data.image?.key)
                ? { executionImageSource: undefined }
                : {}),
          }
        : d.image !== undefined
          ? { image: clone(d.image) }
          : {}),
      ...(d.attachments !== undefined
        ? { attachments: clone(d.attachments) }
        : {}),
      yarnUsedGrams: automaticUsage
        ? automaticUsage.yarnUsedGrams
        : d.yarnUsedGrams,
      ...(canonicalUsage
        ? { yarnUsageCalculation: "production_components" }
        : {}),
      wasteGrams: d.wasteGrams,
      wastePercentage:
        d.yarnUsedGrams > 0 ? (d.wasteGrams / d.yarnUsedGrams) * 100 : null,
      wasteWarning:
        d.yarnUsedGrams > 0 && d.wasteGrams / d.yarnUsedGrams > 0.05,
      endedAt,
      signature: d.signature,
      ...(record!.status === "finished"
        ? {
            correctedAt: at,
            correctionReason:
              d.correctionReason ??
              "تصحيح آمن للكميات قبل الإرسال؛ موثق بالتوقيع والإصدار",
          }
        : {}),
    });
    record!.status = "finished";
  } else if (a === "batch.send") {
    status(record!, ["finished"]);
    signed();
    if (
      Object.hasOwn(record!.data, "plannedPairs") ||
      Object.hasOwn(record!.data, "productionAllocationVersion")
    )
      check(
        record!.data.productionAllocationVersion === 1 &&
          pairs(record!.data.plannedPairs, "حصة الماكينة") > 0 &&
          pairs(record!.data.firstPairs) + pairs(record!.data.secondPairs) ===
            record!.data.plannedPairs,
        "لا يمكن إرسال دفعة لا يساوي إنتاجها حصة الماكينة المعتمدة",
        "CONFLICT",
      );
    const receiver = assign();
    touch(record!);
    record!.status = "sent";
    record!.assigneeId = receiver;
    record!.data.receiverId = receiver;
    record!.data.sendSignature = d.signature;
    record!.data.sentAt = at;
    stage(
      record!,
      "rosso",
      record!.data.firstPairs,
      record!.data.secondPairs,
      receiver,
    );
  } else if (a === "stage.receive") {
    status(record!, ["pending"]);
    signed();
    touch(record!);
    record!.status = "received";
    record!.data.receivedAt = at;
    record!.data.receiveSignature = d.signature;
  } else if (a === "stage.deliver") {
    status(record!, ["received", "partial"]);
    check(
      record!.data.stage !== "storage",
      "التخزين يستخدم الملصقات والتحويل النهائي",
    );
    signed();
    const receiver = assign();
    const first = pairs(d.firstPairs),
      second = pairs(d.secondPairs),
      damageFirst = pairs(d.damagedFirstPairs ?? 0),
      damageSecond = pairs(d.damagedSecondPairs ?? 0),
      convert = pairs(d.convertPairs ?? 0);
    const data = record!.data;
    check(
      convert === 0 || data.stage === "inspection",
      "التحويل من النخب الأول إلى الثاني متاح في مرحلة الفحص فقط",
    );
    check(
      d.damageReason === undefined ||
        (typeof d.damageReason === "string" &&
          d.damageReason.length <= 2000 &&
          !/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(
            d.damageReason,
          )),
      "سبب التالف يجب أن يكون نصًا صالحًا لا يتجاوز 2000 حرف",
    );
    const damageReason = (d.damageReason ?? "").trim();
    check(
      damageFirst + damageSecond === 0 || damageReason.length > 0,
      "سبب التالف مطلوب عند تسجيل تالف النخب الأول أو الثاني",
    );
    check(
      first + damageFirst + convert <= data.remainingFirstPairs &&
        second + damageSecond <= data.remainingSecondPairs + convert,
      "الكميات تتجاوز المتبقي؛ التحويل يحفظ مجموع الأزواج",
    );
    check(
      first + second + damageFirst + damageSecond + convert > 0,
      "لا توجد كمية للتسليم",
    );
    const route =
      data.type === "مانع انزلاق"
        ? [
            "rosso",
            "qalb",
            "antislip",
            "kawiya",
            "inspection",
            "packing",
            "storage",
          ]
        : ["rosso", "qalb", "kawiya", "inspection", "packing", "storage"];
    const next = route[route.indexOf(data.stage) + 1];
    check(next, "مرحلة غير صالحة");
    touch(record!);
    data.remainingFirstPairs -= first + damageFirst + convert;
    data.remainingSecondPairs += convert - second - damageSecond;
    data.deliveredFirstPairs += first;
    data.deliveredSecondPairs += second;
    // These are complete cumulative grade totals, not totals since this upgrade.
    // Legacy aggregate-only damage cannot be split honestly: keep both grades unknown
    // (null). A known zero aggregate is the only safe missing-counter baseline.
    const previousDamageFirst =
      data.damagedFirstPairs ?? (data.damagedPairs === 0 ? 0 : null);
    const previousDamageSecond =
      data.damagedSecondPairs ?? (data.damagedPairs === 0 ? 0 : null);
    const knownDamageGrades =
      Number.isSafeInteger(previousDamageFirst) &&
      previousDamageFirst >= 0 &&
      Number.isSafeInteger(previousDamageSecond) &&
      previousDamageSecond >= 0 &&
      previousDamageFirst + previousDamageSecond === data.damagedPairs;
    data.damagedFirstPairs = knownDamageGrades
      ? previousDamageFirst + damageFirst
      : null;
    data.damagedSecondPairs = knownDamageGrades
      ? previousDamageSecond + damageSecond
      : null;
    data.damagedPairs += damageFirst + damageSecond;
    data.convertedPairs += convert;
    // Current delivery only. Immutable event snapshots retain their own trimmed reason;
    // _command.data retains the exact submitted payload for audit/idempotent retries.
    data.damageReason = damageFirst + damageSecond > 0 ? damageReason : "";
    data.deliverySignature = d.signature;
    data.deliveredAt = at;
    record!.status =
      data.remainingFirstPairs + data.remainingSecondPairs === 0
        ? "delivered"
        : "partial";
    if (first + second > 0)
      stage(
        get(data.batchId, "batch"),
        next,
        first,
        second,
        receiver,
        record!.id,
      );
  } else if (a === "label.create") {
    status(record!, ["received", "partial"]);
    check(record!.data.stage === "storage", "الملصقات في التخزين فقط");
    check([12, 6, 3].includes(d.packPairs), "حجم العبوة 12 أو 6 أو 3 فقط");
    grade(d.grade);
    number(d.price, "السعر شامل الضريبة");
    const field =
      d.grade === "first" ? "remainingFirstPairs" : "remainingSecondPairs";
    const reserved = state.records
      .filter(
        (x) =>
          x.kind === "label" &&
          x.data.stageId === record!.id &&
          x.data.grade === d.grade &&
          x.status === "created",
      )
      .reduce((sum, x) => sum + x.data.packPairs, 0);
    const count = pairs(d.count ?? 1, "عدد الملصقات");
    check(count > 0 && count <= 1000, "عدد الملصقات من 1 إلى 1000");
    check(
      record!.data[field] - reserved >= d.packPairs * count,
      "الأزواج غير المعبأة لا تكفي للملصقات",
    );
    touch(record!);
    let label: OpRecord | undefined;
    for (let i = 0; i < count; i++) {
      label = create(
        "label",
        {
          stageId: record!.id,
          ...productionOrderIdentity(state.records, record!),
          ...fields(record!.data, PRODUCTION_SOURCE_FIELDS),
          batchId: record!.data.batchId,
          barcode: record!.data.barcode,
          name: record!.data.name,
          size: record!.data.size,
          color: record!.data.color,
          ...fields(record!.data, ["colorNumber"]),
          type: record!.data.type,
          packPairs: d.packPairs,
          price: d.price,
          grade: d.grade,
          labelsAttached: false,
          printCount: 0,
        },
        "created",
        record!.assigneeId,
      );
      label.data.labelBarcode = `SFL2-${label.id.toUpperCase()}`;
      label.data.labelId = label.data.labelBarcode;
    }
    record!.data.unpackedFirstPairs =
      record!.data.remainingFirstPairs -
      state.records
        .filter(
          (x) =>
            x.kind === "label" &&
            x.data.stageId === record!.id &&
            x.data.grade === "first" &&
            x.status === "created",
        )
        .reduce((sum, x) => sum + x.data.packPairs, 0);
    record!.data.unpackedSecondPairs =
      record!.data.remainingSecondPairs -
      state.records
        .filter(
          (x) =>
            x.kind === "label" &&
            x.data.stageId === record!.id &&
            x.data.grade === "second" &&
            x.status === "created",
        )
        .reduce((sum, x) => sum + x.data.packPairs, 0);
    // Return the newly created label while events also capture the changed storage record.
    record = label!;
  } else if (a === "label.print") {
    touch(record!);
    record!.data.printCount = (record!.data.printCount ?? 0) + 1;
    record!.data.lastPrintedAt = at;
  } else if (a === "stock.transfer") {
    status(record!, ["received", "partial"]);
    check(record!.data.stage === "storage", "التحويل من التخزين فقط");
    signed();
    check(d.labelsAttached === true, "يجب تأكيد تركيب الملصقات");
    let labels = state.records.filter(
      (x) =>
        x.kind === "label" &&
        x.data.stageId === record!.id &&
        x.status === "created",
    );
    if (d.labelIds !== undefined) {
      check(
        Array.isArray(d.labelIds) &&
          new Set(d.labelIds).size === d.labelIds.length,
        "قائمة الملصقات غير صالحة",
      );
      labels = labels.filter((x) => d.labelIds.includes(x.id));
      check(
        labels.length === d.labelIds.length,
        "ملصق غير مرتبط أو محوّل بالفعل",
      );
    }
    check(labels.length > 0, "لا توجد ملصقات غير محوّلة");
    touch(record!);
    for (const l of labels) {
      requireOperational(l);
      const field =
        l.data.grade === "first"
          ? "remainingFirstPairs"
          : "remainingSecondPairs";
      check(record!.data[field] >= l.data.packPairs, "رصيد التخزين غير كافٍ");
      record!.data[field] -= l.data.packPairs;
      movement(record!, l.data, l.data.packPairs, "in", record!.data.batchId);
      touch(l);
      l.status = "transferred";
      l.data.labelsAttached = true;
      l.data.transferredAt = at;
    }
    record!.data.transferSignature = d.signature;
    record!.data.transferredAt = at;
    record!.data.transferredFirstPairs =
      (record!.data.transferredFirstPairs ?? 0) +
      labels
        .filter((l) => l.data.grade === "first")
        .reduce((sum, l) => sum + l.data.packPairs, 0);
    record!.data.transferredSecondPairs =
      (record!.data.transferredSecondPairs ?? 0) +
      labels
        .filter((l) => l.data.grade === "second")
        .reduce((sum, l) => sum + l.data.packPairs, 0);
    for (const g of ["First", "Second"])
      record!.data[`unpacked${g}Pairs`] =
        record!.data[`remaining${g}Pairs`] -
        state.records
          .filter(
            (x) =>
              x.kind === "label" &&
              x.data.stageId === record!.id &&
              x.status === "created" &&
              x.data.grade === g.toLowerCase(),
          )
          .reduce((sum, x) => sum + x.data.packPairs, 0);
    record!.status =
      record!.data.remainingFirstPairs + record!.data.remainingSecondPairs
        ? "partial"
        : "stored";
    const batch = get(record!.data.batchId, "batch");
    if (batch.data.sourceKind !== "plan") {
    const order = get(batch.data.orderId, "production_order");
    const storedPairs = storedProductionOrderPairs(state, order.id);
    check(
      storedPairs <= order.data.pairs,
      "التخزين يتجاوز كمية أمر الإنتاج",
      "CONFLICT",
    );
    touch(order);
    order.data.storedPairs = storedPairs;
    order.data.remainingPairs = order.data.pairs - storedPairs;
    if (productionOrderStorageIsFinished(state, order.id)) {
      order.status = "completed";
      order.data.completionBasis = "storage_finished";
      order.data.completedAt = at;
      order.data.completedBy = actor.id;
    }
    }
  } else if (a === "sales.save") {
    if (record) {
      status(record, ["draft", "sent", "rejected"]);
      check(
        !state.records.some(
          (x) =>
            (x.kind === "invoice" && x.data.saleId === record!.id) ||
            (x.kind === "production_order" &&
              x.data.salesOrderId === record!.id),
        ),
        "لا يمكن تعديل طلب له آثار فاتورة أو إنتاج",
        "CONFLICT",
      );
    }
    check(
      d.amount === undefined && d.price === undefined,
      "لا مبلغ على طلب العميل الابتدائي",
    );
    const data = fields({ ...(record?.data ?? {}), ...d }, [
      "customer",
      "lines",
      "signature",
      "attachments",
      "planId",
    ]);
    customer(data);
    signed();
    attachments(data);
    check(
      Array.isArray(data.lines) &&
        data.lines.length > 0 &&
        data.lines.length <= 100,
      "بنود الطلب مطلوبة",
    );
    data.lines = data.lines.map((l: OpData) => {
      product(l, false);
      text(l.barcode, "الباركود", 100);
      grade(l.grade);
      check(pairs(l.pairs) > 0, "كمية البند مطلوبة");
      check(
        l.amount === undefined && l.price === undefined,
        "لا أسعار على بنود الطلب الابتدائي",
      );
      return {
        name: l.name,
        size: l.size,
        color: l.color,
        barcode: l.barcode,
        grade: l.grade,
        pairs: l.pairs,
        deliveredPairs: 0,
      };
    });
    if (record && record.data.sendCount > 0) {
      check(
        data.lines.length === record.data.lines.length &&
          data.lines.every((l: OpData, i: number) =>
            sameIdentity(l, record!.data.lines[i]),
          ),
        "هوية وباركود بنود الطلب المرسل ثابتة",
        "CONFLICT",
      );
    }
    linkPlan(data);
    record = save("sales_order", data);
    record.status = "draft";
  } else if (a === "sales.send") {
    status(record!, [
      "draft",
      "sent",
      "rejected",
      "approved",
      "partial",
      "delivered",
    ]);
    signed();
    touch(record!);
    if (["draft", "rejected"].includes(record!.status)) record!.status = "sent";
    record!.data.sentAt = at;
    record!.data.signature = d.signature;
    record!.data.sendCount = (record!.data.sendCount ?? 0) + 1;
  } else if (a === "sales.approve") {
    status(record!, ["sent"]);
    signed();
    touch(record!);
    record!.status = "approved";
    record!.data.approvedAt = at;
    record!.data.warehouseReceivedAt = at;
    record!.data.dueAt = warehouseDeadline(at);
    record!.data.approvalSignature = d.signature;
    record!.data.approvedBy = actor.id;
  } else if (a === "sales.reject" || a === "return.reject") {
    status(record!, ["sent"]);
    signed();
    text(d.reason, "سبب الرفض", 2000);
    touch(record!);
    record!.status = "rejected";
    record!.data.reason = d.reason;
    record!.data.rejectionSignature = d.signature;
  } else if (a === "sales.deliver") {
    status(record!, ["approved", "partial"]);
    signed();
    dispatchInvoice(record!, d);
  } else if (a === "sales.toProduction") {
    status(
      record!,
      isCommercialV2(record)
        ? ["draft", "sent", "approved_returned", "approved", "partial"]
        : ["approved", "partial"],
    );
    const index = pairs(d.index, "البند"),
      line = record!.data.lines[index];
    check(line, "البند غير موجود");
    const count = pairs(d.pairs);
    check(count > 0, "كمية الإنتاج مطلوبة");
    const already = state.records
      .filter(
        (x) =>
          x.kind === "production_order" &&
          x.data.salesOrderId === record!.id &&
          x.data.salesLineIndex === index &&
          !isProductionOrderCascadeDeleted(x) &&
          !(
            productionOrderRequiresApproval(x) &&
            x.status === "filed" &&
            x.data.filingStage === "approval"
          ),
      )
      .reduce((sum, x) => sum + x.data.pairs, 0);
    const deficit = Math.max(
      0,
      line.pairs - line.deliveredPairs - Math.max(0, stockBalance(state, line)),
    );
    check(
      count + already <= deficit,
      "طلب الإنتاج يتجاوز النقص الفعلي أو مكرر",
    );
    const dueAt = requestedReceiptAt(d.dueAt);
    check(PRODUCT_TYPES.includes(d.type), "نوع المنتج غير صالح");
    const sourceSignature = validateOperationsSignature(
      isCommercialV2(record)
        ? d.signature
        : (d.signature ?? record!.data.signature),
    );
    const design = {
      attachments: d.attachments ?? record!.data.attachments ?? [],
    };
    attachments(design, !isCommercialV2(record));
    design.attachments = design.attachments.map((file: unknown) => {
      const key =
        typeof file === "string" ? file : (file as OpData | null)?.key;
      return options.orderMediaFiles?.get(key) ?? file;
    });
    if (!isCommercialV2(record)) customer(record!.data);
    else {
      check(
        Object.keys(d).every((key) =>
          [
            "index",
            "pairs",
            "dueAt",
            "type",
            "yarnComposition",
            "signature",
            "attachments",
            "approvalManagerId",
            "productionAssigneeId",
          ].includes(key),
        ),
        "طلب النقص يحتوي حقولًا غير مسموحة",
      );
      check(
        typeof record!.data.customer?.name === "string" &&
          !!record!.data.customer.name.trim(),
        "اسم العميل المسجل غير صالح",
      );
    }
    touch(record!);
    const shortageIdentity = {
      name: line.name,
      size: line.size,
      color: line.color,
      colorNumber: line.colorNumber ?? "",
      type: d.type,
    };
    let shortageProduct = productCatalog().find((r) =>
      sameProductIdentity(r.data, shortageIdentity),
    );
    let commercialShortageBasics: OpData | undefined;
    if (isCommercialV2(record)) {
      const basicProduct =
        productCatalog().find((item) => item.id === line.productId) ??
        productCatalog().find((item) =>
          [item.data.barcode, item.data.legacyBarcode].includes(line.barcode),
        );
      try {
        commercialShortageBasics = normalizeProductBasics({
          ...shortageIdentity,
          yarnComposition:
            d.yarnComposition ??
            shortageProduct?.data.yarnComposition ??
            basicProduct?.data.yarnComposition,
        });
      } catch (error) {
        fail(
          error instanceof Error
            ? error.message
            : "تركيبة خيوط أمر النقص مطلوبة",
        );
      }
      if (!shortageProduct) shortageProduct = basicProduct;
    }
    const shortageOrder = create(
      "production_order",
      {
        ...(shortageProduct
          ? {
              ...fields(shortageProduct.data, [...PRODUCT_BASIC_FIELDS]),
              productId: shortageProduct.id,
              productVersion: shortageProduct.version,
              productSnapshot: snapshotProduct(shortageProduct),
            }
          : {}),
        ...(commercialShortageBasics
          ? {
              ...commercialShortageBasics,
              ...(shortageProduct
                ? {
                    productSnapshot: {
                      ...snapshotProduct(shortageProduct),
                      ...commercialShortageBasics,
                    },
                  }
                : {}),
            }
          : {}),
        name: line.name,
        size: line.size,
        color: line.color,
        colorNumber: line.colorNumber ?? "",
        ...(d.yarnComposition !== undefined
          ? { yarnComposition: validateOrderComposition(d.yarnComposition) }
          : {}),
        orderKind: "product",
        pairs: count,
        type: d.type,
        source: "representative",
        customer: fields(record!.data.customer, [
          "name",
          "responsible",
          "phone",
        ]),
        dueAt,
        signature: sourceSignature,
        attachments: design.attachments,
        ...(isCommercialV2(record) ? { commercialShortageVersion: 2 } : {}),
        salesOrderId: record!.id,
        salesLineIndex: index,
        targetIdentity: fields(line, [
          "barcode",
          "name",
          "size",
          "color",
          "grade",
        ]),
        planId: record!.data.planId,
        planLineId: record!.data.planLineId,
      },
      "pending_approval",
    );
    submitOrderApproval(shortageOrder);
    shortageOrder.data.orderNumber = shortageOrder.reference;
    shortageOrder.data.orderDate = shortageOrder.createdAt;
    shortageOrder.data.orderMediaSnapshot = orderSnapshot(shortageOrder);
  } else if (a === "collection.save") {
    check(
      !record,
      "التحصيل المنفذ غير قابل للتعديل؛ يلزم إجراء تصحيح موثّق",
      "CONFLICT",
    );
    customer(d);
    check(number(d.amount, "مبلغ التحصيل") > 0, "مبلغ التحصيل مطلوب");
    check(
      ["network", "transfer", "receipt"].includes(d.method),
      "طريقة التحصيل غير صالحة",
    );
    signed();
    attachments(d, true);
    linkPlan(d);
    record = create(
      "collection",
      {
        customer: d.customer,
        amount: d.amount,
        method: d.method,
        attachments: d.attachments,
        signature: d.signature,
        planId: d.planId,
      },
      "collected",
    );
  } else if (a === "return.save") {
    signed();
    if (record) status(record, ["draft", "sent", "rejected"]);
    const data = fields({ ...(record?.data ?? {}), ...d }, [
      "customer",
      "name",
      "size",
      "color",
      "colorNumber",
      "barcode",
      "grade",
      "pairs",
      "reason",
      "saleId",
      "signature",
      "attachments",
    ]);
    if (data.colorNumber !== undefined) {
      check(typeof data.colorNumber === "string" && data.colorNumber.length <= 100, "رقم اللون يجب أن يكون نصًا لا يتجاوز 100 حرف");
      data.colorNumber = data.colorNumber.trim();
    }
    product(data, false);
    customer(data);
    text(data.barcode, "الباركود", 100);
    grade(data.grade);
    check(pairs(data.pairs) > 0, "كمية المرتجع مطلوبة");
    text(data.reason, "سبب المرتجع", 2000);
    validateOperationsSignature(data.signature);
    attachments(data);
    if (data.saleId) {
      const sale = get(data.saleId, "sales_order");
      check(canSee(sale, actor), "طلب البيع المرتبط غير مخوّل", "FORBIDDEN");
      check(
        sale.data.customer.name === data.customer.name,
        "عميل المرتجع لا يطابق البيع",
      );
    }
    // Invoice and financial amount are only authoritative on actual warehouse receipt.
    delete data.amount;
    delete data.invoiceNumber;
    delete data.invoiceDate;
    record = save("return", data);
    record.status = "draft";
  } else if (a === "return.send") {
    status(record!, ["draft", "sent", "rejected"]);
    signed();
    touch(record!);
    record!.status = "sent";
    record!.data.signature = d.signature;
    record!.data.sentAt = at;
    record!.data.sendCount = (record!.data.sendCount ?? 0) + 1;
  } else if (a === "return.receive") {
    status(record!, ["sent"]);
    signed();
    text(d.invoiceNumber, "فاتورة المرتجع", 100);
    date(d.invoiceDate, "فاتورة المرتجع");
    number(d.amount, "قيمة المرتجع");
    check(
      !state.records.some(
        (x) =>
          x.kind === "return" &&
          x.id !== record!.id &&
          x.status === "received" &&
          x.data.invoiceNumber === d.invoiceNumber,
      ),
      "فاتورة المرتجع مستخدمة",
      "CONFLICT",
    );
    if (record!.data.saleId) {
      const sale = get(record!.data.saleId, "sales_order");
      validateLinkedReturns(sale, { ...record!.data, amount: d.amount });
    }
    touch(record!);
    record!.status = "received";
    Object.assign(record!.data, {
      invoiceNumber: d.invoiceNumber,
      invoiceDate: d.invoiceDate,
      amount: d.amount,
      receiveSignature: d.signature,
      receivedAt: at,
    });
    movement(record!, record!.data, record!.data.pairs, "return");
  } else if (a === "record.correct") {
    const original = record!;
    signed();
    const reason = text(d.reason, "سبب التصحيح", 2000);
    const mode = d.mode ?? "cancel";
    check(mode === "cancel" || mode === "replace", "نوع التصحيح غير صالح");
    check(
      mode === "replace"
        ? d.replacement &&
            typeof d.replacement === "object" &&
            !Array.isArray(d.replacement)
        : d.replacement === undefined,
      "بيانات البديل مطلوبة عند الاستبدال فقط",
    );
    const financial = ["invoice", "return", "collection"].includes(
      original.kind,
    );
    if (financial && mode === "replace") {
      const blocked = [
        ...operationalBlockers(state.records, original),
        ...commandOperationalBlockers(state.records, d.replacement),
      ];
      check(
        blocked.length === 0,
        operationalBlockerMessage(blocked),
        "CONFLICT",
      );
    }
    check(
      financial || ["production_order", "yarn_request"].includes(original.kind),
      "فرع التصحيح غير مدعوم لهذا النوع؛ لا يمكن عكس آثار المراحل أو التخزين أو الدفعات",
      "CONFLICT",
    );
    check(
      !state.records.some(
        (r) =>
          r.kind === "correction" &&
          r.status === "applied" &&
          r.data.targetId === original.id &&
          (financial || r.data.originalVersion === original.version),
      ),
      "السجل مصحح بالفعل؛ لا يمكن تكرار التعويض",
      "CONFLICT",
    );
    if (financial)
      status(original, [
        original.kind === "invoice"
          ? "issued"
          : original.kind === "return"
            ? "received"
            : "collected",
      ]);
    else
      check(
        mode === "replace",
        "الأوامر والعهد تدعم تعديل المستقبل الآمن فقط، وليس إلغاء آثار الصرف أو الإنتاج",
        "CONFLICT",
      );
    const correction = create(
      "correction",
      {
        targetId: original.id,
        targetKind: original.kind,
        originalId: original.id,
        originalKind: original.kind,
        originalVersion: original.version,
        originalSnapshot: clone(original),
        mode,
        effect: financial ? "void" : "amend",
        reason,
        signature: d.signature,
        correctedAt: at,
        correctedBy: actor.id,
        invoiceAmountDelta:
          original.kind === "invoice" ? -original.data.amount : 0,
        returnAmountDelta:
          original.kind === "return" ? -original.data.amount : 0,
        collectionAmountDelta:
          original.kind === "collection" ? -original.data.amount : 0,
        stockMovementIds: [],
        financialEffects: [],
      },
      "applied",
      original.ownerId,
    );
    const reverse = (
      movements: OpMovement[],
      type: "correction_in" | "correction_out",
    ) => {
      for (const m of movements) {
        const compensation = movement(
          correction,
          {
            ...identity(m),
            correctionId: correction.id,
            originalMovementId: m.id,
            salesOrderId: m.salesOrderId,
            salesLineIndex: m.salesLineIndex,
          },
          m.pairs,
          type,
          m.batchId,
        );
        correction.data.stockMovementIds.push(compensation.id);
      }
    };
    let replacement: OpRecord | undefined;
    if (original.kind === "invoice") {
      reverse(invoiceMovements(original), "correction_in");
      const sale = get(original.data.saleId, "sales_order");
      recomputeSale(sale);
      if (mode === "replace")
        replacement = dispatchInvoice(sale, {
          ...clone(d.replacement),
          signature: d.signature,
        });
      validateLinkedReturns(sale);
      correction.data.saleId = sale.id;
      correction.data.remainingPairs = sale.data.lines.reduce(
        (sum: number, l: OpData) => sum + l.pairs - l.deliveredPairs,
        0,
      );
      correction.data.invoicedAmount = sale.data.invoicedAmount;
    } else if (original.kind === "return") {
      const movements = state.movements.filter(
        (m) => m.type === "return" && m.recordId === original.id,
      );
      check(
        movements.reduce((sum, m) => sum + m.pairs, 0) ===
          original.data.pairs &&
          movements.every((m) => sameIdentity(m, original.data)),
        "آثار المرتجع الفعلية غير متطابقة",
        "CONFLICT",
      );
      reverse(movements, "correction_out");
      if (mode === "replace") {
        const data = fields(clone(d.replacement), [
          "customer",
          "name",
          "size",
          "color",
          "barcode",
          "grade",
          "pairs",
          "reason",
          "saleId",
          "invoiceNumber",
          "invoiceDate",
          "amount",
          "attachments",
        ]);
        validateReturn(data);
        attachments(data);
        replacement = create(
          "return",
          {
            ...data,
            signature: d.signature,
            receiveSignature: d.signature,
            receivedAt: at,
          },
          "received",
          original.assigneeId,
        );
        movement(replacement, data, data.pairs, "return");
      }
    } else if (original.kind === "collection") {
      if (mode === "replace") {
        const data = fields(clone(d.replacement), [
          "customer",
          "amount",
          "method",
          "attachments",
          "planId",
        ]);
        customer(data);
        check(number(data.amount, "مبلغ التحصيل") > 0, "مبلغ التحصيل مطلوب");
        check(
          ["network", "transfer", "receipt"].includes(data.method),
          "طريقة التحصيل غير صالحة",
        );
        attachments(data, true);
        linkPlan(data);
        replacement = create(
          "collection",
          { ...data, signature: d.signature },
          "collected",
          original.assigneeId,
        );
      }
    } else if (original.kind === "production_order") {
      check(
        !productionOrderRequiresApproval(original),
        "تصحيح الأمر الخاضع لاعتماد التسويق من هذا الفرع غير مدعوم؛ عدّله وأعده للاعتماد قبل الآثار",
        "CONFLICT",
      );
      status(original, ["sent"]);
      const patch = d.replacement;
      const allowed = ["pairs", "dueAt", "durationHours"];
      check(
        Object.keys(patch).length > 0 &&
          Object.keys(patch).every((k) => allowed.includes(k)),
        "فرع غير مدعوم: تصحيح أمر ذي آثار يسمح بالكمية المستقبلية والموعد والمدة فقط؛ الهوية والروابط ثابتة",
        "CONFLICT",
      );
      const data = { ...original.data, ...patch };
      check(pairs(data.pairs) > 0, "كمية الأمر مطلوبة");
      date(data.dueAt, "الموعد");
      number(data.durationHours, "مدة التنفيذ");
      const batches = state.records.filter(
        (r) => r.kind === "batch" && r.data.orderId === original.id,
      );
      const actual = batches.reduce(
        (sum, batch) => sum + batch.data.firstPairs + batch.data.secondPairs,
        0,
      );
      check(
        actual <= original.data.pairs &&
          batches.every((batch) =>
            ["name", "size", "color", "type"].every(
              (k) => batch.data[k] === original.data[k],
            ),
          ),
        "آثار الأمر القديمة غير متطابقة؛ التصحيح غير مدعوم",
        "CONFLICT",
      );
      check(
        data.pairs >= actual,
        "لا يمكن خفض الأمر دون الإنتاج الفعلي؛ عكس الإنتاج غير مدعوم",
        "CONFLICT",
      );
      check(
        !original.data.salesOrderId || data.pairs === original.data.pairs,
        "تغيير كمية أمر مرتبط بنقص مبيعات بعد الآثار غير مدعوم",
        "CONFLICT",
      );
      check(
        stable(data) !== stable(original.data),
        "التصحيح لا يحتوي تغييرًا فعليًا",
      );
      touch(original);
      Object.assign(original.data, patch, {
        correctionId: correction.id,
        correctionReason: reason,
        correctedAt: at,
      });
      correction.data.resultVersion = original.version;
      correction.data.updatedFields = clone(patch);
    } else if (original.kind === "yarn_request") {
      check(
        original.data.materialsWorkflowVersion !== 2,
        "تصحيح أو استبدال طلب المواد الجديد بعد الإرسال أو الآثار غير مدعوم؛ تبقى البنود والملاحظات محفوظة",
        "CONFLICT",
      );
      check(
        (original.data.lines?.length ?? 0) +
          (original.data.materials?.length ?? 0) <=
          MAX_MATERIAL_REQUEST_LINES,
        "لا يمكن تصحيح طلب قديم يتجاوز 15 صنفًا أو اقتطاع بنوده المصروفة",
        "CONFLICT",
      );
      status(original, ["partial", "issued", "received"]);
      const issuedTotal = original.data.lines.reduce(
        (sum: number, line: OpData) => sum + line.issuedGrams,
        0,
      );
      check(
        original.data.lines.every(
          (line: OpData) =>
            Number.isFinite(line.issuedGrams) &&
            line.issuedGrams >= 0 &&
            line.issuedGrams <= line.grams,
        ) && (original.data.receivedGrams ?? 0) <= issuedTotal,
        "آثار الصرف والاستلام القديمة غير متطابقة؛ التصحيح غير مدعوم",
        "CONFLICT",
      );
      check(
        Object.keys(d.replacement).length === 1 &&
          Array.isArray(d.replacement.lines) &&
          d.replacement.lines.length === original.data.lines.length,
        "فرع غير مدعوم: تصحيح العهد يسمح بالمطلوب المستقبلي لنفس البنود فقط؛ لا عكس للصرف أو الاستلام",
        "CONFLICT",
      );
      const lines = d.replacement.lines.map((line: OpData, index: number) => {
        const old = original.data.lines[index];
        check(
          Object.keys(line).every((k) =>
            ["name", "number", "color", "grams"].includes(k),
          ) && ["name", "number", "color"].every((k) => line[k] === old[k]),
          "هوية بنود العهد والمصروف ثابتة",
          "CONFLICT",
        );
        const grams = number(line.grams, "المطلوب");
        check(
          grams >= old.issuedGrams,
          "لا يمكن خفض المطلوب دون المصروف الفعلي؛ عكس الصرف غير مدعوم",
          "CONFLICT",
        );
        return { ...old, grams };
      });
      check(
        stable(lines) !== stable(original.data.lines),
        "التصحيح لا يحتوي تغييرًا فعليًا",
      );
      const missing = lines
        .filter((l: OpData) => l.grams > l.issuedGrams)
        .map((l: OpData) => ({ ...l, missingGrams: l.grams - l.issuedGrams }));
      touch(original);
      original.data.lines = lines;
      Object.assign(original.data, {
        correctionId: correction.id,
        correctionReason: reason,
        correctedAt: at,
      });
      original.status = missing.length
        ? "partial"
        : original.data.receivedGrams >=
            lines.reduce((sum: number, l: OpData) => sum + l.issuedGrams, 0)
          ? "received"
          : "issued";
      const purchase = state.records.find(
        (r) =>
          r.kind === "purchase_request" && r.data.yarnRequestId === original.id,
      );
      if (purchase) {
        touch(purchase);
        purchase.data.lines = missing;
        purchase.status = missing.length ? "pending" : "fulfilled";
      } else if (missing.length) {
        const created = create(
          "purchase_request",
          {
            yarnRequestId: original.id,
            productionOrderId: original.data.productionOrderId,
            lines: missing,
          },
          "pending",
        );
        original.data.purchaseRequestId = created.id;
      }
      correction.data.resultVersion = original.version;
      correction.data.updatedFields = { lines: clone(lines) };
    }
    if (replacement) {
      replacement.ownerId = original.ownerId;
      replacement.data.replacesId = original.id;
      replacement.data.correctionId = correction.id;
      correction.data.replacementId = replacement.id;
    }
    if (financial)
      correction.data.financialEffects.push({
        account:
          original.kind === "invoice"
            ? "sales"
            : original.kind === "return"
              ? "returns"
              : "collections",
        amount: -original.data.amount,
        originalRecordId: original.id,
        ...(replacement ? { replacementRecordId: replacement.id } : {}),
      });
    record = correction;
  } else if (a.startsWith("goal.") && (isGoalV2(record) || d.goalWorkflowVersion === 2 || (MONTHLY_GOAL_ACTIONS as readonly string[]).includes(a))) {
    check(a !== "goal.signManager", "الهدف الشهري يتطلب اعتماد المدير العام ثم قبول مسؤول التنفيذ");
    check(d.goalWorkflowVersion === undefined || d.goalWorkflowVersion === 2, "لا يمكن تغيير إصدار دورة الهدف");
    try {
      const next = monthlyGoalTransition(a, record, d, actor, at, options.staff ?? [], productCatalog(), record ? productionPlanHasEffects(state, record) : false);
      record = save("goal", next.data);
      record.status = next.status;
      record.assigneeId = next.assigneeId;
    } catch (error) {
      if (error instanceof MonthlyGoalError) fail(error.message, error.code);
      fail(error instanceof Error ? error.message : "بيانات الهدف الشهري غير صالحة");
    }
  } else if (a === "goal.signManager") {
    signed();
    check(record!.status === "active", "الهدف غير نشط");
    check(!productionPlanHasEffects(state, record!), "لا يعاد توقيع خطة لها دفعات أو آثار إنتاج", "CONFLICT");
    check(
      actor.id !== record!.data.signatureActorId &&
        actor.id !== record!.ownerId,
      "التوقيع الإداري يحتاج موقّعًا موثقًا ثانيًا",
      "FORBIDDEN",
    );
    check(
      admin(actor) ||
        operationDepartment(actor) === record!.data.signingDepartment ||
        actor.id === record!.assigneeId,
      "موقّع الهدف الإداري يجب أن يكون من نفس القسم",
      "FORBIDDEN",
    );
    check(
      !record!.data.managerSignatureActorId,
      "نسخة الهدف موقعة إداريًا بالفعل",
      "CONFLICT",
    );
    touch(record!);
    Object.assign(record!.data, {
      managerSignature: d.signature,
      managerSignatureActorId: actor.id,
      managerSignedAt: at,
      managerSignedVersion: record!.version,
    });
  } else if (a === "goal.save") {
    signed();
    if (record) check(!productionPlanHasEffects(state, record), "لا يمكن تعديل خطة لها دفعات أو آثار إنتاج", "CONFLICT");
    if (d.managerSignature !== undefined)
      validateOperationsSignature(d.managerSignature);
    const data = fields({ ...(record?.data ?? {}), ...d }, [
      "goalType",
      "name",
      "size",
      "color",
      "customer",
      "target",
      "assigneeId",
      "startDate",
      "endDate",
      "signature",
      "managerSignature",
      "correctionReason",
    ]);
    check(
      ["production", "sales", "collection", "custom"].includes(data.goalType),
      "نوع الهدف غير صالح",
    );
    if (data.goalType === "production") {
      const productId = d.productId ?? record?.data.productId;
      if (productId) {
        try { Object.assign(data, productionPlanProductBinding({ ...d, productId }, productCatalog())); }
        catch (error) { fail(error instanceof Error ? error.message : "منتج الخطة غير صالح"); }
        if (options.staff) {
          const target = options.staff.find(person => person.id === data.assigneeId && person.isActive !== 0);
          check(target && (admin(target) || operationDepartment(target) === "production") && permissionsFor(target).includes("production"), "اختر مسؤول إنتاج مفعّلًا ومخوّلًا أو أدمن لخطة الإنتاج");
        }
      }
    }
    product(data, false);
    number(
      data.target,
      "المستهدف",
      data.goalType === "production" || data.goalType === "custom",
    );
    check(data.target > 0, "المستهدف مطلوب");
    positiveId(data.assigneeId);
    date(data.startDate, "بداية الفترة");
    date(data.endDate, "نهاية الفترة");
    check(
      new Date(data.startDate) <= new Date(data.endDate),
      "نهاية الفترة تسبق بدايتها",
    );
    validateOperationsSignature(data.signature);
    if (data.managerSignature !== undefined)
      validateOperationsSignature(data.managerSignature);
    if (record) text(d.correctionReason, "سبب تعديل الهدف", 2000);
    record = save("goal", data);
    record.status = "active";
    Object.assign(record.data, {
      signatureActorId: actor.id,
      signedAt: at,
      signedVersion: record.version,
      signingDepartment: operationDepartment(actor),
      managerSignatureActorId: null,
      managerSignedAt: null,
      managerSignedVersion: null,
    });
    record.assigneeId = data.assigneeId;
  }
  check(record, "لم ينتج الإجراء سجلًا");
  if (
    a === "yarn.receive" &&
    (record.data.productionConsumedGrams !== undefined ||
      state.records.some(
        (row) =>
          row.data.yarnRequestId === record!.id &&
          hasProductionYarnEffect(state, row),
      ))
  ) {
    const balance = getYarnCustodyBalance(state, record.id);
    record.data.productionConsumedGrams = balance.consumedGrams;
    record.data.productionRemainingGrams = balance.remainingGrams;
  }
  if (record.kind === "production_order" && !isRecordLifecycleAction(a)) {
    record.data.orderNumber = record.reference;
    record.data.orderDate = record.createdAt;
  }
  // No command may mutate immutable product identity, even if an unexpected field is supplied.
  if (
    [
      "batch.finish",
      "batch.send",
      "stage.receive",
      "stage.deliver",
      "stock.transfer",
    ].includes(a)
  )
    for (const f of ["barcode", "name", "size", "color", "type"])
      if (d[f] !== undefined)
        check(d[f] === record.data[f], "هوية المنتج والباركود ثابتة");
  state.revision++;
  const ordered = [
    record,
    ...state.records.filter((r) => touched.has(r.id) && r.id !== record!.id),
  ];
  for (const [index, r] of ordered.entries()) {
    if (!touched.has(r.id)) continue;
    const consumption =
      yarnConsumptionEvent?.requestId === r.id
        ? yarnConsumptionEvent
        : undefined;
    const event: OpEvent = {
      id: `event-${state.revision}-${index + 1}`,
      key: consumption
        ? `${command.key}#yarn-consume`
        : index === 0
          ? command.key
          : `${command.key}#${r.id}`,
      action: consumption ? "yarn.consume" : a,
      recordId: r.id,
      recordKind: r.kind,
      at,
      actorId: actor.id,
      actorName: actor.name,
      version: r.version,
      signature:
        d.signature ?? (a === "goal.save" ? d.managerSignature : undefined),
      snapshot: {
        ...clone(r.data),
        ...(consumption ? clone(consumption.snapshot) : {}),
        _status: r.status,
        _assigneeId: r.assigneeId,
        ...(isRecordLifecycleAction(a)
          ? { _adminLifecycleBefore: clone(d._adminLifecycleBefore) }
          : {}),
        ...(index === 0 ? { _command: clone(command) } : {}),
      },
    };
    state.events.push(event);
  }
  return { state, record: clone(record), idempotent: false };
}
