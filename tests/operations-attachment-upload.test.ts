import { createHash } from "node:crypto";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { attachmentPdf } from "./fixtures/operations-attachment-pdf";
import { decodeOperationsAttachmentBase64, operationsPdfHeaderOffset, OPERATIONS_ATTACHMENT_MAX_BYTES } from "../server/operations-attachment-content";
import { parseCommercialImportBuffer } from "../server/operations-commercial-import";

const mocks = vi.hoisted(() => ({ execute: vi.fn(), storagePut: vi.fn(), getDb: vi.fn(), snapshot: vi.fn() }));
vi.mock("../server/db", () => ({ getDb: mocks.getDb }));
vi.mock("../server/storage", () => ({ storagePut: mocks.storagePut }));
vi.mock("../server/operations-repository", () => ({ getOperationsSnapshot: mocks.snapshot }));
import { operationsFilesRouter } from "../server/operations-support-router";
let nextId = 21000;
const context = (user: any = { id: nextId++, name: "Synthetic", role: "user", department: "sales", isActive: 1 }) => ({ user, req: { headers: {} }, res: { setHeader: vi.fn() } }) as any;
const upload = (bytes: Buffer, mime = "application/pdf", name = "source.PDF", ctx = context()) => operationsFilesRouter.createCaller(ctx).upload({ name, mime: mime as any, base64: bytes.toString("base64") });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.execute.mockResolvedValue([[]]);
  mocks.getDb.mockResolvedValue({ execute: mocks.execute });
  mocks.storagePut.mockImplementation(async (key: string) => ({ key }));
});

describe("bounded attachment upload validation", () => {
  it.each(["", "\ufeff", " \t\r\n", "\ufeff \n\t"])("stores real PDF bytes unchanged with prefix %j and canonical metadata", async prefix => {
    const bytes = attachmentPdf(prefix);
    const ctx = context();
    const result = await upload(bytes, "application/pdf", "source.PDF", ctx);
    expect(result).toEqual({ key: expect.stringMatching(new RegExp(`^private/operations/${ctx.user.id}/[^/]+\\.pdf$`)), name: "source.PDF", mime: "application/pdf", size: bytes.length });
    expect(mocks.storagePut).toHaveBeenCalledWith(result.key, bytes, "application/pdf");
    const query = new MySqlDialect().sqlToQuery(mocks.execute.mock.calls.at(-1)![0]);
    expect(query.sql).toContain("INSERT INTO op_files");
    expect(query.params).toEqual([result.key, ctx.user.id, "source.PDF", "application/pdf", bytes.length]);
  });
  it.each(["", "application/octet-stream", "binary/octet-stream", "application/binary", "image/jpeg", "application/x-pdf", "text/pdf"])("accepts actual PDF despite picker MIME %j", async mime => {
    const result = await upload(attachmentPdf("\ufeff\r\n"), mime);
    expect(result.mime).toBe("application/pdf");
  });
  it.each([
    "<html><body>%PDF-1.7\n</body></html>", "MZ%PDF-1.7\n", "\x7fELF%PDF-1.7\n", "\x00%PDF-1.7\n",
    "%PDF-garbage\n", "%PDF-9.9\n", "%PDF-1.7garbage\n", "%PDF-1.70\n", "%PDF-1.7", "%PDF-1.8\n",
    " ".repeat(1025) + "%PDF-1.7\n", "\ufeff\ufeff%PDF-1.7\n", "abc",
  ])("rejects fake, unsafe-prefixed or invalid-version PDF %j", async value => {
    await expect(upload(Buffer.from(value), "image/jpeg")).rejects.toThrow("لا يطابق");
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it.each(["", " ", "YWJj!", "YWJj\n", "YQ", "YQ=", "YR==", "YWJ=", "====", "data:application/pdf;base64,YWJj"])("rejects empty or noncanonical base64 %j", async base64 => {
    expect(() => decodeOperationsAttachmentBase64(base64)).toThrow();
    await expect(operationsFilesRouter.createCaller(context()).upload({ name: "source.pdf", mime: "application/pdf", base64 })).rejects.toThrow();
    expect(mocks.storagePut).not.toHaveBeenCalled();
  });
  it("enforces the exact 10 MiB decoded limit", async () => {
    const bytes = Buffer.alloc(OPERATIONS_ATTACHMENT_MAX_BYTES + 1, 0x20);
    bytes.write("%PDF-1.7\n");
    expect(() => decodeOperationsAttachmentBase64(bytes.toString("base64"))).toThrow("10");
    await expect(upload(bytes)).rejects.toThrow();
    expect(mocks.storagePut).not.toHaveBeenCalled();
    const maximum = bytes.subarray(0, OPERATIONS_ATTACHMENT_MAX_BYTES);
    const result = await upload(maximum);
    expect(result.size).toBe(OPERATIONS_ATTACHMENT_MAX_BYTES);
  });
  it("requires authentication and an active account before writing", async () => {
    await expect(upload(attachmentPdf(), "application/pdf", "source.pdf", context(null))).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(upload(attachmentPdf(), "application/pdf", "source.pdf", context({ id: nextId++, role: "admin", isActive: 0 }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it.each([
    ["image/png", "source.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX8sAAAAASUVORK5CYII=", "base64"), "png"],
    ["image/jpeg", "source.jpg", Buffer.from([255, 216, 255, 224, 0, 16, 255, 217]), "jpg"],
    ["image/webp", "source.webp", Buffer.from("RIFF\x04\x00\x00\x00WEBP"), "webp"],
  ] as const)("preserves existing matching %s validation", async (mime, name, bytes, extension) => {
    const result = await upload(bytes, mime, name);
    expect(result.mime).toBe(mime);
    expect(result.key.endsWith(`.${extension}`)).toBe(true);
    expect(mocks.storagePut).toHaveBeenCalledWith(result.key, bytes, mime);
    await expect(upload(Buffer.from("abc"), mime, name)).rejects.toThrow("لا يطابق");
  });
  it("keeps unsupported documents and generic XLSX out of ordinary attachments", async () => {
    await expect(upload(attachmentPdf(), "text/html")).rejects.toThrow();
    await expect(upload(Buffer.from("PK\x03\x04" + "x".repeat(30)), "application/octet-stream", "source.xlsx")).rejects.toThrow("لا يطابق");
    expect(mocks.storagePut).not.toHaveBeenCalled();
  });
  it("retains authorized-only XLSX storage and rejects noncanonical XLSX base64", async () => {
    const bytes = Buffer.from("PK\x03\x04" + "x".repeat(30));
    const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    await expect(upload(bytes, mime, "source.xlsx")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.storagePut).not.toHaveBeenCalled();
    const ctx = context({ id: nextId++, role: "manager", department: "warehouse", isActive: 1 });
    const result = await upload(bytes, mime, "source.xlsx", ctx);
    expect(result.mime).toBe("application/octet-stream");
    expect(mocks.storagePut).toHaveBeenCalledWith(result.key, bytes, "application/octet-stream");
    await expect(operationsFilesRouter.createCaller(ctx).upload({ name: "source.xlsx", mime, base64: bytes.toString("base64").replace(/=$/, "") })).rejects.toThrow();
  });
});

describe("shared PDF validation remains compatible with actual import parsing", () => {
  it.each(["", "\ufeff", " \r\n\t", "\ufeff \n"])("extracts a real PDF with prefix %j without mutating source bytes", async prefix => {
    const bytes = attachmentPdf(prefix);
    const original = Buffer.from(bytes);
    const key = "private/operations/7/synthetic.pdf";
    expect(operationsPdfHeaderOffset(bytes)).toBe(Buffer.byteLength(prefix));
    const result = await parseCommercialImportBuffer({ key, ownerId: 7, name: "synthetic.PDF", mime: "application/pdf", bytes, size: bytes.length }, { key, mode: "stock" });
    expect(result.format).toBe("pdf");
    expect(result.rawRows[0].cells[0]).toBe("Socks");
    expect(result.source.contentHash).toBe(createHash("sha256").update(original).digest("hex"));
    expect(bytes).toEqual(original);
  });
  it("also parses a BOM prepended to an existing PDF without rewriting its xref or original bytes", async () => {
    const bytes = Buffer.concat([Buffer.from("\ufeff \r\n"), attachmentPdf()]);
    const original = Buffer.from(bytes);
    const key = "private/operations/7/prepended.pdf";
    const result = await parseCommercialImportBuffer({ key, ownerId: 7, name: "prepended.pdf", mime: "application/pdf", bytes, size: bytes.length }, { key, mode: "stock" });
    expect(result.rawRows[0].cells[0]).toBe("Socks");
    expect(result.source.contentHash).toBe(createHash("sha256").update(original).digest("hex"));
    expect(bytes).toEqual(original);
  });
});
