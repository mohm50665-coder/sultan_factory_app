import { displayText } from "@/lib/i18n/display-store";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import * as DocumentPicker from "expo-document-picker";
import { getLocalSessionId } from "@/lib/local-session";
import { operationsCall, uploadOperationsFile } from "@/lib/operations-client";
import { ORDER_SIZE_OPTIONS } from "@/shared/operations-order-input";
import { pairsText, type OpCommand } from "@/shared/operations-model";
import {
  COMMERCIAL_IMPORT_FIELDS,
  CUSTOMER_IMPORT_FIELDS,
  COMMERCIAL_IMPORT_LIMITS,
  reviewCommercialImportRows,
  reviewCustomerImportRows,
  validateStockReceiveLines,
  importQuantityToPairs,
  assertStockReceiveResponse,
  type CommercialImportPreview,
  type CommercialImportMapping,
  type CommercialImportRequest,
  type CommercialRawRow,
  type StockReceiveLine,
  type CustomerImportLine,
} from "@/shared/operations-commercial-import";
import {
  Button,
  Card,
  Empty,
  Field,
  Notice,
  Row,
  Select,
  Signature,
} from "../operations-ui";
import {
  Check,
  gradeName,
  stockVariants,
  styles,
  useCommercialActor,
  useCommercialSession,
  type PanelProps,
} from "./common";

const XLSX =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const fieldLabels: Record<string, string> = {
  name: "الاسم",
  size: "المقاس",
  color: "اللون",
  colorNumber: "رقم اللون",
  barcode: "الباركود (اختياري)",
  grade: "النخب",
  pairs: "أزواج",
  dozens: "درازن",
  quantity: "الكمية",
  unit: "الوحدة",
  responsible: "الشخص المسؤول",
  phone: "الهاتف",
  commercialRegistration: "السجل التجاري",
  taxNumber: "الرقم الضريبي",
  nationalAddress: "العنوان الوطني",
  shopLicense: "رخصة المحل",
  email: "البريد الإلكتروني",
  accountCode: "كود الحساب الأصلي",
};
const newKey = () =>
  `warehouse-${Date.now()}-${Math.random().toString(36).slice(2)}`;
type ManualRow = {
  name: string;
  size: string;
  color: string;
  colorNumber: string;
  barcode: string;
  grade: "first" | "second";
  pairsInput: string;
  dozensInput: string;
};
const blankRow = (): ManualRow => ({
  name: "",
  size: "",
  color: "",
  colorNumber: "",
  barcode: "",
  grade: "first",
  pairsInput: "0",
  dozensInput: "0",
});

/** A keyed editor immediately clears pending file, values and signatures on any account/session change. */
export function WarehouseStockPanel(props: PanelProps) {
  const session = useCommercialSession();
  return <WarehouseStockEditor key={session} {...props} session={session} />;
}
function WarehouseStockEditor({
  snapshot,
  run,
  busy,
  session,
}: PanelProps & { session: string }) {
  const actor = useCommercialActor(snapshot);
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<ManualRow[]>([blankRow()]);
  const [signature, setSignature] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [localBusy, setLocalBusy] = useState(false);
  const key = useRef(newKey()),
    lock = useRef(false),
    alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  const change = (next: ManualRow[]) => {
    if (lock.current || busy) return;
    key.current = newKey();
    setSignature("");
    setReviewed(false);
    setMessage("");
    setRows(next);
  };
  let lines: StockReceiveLine[] = [],
    validation = "";
  try {
    lines = validateStockReceiveLines(
      rows.map(({ pairsInput, dozensInput, ...row }) => ({
        ...row,
        pairs:
          importQuantityToPairs(pairsInput, "pairs") +
          importQuantityToPairs(dozensInput, "dozens"),
      })),
    );
  } catch (e) {
    validation = e instanceof Error ? e.message : "راجع الصفوف";
  }
  const save = async () => {
    if (
      !actor.warehouse ||
      !reviewed ||
      !signature ||
      validation ||
      busy ||
      lock.current
    )
      return;
    lock.current = true;
    setLocalBusy(true);
    setError("");
    setMessage("");
    const token = await getLocalSessionId();
    try {
      if (!alive.current || !actor.user || !session) return;
      const command: OpCommand = {
        key: key.current,
        action: "stock.receive",
        data: {
          lines,
          signature,
          reviewed: true,
          confirm: true,
          source: "manual",
          attachments: [],
        },
      };
      const result = await run(command);
      if (!alive.current || token !== (await getLocalSessionId())) return;
      assertStockReceiveResponse(result, { key: command.key, data: { lines } });
      setRows([blankRow()]);
      setSignature("");
      setReviewed(false);
      key.current = newKey();
      setMessage(
        result.idempotent
          ? "هذا الإدخال مؤكد مسبقًا؛ لم تتكرر حركة المخزون."
          : "تم تأكيد استلام المخزون وحفظ الباركود من الخادم.",
      );
    } catch (e) {
      if (alive.current)
        setError(e instanceof Error ? e.message : "تعذر تأكيد الاستلام");
    } finally {
      lock.current = false;
      if (alive.current) setLocalBusy(false);
    }
  };
  const variants = stockVariants(snapshot).filter((v) =>
    `${v.name} ${v.size} ${v.color} ${v.colorNumber || ""} ${v.barcode} ${displayText(v.name)} ${displayText(v.size)} ${displayText(v.color)}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <View style={styles.stack}>
      <Card title="أرصدة المستودع الفعلية">
        <Text style={styles.meta}>
          الأرصدة من صافي الحركات المسجلة، مع أصناف الدليل ذات الرصيد صفر. العرض
          للبائع للقراءة فقط؛ لا تعديل ولا تصفير للأرصدة القديمة.
        </Text>
        <Field
          label="بحث المنتج / المقاس / اللون / الباركود"
          value={query}
          onChange={setQuery}
        />
        {!variants.length ? (
          <Empty text="لا توجد أصناف مطابقة متاحة في اللقطة الحالية." />
        ) : (
          variants.map((v, index) => (
            <View style={styles.item} key={`${v.barcode}-${v.grade}-${index}`}>
              <Text style={styles.title}>
                {v.name} • {v.size} • {v.color}
                {v.colorNumber ? ` (${v.colorNumber})` : ""}
              </Text>
              <Text style={styles.text}>
                {gradeName(v.grade)} • {pairsText(v.pairs)} • {v.pairs} زوج
              </Text>
              <Text style={styles.meta}>
                الباركود: {v.barcode || "يُولّد عند أول حفظ معتمد"}
              </Text>
              {v.pairs < 0 ? (
                <Notice
                  text="رصيد سالب مسجل؛ يحتاج مراجعة الحركات ولا يُخفى بصفر افتراضي."
                  tone="warning"
                />
              ) : null}
            </View>
          ))
        )}
      </Card>
      {actor.warehouse ? (
        <>
          <Card title="إدخال مخزون / تسجيل أصناف يدويًا">
            <Notice text="إضافة فقط دون استبدال أو تصفير. الكمية صفر تسجل الصنف دون حركة وهمية. اترك الباركود فارغًا للتوليد الآلي أو أدخل باركود صنف معتمد مطابق فقط." />
            {rows.map((row, index) => (
              <View style={styles.item} key={index}>
                <Text style={styles.title}>الصنف {index + 1}</Text>
                <Row>
                  {(["name", "color", "colorNumber", "barcode"] as const).map(
                    (field) => (
                      <Field
                        key={field}
                        label={fieldLabels[field]}
                        value={row[field]}
                        onChange={(value) =>
                          change(
                            rows.map((r, i) =>
                              i === index ? { ...r, [field]: value } : r,
                            ),
                          )
                        }
                      />
                    ),
                  )}
                  <Select
                    label="المقاس"
                    value={row.size}
                    onChange={(size) =>
                      change(
                        rows.map((r, i) => (i === index ? { ...r, size } : r)),
                      )
                    }
                    options={[
                      { label: "اختر المقاس", value: "" },
                      ...ORDER_SIZE_OPTIONS.map((value) => ({
                        label: value,
                        value,
                      })),
                    ]}
                  />
                  <Select
                    label="النخب"
                    value={row.grade}
                    onChange={(grade) =>
                      change(
                        rows.map((r, i) =>
                          i === index
                            ? { ...r, grade: grade as "first" | "second" }
                            : r,
                        ),
                      )
                    }
                    options={[
                      { label: "نخب أول", value: "first" },
                      { label: "نخب ثانٍ", value: "second" },
                    ]}
                  />
                  <Field
                    label="درازن — صريح"
                    value={row.dozensInput}
                    keyboardType="decimal-pad"
                    onChange={(dozensInput) =>
                      change(
                        rows.map((r, i) =>
                          i === index ? { ...r, dozensInput } : r,
                        ),
                      )
                    }
                  />
                  <Field
                    label="أزواج إضافية — صريح"
                    value={row.pairsInput}
                    keyboardType="number-pad"
                    onChange={(pairsInput) =>
                      change(
                        rows.map((r, i) =>
                          i === index ? { ...r, pairsInput } : r,
                        ),
                      )
                    }
                  />
                </Row>
                {rows.length > 1 ? (
                  <Button
                    title={`حذف الصف ${index + 1}`}
                    secondary
                    onPress={() => change(rows.filter((_, i) => i !== index))}
                    disabled={localBusy || busy}
                  />
                ) : null}
              </View>
            ))}
            <Button
              title="إضافة صنف"
              secondary
              onPress={() => change([...rows, blankRow()])}
              disabled={localBusy || busy || rows.length >= 500}
            />
            {validation ? (
              <Text style={styles.meta}>{validation}</Text>
            ) : (
              <Text style={styles.text}>
                المراجعة: {lines.length} صف •{" "}
                {lines.reduce((sum, line) => sum + line.pairs, 0)} زوج. صفوف
                صفر: {lines.filter((l) => l.pairs === 0).length}.
              </Text>
            )}
            <Check
              checked={reviewed}
              onChange={(value) => {
                setReviewed(value);
                setSignature("");
              }}
              label="راجعت أسماء الأصناف والمقاسات والنخب والكميات والوحدات؛ أوافق على الإضافة فقط"
              disabled={!!validation || busy || localBusy}
            />
            {reviewed && !validation ? (
              <>
                <Text style={styles.meta}>
                  التوقيع هو الخطوة الأخيرة؛ أي تغيير يُبطله.
                </Text>
                <Signature
                  key={JSON.stringify(rows)}
                  value={signature}
                  onChange={setSignature}
                />
              </>
            ) : null}
            <Button
              title="توقيع وتأكيد استلام المخزون"
              onPress={save}
              disabled={
                busy || localBusy || !!validation || !reviewed || !signature
              }
            />
            {error ? <Notice text={error} tone="error" /> : null}
            {message ? <Notice text={message} /> : null}
          </Card>
          <ImportFileEditor
            snapshot={snapshot}
            run={run}
            busy={busy}
            mode="stock"
            key={`stock-${session}`}
          />
        </>
      ) : (
        <Notice text="عرض الأرصدة فقط. الاستلام والاستيراد الموقّع متاح للمستودع المخوّل." />
      )}
    </View>
  );
}
export function CustomerImportPanel(props: PanelProps) {
  const session = useCommercialSession();
  const actor = useCommercialActor(props.snapshot);
  return actor.customerWriter ? (
    <ImportFileEditor
      key={`customers-${session}`}
      {...props}
      mode="customers"
    />
  ) : null;
}

function ImportFileEditor({
  snapshot,
  run,
  busy,
  mode,
}: PanelProps & { mode: "stock" | "customers" }) {
  const actor = useCommercialActor(snapshot);
  const [preview, setPreview] = useState<CommercialImportPreview | null>(null);
  const [mapping, setMapping] = useState<CommercialImportMapping>({});
  const [rawRows, setRawRows] = useState<CommercialRawRow[]>([]);
  const [reviewed, setReviewed] = useState(false),
    [signature, setSignature] = useState("");
  const [localBusy, setLocalBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [header, setHeader] = useState("1"),
    [page, setPage] = useState(0);
  const alive = useRef(true),
    lock = useRef(false),
    key = useRef(newKey()),
    requestVersion = useRef(0);
  const canWrite = mode === "stock" ? actor.warehouse : actor.customerWriter;
  useEffect(
    () => () => {
      alive.current = false;
      requestVersion.current++;
    },
    [],
  );
  const invalidate = () => {
    setReviewed(false);
    setSignature("");
    setMessage("");
    key.current = newKey();
  };
  const review = useMemo(
    () =>
      mode === "stock"
        ? reviewCommercialImportRows(
            rawRows,
            mapping,
            preview?.columns.length || 0,
          )
        : reviewCustomerImportRows(
            rawRows,
            mapping,
            preview?.columns.length || 0,
          ),
    [rawRows, mapping, mode, preview?.columns.length],
  );
  const fileErrors =
    preview?.errors.filter((e) =>
      ["formula", "cell_limit", "cell_type", "pdf_columns"].includes(e.code),
    ) || [];
  const errors = [
    ...fileErrors,
    ...review.errors,
    ...(preview && header !== String(preview.headerRow)
      ? [
          {
            code: "stale_header",
            message:
              "تغيّر صف العناوين؛ اضغط إعادة استخراج العناوين قبل المراجعة",
          },
        ]
      : []),
  ];
  const parse = async (request: CommercialImportRequest) => {
    const generation = ++requestVersion.current,
      token = await getLocalSessionId();
    const result = await operationsCall<CommercialImportPreview>(
      "operationsFiles.commercialImportPreview",
      request,
    );
    if (
      !alive.current ||
      generation !== requestVersion.current ||
      token !== (await getLocalSessionId())
    )
      return;
    if (
      !result ||
      result.mode !== mode ||
      result.file?.key !== request.key ||
      !/^[a-f0-9]{64}$/.test(result.source?.contentHash || "") ||
      !result.source?.sourceKey ||
      !Array.isArray(result.rawRows) ||
      !Array.isArray(result.columns) ||
      !Array.isArray(result.errors) ||
      !Array.isArray(result.rows) ||
      !Array.isArray(result.sheets) ||
      (mode === "customers" && !Array.isArray(result.customerRows))
    )
      throw new Error("معاينة غير مكتملة؛ لم يتم قبول الملف أو حفظ أي بيانات");
    setPreview(result);
    setMapping(result.mapping);
    setRawRows(result.rawRows);
    setHeader(String(result.headerRow));
    setPage(0);
    invalidate();
  };
  const choose = async () => {
    if (busy || lock.current || !canWrite) return;
    lock.current = true;
    setLocalBusy(true);
    setError("");
    invalidate();
    const token = await getLocalSessionId();
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: [XLSX, "application/pdf"],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (
        picked.canceled ||
        !alive.current ||
        token !== (await getLocalSessionId())
      )
        return;
      const file = picked.assets[0];
      if (
        !/\.(xlsx|pdf)$/i.test(file.name) ||
        (file.size !== undefined && file.size > COMMERCIAL_IMPORT_LIMITS.bytes)
      )
        throw new Error("اختر .xlsx أو PDF بحد أقصى 10 ميجابايت");
      const response = await fetch(file.uri);
      const blob = await response.blob();
      if (blob.size > COMMERCIAL_IMPORT_LIMITS.bytes)
        throw new Error("حجم الملف يتجاوز 10 ميجابايت");
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject(new Error("تعذرت قراءة الملف المحلي"));
        reader.readAsDataURL(blob);
      });
      if (!alive.current || token !== (await getLocalSessionId())) return;
      const uploaded = await uploadOperationsFile({
        name: file.name,
        mime: /\.xlsx$/i.test(file.name) ? XLSX : "application/pdf",
        base64,
      });
      if (!alive.current || token !== (await getLocalSessionId())) return;
      if (
        !uploaded?.key?.startsWith(`private/operations/${actor.user?.id}/`) ||
        !uploaded.size
      )
        throw new Error("لم يكتمل رفع الملف الخاص؛ لا توجد معاينة مؤكدة");
      setPreview(null);
      setRawRows([]);
      await parse({ key: uploaded.key, mode });
    } catch (e) {
      if (alive.current)
        setError(e instanceof Error ? e.message : "تعذرت معاينة الملف");
    } finally {
      lock.current = false;
      if (alive.current) setLocalBusy(false);
    }
  };
  const reparse = async (sheetName?: string) => {
    if (!preview || busy || lock.current) return;
    lock.current = true;
    setLocalBusy(true);
    setError("");
    invalidate();
    try {
      if (!/^\d+$/.test(header) || Number(header) < 1 || Number(header) > 30)
        throw new Error("حدد صف عناوين صحيحًا من 1 إلى 30");
      await parse({
        key: preview.file.key,
        mode,
        sheetName: sheetName || preview.sheetName,
        headerRow: Number(header),
      });
    } catch (e) {
      if (alive.current)
        setError(e instanceof Error ? e.message : "تعذرت إعادة المعاينة");
    } finally {
      lock.current = false;
      if (alive.current) setLocalBusy(false);
    }
  };
  const save = async () => {
    if (
      !preview ||
      !canWrite ||
      !reviewed ||
      !signature ||
      errors.length ||
      busy ||
      lock.current
    )
      return;
    lock.current = true;
    setLocalBusy(true);
    setError("");
    setMessage("");
    const token = await getLocalSessionId();
    try {
      if (!alive.current) return;
      const shared = {
        signature,
        reviewed: true,
        confirm: true,
        source: preview.source,
      };
      const lines =
        "rows" in review
          ? validateStockReceiveLines(review.rows.map((row) => row.line))
          : [];
      const customers: CustomerImportLine[] =
        "customerRows" in review
          ? review.customerRows.map((row) => row.customer!)
          : [];
      const command: OpCommand = {
        key: key.current,
        action: mode === "stock" ? "stock.receive" : "customer.importBatch",
        data: {
          ...shared,
          ...(mode === "stock"
            ? { lines, attachments: [] }
            : { rows: customers }),
        },
      };
      const result = await run(command);
      if (
        !alive.current ||
        key.current !== command.key ||
        token !== (await getLocalSessionId())
      )
        return;
      if (mode === "stock")
        assertStockReceiveResponse(result, {
          key: command.key,
          data: { lines, source: preview.source },
        });
      else
        assertCustomerImportResponse(
          result,
          customers,
          preview.source.sourceKey,
        );
      setMessage(
        result.idempotent
          ? "الملف مؤكد مسبقًا؛ لم تتكرر الإضافة."
          : mode === "stock"
            ? "تم تأكيد صفوف المخزون المراجعة؛ لم تُستبدل الأرصدة القديمة."
            : "تم حفظ العملاء كمسودات مراجعة فقط؛ استكمل البيانات والمستندات لتفعيل كل عميل.",
      );
      setSignature("");
      setReviewed(false);
      setPreview(null);
      setRawRows([]);
      key.current = newKey();
    } catch (e) {
      if (alive.current)
        setError(e instanceof Error ? e.message : "تعذر تأكيد الملف");
    } finally {
      lock.current = false;
      if (alive.current) setLocalBusy(false);
    }
  };
  const fields =
    mode === "stock" ? COMMERCIAL_IMPORT_FIELDS : CUSTOMER_IMPORT_FIELDS;
  const pageSize = 15,
    visible = rawRows.slice(page * pageSize, (page + 1) * pageSize);
  const disabled = busy || localBusy;
  return (
    <Card
      title={
        mode === "stock"
          ? "استيراد أصناف ومخزون من Excel / PDF"
          : "استيراد منظم للعملاء من Excel / PDF"
      }
    >
      <Notice
        text={
          mode === "stock"
            ? "اختر ملفًا خاصًا، ثم طابق الأعمدة وراجع القيم والأخطاء، ثم وقّع التأكيد. لا استيراد تلقائي ولا حذف أو تصفير. PDF الممسوح ضوئيًا غير مدعوم."
            : "ارفع قائمة العملاء لاستخراجها ومراجعتها. لا يوجد ربط محاسبي مباشر. تُحفظ مسودات غير نشطة؛ ملف المصدر دليل استيراد فقط وليس بديلًا تلقائيًا للمستندات الأربعة."
        }
      />
      <Text style={styles.meta}>
        {mode === "stock"
          ? "أعمدة نموذجية: name | size | color | grade | pairs (أو dozens). المقاس من القائمة؛ النخب first/second. لا وحدة افتراضية."
          : "أعمدة نموذجية: name | responsible | phone | commercialRegistration | taxNumber | nationalAddress | shopLicense | email | accountCode. الاسم إلزامي للمسودة."}
      </Text>
      <Button
        title={
          mode === "stock"
            ? "اختيار ملف المنتجات والمخزون"
            : "اختيار ملف العملاء"
        }
        onPress={choose}
        disabled={disabled}
        icon="upload-file"
      />
      {preview ? (
        <>
          <Text style={styles.title}>
            {preview.file.name} • {preview.format.toUpperCase()} •{" "}
            {rawRows.length} صف
          </Text>
          <Text style={styles.meta}>
            مصدر خاص: {preview.source.sourceKey.slice(0, 35)}… • لا تزال
            المعاينة بلا أثر على السجلات.
          </Text>
          <Row>
            <Select
              label="ورقة الملف"
              value={preview.sheetName}
              onChange={(value) => void reparse(value)}
              options={preview.sheets.map((value) => ({ value, label: value }))}
            />
            <Field
              label="رقم صف العناوين (1–30)"
              value={header}
              onChange={(value) => {
                invalidate();
                setHeader(value);
              }}
            />
            <Button
              title="إعادة استخراج العناوين"
              onPress={() => reparse()}
              disabled={disabled}
              secondary
            />
          </Row>
          <Text style={styles.title}>1. طابق الأعمدة — لا تخمين للوحدات</Text>
          <Row>
            {fields.map((field) => (
              <Select
                key={field}
                label={`عمود ${fieldLabels[field]}`}
                value={
                  mapping[field] === undefined ? "" : String(mapping[field])
                }
                onChange={(value) => {
                  invalidate();
                  setMapping((current) => {
                    const next = { ...current };
                    if (value === "") delete next[field];
                    else next[field] = Number(value);
                    return next;
                  });
                }}
                options={[
                  { value: "", label: "غير مربوط" },
                  ...preview.columns.map((column, index) => ({
                    value: String(index),
                    label: `${index + 1}. ${column}`,
                  })),
                ]}
              />
            ))}
          </Row>
          <Text style={styles.title}>
            2. راجع وعدّل القيم الأصلية — الصفحات لا تحذف صفوفًا
          </Text>
          {visible.map((raw) => (
            <View style={styles.item} key={raw.rowNumber}>
              <Text style={styles.title}>صف المصدر {raw.rowNumber}</Text>
              <Row>
                {preview.columns.map((column, col) => (
                  <Field
                    key={col}
                    label={`${column} (${col + 1})`}
                    value={String(raw.cells[col] ?? "")}
                    onChange={(value) => {
                      invalidate();
                      setRawRows((current) =>
                        current.map((row) =>
                          row.rowNumber === raw.rowNumber
                            ? {
                                ...row,
                                cells: Array.from(
                                  { length: preview.columns.length },
                                  (_, c) =>
                                    c === col ? value : (row.cells[c] ?? null),
                                ),
                              }
                            : row,
                        ),
                      );
                    }}
                  />
                ))}
              </Row>
              {mode === "stock" && "rows" in review
                ? (() => {
                    const row = review.rows.find(
                      (r) => r.rowNumber === raw.rowNumber,
                    );
                    return row?.line && !row.errors.length ? (
                      <Text style={styles.text}>
                        المحوّل: {row.line.name} • {row.line.size} •{" "}
                        {gradeName(row.line.grade)} • {row.line.pairs} زوج (
                        {pairsText(row.line.pairs)})
                      </Text>
                    ) : null;
                  })()
                : null}
              {mode === "customers" && "customerRows" in review ? (
                <Text style={styles.meta}>
                  نواقص التفعيل:{" "}
                  {review.customerRows
                    .find((r) => r.rowNumber === raw.rowNumber)
                    ?.missingFields.join("، ")}
                </Text>
              ) : null}
              {errors
                .filter((e) => e.row === raw.rowNumber)
                .map((e, i) => (
                  <Notice key={i} text={e.message} tone="error" />
                ))}
            </View>
          ))}
          <Row>
            <Button
              title="الصفوف السابقة"
              secondary
              disabled={disabled || page === 0}
              onPress={() => setPage((p) => p - 1)}
            />
            <Text style={styles.meta}>
              صفحة {page + 1} من{" "}
              {Math.max(1, Math.ceil(rawRows.length / pageSize))}
            </Text>
            <Button
              title="الصفوف التالية"
              secondary
              disabled={disabled || (page + 1) * pageSize >= rawRows.length}
              onPress={() => setPage((p) => p + 1)}
            />
          </Row>
          {errors.length ? (
            <Notice
              text={`يوجد ${errors.length} خطأ؛ لن يُسمح بالتأكيد. ${errors
                .slice(0, 8)
                .map((e) => `${e.row ? `صف ${e.row}: ` : ""}${e.message}`)
                .join(
                  " • ",
                )}${fileErrors.length ? " — أخطاء الملف/الصيغ تحتاج إصلاح المصدر وإعادة رفعه." : ""}`}
              tone="error"
            />
          ) : (
            <Notice
              text={`المعاينة صالحة: ${rawRows.length} صف. ${mode === "stock" && "rows" in review ? `الإضافة ${review.rows.reduce((sum, row) => sum + (row.line?.pairs || 0), 0)} زوج؛ صفر يبقى صنفًا بلا حركة.` : "كل العملاء سيبقون غير نشطين لحين اكتمال التفعيل."}`}
            />
          )}
          <Check
            checked={reviewed}
            onChange={(value) => {
              setReviewed(value);
              setSignature("");
            }}
            disabled={disabled || errors.length > 0}
            label="راجعت جميع الصفوف والمطابقات والقيم والوحدات وأوافق على الإضافة الموقّعة دون استبدال"
          />
          {reviewed && !errors.length ? (
            <>
              <Text style={styles.meta}>
                3. التوقيع الأخير — أي تغيير في الملف أو المطابقة أو القيم يبطله
              </Text>
              <Signature
                key={key.current}
                value={signature}
                onChange={setSignature}
              />
            </>
          ) : null}
          <Button
            title={
              mode === "stock"
                ? "تأكيد استلام صفوف المخزون المراجعة"
                : "حفظ العملاء كمسودات مراجعة غير نشطة"
            }
            onPress={save}
            disabled={disabled || !!errors.length || !reviewed || !signature}
          />
        </>
      ) : null}
      {error ? <Notice text={error} tone="error" /> : null}
      {message ? <Notice text={message} /> : null}
    </Card>
  );
}
function assertCustomerImportResponse(
  result: any,
  rows: CustomerImportLine[],
  sourceKey: string,
) {
  const snapshot = result?.snapshot;
  const fail = () => {
    throw new Error(
      "لم يكتمل تأكيد حفظ مسودات العملاء؛ احتُفظ بالمعاينة ومفتاح المحاولة",
    );
  };
  if (
    typeof result?.idempotent !== "boolean" ||
    !Number.isSafeInteger(snapshot?.revision) ||
    !Array.isArray(snapshot?.records) ||
    !Array.isArray(snapshot?.events) ||
    !Array.isArray(snapshot?.movements)
  )
    fail();
  const saved = snapshot.records.filter(
    (r: any) =>
      r.kind === "customer" &&
      r.status === "needs_review" &&
      r.data?.importSource?.sourceKey === sourceKey,
  );
  if (
    saved.length !== rows.length ||
    !saved.some((r: any) => r.id === result.record?.id) ||
    !snapshot.events.some(
      (e: any) =>
        e.action === "customer.importBatch" &&
        saved.some((r: any) => r.id === e.recordId),
    ) ||
    rows.some(
      (row) =>
        !saved.some(
          (r: any) =>
            !!r.data?.signature &&
            Number.isSafeInteger(r.version) &&
            CUSTOMER_IMPORT_FIELDS.every(
              (field) =>
                String(r.data?.[field] || "") === String(row[field] || ""),
            ),
        ),
    )
  )
    fail();
}
