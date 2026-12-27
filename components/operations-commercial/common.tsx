import React, { useEffect, useRef, useState } from "react";
import { Image, Linking, Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "@/components/localized-text";
import { useAuth } from "@/lib/auth-context";
import { getLocalSessionId } from "@/lib/local-session";
import { openOperationsFile } from "@/lib/operations-client";
import type {
  OpCommand,
  OpData,
  OpRecord,
  OpSnapshot,
} from "@/shared/operations-model";
import { riyadhTime } from "@/shared/operations-model";
import { operationDepartment } from "@/shared/operations-engine";
import { operationsBusinessDate } from "@/shared/operations-reports";
import { productCostProfileMatches, monthlyGoalReceiptMatches } from "@/shared/operations-commercial-response";
import {
  Button,
  Field,
  Notice,
  Row,
  Signature,
  printRecords,
} from "../operations-ui";

export interface PanelProps {
  snapshot: OpSnapshot;
  /** Authorized historical financial facts, including operationally disabled references. */
  accountingSnapshot?: OpSnapshot;
  run: (command: OpCommand) => Promise<any>;
  busy: boolean;
}
export interface Variant {
  name: string;
  size: string;
  color: string;
  colorNumber?: string;
  barcode: string;
  grade: "first" | "second";
  pairs: number;
}
export const variantKey = (
  v: Pick<Variant, "name" | "size" | "color" | "barcode" | "grade">,
) =>
  JSON.stringify([
    v.barcode || "",
    v.name || "",
    v.size || "",
    v.color || "",
    v.barcode ? "" : String((v as Partial<Variant>).colorNumber || ""),
    v.grade || "first",
  ]);
export const number = (value: unknown) =>
  Number.isFinite(Number(value)) ? Number(value) : 0;
export const positivePairs = (value: unknown) =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0;
export const required = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0;
export const validDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00+03:00`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
export const money = (value: unknown) =>
  number(value).toLocaleString("ar-SA", { maximumFractionDigits: 2 });
export const gradeName = (value: string) =>
  value === "second" ? "نخب ثانٍ" : "نخب أول";
export const productText = (v: OpData) =>
  `${v.name || "—"} • ${v.size || "—"} • ${v.color || "—"} • ${gradeName(v.grade)}`;
export const dateTime = (value?: string) =>
  value && !Number.isNaN(Date.parse(value)) ? riyadhTime(value) : "غير مسجل";
export const customerKey = (c: OpData) =>
  JSON.stringify([String(c.name || "").trim(), String(c.phone || "").trim()]);
export const linesOf = (record: OpRecord): OpData[] =>
  Array.isArray(record.data.lines) ? record.data.lines : [];
export const remaining = (line: OpData) =>
  Math.max(0, number(line.pairs) - number(line.deliveredPairs));
export const financiallyVoided = (snapshot: OpSnapshot, record: OpRecord) =>
  snapshot.records.some(correction => correction.kind === "correction" &&
    correction.status === "applied" && correction.data.effect === "void" &&
    correction.data.targetId === record.id);
export const editable = (record: OpRecord, snapshot: OpSnapshot) => {
  if (!["draft", "sent", "rejected"].includes(record.status)) return false;
  if (record.kind === "sales_order") {
    if (commercialV2(record) && record.status !== "draft") return false;
    const invoices = snapshot.records.filter(
      (r) =>
        r.kind === "invoice" &&
        [r.data.saleId, r.data.salesOrderId, r.data.orderId].includes(
          record.id,
        ),
    );
    return (
      !record.data.approvedAt &&
      !record.data.invoiceNumber &&
      number(record.data.invoicedAmount) === 0 &&
      linesOf(record).every((line) => number(line.deliveredPairs) === 0) &&
      !invoices.length &&
      !snapshot.records.some(
        (r) =>
          r.kind === "production_order" && r.data.salesOrderId === record.id,
      ) &&
      !snapshot.movements.some(
        (m) => m.type === "sale" && m.recordId === record.id,
      ) &&
      !snapshot.events.some(
        (event) =>
          event.recordId === record.id && event.action === "sales.deliver",
      )
    );
  }
  if (record.kind === "return")
    return (
      !record.data.receivedAt &&
      !record.data.receiveSignature &&
      !record.data.invoiceNumber &&
      !snapshot.movements.some(
        (m) => m.type === "return" && m.recordId === record.id,
      ) &&
      !snapshot.events.some(
        (event) =>
          event.recordId === record.id && event.action === "return.receive",
      )
    );
  return false;
};
export const commercialV2 = (record: OpRecord) => record.data.commercialWorkflowVersion === 2;
export const openDelivery = (record: OpRecord) =>
  ["approved", "partial", "partially_delivered"].includes(record.status) &&
  (!commercialV2(record) || !!record.data.warehouseReceivedAt);
export const statusText = (status: string) =>
  ({
    draft: "مسودة",
    sent: "مرسل للاعتماد",
    pending: "بانتظار الإجراء",
    approved: "معتمد — بانتظار المستودع",
    approved_returned: "معتمد — أُعيد لصاحب الطلب لإرساله للمستودع",
    filed: "محفوظ دون تنفيذ — للقراءة فقط",
    issued: "صادر",
    partial: "تسليم جزئي",
    partially_delivered: "تسليم جزئي",
    delivered: "تم التسليم",
    completed: "مكتمل",
    received: "تم الاستلام",
    rejected: "مرفوض",
    active: "قيد التنفيذ",
    pending_general_approval: "بانتظار اطلاع واعتماد المدير العام",
    pending_executor_receipt: "معتمد — بانتظار استلام مسؤول التنفيذ",
    returned_to_preparer: "معاد للمعدّ مع ملاحظات التنفيذ",
    pending_general_resolution: "اعتراض مرفوع للمدير العام للحسم",
  })[status] || status;

export function stockVariants(snapshot: OpSnapshot): Variant[] {
  const map = new Map<string, Variant>();
  // The catalog is reference data, never an inventory receipt. Include both grades,
  // then merge real ledger quantities without creating fictional opening stock.
  for (const product of snapshot.productCatalog ?? []) {
    if (product.status !== "active") continue;
    const data = product.data;
    for (const grade of data.grade === "first" || data.grade === "second" ? [data.grade] : ["first", "second"]) {
      const row: Variant = {
        name: String(data.name || ""), size: String(data.size || ""),
        color: String(data.color || ""), colorNumber: String(data.colorNumber || ""),
        barcode: String(data.barcode || data.legacyBarcode || ""), grade, pairs: 0,
      };
      map.set(variantKey(row), row);
    }
  }
  for (const movement of snapshot.movements) {
    const key = variantKey(movement);
    // A legacy catalog row can have no barcode while its real stock does.
    const alias = [...map.entries()].find(([, v]) => !v.barcode &&
      v.name === movement.name && v.size === movement.size &&
      v.color === movement.color && v.grade === movement.grade &&
      (!v.colorNumber || !movement.colorNumber || v.colorNumber === movement.colorNumber));
    if (!map.has(key) && alias) {
      map.delete(alias[0]);
      map.set(key, { ...alias[1], barcode: movement.barcode });
    }
    const row = map.get(key) || {
      name: movement.name,
      size: movement.size,
      color: movement.color,
      colorNumber: movement.colorNumber,
      barcode: movement.barcode,
      grade: movement.grade,
      pairs: 0,
    };
    row.pairs +=
      movement.type === "sale" || movement.type === "correction_out"
        ? -Math.abs(number(movement.pairs))
        : number(movement.pairs);
    map.set(key, row);
  }
  return [...map.values()].sort((a, b) =>
    productText(a).localeCompare(productText(b), "ar"),
  );
}

export function useCommercialActor(snapshot: OpSnapshot) {
  const { user, isLoading } = useAuth();
  const active = !isLoading && !!user && user.isActive !== 0;
  const department = user ? operationDepartment(user) : "";
  const admin = active && user?.role === "admin";
  const manager =
    active && (user?.role === "manager" || user?.role === "supervisor");
  const marketing = active && (admin || (manager && department === "sales"));
  const warehouse =
    active && (admin || ["warehouse", "storage"].includes(department));
  const salesWriter = active && (admin || department === "sales");
  const customerWriter = active && (warehouse || admin ||
    ["customer_service", "customer service", "خدمة العملاء"].includes(department));
  const planningWriter =
    active && (admin || manager || department === "planning");
  const own = (record: OpRecord) =>
    admin || (active && record.ownerId === user?.id);
  return {
    user,
    admin,
    manager,
    marketing,
    warehouse,
    salesWriter,
    customerWriter,
    planningWriter,
    allowed: (module: "planning" | "sales" | "returns") =>
      active && snapshot.permissions.includes(module),
    own,
    salesEdit: (record: OpRecord) => salesWriter && (own(record) ||
      (!commercialV2(record) && marketing)),
  };
}

/** A new generation survives A → B → A, so late receipts never clear another editor. */
export function useCommercialSession() {
  const { user, isLoading } = useAuth();
  const identity = JSON.stringify([user?.id, user?.role, user?.department,
    user?.isActive, user?.allowedSections, user?.toolPermissions, !!isLoading]);
  const scope = useRef({ identity, generation: 0 });
  if (scope.current.identity !== identity)
    scope.current = { identity, generation: scope.current.generation + 1 };
  const [session, setSession] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void getLocalSessionId().then(value => { if (alive) setSession(value); });
    return () => { alive = false; };
  }, [user, isLoading]);
  return `${identity}:${scope.current.generation}:${session || ""}`;
}

export function confirmedCommercialResponse(result: any, action: string, data: OpData, record?: OpRecord) {
  // The shared client validates the full authoritative state/event/command receipt
  // before replacing its snapshot. This local gate also protects embedded callers.
  const saved = result?.record as OpRecord | undefined;
  if (!saved?.id || !saved.reference || !saved.kind || !saved.data ||
    !Number.isSafeInteger(saved.version) || typeof result.idempotent !== "boolean" ||
    (record && (saved.id !== record.id || saved.version <= record.version))) return false;
  const expected: Record<string, string> = {
    "sales.save": "sales_order", "sales.send": "sales_order", "sales.approve": "sales_order",
    "sales.reject": "sales_order", "sales.sendWarehouse": "sales_order", "sales.file": "sales_order",
    "sales.deliver": "sales_order", "invoice.save": "invoice", "customer.save": "customer",
    "collection.save": "collection", "stock.receive": "stock_entry",
    "product.cost": "product",
  };
  if (expected[action] && saved.kind !== expected[action]) return false;
  if (action === "sales.send" && !["sent", "approved", "partial", "delivered"].includes(saved.status)) return false;
  if (action === "sales.approve" && (saved.status !== (record && commercialV2(record) ? "approved_returned" : "approved") ||
    saved.data.approvalSignature !== data.signature || !saved.data.approvedAt || !saved.data.approvedBy)) return false;
  if (action === "sales.reject" && (saved.status !== "rejected" || saved.data.reason !== data.reason || saved.data.rejectionSignature !== data.signature)) return false;
  if (action === "sales.sendWarehouse" && (saved.status !== "approved" || !saved.data.warehouseReceivedAt || !saved.data.dueAt ||
    saved.data.approvalSignature !== record?.data.approvalSignature || saved.data.approvedBy !== record?.data.approvedBy)) return false;
  if (action === "sales.file" && saved.status !== "filed") return false;
  if (["sales.save", "invoice.save", "collection.save", "customer.save"].includes(action)) {
    if (saved.data.signature !== data.signature) return false;
    if (data.customerId && saved.data.customerId !== data.customerId) return false;
  }
  if (action === "sales.save" && (!linesOf(saved).length || linesOf(saved).some(line => !required(line.barcode)))) return false;
  if (action === "invoice.save" && (saved.status !== "issued" || saved.data.invoiceNumber !== data.invoiceNumber ||
    saved.data.invoiceDate !== data.invoiceDate || number(saved.data.amount) !== data.amount || number(saved.data.pairs) !== data.pairs ||
    saved.data.paymentMethod !== data.paymentMethod || !saved.data.attachments?.length)) return false;
  if (action === "collection.save" && (saved.data.receiptNumber !== data.receiptNumber || saved.data.receiptDate !== data.receiptDate ||
    number(saved.data.amount) !== data.amount || !saved.data.receiptAttachments?.length)) return false;
  if (action === "sales.deliver" && record && commercialV2(record) && !["partial", "delivered"].includes(saved.status)) return false;
  if (action === "product.cost") {
    if (saved.status !== "active" || !saved.data.costUpdatedBy ||
      !saved.data.costUpdatedAt || saved.data.costSignature !== data.signature) return false;
    if (!productCostProfileMatches(saved.data.technicalProfile, data)) return false;
  }
  if (action.startsWith("goal.") && (data.goalWorkflowVersion === 2 || record?.data.goalWorkflowVersion === 2 ||
      ["goal.approve", "goal.return", "goal.dispute", "goal.resolve", "goal.receive"].includes(action))) {
    if (saved.kind !== "goal" || saved.data.goalWorkflowVersion !== 2 || !monthlyGoalReceiptMatches(result, action, data, record)) return false;
  }
  return true;
}

/** Every callback is awaited; an incomplete response never closes the signed form. */
export function useCommands(run: PanelProps["run"], busy: boolean, scopeKey = "") {
  const [localBusy, setLocalBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [errorContext, setErrorContext] = useState<{
    action: string;
    recordId?: string;
    index?: number;
  }>();
  const lock = useRef(false);
  const current = useRef({ scopeKey, generation: 0, mounted: true });
  if (current.current.scopeKey !== scopeKey)
    current.current = { scopeKey, generation: current.current.generation + 1, mounted: true };
  useEffect(() => {
    current.current.mounted = true;
    return () => { current.current.mounted = false; current.current.generation++; };
  }, []);
  const execute = async (
    action: string,
    data: OpData,
    record?: OpRecord,
    done?: (result: any) => void,
  ) => {
    if (busy || lock.current) return;
    lock.current = true;
    setLocalBusy(true);
    setError("");
    setErrorContext(undefined);
    const generation = current.current.generation;
    const valid = () => current.current.mounted && current.current.generation === generation;
    try {
      const session = scopeKey ? await getLocalSessionId() : null;
      if (!valid()) return;
      const result = await run({
        key: `${Date.now()}-${Math.random()}`,
        action,
        ...(record ? { id: record.id, version: record.version } : {}),
        data,
      });
      if (!valid()) return;
      if (scopeKey && session !== await getLocalSessionId()) return;
      if (!valid()) return;
      if (!confirmedCommercialResponse(result, action, data, record))
        throw new Error(
          "تعذر تأكيد الإجراء؛ احتُفظ بالنموذج والتوقيع لإعادة المحاولة.",
        );
      done?.(result);
      const monthly = result.record?.kind === "goal" && result.record.data?.goalWorkflowVersion === 2;
      const confirmationTitle = monthly && action === "goal.receive" ? "تم الاستلام والحفظ النهائي" :
        action.includes("send") || (monthly && action !== "goal.receive") ? "تم الإرسال" : "تم الحفظ";
      setConfirmation(`${confirmationTitle} — ${result.record.reference}${result.idempotent ? " (تم تنفيذه مسبقًا دون تكرار)" : ""}`);
    } catch (err) {
      if (!valid()) return;
      // run has already received the rejection; a local notice also covers callers that rethrow.
      setError(
        err instanceof Error
          ? err.message
          : "تعذر تنفيذ الإجراء. حاول مرة أخرى.",
      );
      setErrorContext({
        action,
        recordId: record?.id,
        index: typeof data.index === "number" ? data.index : undefined,
      });
    } finally {
      lock.current = false;
      if (current.current.mounted) setLocalBusy(false);
    }
  };
  const errorFor = (actions: string[], record?: OpRecord, index?: number) =>
    errorContext &&
    actions.includes(errorContext.action) &&
    errorContext.recordId === record?.id &&
    errorContext.index === index
      ? error
      : "";
  return { execute, disabled: busy || localBusy, error, errorFor,
    confirmation, dismissConfirmation: () => setConfirmation("") };
}

export function CommandConfirmation({ commands }: { commands: ReturnType<typeof useCommands> }) {
  if (!commands.confirmation) return null;
  return <Modal visible transparent animationType="fade" onRequestClose={commands.dismissConfirmation}>
    <View style={{ flex: 1, backgroundColor: "#0007", alignItems: "center", justifyContent: "center", padding: 18 }}>
      <View style={[styles.item, { maxWidth: 480, backgroundColor: "white" }]}>
        <Notice text={commands.confirmation} tone="success" />
        <Button title="إغلاق تأكيد الحفظ والإرسال" onPress={commands.dismissConfirmation} />
      </View>
    </View>
  </Modal>;
}

export const privateDocument = (file: any, imageOnly = false) => !!file &&
  typeof file.key === "string" && /^private\/operations\/[A-Za-z0-9/_-]+\.(png|jpe?g|webp|pdf)$/i.test(file.key) &&
  (!imageOnly || /\.(png|jpe?g|webp)$/i.test(file.key));

/** Read-only private attachments: never expose delete controls or use arbitrary supplied URLs. */
export function SavedDocuments({ files = [], title = "المستندات المحفوظة" }: { files?: any[]; title?: string }) {
  const scope = useCommercialSession();
  const current = useRef(scope); current.current = scope;
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  return <View style={styles.stack}>
    <Text style={styles.meta}>{title}</Text>
    <Row>{files.filter(file => privateDocument(file)).map((file, index) =>
      <Button key={`${file.key}:${index}`} title={file.name || "عرض المستند"} secondary onPress={async () => {
        try {
          const url = await openOperationsFile(file.key);
          if (current.current !== scope) return;
          if (!/^https?:\/\//i.test(url)) throw new Error("تعذر فتح المستند الخاص.");
          setError("");
          if (privateDocument(file, true)) setPreview(url);
          else await Linking.openURL(url);
        } catch (cause) { if (current.current === scope) setError(cause instanceof Error ? cause.message : "تعذر فتح المستند."); }
      }} />)}</Row>
    {preview ? <><Image source={{ uri: preview }} accessibilityLabel={title} resizeMode="contain" style={{ width: "100%", height: 230 }} /><Button title="إخفاء المستند" onPress={() => setPreview("")} secondary /></> : null}
    {error ? <Notice text={error} tone="error" /> : null}
  </View>;
}

export function CommercialTabs({ tabs, value, onChange }: { tabs: { value: string; label: string }[]; value: string; onChange: (value: string) => void }) {
  return <View style={{ width: "100%", minWidth: 0, flexDirection: "row", direction: "rtl", flexWrap: "wrap", gap: 6, paddingVertical: 4 }}>
    {tabs.map(tab => <Button key={tab.value} title={tab.label} secondary={value !== tab.value} onPress={() => onChange(tab.value)} />)}
  </View>;
}

export function RecordMeta({
  record,
  snapshot,
  action,
}: {
  record: OpRecord;
  snapshot: OpSnapshot;
  action: string;
}) {
  const person = snapshot.staff.find(
    (s) => s.id === (record.assigneeId ?? record.ownerId),
  );
  return (
    <View style={styles.stack}>
      <Text style={styles.meta}>
        الحالة: {statusText(record.status)} • المسؤول:{" "}
        {person?.name || `#${record.assigneeId ?? record.ownerId}`}
      </Text>
      <Text style={styles.meta}>
        الإجراء المطلوب: {action} • الإصدار {record.version}
      </Text>
      {record.data.reason ? (
        <Notice text={`السبب: ${record.data.reason}`} />
      ) : null}
    </View>
  );
}

export function CustomerFields({
  value,
  onChange,
}: {
  value: { name: string; phone: string };
  onChange: (value: { name: string; phone: string }) => void;
}) {
  return (
    <Row>
      <Field
        label="اسم العميل"
        value={value.name}
        onChange={(name) => onChange({ ...value, name })}
      />
      <Field
        label="هاتف العميل"
        value={value.phone}
        onChange={(phone) => onChange({ ...value, phone })}
        keyboardType="phone-pad"
      />
    </Row>
  );
}

export function Check({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      accessibilityLabel={label}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      style={[styles.check, disabled && { opacity: 0.55 }]}
    >
      <Text style={styles.text}>
        {checked ? "☑" : "☐"} {label}
      </Text>
    </Pressable>
  );
}

export function SendRecord({
  record,
  title,
  commands,
}: {
  record: OpRecord;
  title: string;
  commands: ReturnType<typeof useCommands>;
}) {
  const [open, setOpen] = useState(false);
  const [signature, setSignature] = useState("");
  const [sendBase, setSendBase] = useState(record);
  const commandError = commands.errorFor(
    [record.kind === "return" ? "return.send" : "sales.send"],
    sendBase,
  );
  const stale = sendBase.id !== record.id || sendBase.version !== record.version;
  const send = async () => {
    if (!signature || stale) return;
    await commands.execute(
      record.kind === "return" ? "return.send" : "sales.send",
      { signature },
      sendBase,
      () => {
        setSignature("");
        setOpen(false);
      },
    );
  };
  return (
    <View style={styles.stack}>
      {open ? (
        <>
          <Text style={styles.meta}>
            وقّع الإرسال الحالي؛ إعادة الإرسال تحدث صندوق المستلم دون تكرار حركة
            مخزون. حفظ التعديل لا يعيد الإرسال تلقائيًا؛ هذا تأكيد إرسال مستقل.
          </Text>
          <Signature value={signature} onChange={setSignature} />
          <Row>
            <Button
              title={title}
              onPress={send}
              disabled={commands.disabled || !signature || stale}
            />
            <Button
              title="إلغاء الإرسال"
              onPress={() => setOpen(false)}
              secondary
              disabled={commands.disabled}
            />
          </Row>
          {commandError ? <Notice text={commandError} tone="error" /> : null}
          {stale ? <Notice text="تغيرت نسخة الطلب؛ أغلق الإرسال وراجعه مجددًا بتوقيع جديد." tone="error" /> : null}
        </>
      ) : (
        <Button
          title={title}
          onPress={() => {
            setSendBase(record);
            setSignature("");
            setOpen(true);
          }}
          secondary
          disabled={commands.disabled}
        />
      )}
    </View>
  );
}

export function ModulePrint({ title, rows }: { title: string; rows: any[] }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState("");
  const [printing, setPrinting] = useState(false);
  const valid =
    (!from || validDate(from)) &&
    (!to || validDate(to)) &&
    (!from || !to || from <= to);
  const print = async () => {
    if (printing || !valid) return;
    setPrinting(true);
    setError("");
    try {
      const included = rows.filter((row) => {
        if (row.kind === "goal")
          return (
            (!from || row.data.endDate >= from) &&
            (!to || row.data.startDate <= to)
          );
        const date = operationsBusinessDate(
          row.data?.invoiceDate || row.data?.savedAt || row.createdAt || row.at,
        );
        return (
          (!from && !to) ||
          (!!date && (!from || date >= from) && (!to || date <= to))
        );
      });
      const printed = included.flatMap((row) => {
        if (!row.data)
          return [
            {
              النوع:
                row.type === "sale"
                  ? "حركة بيع فعلية"
                  : row.type === "return"
                    ? "حركة مرتجع فعلية"
                    : "حركة مخزون",
              التاريخ: operationsBusinessDate(row.at) || "—",
              المرجع: row.recordId || "—",
              المنتج: row.name,
              المقاس: row.size,
              اللون: row.color,
              الباركود: row.barcode,
              النخب: gradeName(row.grade),
              "أزواج الحركة": row.pairs,
            },
          ];
        const d = row.data;
        const base: Record<string, any> = {
          النوع:
            (
              {
                sales_order: "طلب عميل",
                invoice: "فاتورة فعلية",
                collection: "تحصيل مستقل",
                return: "مرتجع",
                goal: "هدف",
              } as Record<string, string>
            )[row.kind] || row.kind,
          المرجع: row.reference,
          التاريخ:
            operationsBusinessDate(
              d.invoiceDate || d.savedAt || row.createdAt,
            ) || "—",
          العميل: d.customer?.name || "—",
          "هاتف العميل": d.customer?.phone || "—",
          الحالة: statusText(row.status),
          المسؤول: row.assigneeId ?? row.ownerId,
          الإصدار: row.version,
          التوقيع: d.signature ? "موثق" : "غير مسجل",
        };
        if (row.kind === "goal" && d.goalWorkflowVersion === 2) {
          const clipped = (!!from && from > d.startDate) || (!!to && to < d.endDate);
          const complete = !!row.progress && row.progress.evidenceComplete !== false && !clipped;
          const value = (metric: any, key: string) => complete && metric?.[key] != null ? metric[key] : "غير محسوب";
          const metrics = (metric: any) => ({ المستهدف: metric?.target ?? d.target,
            المتحقق: value(metric, "achieved"), المتبقي: value(metric, "remaining"),
            "الفرق (المتحقق − المستهدف)": value(metric, "difference"), التجاوز: value(metric, "excess"),
            "الإنجاز %": value(metric, "percent"), "التجاوز %": value(metric, "excessPercent"), الوحدة: metric?.unit || "—" });
          Object.assign(base, { "نوع الهدف": ({ production: "إنتاج", custom: "تصنيع خاص", sales: "مبيعات", collection: "تحصيل" } as Record<string, string>)[d.goalType],
            "اسم الهدف": d.name, "بداية الهدف — الرياض": dateTime(d.startAt), "نهاية الهدف — الرياض": dateTime(d.endAt),
            "معد الهدف": d.preparerName || d.preparerId, "المدير العام": d.generalManagerName || d.generalManagerId,
            "مسؤول التنفيذ": d.executionName || d.executorId, الجوال: d.executionContact?.phone, المنصب: d.executionContact?.position,
            "نسخة المحتوى": d.contentVersion, "اعتماد المدير العام": dateTime(d.generalApprovedAt), "رأي المدير العام": d.generalApprovalNotes || "—",
            "الاستلام والحفظ النهائي": dateTime(d.finalSavedAt), "ملاحظات الإعادة": d.returnNotes || "—", الاعتراض: d.disputeNotes || "—",
            الحسم: d.resolutionNotes || "—", "سبب التعديل": d.correctionReason || "—",
            ...(complete ? {} : { "ملاحظة الحساب": clipped ? "لم يعرض إجمالي الهدف الكامل كإنجاز للفترة الجزئية؛ راجع تقرير الأهداف للفترة المحددة." : "أدلة الإنجاز غير مكتملة؛ لم يفترض صفر." }) });
          return [{ ...base, التفصيل: "ملخص الهدف", ...metrics(row.progress) },
            ...(row.progress?.metrics ?? []).map((metric: any) => ({ ...base, التفصيل: metric.label, ...metrics(metric) })),
            ...(row.progress?.items ?? []).map((item: any) => ({ ...base, التفصيل: "بند الهدف", "اسم الصنف": item.name,
              "نوع الصنف": item.type, المقاس: item.size, اللون: item.color, "رقم اللون": item.colorNumber || "بدون رقم", ...metrics(item) }))];
        }
        if (row.kind === "goal")
          Object.assign(base, {
            "نوع الهدف": d.goalType,
            المستهدف: d.target,
            المتحقق: row.progress?.achieved,
            "نسبة التقدم": row.progress?.percent ?? "غير محسوب",
            الوحدة: row.progress?.unit || "—",
            "بداية الهدف": d.startDate,
            "نهاية الهدف": d.endDate,
            "صورة التوقيع الإضافية المقدمة في الإجراء": d.managerSignature
              ? d.managerSignatureActorId
                ? `توقيع إداري مستقل — المستخدم #${d.managerSignatureActorId}`
                : "مسجلة من مُعدّ الهدف — لا تثبت اعتماد مدير مستقل"
              : "غير مسجلة",
            "سبب التعديل": d.correctionReason || "—",
          });
        if (row.kind === "invoice" || row.kind === "return")
          Object.assign(base, {
            "رقم الفاتورة": d.invoiceNumber || "غير منفذ",
            "قيمة الفاتورة (ريال)": d.amount ?? "غير منفذ",
            الأصل: d.saleId || d.salesOrderId || "—",
          });
        if (row.kind === "collection")
          Object.assign(base, {
            "المبلغ المحصل (ريال)": d.amount,
            الطريقة:
              (
                {
                  network: "شبكة",
                  transfer: "تحويل",
                  receipt: "إيصال",
                } as Record<string, string>
              )[d.method] || d.method,
          });
        if (row.kind === "sales_order")
          Object.assign(base, {
            "موعد المستودع": dateTime(d.dueAt),
            "مرات الإرسال": d.sendCount || 0,
          });
        if (d.reason) base["السبب"] = d.reason;
        const lines = Array.isArray(d.lines) && d.lines.length ? d.lines : [d];
        return lines.map((line: OpData) => ({
          ...base,
          "المنتج / الهدف": line.name || "—",
          المقاس: line.size || "—",
          اللون: line.color || "—",
          الباركود: line.barcode || "—",
          ...(line.grade ? { النخب: gradeName(line.grade) } : {}),
          ...(line.pairs != null ? { "الكمية (زوج)": line.pairs } : {}),
          ...(row.kind === "sales_order"
            ? {
                "المسلم فعليًا (زوج)": number(line.deliveredPairs),
                "المتبقي (زوج)": remaining(line),
              }
            : {}),
        }));
      });
      const total = (kind: string) =>
        included
          .filter(
            (r) =>
              r.kind === kind &&
              (kind !== "return" ||
                ["received", "accepted", "completed", "finalized"].includes(
                  r.status,
                )) &&
              !["draft", "pending", "rejected", "cancelled", "void"].includes(
                r.status,
              ),
          )
          .reduce((sum, r) => sum + number(r.data.amount), 0);
      if (
        included.some((r) =>
          ["invoice", "collection", "return"].includes(r.kind),
        )
      )
        printed.push({
          النوع: "إجماليات مستقلة من مستند واحد لكل فاتورة / سند",
          ...(included.some((r) => r.kind === "invoice")
            ? {
                "المفوتر (ريال)": total("invoice"),
                "صافي المبيعات (ريال)": total("invoice") - total("return"),
              }
            : {}),
          "المرتجع المستلم (ريال)": total("return"),
          "التحصيل المستقل (ريال)": total("collection"),
        });
      await printRecords(title, printed, from || undefined, to || undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذرت الطباعة.");
    } finally {
      setPrinting(false);
    }
  };
  return (
    <View style={styles.stack}>
      <Row>
        <Field
          label="طباعة من (اختياري)"
          value={from}
          onChange={setFrom}
          type="date"
          placeholder="YYYY-MM-DD"
        />
        <Field
          label="إلى (اختياري)"
          value={to}
          onChange={setTo}
          type="date"
          placeholder="YYYY-MM-DD"
        />
        <Button
          title="طباعة السجلات"
          onPress={print}
          secondary
          disabled={printing || !valid}
        />
      </Row>
      {error ? <Notice text={error} tone="error" /> : null}
    </View>
  );
}

export const styles = StyleSheet.create({
  stack: { gap: 8, width: "100%" },
  text: {
    fontSize: 14,
    color: "#123D32",
    textAlign: "right",
    writingDirection: "rtl",
    lineHeight: 22,
    flexShrink: 1,
  },
  title: {
    fontSize: 16,
    fontWeight: "700",
    color: "#123D32",
    textAlign: "right",
    writingDirection: "rtl",
  },
  meta: {
    fontSize: 12,
    color: "#5B6C62",
    textAlign: "right",
    writingDirection: "rtl",
    lineHeight: 20,
  },
  item: {
    padding: 12,
    gap: 8,
    borderWidth: 1,
    borderColor: "#DFE6E1",
    borderRadius: 10,
    backgroundColor: "#FAFCFA",
    width: "100%",
  },
  check: {
    minHeight: 44,
    padding: 10,
    borderWidth: 1,
    borderColor: "#DFE6E1",
    borderRadius: 8,
    justifyContent: "center",
  },
});
