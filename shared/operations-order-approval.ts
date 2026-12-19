import type { OpActor, OpRecord, OpSnapshot } from "./operations-model";
import { operationalBlockers } from "./operations-admin-lifecycle";

type ApprovalOrder = Pick<OpRecord, "kind" | "data">;

/** The same sales aliases are consumed by the engine; no position/title inference. */
export const SALES_APPROVAL_DEPARTMENT_ALIASES: Record<string, string> = {
  sales: "sales", marketing: "sales", المبيعات: "sales", التسويق: "sales", representative: "sales",
};

/** Exact active directory eligibility. Sales managers have orders by default unless explicitly configured. */
export function isSalesApprovalManager(actor: OpActor): boolean {
  if (actor.isActive !== 1 || !["manager", "supervisor"].includes(actor.role) ||
    SALES_APPROVAL_DEPARTMENT_ALIASES[String(actor.department ?? "").trim()] !== "sales") return false;
  let tools = actor.toolPermissions;
  if (typeof tools === "string") {
    try { tools = JSON.parse(tools); } catch { tools = undefined; }
  }
  if (tools && typeof tools === "object" && !Array.isArray(tools)) {
    const configured = tools as Record<string, unknown>;
    if (configured.operations_configured === true) return configured.orders === true;
  }
  return true;
}

/** Shared signature validation primitive, used by the engine's OperationsError wrapper too. */
export function operationsSignatureError(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim() || value.length > 500_000)
    return "حقل التوقيع مطلوب وغير صالح";
  const v = value.trim();
  if (/^data:image\/(png|jpe?g);base64,[A-Za-z0-9+/]+={0,2}$/.test(v)) return null;
  if (!v.startsWith("data:image/svg+xml;charset=utf-8,")) return "صيغة التوقيع غير آمنة";
  let svg: string;
  try { svg = decodeURIComponent(v.slice(v.indexOf(",") + 1)); }
  catch { return "صيغة التوقيع غير صالحة"; }
  if (!/^<svg\b[\s\S]*<\/svg>\s*$/.test(svg)) return "صيغة التوقيع غير صالحة";
  if (/<\s*(?:script|foreignObject|iframe|object|embed|image|use|style|animate|set)\b|\bon\w+\s*=|(?:href|src|style|xml:base)\s*=|url\s*\(|<!|<\?|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/i.test(svg))
    return "التوقيع يحتوي محتوى غير آمن";
  if (/<\/?(?!svg\b|path\b|rect\b|g\b|polyline\b|line\b|circle\b|ellipse\b)[a-z][^>]*>/i.test(svg))
    return "التوقيع يحتوي عناصر غير مسموحة";
  return null;
}

/** Absence alone identifies historical orders. Invalid/future markers fail closed. */
export function productionOrderRequiresApproval(order: ApprovalOrder): boolean {
  return order.kind === "production_order" && Object.hasOwn(order.data, "approvalWorkflowVersion");
}

/** Receipt and warehouse progress may advance the record version without new instructions. */
export function productionOrderApprovalIsCurrent(order: ApprovalOrder): boolean {
  if (order.kind !== "production_order") return false;
  if (!productionOrderRequiresApproval(order)) return true;
  const data = order.data;
  return data.approvalWorkflowVersion === 1 &&
    Number.isSafeInteger(data.approvalCycle) && data.approvalCycle > 0 &&
    data.approvedCycle === data.approvalCycle &&
    Number.isSafeInteger(data.approvedVersion) && data.approvedVersion > 0 &&
    Number.isSafeInteger(data.approvedBy) && data.approvedBy > 0 &&
    data.approvedBy === data.approvalManagerId &&
    typeof data.approvedAt === "string" && Number.isFinite(Date.parse(data.approvedAt)) &&
    operationsSignatureError(data.approvalSignature) === null;
}

/** Assigned, actionable and effect-free requests only; viewing never acknowledges them. */
export function pendingProductionOrderApprovals(
  snapshot: OpSnapshot | null | undefined,
  actor: OpActor | null | undefined,
): OpRecord[] {
  if (!snapshot || !actor || !isSalesApprovalManager(actor) || !snapshot.permissions.includes("orders")) return [];
  return snapshot.records.filter(order =>
    productionOrderRequiresApproval(order) && order.status === "pending_approval" &&
    order.assigneeId === actor.id && order.data.approvalManagerId === actor.id &&
    operationalBlockers(snapshot.records, order).length === 0 &&
    !snapshot.movements.some(movement => movement.orderId === order.id || movement.recordId === order.id) &&
    !snapshot.records.some(record =>
      (record.kind === "batch" && record.data.orderId === order.id) ||
      (record.kind === "yarn_request" && record.data.productionOrderId === order.id &&
        (record.status !== "draft" || record.data.receivedGrams > 0 ||
          (Array.isArray(record.data.lines) && record.data.lines.some((line: any) => line.issuedGrams > 0))))));
}
