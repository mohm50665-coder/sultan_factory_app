import type { OpRecord } from "./operations-model";
import { productionOrderApprovalIsCurrent } from "./operations-order-approval";

/** A stock progress update is not a new set of manufacturing instructions.
 * Explicit amendments/resends clear the receipt; sendCount identifies the received dispatch.
 */
export function orderReceiptIsCurrent(order: Pick<OpRecord, "kind" | "status" | "data">): boolean {
  return order.kind === "production_order" &&
    order.status === "sent" &&
    productionOrderApprovalIsCurrent(order) &&
    typeof order.data.receivedAt === "string" &&
    Number.isFinite(Date.parse(order.data.receivedAt)) &&
    Number.isSafeInteger(order.data.receivedBy) &&
    order.data.receivedBy > 0 &&
    Number.isSafeInteger(order.data.sendCount) &&
    order.data.sendCount > 0 &&
    order.data.receivedSendCount === order.data.sendCount;
}
