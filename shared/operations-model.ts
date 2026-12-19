export const OPERATIONS_NAME = "الأهداف وإجراءات التنفيذ والمراقبة";
export const ORDER_KINDS = [
  { value: "product", label: "منتج" },
  { value: "sample", label: "عينة" },
] as const;
export const orderKindLabel = (kind: unknown) =>
  kind === "sample" ? "عينة" : "منتج";
export const OP_MODULES = [
  "planning",
  "orders",
  "production",
  "stages",
  "sales",
  "warehouse",
  "returns",
  "reports",
  "kpis",
] as const;
export type OpModule = (typeof OP_MODULES)[number];
export type RecordKind =
  | "product"
  | "production_order"
  | "yarn_request"
  | "purchase_request"
  | "batch"
  | "stage"
  | "sales_order"
  | "sales_dispatch"
  | "customer"
  | "stock_entry"
  | "invoice"
  | "collection"
  | "return"
  | "goal"
  | "machine"
  | "shift"
  | "label"
  | "correction";
export type OpData = Record<string, any>;
export interface ProductTechnicalComponent {
  name: string;
  grams: number;
  unitPricePerKg: number | null;
}
export interface ProductTechnicalProfile {
  components: ProductTechnicalComponent[];
  pairWeightGrams: number;
  manufacturingCostPerPair: number | null;
  yarnCostPerPair: number | null;
  totalCostPerPair: number | null;
  currency: "SAR";
}
export interface OpActor {
  id: number;
  name: string;
  role: string;
  department?: string | null;
  position?: string | null;
  phone?: string | null;
  allowedSections?: unknown;
  toolPermissions?: unknown;
  isActive?: number;
}
export interface OpRecord {
  id: string;
  kind: RecordKind;
  reference: string;
  status: string;
  version: number;
  ownerId: number;
  assigneeId: number | null;
  createdAt: string;
  updatedAt: string;
  data: OpData;
}
export interface OpEvent {
  id: string;
  key: string;
  action: string;
  recordId: string;
  recordKind: RecordKind;
  at: string;
  actorId: number;
  actorName: string;
  version: number;
  signature?: string;
  snapshot: OpData;
}
export interface OpMovement {
  id: string;
  key: string;
  at: string;
  recordId: string;
  batchId: string | null;
  barcode: string;
  name: string;
  size: string;
  color: string;
  colorNumber?: string;
  grade: "first" | "second";
  pairs: number;
  type: "in" | "sale" | "return" | "correction_in" | "correction_out";
  actorId: number;
  salesOrderId?: string;
  salesLineIndex?: number;
  invoiceId?: string;
  correctionId?: string;
  originalMovementId?: string;
  orderId?: string;
  orderNumber?: string;
  orderDate?: string;
  orderKind?: string;
}
export interface OpStockIdentity {
  barcode: string;
  name: string;
  size: string;
  color: string;
  grade: "first" | "second";
}
export interface OpFinancialEffect {
  account: "sales" | "returns" | "collections";
  amount: number;
  originalRecordId: string;
  replacementRecordId?: string;
}
/** record.correct uses the original id/version. Financial originals never change; safe order/yarn amendments preserve the original snapshot and actual effects. */
export interface OpCorrectionData {
  targetId: string;
  targetKind: RecordKind;
  originalId: string;
  originalKind: RecordKind;
  originalVersion: number;
  originalSnapshot: OpRecord;
  mode: "cancel" | "replace";
  effect: "void" | "amend";
  reason: string;
  signature: string;
  correctedAt: string;
  correctedBy: number;
  replacementId?: string;
  resultVersion?: number;
  updatedFields?: OpData;
  invoiceAmountDelta: number;
  returnAmountDelta: number;
  collectionAmountDelta: number;
  stockMovementIds: string[];
  financialEffects: OpFinancialEffect[];
}
export interface OpState {
  revision: number;
  records: OpRecord[];
  events: OpEvent[];
  movements: OpMovement[];
}
export interface OpSnapshot extends OpState {
  /** Active unified products, including unmaterialized legacy virtual entries. */
  productCatalog?: OpRecord[];
  /** Authoritative manual + read-only legacy customer directory. */
  customerCatalog?: OpRecord[];
  accountingCustomersStatus?: "not_connected";
  staff: {
    id: number;
    name: string;
    department?: string | null;
    role: string;
    position?: string | null;
    phone?: string | null;
    isActive?: number;
    allowedSections?: unknown;
    toolPermissions?: unknown;
  }[];
  /** Authoritative active approvers, including their current operations permission claims. */
  orderApprovalManagers?: OpSnapshot["staff"];
  /** Derived planning read access; never a grant of write privileges. */
  goalWorkflowAccess?: { readPlanning: boolean; canPrepare: boolean };
  /** Authorized goal totals, computed before unrelated operational rows are redacted. */
  goalProgressById?: Record<string, {
    version: number;
    contentVersion: number;
    startAt: string;
    endAt: string;
    asOf: string;
    progress: import("./operations-reports").GoalProgress;
  }>;
  permissions: OpModule[];
  serverTime: string;
}
export interface OpCommand {
  key: string;
  action: string;
  id?: string;
  version?: number;
  data: OpData;
}
export const EMPTY_OP_STATE = (): OpState => ({
  revision: 0,
  records: [],
  events: [],
  movements: [],
});
export const PRODUCT_TYPES = [
  "رياضي",
  "رسمي",
  "عسكري",
  "شتوي",
  "صيفي",
  "مانع انزلاق",
  "أطفال",
  "رجالي",
  "نسائي",
  "تصنيع خاص",
];
export const STAGE_NAMES: Record<string, string> = {
  rosso: "الروسو",
  qalb: "القلب",
  antislip: "مانع الانزلاق",
  kawiya: "الكاوية",
  inspection: "الفحص",
  packing: "التغليف",
  storage: "التخزين",
};
export function pairsText(pairs: number) {
  return `${Math.floor(pairs / 12)} درزن و${pairs % 12} زوج`;
}
export function riyadhDate(value: string | Date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}
export function riyadhTime(value: string | Date) {
  return new Intl.DateTimeFormat("ar-SA", {
    timeZone: "Asia/Riyadh",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}
