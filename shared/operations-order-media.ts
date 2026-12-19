import type { OpRecord } from "./operations-model";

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
