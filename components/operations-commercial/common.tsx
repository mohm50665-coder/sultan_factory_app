import React, { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "@/lib/auth-context";
import type {
  OpCommand,
  OpData,
  OpRecord,
  OpSnapshot,
} from "@/shared/operations-model";
import { riyadhTime } from "@/shared/operations-model";
import { operationDepartment } from "@/shared/operations-engine";
import { operationsBusinessDate } from "@/shared/operations-reports";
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
  run: (command: OpCommand) => Promise<any>;
  busy: boolean;
}
export interface Variant {
  name: string;
  size: string;
  color: string;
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
export const editable = (record: OpRecord, snapshot: OpSnapshot) => {
  if (!["draft", "sent", "rejected"].includes(record.status)) return false;
  if (record.kind === "sales_order") {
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
export const openDelivery = (record: OpRecord) =>
  ["approved", "partial", "partially_delivered"].includes(record.status);
export const statusText = (status: string) =>
  ({
    draft: "مسودة",
    sent: "مرسل للاعتماد",
    pending: "بانتظار الإجراء",
    approved: "معتمد — بانتظار المستودع",
    partial: "تسليم جزئي",
    partially_delivered: "تسليم جزئي",
    delivered: "تم التسليم",
    completed: "مكتمل",
    received: "تم الاستلام",
    rejected: "مرفوض",
    active: "قيد التنفيذ",
  })[status] || status;

export function stockVariants(snapshot: OpSnapshot): Variant[] {
  const map = new Map<string, Variant>();
  for (const movement of snapshot.movements) {
    const key = variantKey(movement);
    const row = map.get(key) || {
      name: movement.name,
      size: movement.size,
      color: movement.color,
      barcode: movement.barcode,
      grade: movement.grade,
      pairs: 0,
    };
    row.pairs +=
      movement.type === "sale"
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
    planningWriter,
    allowed: (module: "planning" | "sales" | "returns") =>
      active && snapshot.permissions.includes(module),
    own,
    salesEdit: (record: OpRecord) => salesWriter && (own(record) || marketing),
  };
}

/** Every callback is awaited and caught: the parent run remains responsible for command errors. */
export function useCommands(run: PanelProps["run"], busy: boolean) {
  const [localBusy, setLocalBusy] = useState(false);
  const [error, setError] = useState("");
  const [errorContext, setErrorContext] = useState<{
    action: string;
    recordId?: string;
    index?: number;
  }>();
  const lock = useRef(false);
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
    try {
      const result = await run({
        key: `${Date.now()}-${Math.random()}`,
        action,
        ...(record ? { id: record.id, version: record.version } : {}),
        data,
      });
      if (result == null || result === false)
        throw new Error(
          "تعذر تأكيد الإجراء؛ احتُفظ بالنموذج والتوقيع لإعادة المحاولة.",
        );
      done?.(result);
    } catch (err) {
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
      setLocalBusy(false);
    }
  };
  const errorFor = (actions: string[], record?: OpRecord, index?: number) =>
    errorContext &&
    actions.includes(errorContext.action) &&
    errorContext.recordId === record?.id &&
    errorContext.index === index
      ? error
      : "";
  return { execute, disabled: busy || localBusy, error, errorFor };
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
  const send = async () => {
    if (!signature) return;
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
              disabled={commands.disabled || !signature}
            />
            <Button
              title="إلغاء الإرسال"
              onPress={() => setOpen(false)}
              secondary
              disabled={commands.disabled}
            />
          </Row>
          {commandError ? <Notice text={commandError} tone="error" /> : null}
        </>
      ) : (
        <Button
          title={title}
          onPress={() => {
            setSendBase(record);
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
