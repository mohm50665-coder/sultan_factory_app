import type { OpRecord } from "./operations-model";
import { operationalBlockers } from "./operations-admin-lifecycle";

export type OrderMediaFile = {
  key: string;
  name?: string;
  mime?: string;
  size?: number;
};
export type OrderMediaSnapshot = {
  version: 1;
  orderId: string;
  reference: string;
  orderVersion: number;
  sendCount: number;
  image: OrderMediaFile | null;
  document: OrderMediaFile | null;
};

const rasterMimes = ["image/png", "image/jpeg", "image/webp"];
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const privateKey = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 255 &&
  /^private\/operations\/[A-Za-z0-9_./-]+$/.test(value) &&
  !value.includes("..");

function fileMetadata(value: unknown): OrderMediaFile | undefined {
  const data = object(value);
  const key = typeof value === "string" ? value : data?.key;
  if (!privateKey(key)) return undefined;
  return {
    key,
    ...(typeof data?.name === "string" ? { name: data.name } : {}),
    ...(typeof data?.mime === "string" ? { mime: data.mime } : {}),
    ...(typeof data?.size === "number" &&
    Number.isFinite(data.size) &&
    data.size >= 0
      ? { size: data.size }
      : {}),
  };
}

/** Presentation helper only. Private file existence, ownership and actual MIME are server checks. */
export function imageReference(
  value: unknown,
  attachments: readonly unknown[] = [],
): OrderMediaFile | undefined {
  const input = fileMetadata(value);
  if (!input) return undefined;
  const attached = attachments
    .map(fileMetadata)
    .find((file) => file?.key === input.key);
  const file = { ...attached, ...input };
  if (file.mime !== undefined && !rasterMimes.includes(file.mime))
    return undefined;
  // Never render a PDF/SVG or URL as a product image, even with misleading metadata.
  if (/\.(?:pdf|svg|svgz|html?|xml)$/i.test(file.key)) return undefined;
  if (
    !rasterMimes.includes(file.mime ?? "") &&
    !/\.(?:png|jpe?g|webp)$/i.test(file.key)
  )
    return undefined;
  return file;
}

function documentReference(value: unknown): OrderMediaFile | undefined {
  const file = fileMetadata(value);
  if (!file || (file.mime !== undefined && file.mime !== "application/pdf"))
    return undefined;
  if (file.mime !== "application/pdf" && !/\.pdf$/i.test(file.key))
    return undefined;
  if (/\.(?:png|jpe?g|webp|svg|svgz)$/i.test(file.key)) return undefined;
  return file;
}

/** The saved order's own attachment list is the only source; never consult a product master/image. */
export function createOrderMediaSnapshot(
  order: Pick<OpRecord, "id" | "reference" | "version" | "data">,
): OrderMediaSnapshot {
  const attachments: unknown[] = Array.isArray(order.data.attachments)
    ? order.data.attachments
    : [];
  return {
    version: 1,
    orderId: order.id,
    reference: order.reference,
    orderVersion: order.version,
    sendCount:
      Number.isSafeInteger(order.data.sendCount) && order.data.sendCount >= 0
        ? order.data.sendCount
        : 0,
    image:
      attachments.map((file) => imageReference(file)).find(Boolean) ?? null,
    document: attachments.map(documentReference).find(Boolean) ?? null,
  };
}

function savedSnapshot(record: OpRecord): OrderMediaSnapshot | undefined {
  const data = object(record.data.orderMediaSnapshot);
  if (
    !data ||
    data.version !== 1 ||
    typeof data.orderId !== "string" ||
    typeof data.reference !== "string" ||
    !Number.isSafeInteger(data.orderVersion) ||
    Number(data.orderVersion) < 1 ||
    !Number.isSafeInteger(data.sendCount) ||
    Number(data.sendCount) < 0 ||
    (typeof record.data.orderId === "string" &&
      record.data.orderId !== data.orderId)
  )
    return undefined;
  return {
    version: 1,
    orderId: data.orderId,
    reference: data.reference,
    orderVersion: Number(data.orderVersion),
    sendCount: Number(data.sendCount),
    image: imageReference(data.image) ?? null,
    document: documentReference(data.document) ?? null,
  };
}

/** Pure visible-record fallback for history. Calling it never migrates or changes a record. */
export function orderMediaForRecord(
  records: readonly OpRecord[],
  record: OpRecord,
): OrderMediaSnapshot | undefined {
  if (record.kind === "production_order")
    return createOrderMediaSnapshot(record);
  // Presence is authoritative, including an explicit null image or an invalid historical snapshot.
  if (Object.hasOwn(record.data, "orderMediaSnapshot"))
    return savedSnapshot(record);
  const orderId = record.data.orderId ?? record.data.productionOrderId;
  const batch = records.find(
    (row) => row.kind === "batch" && row.id === record.data.batchId,
  );
  if (batch && Object.hasOwn(batch.data, "orderMediaSnapshot")) {
    const snapshot = savedSnapshot(batch);
    return snapshot && (!orderId || snapshot.orderId === orderId)
      ? snapshot
      : undefined;
  }
  const order = records.find(
    (row) =>
      row.kind === "production_order" &&
      row.id === (orderId ?? batch?.data.orderId),
  );
  return order ? createOrderMediaSnapshot(order) : undefined;
}

export type SharedExecutionImage = {
  file: OrderMediaFile;
  sourceBatchId: string;
  sourceBatchReference: string;
};

const imageKey = (value: unknown): unknown =>
  typeof value === "string" ? value : object(value)?.key;

/** Original/order and product-reference media must never become an actual execution image. */
export function isOrderOrProductReferenceImage(
  records: readonly OpRecord[],
  record: OpRecord,
  value: unknown,
): boolean {
  const key = imageKey(value);
  if (typeof key !== "string" || !key) return false;
  const batch =
    record.kind === "batch"
      ? record
      : records.find(
          (row) => row.kind === "batch" && row.id === record.data.batchId,
        );
  const orderId =
    batch?.data.orderId ?? record.data.orderId ?? record.data.productionOrderId;
  const order = records.find(
    (row) => row.kind === "production_order" && row.id === orderId,
  );
  const productId =
    batch?.data.productId ?? order?.data.productId ?? record.data.productId;
  const master = records.find(
    (row) => row.kind === "product" && row.id === productId,
  );
  const references: unknown[] = [
    record.data.sourceMediaSnapshot?.image,
    batch?.data.sourceMediaSnapshot?.image,
    ...(Array.isArray(batch?.data.sourceMediaSnapshot?.attachments) ? batch.data.sourceMediaSnapshot.attachments : []),
    record.data.orderMediaSnapshot?.image,
    batch?.data.orderMediaSnapshot?.image,
    order?.data.orderMediaSnapshot?.image,
    order?.data.image,
    master?.data.image,
    master?.data.imageUrl,
    record.data.productSnapshot?.image,
    record.data.productSnapshot?.imageUrl,
    batch?.data.productSnapshot?.image,
    batch?.data.productSnapshot?.imageUrl,
    order?.data.productSnapshot?.image,
    order?.data.productSnapshot?.imageUrl,
    ...(Array.isArray(order?.data.attachments) ? order.data.attachments : []),
  ];
  return references.some((reference) => imageKey(reference) === key);
}

/**
 * Read-only fallback from visible, persisted, signed v3 finishes. The v3 finish stores
 * its actual signature in data.signature (there is no separate finishSignature).
 * File existence, authoritative MIME and current authorization remain SQL checks.
 */
export function sharedExecutionImageForRecord(
  records: readonly OpRecord[],
  record: OpRecord,
): SharedExecutionImage | undefined {
  if (imageReference(record.data.image, record.data.attachments))
    return undefined;
  if (record.kind !== "batch" && record.kind !== "stage") return undefined;
  const batch =
    record.kind === "batch"
      ? record
      : records.find(
          (row) => row.kind === "batch" && row.id === record.data.batchId,
        );
  const planId = batch?.data.sourceKind === "plan" ? batch.data.planId : undefined;
  const orderId = planId ?? batch?.data.orderId ?? record.data.orderId ?? record.data.productionOrderId;
  if (typeof orderId !== "string" || !orderId.trim()) return undefined;
  if (planId && (batch?.data.orderId || !batch?.data.planApprovedVersion)) return undefined;
  for (const row of [record, batch].filter((row): row is OpRecord => !!row)) {
    for (const value of [
      ...(planId ? [row.data.planId] : [row.data.orderId, row.data.productionOrderId, row.data.orderMediaSnapshot?.orderId]),
    ])
      if (value !== undefined && value !== orderId) return undefined;
  }
  const candidates = records
    .filter((row) => {
      const data = row.data;
      return (
        row.kind === "batch" &&
        row.id !== record.id &&
        (planId ? data.sourceKind === "plan" && data.planId === planId && !data.orderId && data.planApprovedVersion === batch?.data.planApprovedVersion && data.planLineId === batch?.data.planLineId && data.productId === batch?.data.productId : data.sourceKind !== "plan" && data.orderId === orderId) &&
        data.productionEntryVersion === 3 &&
        (data.productionOrderId === undefined ||
          data.productionOrderId === orderId) &&
        (data.orderMediaSnapshot?.orderId === undefined ||
          data.orderMediaSnapshot.orderId === orderId) &&
        ["finished", "sent"].includes(row.status) &&
        Number.isSafeInteger(data.firstPairs) &&
        data.firstPairs >= 0 &&
        Number.isSafeInteger(data.secondPairs) &&
        data.secondPairs >= 0 &&
        data.firstPairs + data.secondPairs > 0 &&
        typeof data.endedAt === "string" &&
        Number.isFinite(Date.parse(data.endedAt)) &&
        typeof data.signature === "string" &&
        /^data:image\/(?:png|jpe?g);base64,|^data:image\/svg\+xml;charset=utf-8,/.test(
          data.signature,
        ) &&
        operationalBlockers([...records], row).length === 0
      );
    })
    .sort((left, right) => {
      // A stage's own completed batch is the stable first choice, then earliest finish/id.
      if (left.id === batch?.id) return -1;
      if (right.id === batch?.id) return 1;
      const time =
        Date.parse(left.data.endedAt) - Date.parse(right.data.endedAt);
      return time || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
    });
  for (const source of candidates) {
    const file = imageReference(source.data.image, source.data.attachments);
    if (
      file &&
      !isOrderOrProductReferenceImage(records, source, file) &&
      !isOrderOrProductReferenceImage(records, record, file)
    )
      return {
        file,
        sourceBatchId: source.id,
        sourceBatchReference: source.reference,
      };
  }
  return undefined;
}
