import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import type { OpActor, OpState } from "../shared/operations-model";
import { operationDepartment, permissionsFor, visibleState } from "../shared/operations-engine";
import type { OperationsDatabase } from "./operations-repository";
import { decodeOperationsAttachmentBase64, operationsPdfHeaderOffset } from "./operations-attachment-content";

export const COMMERCIAL_XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const COMMERCIAL_IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export type CommercialImportMode = "stock" | "customers";
export function canUseCommercialImport(actor: OpActor, mode: CommercialImportMode): boolean {
  if (actor.isActive !== 1 || !permissionsFor(actor).includes("sales")) return false;
  if (actor.role === "admin") return true;
  const department = operationDepartment(actor);
  if (["warehouse", "storage"].includes(department)) return true;
  return mode === "customers" && ["customer_service", "customerService", "customers_service", "customer_services", "service", "خدمة العملاء"].includes(department);
}

export function validateCommercialImportUpload(input: { name: string; mime: string; base64: string }) {
  if (input.mime !== COMMERCIAL_XLSX_MIME) return null;
  if (!/\.xlsx$/i.test(input.name))
    throw new TRPCError({ code: "BAD_REQUEST", message: "ارفع ملف Excel بصيغة XLSX ومحتوى صالح." });
  let bytes: Buffer;
  try { bytes = decodeOperationsAttachmentBase64(input.base64); }
  catch { throw new TRPCError({ code: "BAD_REQUEST", message: "ارفع ملف Excel بصيغة XLSX ومحتوى صالح." }); }
  if (bytes.length < 22 || bytes.length > COMMERCIAL_IMPORT_MAX_BYTES ||
      !bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])))
    throw new TRPCError({ code: "BAD_REQUEST", message: "ملف Excel غير صالح أو يتجاوز 10 ميجابايت." });
  // A narrow stored MIME fits the established op_files VARCHAR(60). Parser verifies ZIP entries.
  return { bytes, extension: "xlsx", mime: "application/octet-stream" };
}

export interface AuthorizedCommercialImportSource {
  key: string;
  ownerId: number;
  name: string;
  mime: string;
  size: number;
  bytes: Buffer;
  fingerprint: string;
}

/** Called after authenticated actor resolution, before trusting source fingerprints submitted by a client. */
export async function readAuthorizedCommercialImportFile(
  key: string, actor: OpActor, tx: Pick<OperationsDatabase, "execute">, state: OpState,
): Promise<AuthorizedCommercialImportSource> {
  if (typeof key !== "string" || key.length > 255 ||
      !/^private\/operations\/[^\s\\?#]+$/.test(key) || key.split("/").includes(".."))
    throw new TRPCError({ code: "BAD_REQUEST", message: "مرجع ملف الاستيراد الخاص غير صالح." });
  if (actor.isActive !== 1)
    throw new TRPCError({ code: "FORBIDDEN", message: "الحساب غير مفعّل." });
  const result = await tx.execute(sql`SELECT owner_id,name,mime,byte_count FROM op_files WHERE file_key=${key}`);
  const rows = Array.isArray(result) && Array.isArray(result[0]) ? result[0] : [];
  const file = rows[0];
  if (!file) throw new TRPCError({ code: "NOT_FOUND", message: "ملف الاستيراد غير موجود." });
  const linked = visibleState(state, actor).records.some(record => JSON.stringify(record.data).includes(JSON.stringify(key)));
  if (Number(file.owner_id) !== actor.id && actor.role !== "admin" && !linked)
    throw new TRPCError({ code: "FORBIDDEN", message: "لا تملك صلاحية قراءة ملف الاستيراد الخاص." });
  const size = Number(file.byte_count);
  const pdf = file.mime === "application/pdf";
  const xlsx = ["application/octet-stream", COMMERCIAL_XLSX_MIME].includes(file.mime) && /\.xlsx$/i.test(String(file.name));
  if ((!pdf && !xlsx) || !Number.isSafeInteger(size) || size < 1 || size > COMMERCIAL_IMPORT_MAX_BYTES)
    throw new TRPCError({ code: "BAD_REQUEST", message: "اختر ملف Excel XLSX أو PDF صالحًا لا يتجاوز 10 ميجابايت." });
  const base = process.env.MANUS_API_URL || process.env.BUILT_IN_FORGE_API_URL;
  const token = process.env.MANUS_API_KEY || process.env.BUILT_IN_FORGE_API_KEY;
  if (!base || !token) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "خدمة الملفات الخاصة غير متاحة حاليًا." });
  const presign = new URL("v1/storage/presign/get", base.replace(/\/$/, "") + "/");
  presign.searchParams.set("path", key);
  presign.searchParams.set("expires", "120");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const authorization = await fetch(presign, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    if (!authorization.ok) throw new Error("private-source");
    const payload = await authorization.json();
    if (typeof payload.url !== "string") throw new Error("private-source");
    const download = new URL(payload.url);
    const isolatedLoopback = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" &&
      process.env.MANUS_WEBDEV_TEST_DOWNLOAD_ISOLATED === "1" &&
      ["127.0.0.1", "localhost"].includes(download.hostname);
    if (download.username || download.password || (download.protocol !== "https:" && !(isolatedLoopback && download.protocol === "http:")))
      throw new Error("private-source");
    const response = await fetch(download, { signal: controller.signal, redirect: "error" });
    if (!response.ok || !response.body) throw new Error("private-source");
    const advertised = response.headers.get("content-length");
    if (advertised && Number(advertised) > COMMERCIAL_IMPORT_MAX_BYTES) throw new Error("private-source");
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let count = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        count += chunk.value.byteLength;
        if (count > COMMERCIAL_IMPORT_MAX_BYTES || count > size) {
          await reader.cancel(); throw new Error("private-source");
        }
        chunks.push(Buffer.from(chunk.value));
      }
    } finally { reader.releaseLock(); }
    const bytes = Buffer.concat(chunks);
    if (bytes.length !== size || (pdf && operationsPdfHeaderOffset(bytes) === null) ||
        (xlsx && !bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))))
      throw new Error("private-source");
    return { key, ownerId: Number(file.owner_id), name: String(file.name), mime: String(file.mime), size, bytes,
      fingerprint: createHash("sha256").update(bytes).digest("hex") };
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({ code: "BAD_REQUEST", message: "تعذرت قراءة ملف الاستيراد الخاص بأمان؛ أعد رفع الملف ثم حاول مجددًا." });
  } finally { clearTimeout(timer); }
}
