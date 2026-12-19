import type { OpActor, OpRecord, OpSnapshot } from "./operations-model";
import { operationDepartment } from "./operations-engine";
import { operationalBlockers } from "./operations-admin-lifecycle";
import { orderReceiptIsCurrent } from "./operations-order-receipt";
import { productionOrderApprovalIsCurrent } from "./operations-order-approval";

/** Pending reception, not unread clicks: only a confirmed receipt clears an alert. */
export function pendingProductionCustodies(
  snapshot: OpSnapshot | null | undefined,
  actor: OpActor | null | undefined,
): OpRecord[] {
  if (!snapshot || !actor || actor.isActive !== 1 || !snapshot.permissions.includes("production")) return [];
  const manager = actor.role === "admin" ||
    (["manager", "supervisor"].includes(actor.role) && operationDepartment(actor) === "production");
  if (!manager) return [];
  return snapshot.records.filter(record => {
    if (record.assigneeId !== actor.id || record.status === "deleted" ||
      operationalBlockers(snapshot.records, record).length) return false;
    const data = record.data;
    if (record.kind === "production_order") {
      return record.status === "sent" && data.returnPending !== true &&
        productionOrderApprovalIsCurrent(record) &&
        !orderReceiptIsCurrent(record) &&
        !snapshot.records.some(item =>
          (item.kind === "batch" && item.data.orderId === record.id) ||
          (item.kind === "yarn_request" && item.data.productionOrderId === record.id && item.status !== "draft"));
    }
    if (record.kind !== "yarn_request" || data.materialsWorkflowVersion !== 2 ||
      data.productionManagerId !== actor.id || !["issued", "partial"].includes(record.status)) return false;
    const responses = data.responseCount;
    const received = data.receivedResponseCount ?? 0;
    return Number.isSafeInteger(responses) && responses > 0 &&
      Number.isSafeInteger(received) && received >= 0 && responses > received;
  });
}
