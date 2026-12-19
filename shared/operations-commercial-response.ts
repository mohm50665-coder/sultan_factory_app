import type { OpCommand, OpRecord, OpSnapshot } from "./operations-model";
import { normalizeTechnicalProfile } from "./operations-products";
export { isMonthlyGoalCommand, validateMonthlyGoalResponse, monthlyGoalReceiptMatches } from "./operations-goal-response";

const ACTIONS = new Set([
  "customer.save", "customer.importBatch", "stock.receive", "invoice.save",
  "sales.save", "sales.send", "sales.approve", "sales.reject", "sales.file",
  "sales.sendWarehouse", "sales.deliver", "sales.toProduction", "collection.save",
  "product.cost",
]);
export const isCommercialCommand = (action: string) => ACTIONS.has(action);
const object = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const stable = (value: any): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (object(value)) return `{${Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
};
const timestamp = (value: unknown) => typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
const fail = (): never => { throw new Error("لم يكتمل تأكيد الإجراء التجاري من الخادم؛ احتُفظ بالبيانات والتوقيع. حدّث البيانات وراجع السجل قبل إعادة المحاولة."); };
const expectedKinds: Record<string, string> = {
  "customer.save": "customer", "customer.importBatch": "customer",
  "stock.receive": "stock_entry", "invoice.save": "invoice", "collection.save": "collection",
  "product.cost": "product",
};

export function productCostProfileMatches(profile: unknown, data: Record<string, any>): boolean {
  try {
    return stable(profile) === stable(normalizeTechnicalProfile(data.components, data.manufacturingCostPerPair));
  } catch {
    return false;
  }
}

/** Validate the confirmed authorized ledger, not a non-null HTTP response. No writes or inferred facts. */
export function validateCommercialResponse(
  result: any, command: OpCommand, before: OpSnapshot, actorId?: number,
): OpRecord {
  if (!isCommercialCommand(command.action)) return result?.record;
  if (!object(result) || typeof result.idempotent !== "boolean" || !object(result.record)) return fail();
  const record = result.record as OpRecord;
  const expectedKind = expectedKinds[command.action] ?? "sales_order";
  if (!record.id || record.kind !== expectedKind || !record.reference ||
      !Number.isSafeInteger(record.version) || record.version < 1 ||
      !object(record.data) || !timestamp(record.updatedAt) ||
      (command.id !== undefined && record.id !== command.id) ||
      (command.version !== undefined && record.version <= command.version)) return fail();
  const state = result.state;
  const snapshot = result.snapshot;
  if (!object(state) || !object(snapshot) ||
      !Number.isSafeInteger(state.revision) || !Number.isSafeInteger(snapshot.revision) ||
      state.revision !== snapshot.revision || state.revision < before.revision ||
      (!result.idempotent && state.revision <= before.revision) ||
      !timestamp(snapshot.serverTime) || !Array.isArray(snapshot.permissions) ||
      !Array.isArray(snapshot.staff)) return fail();
  for (const ledger of [state, snapshot]) {
    if (!Array.isArray(ledger.records) || !Array.isArray(ledger.events) || !Array.isArray(ledger.movements)) return fail();
    const copies = ledger.records.filter((r: OpRecord) => r.id === record.id);
    if (copies.length !== 1 || stable(copies[0]) !== stable(record)) return fail();
    const receipts = ledger.events.filter((event: any) => event.key === command.key);
    if (receipts.length !== 1) return fail();
    const event = receipts[0];
    if (event.action !== command.action || event.recordId !== record.id ||
        event.recordKind !== record.kind || !timestamp(event.at) ||
        !Number.isSafeInteger(event.version) || event.version > record.version ||
        (actorId !== undefined && event.actorId !== actorId) ||
        event.signature !== command.data.signature ||
        !object(event.snapshot) || stable(event.snapshot._command) !== stable(command)) return fail();
  }
  const isV2 = record.data.commercialWorkflowVersion === 2;
  if (!result.idempotent && isV2) {
    const expectedStatus: Record<string, string[]> = {
      "sales.save": ["draft"], "sales.send": ["sent"],
      "sales.approve": ["approved_returned"], "sales.reject": ["rejected"],
      "sales.file": ["filed"], "sales.sendWarehouse": ["approved"],
      "sales.deliver": ["partial", "delivered"],
    };
    if (expectedStatus[command.action] && !expectedStatus[command.action].includes(record.status)) return fail();
    if (command.action === "sales.approve" && (
      !timestamp(record.data.approvedAt) || !record.data.approvalSignature ||
      record.assigneeId !== record.ownerId || record.data.warehouseReceivedAt || record.data.dueAt
    )) return fail();
    if (command.action === "sales.sendWarehouse" && (
      !timestamp(record.data.warehouseReceivedAt) || !timestamp(record.data.dueAt) ||
      !record.data.approvalSignature || !timestamp(record.data.approvedAt)
    )) return fail();
    if (command.action === "sales.reject" && (
      record.data.reason !== String(command.data.reason ?? "").trim() || !record.data.reason
    )) return fail();
    if (["sales.approve", "sales.reject", "sales.file", "sales.sendWarehouse"].includes(command.action) &&
        stable(before.movements) !== stable(snapshot.movements)) return fail();
  }
  if (["sales.save", "stock.receive"].includes(command.action) && !result.idempotent) {
    if (!Array.isArray(record.data.lines) || !record.data.lines.length ||
        record.data.lines.some((line: any) => !line?.name || !line.size || !line.color || !line.barcode ||
          !Number.isSafeInteger(line.pairs) || line.pairs < (command.action === "stock.receive" ? 0 : 1))) return fail();
  }
  if (command.action === "product.cost") {
    const receipt = snapshot.events.find((event: any) => event.key === command.key);
    let expected;
    try {
      expected = normalizeTechnicalProfile(command.data.components, command.data.manufacturingCostPerPair);
    } catch {
      return fail();
    }
    const savedData = receipt.snapshot;
    if (stable(savedData.technicalProfile) !== stable(expected) ||
        savedData.costSignature !== command.data.signature ||
        !timestamp(savedData.costUpdatedAt) ||
        savedData.costUpdatedBy !== receipt.actorId ||
        savedData.costUpdatedAt !== receipt.at ||
        (!result.idempotent && (stable(record.data.technicalProfile) !== stable(expected) ||
          record.data.costSignature !== command.data.signature ||
          record.data.costUpdatedBy !== receipt.actorId ||
          record.data.costUpdatedAt !== receipt.at)) ||
        (!result.idempotent && stable(before.movements) !== stable(snapshot.movements)) ||
        snapshot.movements.some((movement: any) => movement.key === command.key || movement.eventKey === command.key)) return fail();
  }
  return record;
}
