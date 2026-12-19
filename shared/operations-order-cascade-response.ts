import type { OpActor, OpCommand, OpRecord, OpState } from "./operations-model";
import {
  isProductionOrderCascadeDeleted,
  productionOrderDeletionPlan,
} from "./operations-order-cascade";

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
function storedWitnessValue(record: OpRecord): unknown {
  // visibleState adds these read-only identity fields; they are not persisted witness contents.
  const { orderId: _id, orderNumber: _number, orderDate: _date, orderKind: _kind, ...data } = record.data;
  return { ...record, data };
}

/** A command receipt is checked before accepting the new snapshot or releasing its retry key. */
export function validateProductionOrderDeletionResponse(
  result: any,
  command: OpCommand,
  before: OpState,
  actor?: Pick<OpActor, "id" | "name">,
): void {
  const incomplete = () => {
    throw new Error(
      "لم يكتمل تأكيد حذف أمر الإنتاج وتوابعه من الخادم. أعد المحاولة؛ يحتفظ النظام بمفتاح العملية لمنع التكرار.",
    );
  };
  const original = before.records.find((record) => record.id === command.id);
  if (
    command.action !== "order.deleteCascade" ||
    !original ||
    original.kind !== "production_order" ||
    !Number.isSafeInteger(command.version) ||
    command.data.confirmCascade !== true ||
    command.data.expectedRevision !== before.revision
  )
    return incomplete();
  const plan = productionOrderDeletionPlan(before, original.id, {
    financialAdjustments: command.data.financialAdjustments,
  });
  const witness: OpRecord | undefined = result?.record;
  const receipt = witness?.data?.orderCascadeDeletion;
  const lifecycle = witness?.data?.adminLifecycle;
  if (
    !result ||
    typeof result.idempotent !== "boolean" ||
    !witness ||
    witness.id !== original.id ||
    witness.reference !== original.reference ||
    witness.kind !== "production_order" ||
    witness.status !== "deleted" ||
    !Number.isSafeInteger(witness.version) ||
    witness.version <= command.version! ||
    !isProductionOrderCascadeDeleted(witness) ||
    receipt?.schemaVersion !== 1 ||
    receipt.orderId !== original.id ||
    receipt.revisionBefore !== command.data.expectedRevision ||
    receipt.reason !== String(command.data.reason).trim() ||
    canonical(receipt.byKind) !== canonical(plan.byKind) ||
    canonical(receipt.financialEffects) !== canonical(plan.financialRequirements) ||
    receipt.signature !== command.data.signature ||
    !Number.isSafeInteger(receipt.by) ||
    receipt.by <= 0 ||
    typeof receipt.byName !== "string" ||
    !receipt.byName.trim() ||
    typeof receipt.at !== "string" ||
    !Number.isFinite(Date.parse(receipt.at)) ||
    lifecycle?.state !== "deleted" ||
    lifecycle.reason !== receipt.reason ||
    lifecycle.signature !== receipt.signature ||
    lifecycle.by !== receipt.by ||
    lifecycle.byName !== receipt.byName ||
    lifecycle.at !== receipt.at ||
    witness.updatedAt !== receipt.at ||
    (actor &&
      (receipt.by !== actor.id ||
        (actor.name !== undefined && receipt.byName !== actor.name)))
  )
    return incomplete();
  for (const key of ["records", "events", "movements"] as const) {
    if (
      !Number.isSafeInteger(receipt.counts?.[key]) ||
      receipt.counts[key] !== plan.counts[key]
    )
      return incomplete();
  }
  for (const state of [result.state, result.snapshot]) {
    if (
      !state ||
      !Number.isSafeInteger(state.revision) ||
      state.revision <= before.revision ||
      !Array.isArray(state.records) ||
      !Array.isArray(state.events) ||
      !Array.isArray(state.movements)
    )
      return incomplete();
    const storedWitness = state.records.find(
      (record: OpRecord) => record.id === original.id,
    );
    if (
      !storedWitness ||
      storedWitness.version !== witness.version ||
      !isProductionOrderCascadeDeleted(storedWitness) ||
      canonical(storedWitnessValue(storedWitness)) !== canonical(storedWitnessValue(witness))
    )
      return incomplete();
    const removedRecords = new Set(plan.recordIds.filter((id: string) => id !== original.id));
    const removedEvents = new Set(plan.eventIds);
    const removedMovements = new Set(plan.movementIds);
    if (
      state.records.some((record: OpRecord) => removedRecords.has(record.id)) ||
      state.events.some((event: { id: string }) => removedEvents.has(event.id)) ||
      state.movements.some((movement: { id: string }) => removedMovements.has(movement.id))
    )
      return incomplete();
    for (const expected of plan.recordUpdates) {
      const updated: OpRecord | undefined = state.records.find(
        (record: OpRecord) => record.id === expected.id,
      );
      if (
        !updated ||
        updated.kind !== expected.kind ||
        updated.reference !== expected.reference ||
        updated.status !== expected.status ||
        updated.version !== expected.version + 1 ||
        updated.updatedAt !== receipt.at
      )
        return incomplete();
      // Shared financial documents and their corrections must keep exactly the
      // approved remainder, not merely disappear from the deleted-ID list.
      for (const field of [
        "amount", "pairs", "invoicedAmount", "remainingPairs",
        "invoiceAmountDelta", "returnAmountDelta", "collectionAmountDelta",
        "financialEffects",
      ]) {
        if (canonical(updated.data[field]) !== canonical(expected.data[field]))
          return incomplete();
      }
      if (
        canonical(updated.data.originalSnapshot?.data?.amount) !==
        canonical(expected.data.originalSnapshot?.data?.amount)
      )
        return incomplete();
    }
  }
  if (result.state.revision !== result.snapshot.revision) return incomplete();
}
