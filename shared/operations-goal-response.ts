import type { OpCommand, OpRecord, OpSnapshot } from "./operations-model";

const transitions = new Set(["goal.approve", "goal.return", "goal.dispute", "goal.resolve", "goal.receive"]);
const object = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const stable = (value: any): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (object(value)) return `{${Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
};
const timestamp = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
const fail = (): never => { throw new Error("لم يكتمل تأكيد إجراء الهدف الشهري من الخادم؛ احتُفظ بالبيانات والتوقيع. راجع السجل قبل إعادة المحاولة."); };

export function isMonthlyGoalCommand(command: OpCommand, before?: Pick<OpSnapshot, "records">): boolean {
  return transitions.has(command.action) || (command.action === "goal.save" &&
    (command.data.goalWorkflowVersion === 2 || before?.records.some(record => record.id === command.id && record.kind === "goal" && record.data.goalWorkflowVersion === 2) === true));
}

/** Validate both copies and the original signed command receipt before replacing a snapshot. */
export function validateMonthlyGoalResponse(result: any, command: OpCommand, before: OpSnapshot, actorId?: number): OpRecord {
  if (!isMonthlyGoalCommand(command, before)) return result?.record;
  if (!object(result) || typeof result.idempotent !== "boolean" || !object(result.record)) return fail();
  const saved = result.record as OpRecord;
  if (saved.kind !== "goal" || !saved.id || !saved.reference || !object(saved.data) || saved.data.goalWorkflowVersion !== 2 ||
      !Number.isSafeInteger(saved.version) || saved.version < 1 || !timestamp(saved.updatedAt) ||
      (command.id !== undefined && saved.id !== command.id) ||
      (command.version !== undefined && saved.version <= command.version)) return fail();
  if (!object(result.state) || !object(result.snapshot) || !Number.isSafeInteger(result.state.revision) ||
      result.state.revision !== result.snapshot.revision || result.state.revision < before.revision ||
      (!result.idempotent && result.state.revision <= before.revision) || !timestamp(result.snapshot.serverTime) ||
      !Array.isArray(result.snapshot.permissions) || !Array.isArray(result.snapshot.staff)) return fail();
  for (const ledger of [result.state, result.snapshot]) {
    if (!Array.isArray(ledger.records) || !Array.isArray(ledger.events) || !Array.isArray(ledger.movements)) return fail();
    const copies = ledger.records.filter((row: OpRecord) => row.id === saved.id);
    if (copies.length !== 1 || stable(copies[0]) !== stable(saved)) return fail();
    const receipts = ledger.events.filter((event: any) => event.key === command.key);
    if (receipts.length !== 1) return fail();
    const event = receipts[0];
    if (event.action !== command.action || event.recordId !== saved.id || event.recordKind !== "goal" ||
        !timestamp(event.at) || !Number.isSafeInteger(event.version) || event.version > saved.version ||
        !Number.isSafeInteger(event.actorId) || event.actorId < 1 || (actorId !== undefined && event.actorId !== actorId) ||
        typeof command.data.signature !== "string" || !command.data.signature || event.signature !== command.data.signature ||
        !object(event.snapshot) || event.snapshot.goalWorkflowVersion !== 2 || stable(event.snapshot._command) !== stable(command)) return fail();
    if (!result.idempotent) {
      const { _command, _status, _assigneeId, ...data } = event.snapshot;
      if (event.version !== saved.version || event.at !== saved.updatedAt || _status !== saved.status ||
          _assigneeId !== saved.assigneeId || stable(data) !== stable(saved.data)) return fail();
    }
    if (stable(ledger.movements) !== stable(before.movements)) return fail();
  }
  if (!result.idempotent) {
    const expected: Record<string, string> = {
      "goal.save": "pending_general_approval", "goal.approve": "pending_executor_receipt",
      "goal.return": "returned_to_preparer", "goal.dispute": "pending_general_resolution",
      "goal.receive": "received", "goal.resolve": command.data.decision === "execute" ? "pending_executor_receipt" : "returned_to_preparer",
    };
    if (expected[command.action] && saved.status !== expected[command.action]) return fail();
  }
  return saved;
}

/** Embedded forms also require the exact requested input and signed receipt.
 * The operations client separately verifies this against its actual pre-command ledger.
 */
export function monthlyGoalReceiptMatches(result: any, action: string, data: Record<string, any>, record?: OpRecord): boolean {
  try {
    if (!object(result?.snapshot) || !Array.isArray(result.snapshot.events)) return false;
    const receipts = result.snapshot.events.filter((event: any) => event.action === action && event.recordId === result.record?.id &&
      event.signature === data.signature && object(event.snapshot?._command) && stable(event.snapshot._command.data) === stable(data));
    if (receipts.length !== 1) return false;
    const command = receipts[0].snapshot._command as OpCommand;
    if (command.action !== action || (record ? command.id !== record.id || command.version !== record.version : command.id !== undefined)) return false;
    const localBaseline: OpSnapshot = { ...result.snapshot, revision: 0, records: record ? [record] : [], movements: result.state?.movements };
    validateMonthlyGoalResponse(result, command, localBaseline);
    return true;
  } catch { return false; }
}
