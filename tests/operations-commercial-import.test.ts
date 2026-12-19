import { describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { createHash } from "node:crypto";
import {
  parseCommercialImportBuffer,
  previewCommercialImport,
  inspectCommercialXlsxZip,
  XLSX_IMPORT_MIME,
  type VerifiedCommercialImportFile,
} from "../server/operations-commercial-import";
import {
  importQuantityToPairs,
  validateStockReceiveLines,
  reviewCommercialImportRows,
  reviewCustomerImportRows,
  suggestCommercialImportMapping,
  assertStockReceiveResponse,
  type CommercialImportRequest,
  type StockReceiveLine,
} from "../shared/operations-commercial-import";

const actor = {
  id: 7,
  name: "Warehouse test",
  role: "user",
  department: "warehouse",
  isActive: 1,
};
const fileKey = "private/operations/7/synthetic.xlsx";
const request: CommercialImportRequest = { key: fileKey, mode: "stock" };
const headers = [
  "name",
  "size",
  "color",
  "color number",
  "barcode",
  "grade",
  "dozens",
  "pairs",
];
const data = ["Socks", "M", "white", "01", "", "first", "1.5", 2];
async function excel(
  rows: any[][],
  columns = headers,
  mutate?: (w: ExcelJS.Workbook) => void,
) {
  const workbook = new ExcelJS.Workbook();
  workbook.created = new Date("2026-01-01T00:00:00Z");
  workbook.modified = workbook.created;
  const sheet = workbook.addWorksheet("Stock");
  sheet.addRow(columns);
  rows.forEach((row) => sheet.addRow(row));
  mutate?.(workbook);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
function source(
  bytes: Buffer,
  override: Partial<VerifiedCommercialImportFile> = {},
): VerifiedCommercialImportFile {
  return {
    key: fileKey,
    ownerId: 7,
    name: "synthetic.xlsx",
    mime: XLSX_IMPORT_MIME,
    size: bytes.length,
    bytes,
    ...override,
  };
}
// Generate a real, local PDF with a valid xref table and text layer. No external fixture or data.
function pdf(lines: string[]): Buffer {
  const safe = (s: string) => s.replace(/([\\()])/g, "\\$1");
  const stream = `BT /F1 9 Tf 40 790 Td 14 TL ${lines.map((line, i) => `${i ? "T* " : ""}(${safe(line)}) Tj`).join("\n")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 900 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let out = "%PDF-1.4\n",
    offsets = [0];
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const start = Buffer.byteLength(out);
  out += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(out);
}

// Type0 font + explicit ToUnicode CMap, so this is a real Unicode text-layer PDF, not mocked extraction.
function unicodePdf(table: string[][]): Buffer {
  const all = [...new Set(table.flat().join("").split(""))];
  const hex = (v: string) => v.charCodeAt(0).toString(16).padStart(4, "0");
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Unicode def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange ${all.length} beginbfchar ${all.map((c) => `<${hex(c)}> <${hex(c)}>`).join(" ")} endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`;
  // A PDF draws glyphs left-to-right; Arabic glyph sequence must be visual RTL, unlike ToUnicode logical input.
  const visual = (cell: string) =>
    /[\u0621-\u064a]/.test(cell) ? [...cell].reverse().join("") : cell;
  const stream = table
    .map((row, i) =>
      row
        .map(
          (cell, j) =>
            `BT /F1 10 Tf 1 0 0 1 ${40 + j * 130} ${780 - i * 24} Tm <${visual(cell).split("").map(hex).join("")}> Tj ET`,
        )
        .join("\n"),
    )
    .join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1200 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /DejaVuSans /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /DejaVuSans /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 600 >>",
    `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const start = Buffer.byteLength(out);
  out += `xref\n0 8\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(out);
}

describe("exact reviewed stock quantities", () => {
  it.each([
    ["0", "pairs", 0],
    ["١٢", "pairs", 12],
    ["۱٫۵", "dozens", 18],
    ["0.25", "dozens", 3],
    ["1.5", "dozens", 18],
    ["100", "pairs", 100],
  ])("converts %s %s exactly", (v, u, expected) =>
    expect(importQuantityToPairs(v, u as "pairs" | "dozens")).toBe(expected),
  );
  it.each([
    "",
    "-1",
    "1,000",
    "1e3",
    "=12*3",
    "1/2",
    "Infinity",
    "NaN",
    "2147483648",
    "１２",
  ])("rejects ambiguous/invalid pairs %s", (value) =>
    expect(() => importQuantityToPairs(value, "pairs")).toThrow(),
  );
  it.each(["0.1", "0.01", "0.333333", "0.000001"])(
    "never rounds dozen fractions %s",
    (value) => expect(() => importQuantityToPairs(value, "dozens")).toThrow(),
  );
  it("zero registers a catalog line and duplicate identities cannot be silently added", () => {
    const line = {
      name: "Socks",
      size: "M",
      color: "white",
      grade: "first",
      pairs: 0,
    };
    expect(validateStockReceiveLines([line])[0].pairs).toBe(0);
    expect(() => validateStockReceiveLines([line, line])).toThrow(/مكرر/);
    expect(() =>
      validateStockReceiveLines([{ ...line, size: "invented" }]),
    ).toThrow(/مقاس/);
    expect(() =>
      validateStockReceiveLines([{ ...line, name: "<script>" }]),
    ).toThrow();
    expect(() =>
      validateStockReceiveLines([{ ...line, name: "=HYPERLINK(abc)" }]),
    ).toThrow();
  });
  it("will not guess a generic quantity without unit and will not select duplicate headings", () => {
    const mapping = suggestCommercialImportMapping([
      "name",
      "size",
      "color",
      "grade",
      "quantity",
    ]);
    expect(
      reviewCommercialImportRows(
        [{ rowNumber: 2, cells: ["Socks", "M", "red", "first", 12] }],
        mapping,
        5,
      ).errors.some((e) => e.code === "unit_required"),
    ).toBe(true);
    expect(
      suggestCommercialImportMapping(["name", "name", "pairs"]).name,
    ).toBeUndefined();
  });
});

describe("real XLSX parsing and private provenance", () => {
  it("parses real Excel, exact dozens+pair quantities, optional barcode and zero catalog rows", async () => {
    const bytes = await excel([
      data,
      ["Zero", "S", "black", "02", "", "second", 0, 0],
    ]);
    const preview = await parseCommercialImportBuffer(source(bytes), request);
    expect(preview.errors).toEqual([]);
    expect(preview.rows[0].line?.pairs).toBe(20);
    expect(preview.rows[1].line?.pairs).toBe(0);
    expect(preview.rows[0].line?.barcode).toBeUndefined();
    expect(preview.source.contentHash).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    expect(preview.rawRows[0].rowNumber).toBe(2);
    const renamed = "private/operations/7/renamed.xlsx";
    const again = await parseCommercialImportBuffer(
      source(bytes, {
        key: renamed,
        name: "renamed.xlsx",
        mime: "application/octet-stream",
      }),
      { ...request, key: renamed },
    );
    expect(again.source.sourceKey).toBe(preview.source.sourceKey);
  });
  it("blocks duplicate reviewed rows and unsafe content, never evaluates formulas or trusts cached results", async () => {
    const bytes = await excel([
      data,
      data,
      ["=cmd", "M", "blue", "", "", "first", 1, 0],
      [
        "Formula",
        "S",
        "red",
        "",
        "",
        "first",
        0,
        { formula: "1+1", result: 2 },
      ],
    ]);
    const preview = await parseCommercialImportBuffer(source(bytes), request);
    expect(preview.errors.some((e) => e.code === "formula")).toBe(true);
    expect(preview.rows[1].errors[0].message).toMatch(/مكرر/);
    expect(preview.rows[2].errors.length).toBeGreaterThan(0);
    expect(preview.rawRows[3].cells[7]).toBeNull();
  });
  it("supports selected worksheets and explicit heading rows without guessing", async () => {
    const bytes = await excel([data], headers, (w) => {
      const s = w.addWorksheet("Other");
      s.addRow(["Report title"]);
      s.addRow(headers);
      s.addRow(data);
    });
    const result = await parseCommercialImportBuffer(source(bytes), {
      ...request,
      sheetName: "Other",
      headerRow: 2,
    });
    expect(result.sheets).toEqual(["Stock", "Other"]);
    expect(result.rawRows[0].rowNumber).toBe(3);
    expect(result.errors).toEqual([]);
    await expect(
      parseCommercialImportBuffer(source(bytes), {
        ...request,
        sheetName: "missing",
      }),
    ).rejects.toThrow();
  });
  it("rejects merged cells, oversized rows/columns, hyperlinks and random bytes", async () => {
    const merged = await excel([data], headers, (w) =>
      w.worksheets[0].mergeCells("A2:B2"),
    );
    await expect(
      parseCommercialImportBuffer(source(merged), request),
    ).rejects.toThrow(/دمج/);
    const oversized = await excel(Array.from({ length: 501 }, () => data));
    await expect(
      parseCommercialImportBuffer(source(oversized), request),
    ).rejects.toThrow(/500/);
    const columns = await excel([Array(33).fill("x")], Array(33).fill("c"));
    await expect(
      parseCommercialImportBuffer(source(columns), request),
    ).rejects.toThrow(/32/);
    const linked = await excel([data], headers, (w) => {
      w.worksheets[0].getCell("A2").value = {
        text: "Socks",
        hyperlink: "https://example.invalid",
      };
    });
    await expect(
      parseCommercialImportBuffer(source(linked), request),
    ).rejects.toThrow(/روابط/);
    await expect(
      parseCommercialImportBuffer(
        source(Buffer.from("random bytes not a spreadsheet")),
        request,
      ),
    ).rejects.toThrow(/Excel/);
  });
  it("rejects ZIP bombs, fake archives and external entities before workbook evaluation", async () => {
    expect(() => inspectCommercialXlsxZip(Buffer.from("not a zip"))).toThrow();
    const bomb = new JSZip();
    bomb.file("[Content_Types].xml", "x");
    bomb.file("xl/workbook.xml", "x");
    bomb.file("xl/worksheets/sheet1.xml", "a".repeat(2 * 1024 * 1024));
    const bytes = await bomb.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
    });
    await expect(
      parseCommercialImportBuffer(source(bytes), request),
    ).rejects.toThrow(/ضغط|حجم/);
    const normal = await excel([data]);
    const modified = await JSZip.loadAsync(normal);
    modified.file(
      "xl/workbook.xml",
      `<!DOCTYPE foo [<!ENTITY x SYSTEM "file:///etc/passwd">]><x>&x;</x>`,
    );
    const entity = await modified.generateAsync({ type: "nodebuffer" });
    await expect(
      parseCommercialImportBuffer(source(entity), request),
    ).rejects.toThrow(/تعريفات/);
  });
  it("checks active authorized actor, exact ownership, metadata size and private keys before parsing", async () => {
    const bytes = await excel([data]);
    const loader = vi.fn(async () => source(bytes));
    await expect(
      previewCommercialImport({ ...actor, department: "sales" }, request, {
        loadPrivateFile: loader,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(loader).not.toHaveBeenCalled();
    await expect(
      previewCommercialImport(actor, request, {
        loadPrivateFile: async () => source(bytes, { ownerId: 8 }),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      previewCommercialImport(actor, request, {
        loadPrivateFile: async () => null,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      previewCommercialImport(
        actor,
        { ...request, key: "https://example.invalid/file.xlsx" },
        { loadPrivateFile: loader },
      ),
    ).rejects.toThrow();
    await expect(
      parseCommercialImportBuffer(source(bytes, { size: 1 }), request),
    ).rejects.toThrow(/حجم/);
    await expect(
      previewCommercialImport({ ...actor, isActive: 0 }, request, {
        loadPrivateFile: loader,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      (
        await previewCommercialImport(actor, request, {
          loadPrivateFile: loader,
        })
      ).rows.length,
    ).toBe(1);
  });
});

describe("actual text-based PDF table extraction", () => {
  it("extracts Unicode Arabic text-layer headings and values from a real PDF", async () => {
    const bytes = unicodePdf([
      ["المنتج", "المقاس", "اللون", "النخب", "أزواج"],
      ["جوارب", "M", "أبيض", "أول", "١٢"],
    ]);
    const preview = await parseCommercialImportBuffer(
      source(bytes, { name: "arabic.pdf", mime: "application/pdf" }),
      request,
    );
    expect(preview.columns).toEqual([
      "المنتج",
      "المقاس",
      "اللون",
      "النخب",
      "أزواج",
    ]);
    expect(preview.errors).toEqual([]);
    expect(preview.rows[0].line).toMatchObject({
      name: "جوارب",
      size: "M",
      color: "أبيض",
      grade: "first",
      pairs: 12,
    });
  });
  it("extracts real text PDF table, no OCR and no synthetic success", async () => {
    const bytes = pdf([
      "name | size | color | grade | dozens | pairs",
      "Socks | M | white | first | 1.5 | 2",
      "Zero | S | black | second | 0 | 0",
    ]);
    const file = source(bytes, {
      name: "synthetic.pdf",
      mime: "application/pdf",
    });
    const preview = await parseCommercialImportBuffer(file, request);
    expect(preview.format).toBe("pdf");
    expect(preview.errors).toEqual([]);
    expect(preview.rows.map((row) => row.line?.pairs)).toEqual([20, 0]);
  });
  it("handles layout-separated real table columns and rejects mismatched rows", async () => {
    const bytes = pdf([
      "name       size   color    grade   pairs",
      "Socks      M      white    first   12",
      "Bad | M | red",
    ]);
    const preview = await parseCommercialImportBuffer(
      source(bytes, { name: "table.pdf", mime: "application/pdf" }),
      request,
    );
    expect(preview.errors.some((e) => e.code === "pdf_columns")).toBe(true);
  });
  it("clearly rejects scanned/image-only, unstructured and invalid PDF files", async () => {
    for (const bytes of [
      pdf([]),
      pdf([
        "This is a paragraph without reliable table columns.",
        "Another sentence.",
      ]),
      Buffer.from("%PDF-1.4\nrandom broken content"),
    ]) {
      await expect(
        parseCommercialImportBuffer(
          source(bytes, { name: "unsupported.pdf", mime: "application/pdf" }),
          request,
        ),
      ).rejects.toThrow(/موثوق|واضحة|استخراج/);
    }
  });
});

describe("customer review imports do not bypass activation requirements", () => {
  it("maps real Arabic Excel headings and preserves Arabic customer values", async () => {
    const bytes = await excel(
      [["متجر السلطان", "أحمد", "0500012345", "ح-١"]],
      ["اسم العميل", "الشخص المسؤول", "رقم التواصل", "كود الحساب"],
    );
    const preview = await parseCommercialImportBuffer(source(bytes), {
      ...request,
      mode: "customers",
    });
    expect(preview.errors).toEqual([]);
    expect(preview.customerRows?.[0].customer).toMatchObject({
      name: "متجر السلطان",
      responsible: "أحمد",
      phone: "0500012345",
      accountCode: "ح-١",
    });
  });
  it("extracts a customer file with provenance account code, preserves phone leading zero, and lists missing documents", async () => {
    const bytes = await excel(
      [["Shop", "Ali", "0500000000", "CR-001", "", "", "", "", "ACC-7"]],
      [
        "customer name",
        "responsible",
        "phone",
        "commercial registration",
        "tax number",
        "national address",
        "shop license",
        "email",
        "account code",
      ],
    );
    const preview = await parseCommercialImportBuffer(source(bytes), {
      ...request,
      mode: "customers",
    });
    expect(preview.errors).toEqual([]);
    expect(preview.rows).toEqual([]);
    expect(preview.customerRows?.[0].customer).toMatchObject({
      name: "Shop",
      phone: "0500000000",
      accountCode: "ACC-7",
    });
    expect(preview.customerRows?.[0].missingFields).toContain("taxNumber");
    expect(preview.customerRows?.[0].missingFields).toContain(
      "مستند السجل التجاري",
    );
    expect(preview.customerRows?.[0].customer).not.toHaveProperty("documents");
  });
  it("extracts customers from real PDF and does not invent nonpresent fields", async () => {
    const bytes = pdf([
      "customer name | responsible | phone | account code",
      "Shop | Ali | 0500000000 | AC-1",
    ]);
    const preview = await parseCommercialImportBuffer(
      source(bytes, { name: "customers.pdf", mime: "application/pdf" }),
      { ...request, mode: "customers" },
    );
    expect(preview.errors).toEqual([]);
    expect(preview.customerRows?.[0].customer?.name).toBe("Shop");
    expect(preview.customerRows?.[0].customer?.taxNumber).toBeUndefined();
  });
  it("rejects duplicate customers, invalid email and injected strings; missing non-name fields remain explicit review gaps", () => {
    const reviewed = reviewCustomerImportRows(
      [
        { rowNumber: 2, cells: ["Shop", "1", "bad-email"] },
        { rowNumber: 3, cells: ["Shop", "1", ""] },
        { rowNumber: 4, cells: ["=cmd", "2", ""] },
      ],
      { name: 0, commercialRegistration: 1, email: 2 },
      3,
    );
    expect(reviewed.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining([
        "email",
        "duplicate_customer",
        "invalid_customer",
      ]),
    );
  });
  it("requires explicit text review of numeric identifiers rather than guessing lost leading zeroes", () => {
    const result = reviewCustomerImportRows(
      [{ rowNumber: 2, cells: ["Shop", 500123456] }],
      { name: 0, phone: 1 },
      2,
    );
    expect(result.errors[0].message).toMatch(/الأصفار/);
    expect(result.customerRows[0].customer?.phone).toBeUndefined();
  });
});

describe("receipt completeness guard", () => {
  const line: StockReceiveLine = {
    name: "Socks",
    size: "M",
    color: "white",
    grade: "first",
    pairs: 0,
  };
  it.each([
    undefined,
    null,
    false,
    {},
    { record: { id: "x", kind: "stock_entry" }, idempotent: false },
  ])("rejects partial server response %j", (result) => {
    expect(() =>
      assertStockReceiveResponse(result, {
        key: "test",
        data: { lines: [line] },
      }),
    ).toThrow(/تأكيد/);
  });
  it("accepts complete signed catalog-only receipt without inventing stock movement", () => {
    const record = {
      id: "op-1-1",
      kind: "stock_entry",
      status: "received",
      version: 1,
      data: { signature: "signed", lines: [{ ...line, barcode: "SC-1" }] },
    };
    const result = {
      record,
      idempotent: false,
      snapshot: {
        revision: 1,
        records: [record],
        events: [{ key: "test", recordId: record.id, action: "stock.receive" }],
        movements: [],
      },
    };
    expect(() =>
      assertStockReceiveResponse(result, {
        key: "test",
        data: { lines: [line] },
      }),
    ).not.toThrow();
    const incomplete = structuredClone(result);
    incomplete.record.data.lines[0].pairs = 12;
    expect(() =>
      assertStockReceiveResponse(incomplete, {
        key: "test",
        data: { lines: [line] },
      }),
    ).toThrow();
  });
  it("requires the positive receipt movement, and forbids a fake zero movement", () => {
    const positive = { ...line, pairs: 12, barcode: "SC-1" };
    const record = {
      id: "op-1-1",
      kind: "stock_entry",
      status: "received",
      version: 1,
      data: { signature: "signed", lines: [positive] },
    };
    const result = {
      record,
      idempotent: false,
      snapshot: {
        revision: 1,
        records: [record],
        events: [{ key: "test", recordId: record.id, action: "stock.receive" }],
        movements: [] as any[],
      },
    };
    expect(() =>
      assertStockReceiveResponse(result, {
        key: "test",
        data: { lines: [{ ...line, pairs: 12 }] },
      }),
    ).toThrow();
    result.snapshot.movements.push({
      recordId: record.id,
      barcode: "SC-1",
      grade: "first",
      type: "in",
      pairs: 12,
    });
    expect(() =>
      assertStockReceiveResponse(result, {
        key: "test",
        data: { lines: [{ ...line, pairs: 12 }] },
      }),
    ).not.toThrow();
    result.record.data.lines[0].pairs = 0;
    result.snapshot.movements[0].pairs = 0;
    expect(() =>
      assertStockReceiveResponse(result, {
        key: "test",
        data: { lines: [line] },
      }),
    ).toThrow();
  });
});
