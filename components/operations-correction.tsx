import React, { useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import { useAuth } from "@/lib/auth-context";
import {
  type OpCommand,
  type OpSnapshot,
  riyadhTime,
} from "@/shared/operations-model";
import {
  Button,
  Card,
  Field,
  Notice,
  Row,
  Select,
  Signature,
  palette,
} from "./operations-ui";

/** Admin-only cancellation is a new signed compensating event, never an edit/delete of the original effect. */
export function OperationsCorrection({
  snapshot,
  run,
  busy,
  module,
}: {
  snapshot: OpSnapshot;
  run: (command: OpCommand) => Promise<any>;
  busy: boolean;
  module: string;
}) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [reason, setReason] = useState("");
  const [signature, setSignature] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState("");
  if (user?.role !== "admin" || !["sales", "returns"].includes(module))
    return null;
  const corrected = new Set(
    snapshot.records
      .filter(
        (r) =>
          r.kind === "correction" &&
          r.status === "applied" &&
          r.data.effect === "void",
      )
      .map((r) => r.data.targetId),
  );
  const records = snapshot.records.filter(
    (r) =>
      (module === "sales"
        ? (r.kind === "invoice" && r.status === "issued") ||
          (r.kind === "collection" && r.status === "collected")
        : r.kind === "return" && r.status === "received") &&
      !corrected.has(r.id),
  );
  const record = records.find((r) => r.id === id);
  const cancel = async () => {
    if (!record || !reason.trim() || !signature)
      throw new Error("اختر السجل وأدخل سبب التصحيح واعتمد توقيعًا جديدًا");
    if (!confirm) {
      setConfirm(true);
      return;
    }
    await run({
      key:
        globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
      action: "record.correct",
      id: record.id,
      version: record.version,
      data: { mode: "cancel", reason: reason.trim(), signature },
    });
    setId("");
    setReason("");
    setSignature("");
    setConfirm(false);
    setMessage(
      "تم حفظ التصحيح والأثر التعويضي مرتبطًا بالسجل الأصلي. لإنشاء بيانات بديلة استخدم النموذج المعتاد؛ لا تكرر رقم الفاتورة السابقة.",
    );
  };
  return (
    <Card title="التصحيح الموثّق للأدمن">
      <Notice text="لا تعدّل فاتورة أو حركة منفذة بصمت. يلغي هذا الإجراء أثر السجل بتصحيح مستقل موقّع، مع إبقاء الأصل وسجل التدقيق. يتحقق الخادم من توافر الرصيد ومنع التكرار." />
      {!open ? (
        <Button
          title="فتح إجراء التصحيح"
          secondary
          onPress={() => setOpen(true)}
        />
      ) : (
        <>
          <Select
            label="السجل الذي سيُصحّح"
            value={id}
            onChange={(value) => {
              setId(value);
              setConfirm(false);
              setSignature("");
            }}
            options={records.map((r) => ({
              value: r.id,
              label: `${r.reference} · ${r.data.invoiceNumber || r.data.customer?.name || r.kind} · ${Number(r.data.amount || 0).toFixed(2)} ريال`,
            }))}
          />
          {!records.length ? (
            <Notice text="لا توجد آثار نهائية قابلة للتصحيح في البيانات المعروضة." />
          ) : null}
          {record ? (
            <View style={{ gap: 6 }}>
              <Text style={{ color: palette.text, textAlign: "right" }}>
                الأصل: {record.reference} · الإصدار {record.version} ·{" "}
                {riyadhTime(record.createdAt)}
              </Text>
              <Notice
                tone="warning"
                text={
                  record.kind === "invoice"
                    ? record.data.commercialWorkflowVersion === 2
                      ? "سيُلغى الأثر المالي للفاتورة بتصحيح في تاريخ الإجراء الحالي دون حركة مخزون جديدة؛ يظل صرف المستودع مستقلًا، ويتحقق الخادم من التحصيلات المرتبطة قبل قبول الإلغاء."
                      : "ستُعاد الكميات المصروفة إلى مخزونها الفعلي ويُعاد حساب المتبقي في طلب البيع الأصلي؛ تُخصم قيمة الفاتورة بتصحيح في تاريخ الإجراء الحالي."
                    : record.kind === "return"
                      ? "ستُسحب كمية المرتجع من رصيدها؛ يُرفض التصحيح إذا لم يعد الرصيد كافيًا. يُعكس أثر مبلغ المرتجع في تاريخ التصحيح."
                      : "ستُعكس قيمة سند التحصيل في تاريخ التصحيح دون تغيير الفواتير أو المخزون."
                }
              />
            </View>
          ) : null}
          <Field
            label="سبب التصحيح الموثّق"
            value={reason}
            onChange={(value) => {
              setReason(value);
              setConfirm(false);
            }}
            multiline
          />
          <Signature
            value={signature}
            onChange={(value) => {
              setSignature(value);
              setConfirm(false);
            }}
          />
          {confirm ? (
            <Notice
              tone="warning"
              text="راجع السجل والمبلغ والأثر أعلاه. الضغط التالي يؤكد الإلغاء التعويضي؛ لن تُحذف الوثيقة الأصلية."
            />
          ) : null}
          <Row>
            <Button
              title={confirm ? "تأكيد التصحيح وإلغاء الأثر" : "مراجعة التصحيح"}
              danger
              disabled={busy || !record || !reason.trim() || !signature}
              onPress={cancel}
            />
            <Button
              title="إغلاق"
              secondary
              onPress={() => {
                setOpen(false);
                setConfirm(false);
              }}
            />
          </Row>
        </>
      )}
      {message ? <Notice text={message} /> : null}
    </Card>
  );
}
