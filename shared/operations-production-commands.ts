import type {
  OpActor,
  OpCommand,
  OpEvent,
  OpRecord,
  OpState,
} from "./operations-model";
import { APPROVED_MACHINE_NAMES } from "./operations-machines";
import { calculateProductionYarnUsage } from "./operations-production-calculations";
import {
  productionSourceUnallocatedPairs,
  validateMachineAllocations,
} from "./operations-production-allocation";
import { resolveProductionSource } from "./operations-production-source";

export interface ProductionCommandResult {
  state: OpState;
  record?: OpRecord;
  records?: OpRecord[];
  idempotent: boolean;
}
export interface ProductionCommandOptions {
  productionReceiverId?: number;
  productCatalog?: OpRecord[];
  staff?: OpActor[];
  /** Server-only composition context; never read from command.data or RPC input. */
  productionCompoundRoot?: string;
}
type ErrorCode = "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT";
type Apply = (
  state: OpState,
  command: OpCommand,
  actor: OpActor,
  at: Date,
  options: ProductionCommandOptions,
) => ProductionCommandResult;
export const PRODUCTION_COMPOUND_ACTIONS = [
  "batch.startGroup",
  "batch.finishAndSend",
  "machine.syncApproved",
] as const;

/** Pure composition only: the caller owns one database lock and persists the final state once. */
export function applyProductionCompoundCommand(
  input: OpState,
  command: OpCommand,
  actor: OpActor,
  now: Date,
  options: ProductionCommandOptions,
  dependencies: {
    apply: Apply;
    error: (code: ErrorCode, message: string) => Error;
    authorizeMachines: () => void;
    sourceAccess?: { productionAllowed: boolean; canSee: (record: OpRecord) => boolean };
  },
): ProductionCommandResult {
  function require(
    condition: unknown,
    message: string,
    code: ErrorCode = "BAD_REQUEST",
  ): asserts condition {
    if (!condition) throw dependencies.error(code, message);
  }
  const d = command.data;
  let state = input;
  const ids: string[] = [];
  let primaryId: string | undefined;
  let step = 0;
  // '#' is reserved for internal events and cannot be submitted through the public RPC schema.
  const key = () => `${command.key}#production-${++step}`;
  const execute = (
    action: string,
    data: Record<string, any>,
    id?: string,
    version?: number,
  ) => {
    const result = dependencies.apply(
      state,
      {
        key: key(),
        action,
        ...(id ? { id, version } : {}),
        data: { ...data, compoundKey: command.key },
      },
      actor,
      now,
      { ...options, productionCompoundRoot: command.key },
    );
    state = result.state;
    require(result.record, "لم يرجع الإجراء الفرعي سجلًا مؤكدًا", "CONFLICT");
    return result.record;
  };
  if (command.action === "batch.startGroup") {
    require(!command.id &&
      command.version === undefined, "البدء الجماعي ينشئ دفعات جديدة فقط");
    require(Array.isArray(d.machineIds) &&
      d.machineIds.length > 0, "اختر ماكينة مسجلة واحدة على الأقل");
    require(d.machineIds.every(
      (id: unknown) => typeof id === "string" && id.length > 0,
    ), "قائمة المكائن غير صالحة");
    require(new Set(d.machineIds).size ===
      d.machineIds.length, "لا تكرر الماكينة في الاختيار");
    const products = d.products === undefined ? [d] : d.products;
    require(Array.isArray(products) && products.length === 1,
      "بدء الإنتاج الجديد يوزع مصدر إنتاج واحدًا فقط على المكائن المختارة");
    const product = products[0];
    require(product && typeof product === "object" && !Array.isArray(product), "بيانات مصدر الإنتاج غير صالحة");
    for (const field of ["sourceKind", "sourceId", "orderId", "planId", "planLineId"])
      require(d[field] === undefined || product[field] === undefined || d[field] === product[field], "مصادر إنتاج متعارضة في مجموعة البدء");
    let resolved: ReturnType<typeof resolveProductionSource>;
    try {
      resolved = resolveProductionSource(input.records, { ...d, ...product }, actor,
        dependencies.sourceAccess ?? { productionAllowed: true, canSee: () => true });
      // Validate top-level product fields too; merging a row cannot mask a forged identity.
      resolveProductionSource(input.records, { ...d, ...resolved.input }, actor,
        dependencies.sourceAccess ?? { productionAllowed: true, canSee: () => true });
    } catch (error) {
      throw dependencies.error("BAD_REQUEST", error instanceof Error ? error.message : "مصدر الإنتاج غير صالح");
    }
    const remaining = productionSourceUnallocatedPairs(input.records, resolved.record);
    require(remaining !== null,
      "حصة التشغيل التاريخي غير موثقة؛ أنهِ التشغيل القديم بتوقيع وكمياته الفعلية قبل توزيع الباقي", "CONFLICT");
    let allocations;
    try {
      allocations = validateMachineAllocations(
        d.machineIds,
        d.machineAllocations === undefined && d.machineIds.length === 1
          ? [{ machineId: d.machineIds[0], plannedPairs: remaining }]
          : d.machineAllocations,
        remaining,
      );
    } catch (error) {
      throw dependencies.error("BAD_REQUEST", error instanceof Error ? error.message : "حصص المكائن غير صالحة");
    }
    for (const machineId of d.machineIds) {
        const batch = execute("batch.start", {
          machineId,
          plannedPairs: allocations.find((row) => row.machineId === machineId)!.plannedPairs,
          productionAllocationVersion: 1,
          shiftId: d.shiftId,
          ...resolved.input,
          ...(product.yarnRequestId
            ? { yarnRequestId: product.yarnRequestId }
            : {}),
          ...(product.image ? { image: product.image } : {}),
          signature: d.signature,
          ...(d.productionEntryVersion !== undefined
            ? { productionEntryVersion: d.productionEntryVersion }
            : {}),
          attachments: d.attachments,
        });
        ids.push(batch.id);
    }
    primaryId = ids[0];
  } else if (command.action === "batch.finishAndSend") {
    const original = input.records.find(
      (record) => record.id === command.id && record.kind === "batch",
    );
    require(original, "دفعة الإنتاج غير موجودة", "NOT_FOUND");
    require(original.status ===
      "running", "الإنهاء والتحويل متاح للدفعة الجارية فقط", "CONFLICT");
    require(command.version ===
      original.version, "تم تعديل الدفعة؛ حدّث الصفحة وراجع البيانات", "CONFLICT");
    const staff = options.staff ?? [];
    const receiver = staff.find(
      (person) => person.id === d.receiverId && person.isActive === 1,
    );
    require(receiver &&
      (receiver.role === "admin" ||
        ["rosso", "الروسو"].includes(
          String(receiver.department),
        )), "اختر موظف روسو نشطًا من القائمة");
    // Canonical computation is made from actual pair components, not allocated request grams.
    require(Array.isArray(d.components), "أوزان مكونات الزوج غير صالحة");
    const usage = calculateProductionYarnUsage(
      d.firstPairs,
      d.secondPairs,
      d.components,
      d.wasteGrams,
    );
    const finished = execute(
      "batch.finish",
      {
        ...d,
        yarnUsedGrams: usage.yarnUsedGrams ?? 0,
        yarnUsageCalculation: "production_components",
      },
      original.id,
      original.version,
    );
    const sent = execute(
      "batch.send",
      { receiverId: d.receiverId, signature: d.signature },
      finished.id,
      finished.version,
    );
    primaryId = sent.id;
    ids.push(sent.id);
    ids.push(
      ...state.records
        .filter(
          (record) =>
            record.kind === "stage" &&
            record.data.batchId === sent.id &&
            !input.records.some((old) => old.id === record.id),
        )
        .map((record) => record.id),
    );
    require(ids.length ===
      2, "لم تؤكد المعاملة إنشاء عهدة روسو واحدة", "CONFLICT");
  } else if (command.action === "machine.syncApproved") {
    require(!command.id &&
      command.version ===
        undefined, "استكمال قائمة المكائن لا يعدّل سجلًا معينًا");
    dependencies.authorizeMachines();
    const known = new Set(
      input.records
        .filter((record) => record.kind === "machine")
        .map((record) => record.data.name),
    );
    // A previously renamed or blocked machine must not be silently recreated under its old name.
    for (const event of input.events)
      if (event.recordKind === "machine" && event.snapshot.name)
        known.add(event.snapshot.name);
    for (const name of APPROVED_MACHINE_NAMES) {
      if (known.has(name)) continue;
      const machine = execute("machine.save", { name });
      ids.push(machine.id);
      known.add(name);
    }
    primaryId =
      ids[0] ?? input.records.find((record) => record.kind === "machine")?.id;
    require(primaryId, "تعذر تحديد سجل الدليل المرجعي", "CONFLICT");
  } else {
    throw dependencies.error("BAD_REQUEST", "إجراء إنتاج مركب غير معروف");
  }
  // Even a no-op reference sync has an explicit audit marker. It never mutates existing machines.
  state = structuredClone(state);
  state.revision += 1;
  const record = state.records.find((current) => current.id === primaryId)!;
  const event: OpEvent = {
    id: `event-${state.revision}-1`,
    key: command.key,
    action: command.action,
    recordId: record.id,
    recordKind: record.kind,
    at: now.toISOString(),
    actorId: actor.id,
    actorName: actor.name,
    version: record.version,
    ...(typeof d.signature === "string" ? { signature: d.signature } : {}),
    snapshot: {
      ...structuredClone(record.data),
      _status: record.status,
      _assigneeId: record.assigneeId,
      _command: structuredClone(command),
      _compoundRecordIds: ids,
    },
  };
  state.events.push(event);
  const records = ids.map((id) =>
    structuredClone(state.records.find((current) => current.id === id)!),
  );
  return { state, record: structuredClone(record), records, idempotent: false };
}
