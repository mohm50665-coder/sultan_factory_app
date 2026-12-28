import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canUseCommercialImport, COMMERCIAL_XLSX_MIME, readAuthorizedCommercialImportFile, validateCommercialImportUpload } from "../server/operations-commercial-file-source";
import type { OpActor, OpState } from "../shared/operations-model";
import type { OperationsDatabase } from "../server/operations-repository";
import { attachmentPdf } from "./fixtures/operations-attachment-pdf";
const warehouse: OpActor = { id: 5, name: "مستودع اصطناعي", role: "manager", department: "warehouse", isActive: 1 };
const seller: OpActor = { id: 6, name: "مندوب اصطناعي", role: "user", department: "sales", isActive: 1 };
const key = "private/operations/5/source.pdf";
const empty: OpState = { revision: 0, records: [], events: [], movements: [] };
const pdf = attachmentPdf();
let server: Server | undefined;
afterEach(async () => { vi.unstubAllEnvs(); if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); server = undefined; } });
const database = (override: any = {}) => ({ execute: vi.fn(async () => [[{ owner_id: 5, name: "source.pdf", mime: "application/pdf", byte_count: pdf.length, ...override }]]), transaction: vi.fn() }) as unknown as OperationsDatabase;
async function provider(bytes = pdf, redirect = false) {
  server = createServer((req, res) => {
    if (req.url?.startsWith("/v1/storage/presign/get")) {
      if (req.headers.authorization !== "Bearer synthetic-private-token") return void res.writeHead(401).end();
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ url: `http://127.0.0.1:${(server!.address() as any).port}/download` }));
    } else if (redirect) res.writeHead(302, { location: "http://localhost/elsewhere" }).end();
    else res.end(bytes);
  });
  await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("MANUS_WEBDEV_TEST_ACTIVE", "1"); vi.stubEnv("MANUS_WEBDEV_TEST_DOWNLOAD_ISOLATED", "1");
  vi.stubEnv("MANUS_API_URL", `http://127.0.0.1:${(server.address() as any).port}/`);
  vi.stubEnv("MANUS_API_KEY", "synthetic-private-token");
}
describe("private commercial import sources", () => {
  it("requires appropriate active department and preserves seller read-only stock", () => {
    expect(canUseCommercialImport(warehouse, "stock")).toBe(true);
    expect(canUseCommercialImport(seller, "stock")).toBe(false);
    expect(canUseCommercialImport({ ...warehouse, isActive: 0 }, "customers")).toBe(false);
    expect(canUseCommercialImport({ ...warehouse, role: "admin" }, "customers")).toBe(true);
  });
  it("keeps normal picture and PDF upload on their original validation path", () => {
    expect(validateCommercialImportUpload({ name: "photo.png", mime: "image/png", base64: "unused" })).toBeNull();
  });
  it.each([
    { name: "source.xls", base64: Buffer.alloc(30).toString("base64") },
    { name: "source.xlsx", base64: "not base64" },
    { name: "source.xlsx", base64: Buffer.from("%PDF-random").toString("base64") },
  ])("rejects mismatching spreadsheet envelope %j", input => {
    expect(() => validateCommercialImportUpload({ ...input, mime: COMMERCIAL_XLSX_MIME })).toThrow();
  });
  it("uses short stored MIME while preserving real XLSX extension", () => {
    const bytes = Buffer.concat([Buffer.from([0x50,0x4b,0x03,0x04]), Buffer.alloc(30)]);
    expect(validateCommercialImportUpload({ name: "source.xlsx", mime: COMMERCIAL_XLSX_MIME, base64: bytes.toString("base64") })).toMatchObject({ extension: "xlsx", mime: "application/octet-stream", bytes });
  });
  it("checks file ownership before any private download", async () => {
    await expect(readAuthorizedCommercialImportFile(key, seller, database(), empty)).rejects.toThrow("صلاحية قراءة ملف الاستيراد");
  });
  it.each(["https://external/private.pdf", "private/operations/../secret", "private/operations/5/file.pdf?url=other"])("rejects arbitrary references %s", async value => {
    const db = database(); await expect(readAuthorizedCommercialImportFile(value, warehouse, db, empty)).rejects.toThrow("غير صالح");
    expect(db.execute).not.toHaveBeenCalled();
  });
  it("derives stable fingerprint from actual authorized bytes, not submitted names", async () => {
    await provider();
    const source = await readAuthorizedCommercialImportFile(key, warehouse, database(), empty);
    expect(source.bytes).toEqual(pdf);
    expect(source.fingerprint).toBe(createHash("sha256").update(pdf).digest("hex"));
    expect(source.key).toBe(key);
  });
  it.each(["\ufeff", " \r\n\t", "\ufeff \n"])("accepts bounded safe PDF prefix %j without changing source bytes", async prefix => {
    const bytes = attachmentPdf(prefix);
    await provider(bytes);
    const source = await readAuthorizedCommercialImportFile(key, warehouse, database({ byte_count: bytes.length }), empty);
    expect(source.bytes).toEqual(bytes);
    expect(source.fingerprint).toBe(createHash("sha256").update(bytes).digest("hex"));
  });
  it.each(["<html>%PDF-1.7\n</html>", "%PDF-invalid\n", "MZ%PDF-1.7\n"])("rejects invalid PDF content after authorized download %j", async value => {
    const bytes = Buffer.from(value);
    await provider(bytes);
    await expect(readAuthorizedCommercialImportFile(key, warehouse, database({ byte_count: bytes.length }), empty)).rejects.toThrow("تعذرت قراءة ملف الاستيراد");
  });
  it("rejects length mismatch or replaced bytes even if a client submitted valid metadata", async () => {
    await provider(Buffer.from("%PDF-short"));
    await expect(readAuthorizedCommercialImportFile(key, warehouse, database(), empty)).rejects.toThrow("تعذرت قراءة ملف الاستيراد");
  });
  it("does not follow provider download redirects", async () => {
    await provider(pdf, true);
    await expect(readAuthorizedCommercialImportFile(key, warehouse, database(), empty)).rejects.toThrow("تعذرت قراءة ملف الاستيراد");
  });
  it("rejects a loopback download outside strictly isolated tests", async () => {
    await provider(); vi.stubEnv("MANUS_WEBDEV_TEST_ACTIVE", "0");
    await expect(readAuthorizedCommercialImportFile(key, warehouse, database(), empty)).rejects.toThrow("تعذرت قراءة ملف الاستيراد");
  });
});
