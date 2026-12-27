import React, { useRef, useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord } from "../../shared/operations-model";
import { useAuth } from "../../lib/auth-context";
import { Button, Field, Notice, Row, Signature } from "../operations-ui";
import {
  PanelProps,
  requireSignature,
  requireText,
  styles,
  time,
  useAction,
} from "./common";

export function OrderApprovalStatus({
  record,
  snapshot,
}: Pick<PanelProps, "snapshot"> & { record: OpRecord }) {
  if (record.data.approvalWorkflowVersion !== 1) return null;
  const data = record.data;
  const manager =
    snapshot.orderApprovalManagers?.find(
      (person) => person.id === data.approvalManagerId,
    ) ?? snapshot.staff.find((person) => person.id === data.approvalManagerId);
  const producer = snapshot.staff.find(
    (person) => person.id === data.productionAssigneeId,
  );
  return (
    <View style={styles.group}>
      <Text style={styles.title}>تعميد مدير التسويق والمبيعات</Text>
      <Text style={styles.text}>
        المراجع المعيّن: {manager?.name ?? "غير متاح في الدليل الحالي"}
      </Text>
      <Text style={styles.muted}>
        مدير الإنتاج بعد التعميد:{" "}
        {producer?.name ?? "يُحدَّد خادميًا عند الاعتماد"}
      </Text>
      {data.approvalSubmittedAt ? (
        <Text style={styles.muted}>
          آخر إرسال للتعميد: {time(data.approvalSubmittedAt)} · دورة{" "}
          {data.approvalCycle}
        </Text>
      ) : null}
      {record.status === "pending_approval" ? (
        <Notice
          text="بانتظار التعميد؛ لم يُرسل إلى الإنتاج ولا يمكن استلامه أو تشغيله أو طلب مواد له قبل اعتماد مدير التسويق والمبيعات."
          tone="warning"
        />
      ) : null}
      {record.status === "approval_returned" ? (
        <>
          <Notice
            text="مرفوض من التسويق ومعاد للمرسل للمعالجة؛ لا يوجد أثر إنتاجي أو مخزني. عدّل وأعد الإرسال للتعميد أو احفظه للاطلاع فقط."
            tone="warning"
          />
          <Text style={styles.text}>
            سبب الرفض: {data.approvalReturnReason || "غير مسجل"}
          </Text>
          {data.approvalReturnNotes ? (
            <Text style={styles.text}>
              ملاحظات المراجع: {data.approvalReturnNotes}
            </Text>
          ) : null}
          {data.approvalReturnedAt ? (
            <Text style={styles.muted}>
              القرار: {data.approvalReturnedByName || manager?.name} ·{" "}
              {time(data.approvalReturnedAt)}
            </Text>
          ) : null}
        </>
      ) : null}
      {data.approvedCycle === data.approvalCycle && data.approvedAt ? (
        <Text style={[styles.text, { color: "#237451" }]}>
          تم التعميد من {data.approvedByName || manager?.name} ·{" "}
          {time(data.approvedAt)}؛ استلام مدير الإنتاج خطوة مستقلة.
        </Text>
      ) : null}
      {record.status === "filed" && data.filingStage === "approval" ? (
        <Notice text="محفوظ للاطلاع فقط — لا إرسال أو تشغيل أو عهدة أو حركة مخزون أو أثر مالي." />
      ) : null}
    </View>
  );
}

export function OrderApprovalDecision(
  props: PanelProps & {
    record: OpRecord;
    onDecided?: (record: OpRecord, repeated: boolean) => void;
  },
) {
  const { record, snapshot } = props;
  const { user } = useAuth();
  const actorId = user?.isActive === 1 ? user.id : null;
  const scope = useRef({ actorId, generation: 0 });
  if (scope.current.actorId !== actorId)
    scope.current = { actorId, generation: scope.current.generation + 1 };
  const generation = scope.current.generation;
  const [decision, setDecision] = useState<"approve" | "reject" | null>(null);
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [signature, setSignature] = useState("");
  const reviewed = useRef<{
    id: string;
    version: number;
    actorId: number | null;
    generation: number;
  } | null>(null);
  const action = useAction(props.run, props.busy);
  const effects = (props.accountingSnapshot ?? snapshot).records.some(
    (row) =>
      (row.kind === "batch" && row.data.orderId === record.id) ||
      (row.kind === "yarn_request" &&
        row.data.productionOrderId === record.id &&
        row.status !== "draft"),
  );
  const eligible =
    user?.isActive === 1 &&
    record.assigneeId === user.id &&
    ["manager", "supervisor"].includes(user.role) &&
    snapshot.orderApprovalManagers?.some((person) => person.id === user.id);
  if (
    record.data.approvalWorkflowVersion !== 1 ||
    record.status !== "pending_approval" ||
    effects ||
    !eligible
  )
    return null;
  const choose = (value: "approve" | "reject") => {
    reviewed.current = {
      id: record.id,
      version: record.version,
      actorId,
      generation,
    };
    setDecision(value);
    setSignature("");
  };
  const save = () =>
    action.perform(
      async () => {
        if (!decision) throw new Error("اختر قرار المراجعة أولًا");
        if (
          reviewed.current?.id !== record.id ||
          reviewed.current.version !== record.version ||
          reviewed.current.actorId !== actorId ||
          reviewed.current.generation !== generation
        )
          throw new Error(
            "تغيرت نسخة الأمر أو الحساب؛ راجع البيانات وافتح القرار ووقّع من جديد",
          );
        if (decision === "reject") requireText(reason, "سبب الرفض");
        if (reason.length > 2000 || notes.length > 2000)
          throw new Error("السبب والملاحظات لا تتجاوز 2000 حرف");
        requireSignature(signature);
        const result = await action.issue(
          `order.${decision}`,
          {
            signature,
            notes: notes.trim(),
            ...(decision === "reject" ? { reason: reason.trim() } : {}),
          },
          record,
        );
        if (
          actorId === null ||
          scope.current.actorId !== actorId ||
          scope.current.generation !== generation
        )
          throw new Error(
            "تغير الحساب أثناء القرار؛ حدّث بيانات الحساب الحالي للتحقق من النتيجة",
          );
        const saved: OpRecord | undefined = result?.record;
        if (
          !saved ||
          typeof result.idempotent !== "boolean" ||
          saved.kind !== "production_order" ||
          saved.id !== record.id ||
          saved.version <= record.version ||
          saved.data.approvalWorkflowVersion !== 1 ||
          saved.data.approvalCycle !== record.data.approvalCycle ||
          (decision === "approve"
            ? saved.status !== "sent" ||
              saved.data.approvedCycle !== record.data.approvalCycle ||
              saved.data.approvedBy !== user.id ||
              saved.data.approvalSignature !== signature ||
              !saved.data.approvedAt ||
              !Number.isFinite(Date.parse(saved.data.approvedAt)) ||
              !saved.data.sentAt ||
              saved.assigneeId !== saved.data.productionAssigneeId ||
              orderWasReceived(saved)
            : saved.status !== "approval_returned" ||
              saved.assigneeId !== record.ownerId ||
              saved.data.approvalReturnReason !== reason.trim() ||
              saved.data.approvalReturnedCycle !== record.data.approvalCycle ||
              !saved.data.approvalReturnedAt ||
              !Number.isFinite(Date.parse(saved.data.approvalReturnedAt)) ||
              saved.data.approvalReturnedBy !== user.id ||
              saved.data.approvalReturnSignature !== signature)
        )
          throw new Error(
            "رد قرار التعميد غير مكتمل أو غير مطابق؛ بقي السبب والتوقيع للتحقق وإعادة المحاولة",
          );
        props.onDecided?.(saved, result.idempotent === true);
        setDecision(null);
        setReason("");
        setNotes("");
        setSignature("");
      },
      decision === "approve"
        ? "تم التعميد وإرسال الأمر إلى مدير الإنتاج؛ لم يبدأ التنفيذ قبل استلامه."
        : "تم رفض الأمر وإعادته إلى المرسل مع السبب، دون أثر تشغيلي.",
    );
  return (
    <View style={styles.group}>
      <Notice text="راجع بيانات العميل والمنتج والمقاس واللون والكميات والمواصفات والموعد والمرفقات أعلاه قبل القرار. التعميد لا يحل محل استلام مدير الإنتاج." />
      <Row>
        <Button
          title="اعتماد وإرسال إلى مدير الإنتاج"
          disabled={action.disabled}
          onPress={() => choose("approve")}
        />
        <Button
          title="رفض وإعادة للمرسل"
          secondary
          disabled={action.disabled}
          onPress={() => choose("reject")}
        />
      </Row>
      {decision ? (
        <>
          <Notice
            text={
              decision === "approve"
                ? "الخطوة الأخيرة: وقّع وأكد التعميد والإرسال إلى مدير الإنتاج."
                : "اكتب سبب الرفض وملاحظات التعديل ثم وقّع وأكد الإعادة للمرسل."
            }
            tone="warning"
          />
          {decision === "reject" ? (
            <Field
              label="سبب رفض أمر الإنتاج"
              value={reason}
              onChange={(value) => {
                setReason(value);
                setSignature("");
              }}
              multiline
            />
          ) : null}
          <Field
            label="ملاحظات مدير التسويق والمبيعات (اختياري)"
            value={notes}
            onChange={(value) => {
              setNotes(value);
              setSignature("");
            }}
            multiline
          />
          <Signature value={signature} onChange={setSignature} />
          <Row>
            <Button
              title={
                decision === "approve"
                  ? "تأكيد التعميد والإرسال للإنتاج"
                  : "تأكيد الرفض والإعادة للمرسل"
              }
              disabled={action.disabled}
              onPress={() => void save()}
            />
            <Button
              title="إلغاء قرار المراجعة"
              secondary
              disabled={action.disabled}
              onPress={() => {
                setDecision(null);
                setSignature("");
              }}
            />
          </Row>
        </>
      ) : null}
      {action.notices}
    </View>
  );
}
function orderWasReceived(record: OpRecord) {
  return Boolean(record.data.receivedAt || record.data.receiveSignature);
}
