import type { OpCommand, OpRecord, OpState } from "./operations-model";

const quantity = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const timestamp = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));
function signature(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 500_000)
    return false;
  if (/^data:image\/(png|jpe?g);base64,[A-Za-z0-9+/]+={0,2}$/.test(value))
    return true;
  if (!value.startsWith("data:image/svg+xml;charset=utf-8,")) return false;
  try {
    const svg = decodeURIComponent(value.slice(value.indexOf(",") + 1));
    return (
      /^<svg\b[\s\S]*<\/svg>\s*$/.test(svg) &&
      !/<\s*(?:script|foreignObject|iframe|object|embed|image|use|style|animate|set)\b|\bon\w+\s*=|(?:href|src|style|xml:base)\s*=|url\s*\(|<!|<\?|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/i.test(
        svg,
      ) &&
      !/<\/?(?!svg\b|path\b|rect\b|g\b|polyline\b|line\b|circle\b|ellipse\b)[a-z][^>]*>/i.test(
        svg,
      )
    );
  } catch {
    return false;
  }
}
const canonical = (value: any): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
};
const normalRoute = [
  "rosso",
  "qalb",
  "kawiya",
  "inspection",
  "packing",
  "storage",
];
export function nextDeliveryStage(record: OpRecord): string | undefined {
  const route =
    record.data.type === "مانع انزلاق"
      ? [
          "rosso",
          "qalb",
          "antislip",
          "kawiya",
          "inspection",
          "packing",
          "storage",
        ]
      : normalRoute;
  const index = route.indexOf(record.data.stage);
  return index < 0 ? undefined : route[index + 1];
}

/** Completion describes this custody only, never the whole production order. */
export function isCompletedStageCustody(record: OpRecord): boolean {
  return (
    record.kind === "stage" &&
    ["delivered", "stored"].includes(record.status) &&
    record.data.remainingFirstPairs === 0 &&
    record.data.remainingSecondPairs === 0 &&
    (record.status === "delivered"
      ? timestamp(record.data.deliveredAt) &&
        signature(record.data.deliverySignature)
      : timestamp(record.data.transferredAt) &&
        signature(record.data.transferSignature))
  );
}

/** Validate before accepting a snapshot, releasing a retry key, or showing success. */
export function validateStageDeliveryResponse(
  result: any,
  command: OpCommand,
  before: OpState,
  actorId?: number,
): { record: OpRecord; receiverId: number; repeated: boolean } {
  const fail = (): never => {
    throw new Error(
      "لم يكتمل تأكيد حفظ تسوية العهدة من الخادم. أعد المحاولة؛ يحتفظ النظام بمفتاح العملية لمنع التكرار.",
    );
  };
  const original = before.records.find((row) => row.id === command.id);
  const d = command.data;
  const first = d.firstPairs,
    second = d.secondPairs;
  const damageFirst = d.damagedFirstPairs ?? 0,
    damageSecond = d.damagedSecondPairs ?? 0;
  const converted = d.convertPairs ?? 0;
  const reason =
    damageFirst + damageSecond > 0 ? String(d.damageReason ?? "").trim() : "";
  if (
    command.action !== "stage.deliver" ||
    !original ||
    original.kind !== "stage" ||
    original.version !== command.version ||
    !["received", "partial"].includes(original.status) ||
    !timestamp(original.data.receivedAt) ||
    !signature(d.signature) ||
    ![first, second, damageFirst, damageSecond, converted].every(quantity) ||
    first + second + damageFirst + damageSecond + converted <= 0 ||
    (converted > 0 && original.data.stage !== "inspection") ||
    (damageFirst + damageSecond > 0 && !reason) ||
    (d.damageReason !== undefined &&
      (typeof d.damageReason !== "string" || d.damageReason.length > 2000)) ||
    !Number.isSafeInteger(d.receiverId) ||
    d.receiverId <= 0 ||
    !nextDeliveryStage(original)
  )
    return fail();
  const old = original.data;
  if (
    ![
      old.remainingFirstPairs,
      old.remainingSecondPairs,
      old.deliveredFirstPairs,
      old.deliveredSecondPairs,
      old.damagedPairs,
      old.convertedPairs,
    ].every(quantity)
  )
    return fail();
  const remainingFirst =
    old.remainingFirstPairs - first - damageFirst - converted;
  const remainingSecond =
    old.remainingSecondPairs + converted - second - damageSecond;
  if (remainingFirst < 0 || remainingSecond < 0) return fail();
  const previousFirst =
    old.damagedFirstPairs ?? (old.damagedPairs === 0 ? 0 : null);
  const previousSecond =
    old.damagedSecondPairs ?? (old.damagedPairs === 0 ? 0 : null);
  const knownGrades =
    quantity(previousFirst) &&
    quantity(previousSecond) &&
    previousFirst + previousSecond === old.damagedPairs;
  const expected = {
    remainingFirstPairs: remainingFirst,
    remainingSecondPairs: remainingSecond,
    deliveredFirstPairs: old.deliveredFirstPairs + first,
    deliveredSecondPairs: old.deliveredSecondPairs + second,
    damagedPairs: old.damagedPairs + damageFirst + damageSecond,
    damagedFirstPairs: knownGrades ? previousFirst + damageFirst : null,
    damagedSecondPairs: knownGrades ? previousSecond + damageSecond : null,
    convertedPairs: old.convertedPairs + converted,
    damageReason: reason,
    deliverySignature: d.signature,
  };
  const witness: OpRecord = result?.record;
  const status =
    remainingFirst + remainingSecond === 0 ? "delivered" : "partial";
  const sameRecord = (row: OpRecord | undefined) =>
    !!row &&
    !!row.data &&
    row.id === original.id &&
    row.kind === "stage" &&
    row.reference === original.reference &&
    row.version === command.version! + 1 &&
    row.status === status &&
    row.assigneeId === original.assigneeId &&
    row.ownerId === original.ownerId &&
    row.createdAt === original.createdAt &&
    timestamp(row.updatedAt) &&
    row.updatedAt === witness.updatedAt &&
    row.data.deliveredAt === row.updatedAt &&
    Object.entries(expected).every(([key, value]) => row.data[key] === value) &&
    [
      "stage",
      "batchId",
      "sourceId",
      "barcode",
      "name",
      "size",
      "color",
      "type",
      "firstPairs",
      "secondPairs",
      "receivedAt",
      "receiveSignature",
    ].every((key) => row.data[key] === old[key]);
  if (typeof result?.idempotent !== "boolean" || !sameRecord(witness))
    return fail();
  const states = [result.state, result.snapshot].filter(
    (state) => state !== undefined,
  );
  if (!states.length) return fail();
  const matchingChild = (row: OpRecord) =>
    !!row &&
    !!row.data &&
    row.kind === "stage" &&
    row.id !== original.id &&
    typeof row.id === "string" &&
    !!row.id &&
    row.data.sourceId === original.id &&
    row.data.stage === nextDeliveryStage(original) &&
    row.data.batchId === old.batchId &&
    row.assigneeId === d.receiverId &&
    row.status === "pending" &&
    row.version === 1 &&
    row.createdAt === witness.data.deliveredAt &&
    row.updatedAt === row.createdAt &&
    row.data.firstPairs === first &&
    row.data.secondPairs === second &&
    row.data.remainingFirstPairs === first &&
    row.data.remainingSecondPairs === second &&
    row.data.deliveredFirstPairs === 0 &&
    row.data.deliveredSecondPairs === 0 &&
    row.data.damagedPairs === 0 &&
    row.data.convertedPairs === 0 &&
    ["barcode", "name", "size", "color", "type"].every(
      (key) => row.data[key] === old[key],
    );
  for (const state of states) {
    if (
      !state ||
      !Number.isSafeInteger(state.revision) ||
      state.revision <= before.revision ||
      !Array.isArray(state.records) ||
      !Array.isArray(state.events) ||
      !Array.isArray(state.movements) ||
      !sameRecord(state.records.find((row: OpRecord) => row.id === original.id))
    )
      return fail();
    const event = state.events.find(
      (row: any) => row.key === command.key && row.recordId === original.id,
    );
    if (
      !event ||
      event.action !== "stage.deliver" ||
      event.recordKind !== "stage" ||
      event.version !== witness.version ||
      event.at !== witness.data.deliveredAt ||
      event.signature !== d.signature ||
      (actorId !== undefined && event.actorId !== actorId) ||
      !Number.isSafeInteger(event.actorId) ||
      event.actorId <= 0 ||
      event.snapshot?._status !== status ||
      event.snapshot?._assigneeId !== original.assigneeId ||
      event.snapshot?.deliveredAt !== witness.data.deliveredAt ||
      canonical(event.snapshot?._command) !== canonical(command) ||
      !Object.entries(expected).every(
        ([key, value]) => event.snapshot[key] === value,
      )
    )
      return fail();
    if (
      first + second > 0 &&
      !state.records.some(matchingChild) &&
      !(Array.isArray(result.records) && result.records.some(matchingChild))
    )
      return fail();
  }
  if (states.length === 2 && states[0].revision !== states[1].revision)
    return fail();
  const knownRecords: OpRecord[] = [
    ...states.flatMap((state) => state.records),
    ...(Array.isArray(result.records) ? result.records : []),
  ];
  const children = knownRecords.filter(matchingChild);
  if (first + second > 0) {
    if (new Set(children.map((row) => row.id)).size !== 1) return fail();
    const childId = children[0].id;
    if (knownRecords.some((row) => row.id === childId && !matchingChild(row)))
      return fail();
  }
  if (Array.isArray(result.records)) {
    const own = result.records.find((row: OpRecord) => row.id === original.id);
    if (own && !sameRecord(own)) return fail();
    if (
      first + second > 0 &&
      result.records.some(
        (row: OpRecord) =>
          row.data?.sourceId === original.id &&
          row.createdAt === witness.data.deliveredAt &&
          !matchingChild(row),
      )
    )
      return fail();
  }
  return {
    record: witness,
    receiverId: d.receiverId,
    repeated: result.idempotent,
  };
}
