import type { OpData, OpEvent, OpMovement, OpRecord, OpState, RecordKind } from "./operations-model";
import { getYarnCustodyBalance } from "./operations-yarn-custody";

export interface OrderCascadeFinancialAdjustment { recordId: string; amount: number }
export interface OrderCascadeFinancialRequirement {
  recordId: string;
  kind: "invoice" | "return" | "collection";
  reference: string;
  originalAmount: number;
  removedAmount: number | null;
  remainingAmount: number | null;
  requiresAmount: boolean;
}
const exactMoney = (value: unknown): value is number => typeof value === "number" &&
  Number.isFinite(value) && value >= 0 && Number.isSafeInteger(Math.round(value * 100)) &&
  Math.round(value * 100) / 100 === value;

/** Shared wire/reducer validation. IDs are resolved against the locked ledger below. */
export function normalizeOrderCascadeFinancialAdjustments(value: unknown): OrderCascadeFinancialAdjustment[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("قائمة المبالغ المالية غير صالحة");
  const seen = new Set<string>();
  return value.map(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        Object.keys(entry).length !== 2 || !Object.hasOwn(entry, "recordId") || !Object.hasOwn(entry, "amount") ||
        typeof entry.recordId !== "string" || !entry.recordId.trim() || entry.recordId !== entry.recordId.trim())
      throw new Error("تخصيص المبلغ يقبل recordId وamount فقط");
    if (seen.has(entry.recordId)) throw new Error("مستند مالي مكرر في قائمة المبالغ");
    if (!exactMoney(entry.amount)) throw new Error("المبلغ المالي يجب أن يكون رقمًا غير سالب بدقة منزلتين عشريتين");
    seen.add(entry.recordId);
    return { recordId: entry.recordId, amount: entry.amount === 0 ? 0 : entry.amount };
  }).sort((a, b) => a.recordId.localeCompare(b.recordId));
}

export interface ProductionOrderDeletionPlan {
  orderId: string;
  revision: number;
  /** Includes the root, which is replaced by a minimal administrative witness. */
  recordIds: string[];
  eventIds: string[];
  movementIds: string[];
  counts: { records: number; events: number; movements: number };
  byKind: Partial<Record<RecordKind, number>>;
  updatedRecordIds: string[];
  recordUpdates: OpRecord[];
  movementUpdates: OpMovement[];
  retiredKeys: string[];
  financialRequirements: OrderCascadeFinancialRequirement[];
  financialAdjustments?: OrderCascadeFinancialAdjustment[];
}

export function isProductionOrderCascadeDeleted(record: OpRecord): boolean {
  return record.kind === "production_order" && record.status === "deleted" &&
    record.data.adminLifecycle?.state === "deleted" &&
    record.data.orderCascadeDeletion?.schemaVersion === 1;
}

/** Retired keys contain no submitted payloads, attachments, signatures or operating snapshots.
 * They deliberately reject old retries rather than resurrecting an erased result. */
export function isRetiredProductionOrderCommand(state: OpState, key: string): boolean {
  const root = key.split("#")[0];
  return state.records.some(record => isProductionOrderCascadeDeleted(record) &&
    Array.isArray(record.data.orderCascadeDeletion.retiredKeys) &&
    record.data.orderCascadeDeletion.retiredKeys.includes(root));
}

const sum = (rows: OpData[], field: string) => rows.reduce((n, row) => n + Number(row[field] ?? 0), 0);
const identity = (row: OpData) => JSON.stringify([row.barcode, row.name, row.size, row.color, row.grade]);
const direct = (row: OpData, ids: Set<string>) =>
  ["orderId", "productionOrderId", "batchId", "stageId", "sourceId"].some(key => typeof row[key] === "string" && ids.has(row[key]));
const movementDirect = (m: OpMovement, ids: Set<string>) =>
  ids.has(m.recordId) || Boolean(m.batchId && ids.has(m.batchId)) || Boolean(m.orderId && ids.has(m.orderId));
const rows = (value: unknown): OpData[] => Array.isArray(value) ? value : [];

/** Reconstruct FIFO provenance for legacy sale/return movements without a batchId.
 * A barcode alone NEVER marks a document or an entire stock identity for deletion.
 * Only the exact consumed quantity from an owned incoming lot is removed. */
function movementPortions(state: OpState, owned: Set<string>): Map<string, number> {
  const portions = new Map<string, number>();
  const lots = new Map<string, { total: number; deleted: number; batchId?: string | null }[]>();
  const sold = new Map<string, { total: number; deleted: number }[]>();
  const sequence = (id: string) => id.match(/\d+/g)?.map(Number) ?? [0];
  const ordered = [...state.movements].sort((a, b) => {
    const time = a.at.localeCompare(b.at);
    if (time) return time;
    const x = (a as OpMovement & { cascadeOriginalSequence?: number[] }).cascadeOriginalSequence ?? sequence(a.id);
    const y = (b as OpMovement & { cascadeOriginalSequence?: number[] }).cascadeOriginalSequence ?? sequence(b.id);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const delta = (x[i] ?? 0) - (y[i] ?? 0);
      if (delta) return delta;
    }
    return a.id.localeCompare(b.id);
  });
  const consume = (queue: { total: number; deleted: number; batchId?: string | null }[], count: number, batchId?: string | null) => {
    let left = count, deleted = 0;
    for (const lot of queue) {
      if (batchId && lot.batchId !== batchId) continue;
      const take = Math.min(left, lot.total);
      const erased = Math.min(take, lot.deleted);
      lot.total -= take; lot.deleted -= erased; deleted += erased; left -= take;
      if (!left) break;
    }
    return deleted;
  };
  for (const m of ordered) {
    const key = identity(m), queue = lots.get(key) ?? [];
    lots.set(key, queue);
    const outgoing = m.type === "sale" || m.type === "correction_out";
    const record = state.records.find(row => row.id === m.recordId);
    const saleId = m.salesOrderId ?? (record?.kind === "return" ? record.data.saleId : undefined);
    const saleKey = JSON.stringify([saleId ?? "", key]);
    let deleted = movementDirect(m, owned) ? m.pairs : 0;
    if (m.originalMovementId && portions.has(m.originalMovementId))
      deleted = portions.get(m.originalMovementId)!;
    else if (outgoing) {
      const inferred = consume(queue, m.pairs, m.batchId);
      if (!movementDirect(m, owned)) deleted = m.batchId ? 0 : inferred;
    } else if (m.type === "return" && saleId) {
      deleted = consume(sold.get(saleKey) ?? [], m.pairs);
      if (movementDirect(m, owned)) deleted = m.pairs;
    }
    if (outgoing && m.originalMovementId) consume(queue, m.pairs);
    deleted = Math.min(m.pairs, Math.max(0, deleted));
    portions.set(m.id, deleted);
    if (!outgoing) queue.push({ total: m.pairs, deleted, batchId: m.batchId });
    if (m.type === "sale") {
      const history = sold.get(saleKey) ?? [];
      history.push({ total: m.pairs, deleted }); sold.set(saleKey, history);
    }
  }
  return portions;
}

/** Pure preview and execution use the SAME plan over the locked full ledger.
 * Explicit child edges only: never ascend product/machine/shift/goal/sales-order links. */
export function productionOrderDeletionPlan(state: OpState, orderId: string, options: {
  financialAdjustments?: OrderCascadeFinancialAdjustment[];
  preview?: boolean;
} = {}): ProductionOrderDeletionPlan {
  const root = state.records.find(row => row.id === orderId && row.kind === "production_order");
  if (!root) throw new Error("أمر الإنتاج غير موجود");
  const financialAdjustments = normalizeOrderCascadeFinancialAdjustments(options.financialAdjustments);
  const supplied = new Map(financialAdjustments?.map(entry => [entry.recordId, entry.amount]));
  for (const id of supplied.keys()) {
    const row = state.records.find(r => r.id === id);
    if (!row || !["invoice", "return", "collection"].includes(row.kind) ||
        row.status === "deleted" || row.data.adminLifecycle?.state === "deleted" ||
        (row.kind === "collection" && row.status !== "collected"))
      throw new Error("مستند التخصيص المالي غير موجود أو غير صالح أو غير مالي");
  }
  const financialRequirements: OrderCascadeFinancialRequirement[] = [];
  // The collection's relationship is attested by the administrator's explicit
  // ID/amount selection, final confirmation and signature, NEVER by customer name.
  const financial = (row: OpRecord, whole: boolean): number | null => {
    if (!exactMoney(row.data.amount)) throw new Error("الأثر المالي القديم غير موثق بدقة؛ يلزم مراجعة مبلغ المستند قبل الحذف");
    const originalAmount = row.data.amount;
    const selected = supplied.get(row.id);
    if (selected !== undefined && (selected > originalAmount || (whole && selected !== originalAmount)))
      throw new Error("المبلغ المحذوف يتجاوز الأصل أو لا يساوي المبلغ الفعلي للمستند التابع بالكامل");
    const removedAmount = whole ? originalAmount : selected ?? null;
    const remainingAmount = removedAmount === null ? null : (Math.round(originalAmount * 100) - Math.round(removedAmount * 100)) / 100;
    financialRequirements.push({ recordId: row.id, kind: row.kind as OrderCascadeFinancialRequirement["kind"],
      reference: row.reference, originalAmount, removedAmount, remainingAmount, requiresAmount: !whole });
    if (removedAmount === null && !options.preview)
      throw new Error("المستند المالي مشترك؛ يلزم اعتماد توزيع المبلغ الفعلي صراحة قبل الحذف");
    return remainingAmount;
  };
  const owned = new Set([orderId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of state.records) {
      if (owned.has(row.id)) continue;
      const d = row.data;
      const child =
        (row.kind === "yarn_request" && (d.productionOrderId === orderId || d.orderId === orderId)) ||
        (row.kind === "purchase_request" && (direct(d, owned) || owned.has(d.yarnRequestId))) ||
        (row.kind === "batch" && d.orderId === orderId) ||
        (["stage", "label"].includes(row.kind) && direct(d, owned)) ||
        (row.kind === "correction" && [d.targetId, d.originalId].some(id => owned.has(id)));
      if (child) { owned.add(row.id); changed = true; }
    }
  }
  const portions = movementPortions(state, owned);
  const updates = new Map<string, OpRecord>();
  const update = (row: OpRecord) => {
    let next = updates.get(row.id);
    if (!next) { next = structuredClone(row); updates.set(row.id, next); }
    return next;
  };
  // A legacy custody can serve multiple orders. It is NOT a child merely because
  // a removed batch consumed it. Rebuild its caches from surviving execution only.
  const externalCustodies = new Set(state.records.filter(row => row.kind === "batch" && owned.has(row.id))
    .map(row => row.data.yarnRequestId).filter((id): id is string => typeof id === "string" && !owned.has(id)));
  for (const row of state.records.filter(row => row.kind === "yarn_request" && externalCustodies.has(row.id))) {
    const balance = getYarnCustodyBalance({ ...state, records: state.records.filter(r => !owned.has(r.id)),
      events: state.events.filter(e => !owned.has(e.recordId)) }, row.id);
    Object.assign(update(row).data, { productionConsumedGrams: balance.consumedGrams,
      productionRemainingGrams: balance.remainingGrams });
  }
  // Dispatches carry stock provenance; invoices carry actual money and may consume
  // disjoint slices of the SAME dispatch movement. Never remove the full movement
  // quantity from every partial invoice or derive money from those quantities.
  for (const row of state.records.filter(row => ["sales_dispatch", "invoice"].includes(row.kind))) {
    let removed = 0, allocationChanged = false;
    const lines = rows(row.data.lines).flatMap(line => {
      const allocations = rows(line.allocations);
      if (!allocations.length) return [structuredClone(line)];
      const next = allocations.flatMap(allocation => {
        const portion = portions.get(allocation.movementId);
        const offset = allocation.offsetPairs ?? 0;
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(allocation.pairs) || allocation.pairs < 0)
          throw new Error("تخصيص كميات المستند غير صالح؛ راجعه قبل حذف أمر الإنتاج");
        const count = portion === undefined
          ? (direct(allocation, owned) ? allocation.pairs : 0)
          : Math.min(allocation.pairs, Math.max(0, portion - offset));
        if ((portion ?? 0) > 0 || count > 0) allocationChanged = true;
        removed += count;
        return count >= allocation.pairs ? [] : [{ ...allocation, pairs: allocation.pairs - count,
          ...(allocation.offsetPairs === undefined ? {} : { offsetPairs: Math.max(0, offset - (portion ?? 0)) }) }];
      });
      const pairs = sum(next, "pairs");
      return pairs > 0 ? [{ ...line, pairs, allocations: next }] : [];
    });
    // Older invoices may have no allocation list but do have authoritative movements.
    const actualRemoved = state.movements.filter(m => m.recordId === row.id && m.type === "sale")
      .reduce((n, m) => n + (portions.get(m.id) ?? 0), 0);
    removed = Math.max(removed, actualRemoved);
    if (!removed) {
      if (allocationChanged) update(row).data.lines = lines;
      continue;
    }
    const original = Number(row.data.pairs), remaining = original - removed;
    const amount = row.kind === "invoice" ? financial(row, remaining <= 0) : null;
    if (remaining <= 0) owned.add(row.id);
    else {
      if (sum(lines, "pairs") !== remaining) throw new Error("تخصيصات المستند لا توثق أثر الأمر؛ يلزم مراجعتها قبل الحذف");
      const next = update(row);
      Object.assign(next.data, { lines, pairs: remaining, ...(amount === null ? {} : { amount }) });
    }
  }
  for (const row of state.records.filter(row => row.kind === "return")) {
    const effects = state.movements.filter(m => m.recordId === row.id && m.type === "return");
    const removed = effects.reduce((n, m) => n + (portions.get(m.id) ?? 0), 0);
    if (owned.has(row.id) || direct(row.data, owned)) {
      owned.add(row.id);
      // Unreceived drafts have no financial amount or ledger effect yet.
      if (row.data.amount !== undefined || row.status === "received" || effects.length) financial(row, true);
    }
    else if (removed > 0) {
      const remaining = row.data.pairs - removed;
      const amount = financial(row, remaining <= 0);
      if (remaining <= 0) owned.add(row.id);
      else Object.assign(update(row).data, { pairs: remaining, ...(amount === null ? {} : { amount }) });
    }
  }
  for (const row of state.records.filter(row => row.kind === "collection" &&
      (supplied.has(row.id) || (row.data.invoiceId && financialRequirements.some(effect => effect.recordId === row.data.invoiceId))))) {
    const amount = financial(row, Boolean(row.data.invoiceId && owned.has(row.data.invoiceId)));
    if (amount === null) continue;
    if (amount === 0) owned.add(row.id);
    else update(row).data.amount = amount;
  }
  for (const id of supplied.keys())
    if (!financialRequirements.some(effect => effect.recordId === id))
      throw new Error("تخصيص مالي زائد لمستند غير متأثر بأمر الإنتاج");
  // Corrected financial originals and their compensations must lose the same portion.
  for (const row of state.records.filter(row => row.kind === "correction")) {
    const targetId = row.data.targetId ?? row.data.originalId;
    if (owned.has(targetId)) { owned.add(row.id); continue; }
    const target = updates.get(targetId);
    if (!target) continue;
    const next = update(row), amount = Number(target.data.amount ?? 0);
    next.data.originalSnapshot = structuredClone(target);
    if (target.kind === "invoice") next.data.invoiceAmountDelta = -amount;
    if (target.kind === "return") next.data.returnAmountDelta = -amount;
    if (target.kind === "collection") next.data.collectionAmountDelta = -amount;
    next.data.financialEffects = rows(next.data.financialEffects).map(effect =>
      effect.originalRecordId === targetId ? { ...effect, amount: -amount } : effect);
  }
  // A newly erased correction itself may have compensation movements.
  for (const m of state.movements)
    if (movementDirect(m, owned)) portions.set(m.id, m.pairs);
  const movementIds = state.movements.filter(m => (portions.get(m.id) ?? 0) > 0).map(m => m.id);
  const movementSet = new Set(movementIds);
  const movementUpdates = state.movements.flatMap(m => {
    const removed = portions.get(m.id) ?? 0;
    if (!removed || removed >= m.pairs) return [];
    return [{ ...structuredClone(m), pairs: m.pairs - removed }];
  });
  // Correction snapshots also carry allocation IDs; keep only surviving effects.
  for (const next of updates.values()) {
    if (next.kind === "correction")
      next.data.stockMovementIds = rows(next.data.stockMovementIds).length
        ? next.data.stockMovementIds.filter((id: string) => !movementSet.has(id) || movementUpdates.some(m => m.id === id))
        : (next.data.stockMovementIds ?? []);
  }
  const voided = new Set(state.records.filter(row => row.kind === "correction" && !owned.has(row.id) && row.data.effect === "void")
    .map(row => row.data.targetId));
  const affectedSales = new Set<string>();
  for (const row of state.records)
    if ((owned.has(row.id) || updates.has(row.id)) && row.data.saleId) affectedSales.add(row.data.saleId);
  if (root.data.salesOrderId) affectedSales.add(root.data.salesOrderId);
  for (const row of state.records.filter(row => row.kind === "sales_order" && affectedSales.has(row.id))) {
    const next = update(row);
    const invoices = state.records.filter(r => r.kind === "invoice" && r.data.saleId === row.id && !owned.has(r.id) && !voided.has(r.id))
      .map(r => updates.get(r.id) ?? r);
    const deliveries = row.data.commercialWorkflowVersion === 2
      ? state.records.filter(r => r.kind === "sales_dispatch" && r.data.saleId === row.id && !owned.has(r.id) && !voided.has(r.id)).map(r => updates.get(r.id) ?? r)
      : invoices;
    next.data.lines = rows(next.data.lines).map((line, index) => ({ ...line,
      deliveredPairs: deliveries.reduce((n, delivery) => n + sum(rows(delivery.data.lines).filter(l => l.index === index), "pairs"), 0),
      ...(row.data.commercialWorkflowVersion === 2 ? { invoicedPairs: invoices.reduce((n, inv) => n + sum(rows(inv.data.lines).filter(l => l.index === index), "pairs"), 0) } : {}) }));
    next.data.invoicedAmount = invoices.reduce((n, inv) => n + Number(inv.data.amount), 0);
    if (row.data.commercialWorkflowVersion === 2) next.data.invoicedPairs = invoices.reduce((n, inv) => n + Number(inv.data.pairs), 0);
    next.data.shortages = next.data.lines.map((line: OpData, index: number) => ({ ...line, index, missingPairs: line.pairs - line.deliveredPairs }))
      .filter((line: OpData) => line.missingPairs > 0);
    const delivered = sum(next.data.lines, "deliveredPairs");
    next.status = next.data.shortages.length ? (delivered ? "partial" : "approved") : "delivered";
    if (!delivered) { delete next.data.deliveredAt; delete next.data.deliverySignature; }
  }
  // Remove stale correction aggregates and historical snapshots of updated shared records.
  for (const row of state.records.filter(row => row.kind === "correction" && !owned.has(row.id))) {
    const sale = updates.get(row.data.saleId);
    if (sale?.kind === "sales_order") {
      const next = update(row);
      next.data.invoicedAmount = sale.data.invoicedAmount;
      next.data.remainingPairs = sum(sale.data.lines, "pairs") - sum(sale.data.lines, "deliveredPairs");
    }
  }
  for (const id of owned) updates.delete(id);
  const changedIds = new Set([...owned, ...updates.keys()]);
  const eventIds = state.events.filter(event => changedIds.has(event.recordId) ||
    (Array.isArray(event.snapshot._compoundRecordIds) && event.snapshot._compoundRecordIds.some((id: string) => owned.has(id))) ||
    (event.action === "yarn.consume" && direct(event.snapshot, owned)) ||
    (event.snapshot._command && commandReferences(event.snapshot._command.data, owned)))
    .map(event => event.id);
  const eventSet = new Set(eventIds);
  const retiredKeys = [...new Set(state.events.filter(event => eventSet.has(event.id)).map(event => event.key.split("#")[0]))].sort();
  const byKind: Partial<Record<RecordKind, number>> = {};
  for (const row of state.records.filter(row => owned.has(row.id))) byKind[row.kind] = (byKind[row.kind] ?? 0) + 1;
  return {
    orderId, revision: state.revision, recordIds: [...owned].sort(), eventIds: eventIds.sort(), movementIds: movementIds.sort(),
    counts: { records: owned.size, events: eventIds.length, movements: movementIds.length }, byKind,
    updatedRecordIds: [...updates.keys()].sort(), recordUpdates: [...updates.values()], movementUpdates, retiredKeys,
    financialRequirements: financialRequirements.sort((a, b) => a.recordId.localeCompare(b.recordId)),
    ...(financialAdjustments === undefined ? {} : { financialAdjustments }),
  };
}

function commandReferences(data: OpData | undefined, ids: Set<string>): boolean {
  if (!data) return false;
  return direct(data, ids) || rows(data.products).some(product => direct(product, ids));
}

/** Apply a reviewed plan without preserving operating snapshots in the root witness. */
export function executeProductionOrderDeletion(
  input: OpState,
  plan: ProductionOrderDeletionPlan,
  command: { key: string; action: string; id?: string; version?: number; data: OpData },
  actor: { id: number; name: string },
  at: string,
  reason: string,
  signature: string,
): { state: OpState; record: OpRecord; idempotent: false } {
  if (plan.financialRequirements.some(effect => effect.removedAmount === null || effect.remainingAmount === null))
    throw new Error("المعاينة المالية غير مكتملة؛ حدد جميع المبالغ قبل التنفيذ");
  const state = structuredClone(input), revision = input.revision + 1;
  const erased = new Set(plan.recordIds), events = new Set(plan.eventIds), movements = new Set(plan.movementIds);
  const root = state.records.find(row => row.id === plan.orderId)!;
  const previousState = root.data.adminLifecycle?.state ?? "active";
  root.status = "deleted"; root.version++; root.updatedAt = at; root.assigneeId = null;
  root.data = {
    adminLifecycle: { state: "deleted", at, by: actor.id, byName: actor.name, reason, signature, previousState },
    orderCascadeDeletion: { schemaVersion: 1, orderId: root.id, at, by: actor.id, byName: actor.name, reason, signature,
      counts: plan.counts, byKind: plan.byKind, revisionBefore: input.revision, retiredKeys: plan.retiredKeys,
      financialEffects: structuredClone(plan.financialRequirements) },
  };
  state.records = state.records.filter(row => row.id === root.id || !erased.has(row.id));
  const movementRemap = new Map<string, string>();
  plan.movementUpdates.forEach((m, index) => movementRemap.set(m.id, `move-${revision}-cascade-${index + 1}`));
  const remap = (data: OpData): OpData => {
    const next = structuredClone(data);
    if (Array.isArray(next.lines)) next.lines = next.lines.map((line: OpData) => remap(line));
    if (Array.isArray(next.allocations)) next.allocations = next.allocations.map((a: OpData) => remap(a));
    if (next.movementId && movementRemap.has(next.movementId)) next.movementId = movementRemap.get(next.movementId);
    if (Array.isArray(next.stockMovementIds)) next.stockMovementIds = next.stockMovementIds.map((id: string) => movementRemap.get(id) ?? id);
    if (next.originalSnapshot?.data) next.originalSnapshot.data = remap(next.originalSnapshot.data);
    return next;
  };
  for (const row of plan.recordUpdates) {
    const current = state.records.find(r => r.id === row.id)!;
    Object.assign(current, structuredClone(row), { version: current.version + 1, updatedAt: at });
    current.data = remap(current.data);
  }
  state.movements = state.movements.filter(m => !movements.has(m.id));
  for (const old of plan.movementUpdates) state.movements.push({ ...structuredClone(old), id: movementRemap.get(old.id)!,
    key: `${command.key}#cascade-movement-${state.movements.length + 1}`,
    ...({ cascadeOriginalSequence: (old as OpMovement & { cascadeOriginalSequence?: number[] }).cascadeOriginalSequence ?? old.id.match(/\d+/g)?.map(Number) ?? [0] }),
    ...(old.originalMovementId && movementRemap.has(old.originalMovementId) ? { originalMovementId: movementRemap.get(old.originalMovementId) } : {}) });
  state.events = state.events.filter(e => !events.has(e.id));
  // Updated shared documents need their original business dates/actions for
  // history reports. Replace snapshots (never keep old IDs/commands) with only
  // surviving facts; erased batch consumption events are not recreated.
  const updated = new Set(plan.updatedRecordIds);
  const custodyBalances = new Map<string, { consumed: number | null; remaining: number | null }>();
  for (const id of plan.updatedRecordIds) {
    if (state.records.find(r => r.id === id)?.kind !== "yarn_request") continue;
    let removed = 0, surviving = 0;
    const history = input.events.filter(e => e.recordId === id)
      .sort((a, b) => a.at.localeCompare(b.at) || a.version - b.version);
    for (const old of history) {
      if (old.action === "yarn.consume") {
        const delta = old.snapshot.deltaGrams;
        if (typeof delta !== "number" || !Number.isFinite(delta)) continue;
        if (direct(old.snapshot, erased)) { removed += delta; continue; }
        surviving += delta;
      }
      const consumed = old.action === "yarn.consume" && typeof old.snapshot.consumedGrams === "number"
        ? Math.round((old.snapshot.consumedGrams - removed) * 1_000_000) / 1_000_000
        : surviving;
      const received = old.snapshot.receivedGrams ??
        (Array.isArray(old.snapshot.lines) ? sum(old.snapshot.lines, "receivedGrams") : null);
      custodyBalances.set(old.id, { consumed,
        remaining: typeof received === "number" ? Math.round((received - consumed) * 1_000_000) / 1_000_000 : null });
    }
  }
  input.events.filter(event => events.has(event.id) && updated.has(event.recordId))
    .filter(event => event.action !== "yarn.consume" || !direct(event.snapshot, erased))
    .forEach((old, index) => {
      const row = state.records.find(r => r.id === old.recordId)!;
      const snapshot = remap(row.data);
      if (row.kind === "yarn_request") {
        // Receipt/issue history and other orders' consumption remain verbatim,
        // except for stale cached production totals and private retry payloads.
        Object.assign(snapshot, structuredClone(old.snapshot));
        delete snapshot._command;
        const historical = custodyBalances.get(old.id);
        snapshot.productionConsumedGrams = historical?.consumed ?? null;
        snapshot.productionRemainingGrams = historical?.remaining ?? null;
        if (old.action === "yarn.consume") {
          snapshot.consumedGrams = historical?.consumed ?? null;
          snapshot.remainingGrams = historical?.remaining ?? null;
        }
      }
      state.events.push({ ...structuredClone(old), id: `event-${revision}-retained-${index + 1}`,
        key: `${command.key}#retained-${index + 1}`, snapshot: { ...snapshot, _status: row.status,
          _assigneeId: row.assigneeId, _orderCascadeId: root.id } });
    });
  const modified = [root, ...plan.updatedRecordIds.map(id => state.records.find(row => row.id === id)!)];
  modified.forEach((row, index) => {
    const event: OpEvent = {
      id: `event-${revision}-cascade-${index + 1}`, key: index ? `${command.key}#${row.id}` : command.key,
      action: "order.deleteCascade", recordId: row.id, recordKind: row.kind, at, actorId: actor.id, actorName: actor.name,
      version: row.version, signature,
      snapshot: { ...structuredClone(row.data), _status: row.status, _assigneeId: row.assigneeId,
        ...(index === 0 ? { _command: structuredClone(command) } : { _orderCascadeId: root.id }) },
    };
    state.events.push(event);
  });
  state.revision = revision;
  return { state, record: structuredClone(root), idempotent: false };
}
