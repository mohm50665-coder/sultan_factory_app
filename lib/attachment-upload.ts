export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export type PickedAttachment = {
  uri: string;
  name: string;
  mimeType?: string | null;
  size?: number;
  file?: Blob;
};

/** Picker metadata is only a hint. The server still checks the actual file bytes. */
export function attachmentUploadMime(name: string, supplied?: string | null): string {
  const lower = name.trim().toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".xlsx")) return XLSX;
  const mime = (supplied || "").split(";")[0].trim().toLowerCase();
  if (["application/pdf", "application/x-pdf", "application/acrobat", "applications/vnd.pdf", "text/pdf", "text/x-pdf"].includes(mime)) return "application/pdf";
  if (mime === "image/jpg" || mime === "image/pjpeg") return "image/jpeg";
  if (["image/jpeg", "image/png", "image/webp", XLSX].includes(mime)) return mime;
  if (/\.png$/i.test(lower)) return "image/png";
  if (/\.webp$/i.test(lower)) return "image/webp";
  if (/\.jpe?g$/i.test(lower)) return "image/jpeg";
  return mime || "application/octet-stream";
}

/** Read the original web File when available, not a second URL response or preview. */
export async function readAttachmentUpload(asset: PickedAttachment): Promise<{ name: string; mime: string; base64: string }> {
  if (asset.size !== undefined && asset.size > ATTACHMENT_MAX_BYTES)
    throw new Error("حجم المرفق لا يتجاوز 10 ميجابايت");
  let blob = asset.file;
  if (!blob) {
    const response = await fetch(asset.uri);
    if (!response.ok) throw new Error("تعذرت قراءة الملف المحلي");
    blob = await response.blob();
  }
  if (!blob.size) throw new Error("تعذرت قراءة الملف المحلي");
  if (blob.size > ATTACHMENT_MAX_BYTES) throw new Error("حجم المرفق لا يتجاوز 10 ميجابايت");
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("تعذرت قراءة الملف المحلي"));
    reader.onerror = () => reject(new Error("تعذرت قراءة الملف المحلي"));
    reader.onabort = () => reject(new Error("تعذرت قراءة الملف المحلي"));
    reader.readAsDataURL(blob);
  });
  const comma = dataUrl.indexOf(",");
  if (comma < 0 || !/;base64$/i.test(dataUrl.slice(0, comma))) throw new Error("تعذرت قراءة الملف المحلي");
  const base64 = dataUrl.slice(comma + 1);
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error("تعذرت قراءة الملف المحلي");
  return { name: asset.name, mime: attachmentUploadMime(asset.name, asset.mimeType || blob.type), base64 };
}
