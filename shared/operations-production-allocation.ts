import type { OpRecord } from "./operations-model";
import { batchUsesProductionSource, productionPlanLineRecord } from "./operations-production-source";

export interface MachineProductionAllocation {
  machineId: string;
  plannedPairs: number;
}

const pairCount = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value <= 2_147_483_647;

/** Pair counts only. Never coerce dozen notation, strings, missing history or fractions. */
export function validateMachineAllocations(
  machineIds: readonly string[],
  allocations: unknown,
  requiredPairs: number,
): MachineProductionAllocation[] {
  const require = (value: unknown, message: string) => {
    if (!value) throw new Error(message);
  };
  require(
    machineIds.length > 0 &&
      machineIds.every((id) => typeof id === "string" && id.trim().length > 0) &&
      new Set(machineIds).size === machineIds.length,
    "اختر مكائن صحيحة دون تكرار",
  );
  require(pairCount(requiredPairs) && requiredPairs > 0, "لا توجد كمية متبقية آمنة للتوزيع");
  require(Array.isArray(allocations), "حدد حصة كل ماكينة قبل بدء الإنتاج");
  const rows = allocations as unknown[];
  require(rows.length === machineIds.length, "يجب تحديد حصة لكل ماكينة مختارة مرة واحدة");
  const normalized = new Map<string, MachineProductionAllocation>();
  for (const input of rows) {
    require(input && typeof input === "object" && !Array.isArray(input), "بيانات حصة الماكينة غير صالحة");
    const row = input as Record<string, unknown>;
    require(typeof row.machineId === "string" && machineIds.includes(row.machineId), "حصة لماكينة غير مختارة");
    const machineId = row.machineId as string;
    require(!normalized.has(machineId), "لا تكرر حصة الماكينة");
    require(pairCount(row.plannedPairs) && row.plannedPairs > 0, "حصة كل ماكينة يجب أن تكون عدد أزواج صحيحًا موجبًا");
    normalized.set(machineId, { machineId, plannedPairs: row.plannedPairs as number });
  }
  const result = machineIds.map((id) => normalized.get(id)!);
  require(result.every(Boolean), "يجب تحديد حصة لكل ماكينة مختارة مرة واحدة");
  require(
    result.reduce((sum, row) => sum + row.plannedPairs, 0) === requiredPairs,
    "مجموع حصص المكائن يجب أن يساوي كمية مصدر الإنتاج المتبقية دون زيادة أو نقص",
  );
  return result;
}

/**
 * Reserve each batch exactly once, never its downstream stages or repeated snapshots.
 * Unallocated legacy running batches have unknown future output: finish them through
 * their existing signed route before reserving a documented remainder. Reads never
 * invent quotas or mutate history. Disabled batches keep their reservations/effects.
 */
export function productionOrderUnallocatedPairs(
  records: readonly OpRecord[],
  order: OpRecord,
): number | null {
  return order.kind === "production_order" ? productionSourceUnallocatedPairs(records, order) : null;
}

export function productionSourceUnallocatedPairs(
  records: readonly OpRecord[],
  source: OpRecord,
  planLineId?: string,
): number | null {
  if (source.kind === "goal") {
    try { source = productionPlanLineRecord(source, planLineId); } catch { return null; }
  }
  const total = source.kind === "production_order" ? source.data.pairs : source.data.target;
  if (!(source.kind === "production_order" || (source.kind === "goal" && source.data.goalType === "production")) ||
      !pairCount(total) || total <= 0)
    return null;
  const seen = new Map<string, OpRecord>();
  let reserved = 0;
  for (const batch of records) {
    if (!batchUsesProductionSource(batch, source)) continue;
    const previous = seen.get(batch.id);
    if (previous) {
      // Identical references may be repeated by callers; conflicting copies are not safe history.
      if (JSON.stringify(previous) !== JSON.stringify(batch)) return null;
      continue;
    }
    seen.set(batch.id, batch);
    if (Object.hasOwn(batch.data, "plannedPairs") || Object.hasOwn(batch.data, "productionAllocationVersion")) {
      if (batch.data.productionAllocationVersion !== 1 ||
          !pairCount(batch.data.plannedPairs) || batch.data.plannedPairs <= 0)
        return null;
      if (batch.status !== "running" &&
          (!pairCount(batch.data.firstPairs) || !pairCount(batch.data.secondPairs) ||
           batch.data.firstPairs + batch.data.secondPairs !== batch.data.plannedPairs))
        return null;
      reserved += batch.data.plannedPairs;
    } else {
      // A legacy running batch cannot safely be treated as zero or assigned an implicit quota.
      if (!["finished", "sent"].includes(batch.status) ||
          !pairCount(batch.data.firstPairs) || !pairCount(batch.data.secondPairs) ||
          batch.data.firstPairs + batch.data.secondPairs <= 0)
        return null;
      reserved += batch.data.firstPairs + batch.data.secondPairs;
    }
    if (!Number.isSafeInteger(reserved) || reserved > total) return null;
  }
  return total - reserved;
}
