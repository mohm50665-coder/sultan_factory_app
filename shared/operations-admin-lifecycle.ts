import type { OpData, OpRecord, OpSnapshot, OpState } from "./operations-model";

export type AdminLifecycleState = "active" | "disabled" | "deleted";
type Ledger = Pick<OpState, "records" | "movements" | "events">;
export const RECORD_LIFECYCLE_ACTIONS = [
  "record.delete",
  "record.disable",
  "record.restore",
] as const;
export function isRecordLifecycleAction(action: string): boolean {
  return (RECORD_LIFECYCLE_ACTIONS as readonly string[]).includes(action);
}

/** Legacy product tombstones remain blocked; operational status is otherwise independent. */
export function adminLifecycleState(record: OpRecord): AdminLifecycleState {
  const state = record.data.adminLifecycle?.state;
  if (
    state === "deleted" ||
    (record.kind === "product" && record.status === "deleted")
  )
    return "deleted";
  return state === "disabled" ? "disabled" : "active";
}

// Explicit live edges only. Never walk productSnapshot, originalSnapshot, event snapshots,
// employee IDs, a legacy source ID, or arbitrary JSON strings.
// A v2 customerId is an explicit master reference; imported legacy IDs have no live row.
const parentKeys = [
  "productId",
  "customerId",
  "dispatchId",
  "orderId",
  "productionOrderId",
  "batchId",
  "stageId",
  "sourceId",
  "salesOrderId",
  "saleId",
  "invoiceId",
  "yarnRequestId",
  "machineId",
  "shiftId",
  "planId",
] as const;
const auditKeys = [
  "purchaseRequestId",
  "targetId",
  "originalId",
  "replacementId",
  "replacesId",
  "correctionId",
  "originalRecordId",
  "replacementRecordId",
] as const;
export function operationalReferenceIds(data: OpData): string[] {
  const ids = parentKeys.flatMap((key) =>
    typeof data[key] === "string" && data[key] ? [data[key]] : [],
  );
  for (const key of ["lines", "allocations"] as const) {
    if (Array.isArray(data[key]))
      for (const row of data[key]) {
        if (row && typeof row === "object" && !Array.isArray(row))
          ids.push(...operationalReferenceIds(row));
      }
  }
  return [...new Set(ids)];
}
function allReferenceIds(record: OpRecord): string[] {
  return [
    ...operationalReferenceIds(record.data),
    ...auditKeys.flatMap((key) =>
      typeof record.data[key] === "string" ? [record.data[key]] : [],
    ),
    ...(Array.isArray(record.data.labelIds)
      ? record.data.labelIds.filter(
          (id: unknown): id is string => typeof id === "string",
        )
      : []),
    ...(Array.isArray(record.data.financialEffects)
      ? record.data.financialEffects.flatMap((effect: OpData) =>
          auditKeys.flatMap((key) =>
            typeof effect?.[key] === "string" ? [effect[key]] : [],
          ),
        )
      : []),
  ];
}
function barcodes(data: OpData): string[] {
  return [
    data.barcode,
    data.labelBarcode,
    ...["lines", "allocations"].flatMap((key) =>
      Array.isArray(data[key])
        ? data[key].flatMap((row: OpData) =>
            row && typeof row === "object" ? barcodes(row) : [],
          )
        : [],
    ),
  ].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}
function barcodeSources(records: OpRecord[], data: OpData): OpRecord[] {
  const codes = new Set(barcodes(data));
  return records.filter(
    (record) =>
      ["batch", "label", "product"].includes(record.kind) &&
      (record.kind === "label"
        ? [record.data.labelBarcode]
        : [record.data.barcode, record.data.legacyBarcode]
      ).some((code) => typeof code === "string" && codes.has(code)),
  );
}
function directParents(records: OpRecord[], record: OpRecord): OpRecord[] {
  const ids = new Set(operationalReferenceIds(record.data));
  const sources = ["sales_order", "sales_dispatch", "invoice", "return", "stock_entry"].includes(record.kind)
    ? barcodeSources(records, record.data)
    : [];
  return [
    ...new Map(
      [...records.filter((row) => ids.has(row.id)), ...sources]
        .filter((row) => row.id !== record.id)
        .map((row) => [row.id, row]),
    ).values(),
  ];
}

/** Includes the record itself and its live operational ancestors; cycles are finite. */
export function operationalBlockers(
  records: OpRecord[],
  record: OpRecord,
  includeSelf = true,
): OpRecord[] {
  const visited = new Set<string>(includeSelf ? [] : [record.id]);
  const pending = includeSelf ? [record] : directParents(records, record);
  const blocked: OpRecord[] = [];
  while (pending.length) {
    const row = pending.pop()!;
    if (visited.has(row.id)) continue;
    visited.add(row.id);
    if (adminLifecycleState(row) !== "active") blocked.push(row);
    pending.push(...directParents(records, row));
  }
  return blocked;
}
export function commandOperationalBlockers(
  records: OpRecord[],
  data: OpData,
): OpRecord[] {
  const ids = new Set(operationalReferenceIds(data));
  if (Array.isArray(data.labelIds))
    for (const id of data.labelIds) if (typeof id === "string") ids.add(id);
  const roots = [
    ...records.filter((row) => ids.has(row.id)),
    ...barcodeSources(records, data),
  ];
  return [
    ...new Map(
      roots
        .flatMap((row) => operationalBlockers(records, row))
        .map((row) => [row.id, row]),
    ).values(),
  ];
}
export function operationalBlockerMessage(records: OpRecord[]): string {
  return `الإجراء موقوف: ${records.map((row) => `${row.reference} (${adminLifecycleState(row) === "deleted" ? "محذوف" : "معطل"})`).join("، ")}. راجع الإدارة؛ لا تستخدم مرجعًا محذوفًا أو معطلًا أو أصلًا تشغيليًا محجوبًا.`;
}

function ownEffects(state: Ledger, record: OpRecord): boolean {
  const d = record.data;
  if (
    state.movements.some((movement) =>
      [
        movement.recordId,
        movement.batchId,
        movement.orderId,
        movement.salesOrderId,
        movement.invoiceId,
        movement.correctionId,
      ].includes(record.id),
    )
  )
    return true;
  if (["batch", "stage", "label", "correction", "sales_dispatch", "stock_entry"].includes(record.kind))
    return true;
  if (record.kind === "purchase_request" && d.yarnRequestId) return true;
  if (
    record.kind === "invoice" &&
    (record.status === "issued" || d.invoiceDate || d.invoiceNumber)
  )
    return true;
  if (
    record.kind === "collection" &&
    (record.status === "collected" || Number(d.amount) > 0)
  )
    return true;
  if (
    record.kind === "return" &&
    (record.status === "received" || d.receivedAt)
  )
    return true;
  if (
    record.kind === "yarn_request" &&
    (["partial", "issued", "received"].includes(record.status) ||
      Number(d.receivedGrams) > 0 ||
      d.issuedAt ||
      Number(d.responseCount) > 0 ||
      (Array.isArray(d.materials) &&
        d.materials.some(
          (line: OpData) =>
            Number(line.issuedQuantity) > 0 ||
            Number(line.receivedQuantity) > 0,
        )) ||
      (Array.isArray(d.lines) &&
        d.lines.some((line: OpData) => Number(line.issuedGrams) > 0)))
  )
    return true;
  if (
    record.kind === "production_order" &&
    (record.status === "completed" ||
      Number(d.storedPairs) > 0 ||
      d.completedAt)
  )
    return true;
  if (
    record.kind === "sales_order" &&
    (["partial", "delivered"].includes(record.status) ||
      Number(d.invoicedAmount) > 0 ||
      (Array.isArray(d.lines) &&
        d.lines.some((line: OpData) => Number(line.deliveredPairs) > 0)))
  )
    return true;
  const effectActions = [
    "batch.start",
    "batch.finish",
    "batch.send",
    "stage.deliver",
    "stock.transfer",
    "label.create",
    "yarn.issue",
    "yarn.receive",
    "sales.deliver",
    "stock.receive",
    "invoice.save",
    "collection.save",
    "return.receive",
    "record.correct",
  ];
  return state.events.some(
    (event) =>
      event.recordId === record.id && effectActions.includes(event.action),
  );
}

export function recordAdminPolicy(
  state: Ledger,
  record: OpRecord,
): {
  canDelete: boolean;
  canDisable: boolean;
  canRestore: boolean;
  hasEffects: boolean;
  blockers: string[];
} {
  const lifecycle = adminLifecycleState(record);
  const incoming = state.records.filter(
    (row) =>
      row.id !== record.id &&
      (allReferenceIds(row).includes(record.id) ||
        (["sales_order", "sales_dispatch", "invoice", "return", "stock_entry"].includes(row.kind) &&
          barcodeSources([record], row.data).length > 0)),
  );
  const hasEffects =
    ownEffects(state, record) || incoming.some((row) => ownEffects(state, row));
  const blockers: string[] = [];
  // Production orders are the explicit cascade exception, including executed/disabled
  // orders. Confirmation and the locked full-ledger revision are reducer checks.
  if (record.kind === "production_order") {
    const parents = operationalBlockers(state.records, record, false);
    return {
      canDelete: lifecycle !== "deleted",
      canDisable: lifecycle === "active",
      canRestore: lifecycle === "disabled" && parents.length === 0,
      hasEffects,
      blockers: lifecycle === "deleted"
        ? ["أمر الإنتاج محذوف نهائيًا ولا يستعاد للتشغيل"]
        : [],
    };
  }
  if (lifecycle === "deleted")
    blockers.push(
      "السجل محذوف تدقيقيًا؛ لا يمكن حذفه مجددًا أو إعادته للتشغيل",
    );
  if (lifecycle === "disabled")
    blockers.push(
      "السجل معطل؛ أعد تفعيله قبل اختيار الحذف إن كان غير منفذ وغير مرتبط",
    );
  if (hasEffects)
    blockers.push(
      `السجل ${record.reference} منفذ أو ذو أثر محفوظ؛ اختر التعطيل بدلًا من الحذف`,
    );
  for (const row of incoming)
    blockers.push(
      `يعتمد عليه ${row.reference} (${row.kind}، ${row.status})؛ لا حذف متسلسل، اختر التعطيل بدلًا من الحذف`,
    );
  const parents = operationalBlockers(state.records, record, false);
  if (parents.length)
    blockers.push(
      `لا إعادة تفعيل تحت أصل محجوب: ${parents.map((row) => row.reference).join("، ")}`,
    );
  return {
    canDelete: lifecycle === "active" && !hasEffects && incoming.length === 0,
    canDisable: lifecycle === "active",
    canRestore: lifecycle === "disabled" && parents.length === 0,
    hasEffects,
    blockers,
  };
}

/** Operational selectors only. Do not pass this projection to financial/history reports. */
export function operationalSnapshot<T extends OpSnapshot>(snapshot: T): T {
  const records = [
    ...new Map(
      [...(snapshot.productCatalog ?? []), ...(snapshot.customerCatalog ?? []), ...snapshot.records].map(
        (record) => [record.id, record],
      ),
    ).values(),
  ];
  const available = (record: OpRecord) =>
    operationalBlockers(records, record).length === 0;
  return {
    ...snapshot,
    records: snapshot.records.filter(available),
    ...(snapshot.productCatalog === undefined
      ? {}
      : { productCatalog: snapshot.productCatalog.filter(available) }),
    ...(snapshot.customerCatalog === undefined
      ? {}
      : { customerCatalog: snapshot.customerCatalog.filter(record => record.status !== "needs_review" && available(record)) }),
  };
}
