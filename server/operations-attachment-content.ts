export const OPERATIONS_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const OPERATIONS_ATTACHMENT_MAX_BASE64 = Math.ceil(OPERATIONS_ATTACHMENT_MAX_BYTES / 3) * 4;
export const OPERATIONS_ATTACHMENT_MIMES = [
  "image/png", "image/jpeg", "image/webp", "image/jpg", "image/pjpeg", "image/x-png",
  "application/pdf", "application/x-pdf", "application/acrobat", "applications/vnd.pdf", "text/pdf", "text/x-pdf",
  "", "application/octet-stream", "binary/octet-stream", "application/binary",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
] as const;
const PDF_MIMES = new Set(["application/pdf", "application/x-pdf", "application/acrobat", "applications/vnd.pdf", "text/pdf", "text/x-pdf"]);
const CONTENT_ERROR = "محتوى الملف لا يطابق نوعه؛ ارفع صورة أو PDF صالحًا";

/** Only one optional UTF-8 BOM and ASCII whitespace may precede the header.
 * Never search arbitrary leading bytes for magic: HTML/executable prefixes are not PDFs.
 * This is bounded content sniffing, not a full document/safety parser, matching the image
 * signature checks. Import extraction still parses the document in its bounded worker.
 */
export function operationsPdfHeaderOffset(bytes: Buffer): number | null {
  let offset = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 3 : 0;
  while (offset < bytes.length && offset < 1024 &&
    (bytes[offset] === 0x20 || (bytes[offset] >= 0x09 && bytes[offset] <= 0x0d))) offset++;
  // PDF 1.0–1.7 and 2.0 require a complete version and end-of-line, not "%PDF-anything".
  return offset <= 1024 && /^%PDF-(?:1\.[0-7]|2\.0)(?:\r\n|\r|\n)/.test(bytes.subarray(offset, offset + 10).toString("latin1"))
    ? offset : null;
}

/** Reject decoder-tolerated junk, missing padding and nonzero padding bits. */
export function decodeOperationsAttachmentBase64(base64: string): Buffer {
  if (!base64 || base64.length > OPERATIONS_ATTACHMENT_MAX_BASE64)
    throw new Error(base64 ? "حجم الملف لا يتجاوز 10 ميجابايت" : "صيغة الملف غير صحيحة");
  if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64))
    throw new Error("صيغة الملف غير صحيحة");
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length || bytes.toString("base64") !== base64) throw new Error("صيغة الملف غير صحيحة");
  if (bytes.length > OPERATIONS_ATTACHMENT_MAX_BYTES) throw new Error("حجم الملف لا يتجاوز 10 ميجابايت");
  return bytes;
}

export function validateOperationsAttachmentContent(input: { name: string; mime: string }, bytes: Buffer) {
  if (!bytes.length || bytes.length > OPERATIONS_ATTACHMENT_MAX_BYTES) throw new Error(CONTENT_ERROR);
  const pdf = operationsPdfHeaderOffset(bytes) !== null;
  // Filename is a fallback hint only; actual PDF bytes are always required, including
  // when a mobile picker labels a PDF as JPEG or generic binary data.
  if (pdf && (PDF_MIMES.has(input.mime) || /\.pdf$/i.test(input.name)))
    return { mime: "application/pdf", extension: "pdf" } as const;
  const mime = input.mime === "image/jpg" || input.mime === "image/pjpeg" ? "image/jpeg"
    : input.mime === "image/x-png" ? "image/png" : input.mime;
  const valid = mime === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : mime === "image/jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : mime === "image/webp" && bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP";
  if (!valid) throw new Error(CONTENT_ERROR);
  return { mime, extension: mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : "webp" };
}
