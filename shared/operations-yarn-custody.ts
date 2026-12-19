import type { OpRecord, OpState } from "./operations-model";
import { calculateProductionYarnUsage } from "./operations-production-calculations";

export interface YarnCustodyBalance {
  /** Actual production receipts only; null means missing/corrupt receipt evidence. */
  receivedGrams: number | null;
  /** Canonical actual usage of all executed linked batches, including sent/blocked history. */
  consumedGrams: number | null;
  /** null if either operand is unknown; a historical deficit remains negative, never clamped. */
  remainingGrams: number | null;
}
const round6 = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
const grams = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Execution is not undone by send, disable or tombstone. Running allocations consume nothing. */
export function hasProductionYarnEffect(
  state: OpState,
  batch: OpRecord,
): boolean {
  return (
    batch.kind === "batch" &&
    (["finished", "sent"].includes(batch.status) ||
      !!batch.data.endedAt ||
      state.events.some(
        (event) =>
          event.recordId === batch.id && event.action === "batch.finish",
      ))
  );
}

/** Never trusts a client/manual yarnUsedGrams or allocates usage to unmatched yarn SKUs. */
export function canonicalBatchYarnUsage(batch: OpRecord): number | null {
  return calculateProductionYarnUsage(
    batch.data.firstPairs,
    batch.data.secondPairs,
    batch.data.components,
    batch.data.wasteGrams,
  ).yarnUsedGrams;
}

/** Read-only derivation; never migrates history or trusts cached production aggregates.
 * v2: SUM(lines.receivedGrams), exclusively (empty yarn section is a known zero).
 * Legacy: receivedGrams, exclusively. Requested/issued/raw-material quantities never count.
 * Any unknown executed usage makes consumed/remaining null; callers must fail closed on writes.
 * excludeBatchId supports replacing one finished batch without counting its old usage twice.
 */
export function getYarnCustodyBalance(
  state: OpState,
  requestId: string,
  excludeBatchId?: string,
): YarnCustodyBalance {
  const request = state.records.find(
    (row) => row.id === requestId && row.kind === "yarn_request",
  );
  let receivedGrams: number | null = null;
  if (request?.data.materialsWorkflowVersion === 2) {
    const lines = request.data.lines;
    if (
      Array.isArray(lines) &&
      lines.every((line) => line && grams(line.receivedGrams))
    )
      receivedGrams = round6(
        lines.reduce((sum, line) => sum + line.receivedGrams, 0),
      );
  } else if (request && grams(request.data.receivedGrams)) {
    receivedGrams = round6(request.data.receivedGrams);
  }
  let consumedGrams: number | null = 0;
  for (const batch of state.records) {
    if (
      batch.id === excludeBatchId ||
      batch.data.yarnRequestId !== requestId ||
      !hasProductionYarnEffect(state, batch)
    )
      continue;
    const usage = canonicalBatchYarnUsage(batch);
    if (usage === null) {
      consumedGrams = null;
      break;
    }
    consumedGrams = round6(consumedGrams + usage);
    if (!Number.isFinite(consumedGrams)) {
      consumedGrams = null;
      break;
    }
  }
  if (receivedGrams !== null && !Number.isFinite(receivedGrams))
    receivedGrams = null;
  return {
    receivedGrams,
    consumedGrams,
    remainingGrams:
      receivedGrams === null || consumedGrams === null
        ? null
        : round6(receivedGrams - consumedGrams),
  };
}
