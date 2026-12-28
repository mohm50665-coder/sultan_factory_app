import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ATTACHMENT_MAX_BYTES, attachmentUploadMime, readAttachmentUpload } from "../lib/attachment-upload";

// Only the browser's external file API is substituted. All preparation/validation is real.
class Reader {
  result: string | ArrayBuffer | null = null;
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  readAsDataURL(blob: Blob) {
    blob.arrayBuffer().then((buffer) => {
      this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString("base64")}`;
      this.onload?.();
    }).catch(() => this.onerror?.());
  }
}
const bytes = Buffer.from("\ufeff \r\n%PDF-1.7\noriginal bytes \x00\xff\n%%EOF", "utf8");
beforeEach(() => vi.stubGlobal("FileReader", Reader));
afterEach(() => vi.unstubAllGlobals());

describe("shared attachment reader", () => {
  it.each(["file.pdf", "file.PDF", "file.PdF"])("normalizes %s despite incorrect picker MIME", async (name) => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const input = { name, uri: "blob:do-not-fetch", mimeType: "image/jpeg", file: new Blob([bytes], { type: "application/octet-stream" }) };
    const actual = await readAttachmentUpload(input);
    expect(actual.name).toBe(name);
    expect(actual.mime).toBe("application/pdf");
    expect(Buffer.from(actual.base64, "base64")).toEqual(bytes);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([undefined, "", "application/octet-stream", "application/x-pdf"])("handles missing/generic/alias metadata %s", (mime) => {
    expect(attachmentUploadMime("فاتورة.PDF", mime)).toBe("application/pdf");
  });
  it("uses the native/local URI only when there is no web File", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(new Blob([bytes])));
    vi.stubGlobal("fetch", fetcher);
    const result = await readAttachmentUpload({ name: "native.pdf", uri: "file:///cache/native.pdf" });
    expect(fetcher).toHaveBeenCalledWith("file:///cache/native.pdf");
    expect(Buffer.from(result.base64, "base64")).toEqual(bytes);
  });
  it("does not upload an HTTP error body as an attachment", async () => {
    const blob = vi.fn(); vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, blob }));
    await expect(readAttachmentUpload({ name: "bad.pdf", uri: "https://invalid.local/file" })).rejects.toThrow("تعذرت قراءة الملف المحلي");
    expect(blob).not.toHaveBeenCalled();
  });
  it("rejects empty and oversized actual files even if picker reports a small size", async () => {
    await expect(readAttachmentUpload({ name: "empty.pdf", uri: "unused", file: new Blob([]) })).rejects.toThrow("تعذرت قراءة");
    await expect(readAttachmentUpload({ name: "large.pdf", uri: "unused", size: 1, file: new Blob([new Uint8Array(ATTACHMENT_MAX_BYTES + 1)]) })).rejects.toThrow("10 ميجابايت");
  });
  it("rejects oversized picker metadata before doing IO", async () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    await expect(readAttachmentUpload({ name: "large.pdf", uri: "unused", size: ATTACHMENT_MAX_BYTES + 1 })).rejects.toThrow("10 ميجابايت");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(["error", "abort"])("rejects a FileReader %s without generating an upload", async (event) => {
    vi.stubGlobal("FileReader", class extends Reader { readAsDataURL() { if (event === "abort") this.onabort?.(); else this.onerror?.(); } });
    await expect(readAttachmentUpload({ name: "unreadable.pdf", uri: "unused", file: new Blob([bytes]) })).rejects.toThrow("تعذرت قراءة");
  });
  it("preserves images and spreadsheets in their existing supported formats", () => {
    expect(attachmentUploadMime("photo.JPG", "image/pjpeg")).toBe("image/jpeg");
    expect(attachmentUploadMime("photo.PNG", "")).toBe("image/png");
    expect(attachmentUploadMime("photo.webp", "image/webp")).toBe("image/webp");
    expect(attachmentUploadMime("stock.XLSX", "application/octet-stream")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  });
});
