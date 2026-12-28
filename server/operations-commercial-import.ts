import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { operationDepartment } from "../shared/operations-engine";
import type { OpActor } from "../shared/operations-model";
import { operationsPdfHeaderOffset } from "./operations-attachment-content";
import {
  COMMERCIAL_IMPORT_LIMITS as LIMITS,
  COMMERCIAL_IMPORT_FIELDS,
  CUSTOMER_IMPORT_FIELDS,
  suggestCommercialImportMapping,
  reviewCommercialImportRows,
  suggestCustomerImportMapping,
  reviewCustomerImportRows,
  type CommercialImportRequest,
  type CommercialImportPreview,
  type CommercialRawRow,
  type CommercialImportMapping,
  type ImportIssue,
} from "../shared/operations-commercial-import";

export const XLSX_IMPORT_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export interface VerifiedCommercialImportFile {
  key: string;
  ownerId: number;
  name: string;
  mime: string;
  size: number;
  bytes: Buffer;
}
export interface CommercialImportDependencies {
  /** Resolve op_files metadata and the storage object ONLY. Never fetch a URL supplied by the request. */
  loadPrivateFile(
    fileKey: string,
    actor: OpActor,
  ): Promise<VerifiedCommercialImportFile | null>;
}
export class CommercialImportError extends Error {
  constructor(
    message: string,
    readonly code: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" = "BAD_REQUEST",
  ) {
    super(message);
    this.name = "CommercialImportError";
  }
}
const fail = (message: string): never => {
  throw new CommercialImportError(message);
};
function validateRequest(request: CommercialImportRequest): void {
  if (
    !request ||
    typeof request.key !== "string" ||
    !/^private\/operations\/\d+\/[A-Za-z0-9._-]+$/.test(request.key) ||
    request.key.length > 255
  )
    fail("معرّف الملف الخاص غير صالح");
  if (!["stock", "customers"].includes(request.mode))
    fail("حدد استيراد منتجات أو عملاء صراحة");
  if (
    request.sheetName !== undefined &&
    (typeof request.sheetName !== "string" ||
      !request.sheetName.trim() ||
      request.sheetName.length > 100)
  )
    fail("اسم ورقة العمل غير صالح");
  if (
    request.headerRow !== undefined &&
    (!Number.isInteger(request.headerRow) ||
      request.headerRow < 1 ||
      request.headerRow > 30)
  )
    fail("صف العناوين يجب أن يكون من 1 إلى 30");
  if (request.mapping !== undefined) {
    if (
      !request.mapping ||
      typeof request.mapping !== "object" ||
      Array.isArray(request.mapping)
    )
      fail("مطابقة الأعمدة غير صالحة");
    const fields =
      request.mode === "stock"
        ? COMMERCIAL_IMPORT_FIELDS
        : CUSTOMER_IMPORT_FIELDS;
    for (const [key, value] of Object.entries(request.mapping))
      if (
        !(fields as readonly string[]).includes(key) ||
        !Number.isInteger(value) ||
        value < 0 ||
        value >= LIMITS.columns
      )
        fail("مطابقة الأعمدة غير صالحة");
  }
}
/** Call inside a protected procedure. Both authorization and ownership are checked before any parsing. */
export async function previewCommercialImport(
  actor: OpActor,
  request: CommercialImportRequest,
  deps: CommercialImportDependencies,
): Promise<CommercialImportPreview> {
  validateRequest(request);
  const allowed =
    request.mode === "customers"
      ? [
          "warehouse",
          "storage",
          "customer_service",
          "customer service",
          "customers",
          "customerService",
          "customer-service",
          "customers_service",
          "customer_services",
          "service",
          "خدمة العملاء",
        ]
      : ["warehouse", "storage"];
  if (
    !actor ||
    actor.isActive !== 1 ||
    !(actor.role === "admin" || allowed.includes(operationDepartment(actor)))
  )
    throw new CommercialImportError(
      "معاينة الملف غير مخوّلة لهذا الحساب أو الحساب غير مفعّل",
      "FORBIDDEN",
    );
  const file = await deps.loadPrivateFile(request.key, actor);
  if (!file)
    throw new CommercialImportError("الملف الخاص غير موجود", "NOT_FOUND");
  if (
    file.ownerId !== actor.id ||
    file.key !== request.key ||
    !file.key.startsWith(`private/operations/${actor.id}/`)
  )
    throw new CommercialImportError(
      "لا يمكن معاينة ملف مملوك لحساب آخر",
      "FORBIDDEN",
    );
  return parseCommercialImportBuffer(file, request);
}
/** Pure file-buffer entry point for trusted server callers and local synthetic fixture tests; no network/DB effects. */
export async function parseCommercialImportBuffer(
  file: VerifiedCommercialImportFile,
  request: CommercialImportRequest,
): Promise<CommercialImportPreview> {
  validateRequest(request);
  if (
    file.key !== request.key ||
    !Buffer.isBuffer(file.bytes) ||
    !Number.isSafeInteger(file.size) ||
    file.size !== file.bytes.length ||
    file.size < 8 ||
    file.size > LIMITS.bytes
  )
    fail("الملف فارغ أو حجمه غير مطابق أو يتجاوز 10 ميجابايت");
  if (typeof file.name !== "string" || file.name.length > 255)
    fail("اسم الملف غير صالح");
  const xlsx =
    [XLSX_IMPORT_MIME, "application/octet-stream"].includes(file.mime) &&
    /\.xlsx$/i.test(file.name);
  const pdf = file.mime === "application/pdf" && /\.pdf$/i.test(file.name);
  if (!xlsx && !pdf)
    fail(
      "استخدم Excel بصيغة .xlsx أو PDF نصيًا بجدول واضح؛ ملفات xls والصور غير مدعومة",
    );
  if (
    xlsx &&
    !file.bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))
  )
    fail("محتوى الملف ليس Excel صالحًا");
  if (pdf && operationsPdfHeaderOffset(file.bytes) === null)
    fail("محتوى الملف ليس PDF صالحًا");
  const headerRow = request.headerRow ?? 1;
  const parsed = xlsx
    ? await parseExcel(file.bytes, request.sheetName, headerRow)
    : await parsePdf(file.bytes, request.sheetName, headerRow);
  const mapping =
    request.mapping ??
    (request.mode === "stock"
      ? suggestCommercialImportMapping(parsed.columns)
      : suggestCustomerImportMapping(parsed.columns));
  const reviewed =
    request.mode === "stock"
      ? reviewCommercialImportRows(
          parsed.rawRows,
          mapping,
          parsed.columns.length,
        )
      : reviewCustomerImportRows(
          parsed.rawRows,
          mapping,
          parsed.columns.length,
        );
  const errors = [...parsed.errors, ...reviewed.errors];
  const contentHash = createHash("sha256").update(file.bytes).digest("hex");
  return {
    mode: request.mode,
    source: {
      type: "file",
      fileKey: file.key,
      contentHash,
      sourceKey: `${request.mode === "stock" ? "stock" : "customers"}-file:${contentHash}`,
    },
    file: { key: file.key, name: file.name, mime: file.mime, size: file.size },
    format: xlsx ? "xlsx" : "pdf",
    sheets: parsed.sheets,
    sheetName: parsed.sheetName,
    headerRow,
    columns: parsed.columns,
    mapping,
    rawRows: parsed.rawRows,
    rows: "rows" in reviewed ? reviewed.rows : [],
    ...("customerRows" in reviewed
      ? { customerRows: reviewed.customerRows }
      : {}),
    errors,
    warnings: [
      "هذه معاينة فقط: لن تُضاف أرصدة قبل مراجعة القيم والتوقيع والتأكيد الصريح.",
      ...(xlsx
        ? []
        : [
            "PDF نصي فقط؛ راجع ترتيب الأعمدة والقيم العربية بدقة. لا تُستخدم OCR ولا تُخمّن الوحدات.",
          ]),
    ],
  };
}
interface ParsedTable {
  sheets: string[];
  sheetName: string;
  columns: string[];
  rawRows: CommercialRawRow[];
  errors: ImportIssue[];
}
/** Inspect central directory sizes BEFORE any ZIP member decompression (ZIP bombs, encryption, path escapes). */
export function inspectCommercialXlsxZip(bytes: Buffer): void {
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) fail("بنية Excel مضغوطة غير صالحة");
  const entries = bytes.readUInt16LE(eocd + 10),
    directorySize = bytes.readUInt32LE(eocd + 12),
    offset = bytes.readUInt32LE(eocd + 16);
  if (
    bytes.readUInt16LE(eocd + 4) ||
    bytes.readUInt16LE(eocd + 6) ||
    entries !== bytes.readUInt16LE(eocd + 8) ||
    entries < 3 ||
    entries > 300 ||
    directorySize > bytes.length ||
    offset + directorySize > eocd ||
    offset === 0xffffffff
  )
    fail("أرشيف Excel متعدد الأجزاء أو كبير جدًا أو غير مدعوم");
  let cursor = offset,
    expanded = 0,
    compressed = 0;
  const names = new Set<string>();
  for (let i = 0; i < entries; i++) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50)
      fail("فهرس Excel غير صالح");
    const flags = bytes.readUInt16LE(cursor + 8),
      method = bytes.readUInt16LE(cursor + 10),
      c = bytes.readUInt32LE(cursor + 20),
      u = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28),
      extraLength = bytes.readUInt16LE(cursor + 30),
      commentLength = bytes.readUInt16LE(cursor + 32),
      local = bytes.readUInt32LE(cursor + 42);
    const end = cursor + 46 + nameLength + extraLength + commentLength;
    if (
      end > offset + directorySize ||
      local + 30 > offset ||
      bytes.readUInt32LE(local) !== 0x04034b50 ||
      flags & 1 ||
      ![0, 8].includes(method) ||
      u > 12 * 1024 * 1024 ||
      c === 0xffffffff ||
      u === 0xffffffff ||
      (u > 1024 * 1024 && u / Math.max(c, 1) > 100)
    )
      fail("Excel مشفر أو شديد الضغط أو حجمه الداخلي غير آمن");
    const localNameLength = bytes.readUInt16LE(local + 26),
      localExtraLength = bytes.readUInt16LE(local + 28);
    if (local + 30 + localNameLength + localExtraLength + c > offset)
      fail("حجم عضو Excel غير مطابق");
    const name = bytes
      .subarray(cursor + 46, cursor + 46 + nameLength)
      .toString("utf8");
    if (
      !name ||
      names.has(name) ||
      name.startsWith("/") ||
      name.includes("\\") ||
      name.split("/").includes("..") ||
      /vbaProject|externalLinks|embeddings/i.test(name)
    )
      fail("Excel يحتوي أعضاء مكررة أو روابط خارجية أو وحدات غير مدعومة");
    const localName = bytes
      .subarray(local + 30, local + 30 + localNameLength)
      .toString("utf8");
    if (
      localName !== name ||
      bytes.readUInt16LE(local + 8) !== method ||
      bytes.readUInt16LE(local + 6) !== flags
    )
      fail("فهرس عضو Excel لا يطابق محتواه");
    const payload = bytes.subarray(
      local + 30 + localNameLength + localExtraLength,
      local + 30 + localNameLength + localExtraLength + c,
    );
    if (expanded + u > 30 * 1024 * 1024)
      fail("حجم Excel التراكمي بعد الفك يتجاوز الحد الآمن");
    let decoded: Buffer;
    try {
      decoded =
        method === 8
          ? inflateRawSync(payload, {
              maxOutputLength: Math.max(1, Math.min(u + 1, 12 * 1024 * 1024)),
            })
          : payload;
    } catch {
      throw new CommercialImportError("حجم Excel الداخلي أو ضغطه غير آمن");
    }
    if (decoded.length !== u) fail("حجم عضو Excel بعد الفك لا يطابق الفهرس");
    if (
      /\.(xml|rels)$/i.test(name) &&
      /<!DOCTYPE|<!ENTITY|TargetMode\s*=\s*["']External/i.test(
        decoded.toString("utf8"),
      )
    )
      fail("Excel يحتوي تعريفات أو روابط خارجية غير مدعومة");
    names.add(name);
    expanded += u;
    compressed += c;
    cursor = end;
  }
  if (
    cursor !== offset + directorySize ||
    expanded > 30 * 1024 * 1024 ||
    expanded / Math.max(compressed, 1) > 100 ||
    !names.has("xl/workbook.xml") ||
    !names.has("[Content_Types].xml")
  )
    fail("حجم Excel بعد الفك كبير أو ليس ملف عمل قياسيًا");
}
async function parseExcel(
  bytes: Buffer,
  selected: string | undefined,
  headerRow: number,
): Promise<ParsedTable> {
  inspectCommercialXlsxZip(bytes);
  const workbook = new ExcelJS.Workbook();
  try {
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    for (const item of Object.values(zip.files))
      if (!item.dir && /\.(xml|rels)$/i.test(item.name)) {
        const xml = await item.async("string");
        if (/<!DOCTYPE|<!ENTITY|TargetMode\s*=\s*["']External/i.test(xml))
          fail("Excel يحتوي تعريفات أو روابط خارجية غير مدعومة");
      }
    await workbook.xlsx.load(bytes as any);
  } catch (error) {
    if (error instanceof CommercialImportError) throw error;
    fail("تعذر قراءة Excel؛ الملف تالف أو غير مدعوم");
  }
  if (!workbook.worksheets.length || workbook.worksheets.length > 20)
    fail("عدد أوراق Excel غير مدعوم (1 إلى 20)");
  const candidate = selected
    ? workbook.getWorksheet(selected)
    : workbook.worksheets[0];
  if (!candidate || candidate.state !== "visible")
    throw new CommercialImportError("اختر ورقة عمل مرئية موجودة");
  const sheet = candidate;
  if (
    sheet.rowCount > LIMITS.rows + headerRow ||
    sheet.columnCount > LIMITS.columns
  )
    fail("ورقة العمل تتجاوز 500 صف بيانات أو 32 عمودًا؛ قسّمها صراحة");
  if (Object.keys((sheet.model as any).merges || []).length)
    fail("فك دمج خلايا ورقة الاستيراد أولًا؛ الخلايا المدمجة غامضة");
  const errors: ImportIssue[] = [];
  const getCells = (rowNumber: number) => {
    const result: (string | number | null)[] = [];
    for (let col = 1; col <= sheet.columnCount; col++) {
      const cell = sheet.getCell(rowNumber, col),
        value = cell.value;
      if (
        cell.type === ExcelJS.ValueType.Formula ||
        (value &&
          typeof value === "object" &&
          ("formula" in value || "sharedFormula" in value))
      ) {
        errors.push({
          row: rowNumber,
          column: col,
          code: "formula",
          message: "الصيغ الحسابية غير مسموحة؛ حوّل الخلية إلى قيمة صريحة",
        });
        result.push(null);
      } else if (value === null || value === undefined) result.push(null);
      else if (typeof value === "string" || typeof value === "number") {
        if (typeof value === "string" && value.length > 500) {
          errors.push({
            row: rowNumber,
            column: col,
            code: "cell_limit",
            message: "نص الخلية طويل جدًا",
          });
          result.push(null);
        } else result.push(value);
      } else {
        errors.push({
          row: rowNumber,
          column: col,
          code: "cell_type",
          message:
            "الخلية تحتوي تاريخًا أو رابطًا أو نوعًا غير نص/رقم؛ حوّلها لقيمة صريحة",
        });
        result.push(null);
      }
    }
    return result;
  };
  // Reject formulas anywhere in the selected table, including skipped title rows.
  for (let i = 1; i < headerRow; i++) getCells(i);
  const columns = getCells(headerRow).map((v, i) =>
    String(v ?? `عمود ${i + 1}`),
  );
  const rawRows: CommercialRawRow[] = [];
  for (let row = headerRow + 1; row <= sheet.rowCount; row++) {
    const cells = getCells(row);
    if (cells.some((v) => v !== null && String(v).trim() !== ""))
      rawRows.push({ rowNumber: row, cells });
  }
  return {
    sheets: workbook.worksheets
      .filter((w) => w.state === "visible")
      .map((w) => w.name),
    sheetName: sheet.name,
    columns,
    rawRows,
    errors,
  };
}
async function parsePdf(
  bytes: Buffer,
  selected: string | undefined,
  headerRow: number,
): Promise<ParsedTable> {
  if (selected && selected !== "PDF") fail("PDF لا يحتوي أوراق Excel");
  let lines: string[] = [];
  try {
    lines = await extractPdfTextLines(bytes);
  } catch {
    fail(
      "تعذر استخراج جدول PDF نصي موثوق؛ الملف تالف أو ممسوح ضوئيًا أو كبير أو محمي. استخدم Excel أو الإدخال اليدوي",
    );
  }
  if (lines.length < 2 || lines.length > LIMITS.rows + headerRow)
    fail(
      "لا يمكن استخراج جدول PDF موثوق (ممـسوح ضوئيًا أو يتجاوز 500 صف)؛ استخدم Excel أو الإدخال اليدوي",
    );
  const split = (line: string) => {
    const pipe = line.includes("|");
    return (
      pipe
        ? line.replace(/^\|\s*|\s*\|$/g, "").split("|")
        : line.split(/\t+| {2,}/)
    ).map((v) => v.trim());
  };
  const columns = split(lines[headerRow - 1] || "");
  if (columns.length < 4 || columns.length > LIMITS.columns)
    fail(
      "PDF لا يحتوي حدود أعمدة نصية واضحة؛ لا يمكن الاستخراج بثقة. استخدم Excel أو الإدخال اليدوي",
    );
  const errors: ImportIssue[] = [],
    rawRows: CommercialRawRow[] = [];
  for (let i = headerRow; i < lines.length; i++) {
    if (/^[-+|\s]+$/.test(lines[i])) continue;
    const cells = split(lines[i]);
    if (cells.length !== columns.length || cells.some((v) => v.length > 500))
      errors.push({
        row: i + 1,
        code: "pdf_columns",
        message: "عدد أعمدة صف PDF غير مطابق؛ لا تؤكد صفًا غامضًا",
      });
    rawRows.push({ rowNumber: i + 1, cells });
  }
  return { sheets: ["PDF"], sheetName: "PDF", columns, rawRows, errors };
}

/** Portable PDF.js text-layer parsing. Separate worker prevents malformed PDFs blocking the API event loop. */
async function extractPdfTextLines(bytes: Buffer): Promise<string[]> {
  const require = createRequire(import.meta.url);
  const moduleUrl = pathToFileURL(
    require.resolve("pdfjs-dist/legacy/build/pdf.mjs"),
  ).href;
  return new Promise((resolve, reject) => {
    const worker = new Worker(PDF_TEXT_WORKER, {
      eval: true,
      workerData: { bytes: new Uint8Array(bytes), moduleUrl },
      resourceLimits: {
        maxOldGenerationSizeMb: 160,
        maxYoungGenerationSizeMb: 24,
      },
    });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error("PDF timeout"));
    }, 8000);
    const cleanup = () => {
      clearTimeout(timer);
      void worker.terminate();
    };
    worker.once("message", (message) => {
      cleanup();
      if (!Array.isArray(message.lines) || message.error)
        reject(new Error("PDF extraction failed"));
      else resolve(message.lines);
    });
    worker.once("error", (error) => {
      cleanup();
      reject(error);
    });
    worker.once("exit", (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(new Error("PDF worker stopped"));
      }
    });
  });
}
const PDF_TEXT_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const { getDocument } = await import(workerData.moduleUrl);
  const loading = getDocument({data:workerData.bytes, isEvalSupported:false, useWorkerFetch:false, disableFontFace:true, useSystemFonts:false, disableAutoFetch:true, verbosity:0});
  let doc;
  try {
    doc = await loading.promise;
    if (doc.numPages > 20) throw new Error('pages');
    const lines=[]; let total=0;
    for(let p=1;p<=doc.numPages;p++) {
      const page=await doc.getPage(p);
      const content=await page.getTextContent({disableNormalization:false});
      if(content.items.length>20000) throw new Error('items');
      const rows=[];
      for(const item of content.items) {
        if(!('str' in item)||!item.str.trim()) continue;
        total+=item.str.length; if(total>1000000) throw new Error('text');
        const x=item.transform[4], y=item.transform[5];
        let row=rows.find(r=>Math.abs(r.y-y)<=Math.max(1, Math.min(3,item.height*0.2)));
        if(!row){row={y,items:[]};rows.push(row);}
        row.items.push({x,width:item.width,height:item.height,str:item.str});
      }
      rows.sort((a,b)=>b.y-a.y);
      for(const row of rows) {
        row.items.sort((a,b)=>a.x-b.x); let text='',right=null;
        for(const item of row.items){
          if(right!==null){ const gap=item.x-right; text+=gap>Math.max(5,item.height*0.8)?'  ':gap>1?' ':''; }
          text+=item.str; right=item.x+item.width;
        }
        text=text.normalize('NFKC').replace(/[\\u200e\\u200f\\u061c]/g,'').trim();
        if(text) lines.push(text);
        if(lines.length>530) throw new Error('rows');
      }
      page.cleanup();
    }
    parentPort.postMessage({lines});
  } finally { await loading.destroy(); }
})().catch(()=>parentPort.postMessage({error:true}));
`;
