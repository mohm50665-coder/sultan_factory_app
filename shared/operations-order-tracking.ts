import type { OpRecord, OpState } from "./operations-model";

export interface ProductionOrderIdentity {
  orderId: string;
  orderNumber: string;
  orderDate: string;
  orderKind: string;
}

/** Resolve only from the provided records. Stage workers can use copied identity without seeing private order details. */
export function productionOrderIdentity(
  records: OpRecord[],
  record: OpRecord,
): ProductionOrderIdentity | null {
  const visited = new Set<string>();
  const resolve = (current: OpRecord): ProductionOrderIdentity | null => {
    if (visited.has(current.id)) return null;
    visited.add(current.id);
    if (current.kind === "production_order")
      return {
        orderId: current.id,
        orderNumber: current.reference,
        orderDate: current.createdAt,
        orderKind: current.data.orderKind ?? "product",
      };
    if (current.data.orderId) {
      const order = records.find(
        (r) => r.kind === "production_order" && r.id === current.data.orderId,
      );
      if (order) return resolve(order);
      if (
        typeof current.data.orderNumber === "string" &&
        typeof current.data.orderDate === "string"
      )
        return {
          orderId: current.data.orderId,
          orderNumber: current.data.orderNumber,
          orderDate: current.data.orderDate,
          orderKind: current.data.orderKind ?? "product",
        };
    }
    const parent = records.find(
      (r) =>
        (current.data.batchId &&
          r.kind === "batch" &&
          r.id === current.data.batchId) ||
        (current.data.stageId &&
          r.kind === "stage" &&
          r.id === current.data.stageId) ||
        (current.data.productionOrderId &&
          r.kind === "production_order" &&
          r.id === current.data.productionOrderId),
    );
    return parent ? resolve(parent) : null;
  };
  return resolve(record);
}

/** Manufacturing completion counts original warehouse entries, never returns or sales/corrections. */
export function storedProductionOrderPairs(
  state: Pick<OpState, "records" | "movements">,
  orderId: string,
): number {
  const batches = new Set(
    state.records
      .filter((r) => r.kind === "batch" && r.data.orderId === orderId)
      .map((r) => r.id),
  );
  return state.movements
    .filter((m) => m.type === "in" && m.batchId && batches.has(m.batchId))
    .reduce((sum, movement) => sum + movement.pairs, 0);
}

/** Completion follows the real end of storage, not the original requested total.
 * A stage can lose recorded damaged pairs; neither missing stock nor damage is
 * invented to force equality. A finished first machine never closes other work.
 */
export function productionOrderStorageIsFinished(
  state: Pick<OpState, "records" | "movements">,
  orderId: string,
): boolean {
  const alive = (record: OpRecord) => record.status !== "deleted" && record.data.adminLifecycle?.state !== "deleted";
  const batches = state.records.filter(record => record.kind === "batch" && record.data.orderId === orderId && alive(record));
  if (!batches.length) return false;
  return batches.every(batch => {
    if (batch.status !== "sent") return false;
    const stages = state.records.filter(record => record.kind === "stage" && record.data.batchId === batch.id && alive(record));
    const storage = stages.filter(record => record.data.stage === "storage");
    if (!storage.length || stages.some(stage => stage.data.stage !== "storage" && stage.status !== "delivered")) return false;
    return storage.every(stage => {
      if (stage.status !== "stored" || stage.data.remainingFirstPairs !== 0 || stage.data.remainingSecondPairs !== 0) return false;
      const labels = state.records.filter(record => record.kind === "label" && record.data.stageId === stage.id && alive(record));
      return labels.length > 0 && labels.every(label => label.status === "transferred" && label.data.labelsAttached === true);
    });
  });
}
