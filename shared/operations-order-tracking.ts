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
