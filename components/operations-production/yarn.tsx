import React, { useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import { useRouter } from "expo-router";
import { useAuth } from "../../lib/auth-context";
import { operationDepartment } from "../../shared/operations-engine";
import { OrderDetails } from "./order-details";
import type { OpRecord } from "../../shared/operations-model";
import { orderReceiptIsCurrent } from "../../shared/operations-order-receipt";
import { canManageProducts } from "./product-catalog";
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
  directorStaff,
  PanelProps,
  RecordPrint,
  requireSignature,
  requireText,
  styles,
  time,
  useAction,
  workerOptions,
} from "./common";
import { YarnForm, YarnCard, materialsManager } from "./materials-request";
export { YarnForm, YarnCard } from "./materials-request";

/** Mirrors the server's conservative pre-effect guard; the server remains authoritative. */
export function orderHasVisibleEffects(
  snapshot: PanelProps["snapshot"],
  orderId: string,
) {
  return snapshot.records.some(
    (item) =>
      (item.kind === "batch" && item.data.orderId === orderId) ||
      (item.kind === "yarn_request" &&
        item.data.productionOrderId === orderId &&
        item.status !== "draft"),
  );
}

export function OrderReviewDetails({ record }: { record: OpRecord }) {
  return (
    <View style={styles.group}>
      {record.status === "returned" || record.data.returnReason ? (
        <>
          <Text style={styles.title}>
            {record.status === "returned"
              ? "تم الحفظ بدون تنفيذ — معاد إلى المرسل للمعالجة"
              : "سجل إعادة سابقة"}
          </Text>
          <Text style={styles.text}>
            سبب عدم الموافقة وملاحظات التعديل:{" "}
            {record.data.returnReason || "غير مسجل"}
          </Text>
          <Text style={styles.text}>
            تاريخ الإعادة: {time(record.data.returnedAt)} · مدير الإعادة:{" "}
            {record.data.returnedByName || "غير مسجل"}
          </Text>
          {record.data.returnNotes ? (
            <Text style={styles.text}>
              ملاحظات الإعادة: {record.data.returnNotes}
            </Text>
          ) : null}
        </>
      ) : null}
      {record.data.receiptNotes ? (
        <Text style={styles.text}>
          ملاحظات الاستلام: {record.data.receiptNotes}
        </Text>
      ) : null}
      {record.data.resolutionNotes ? (
        <Text style={styles.text}>
          بيان معالجة الملاحظة: {record.data.resolutionNotes} ·{" "}
          {time(record.data.resolvedAt)} · المسؤول:{" "}
          {record.data.resolvedByName || record.data.resolvedBy || "غير مسجل"}
        </Text>
      ) : null}
      {record.status === "filed" ? (
        <>
          <Text style={styles.title}>محفوظ دون تنفيذ — حالة نهائية</Text>
          <Text style={styles.text}>
            سبب حفظ الطلب دون تنفيذ: {record.data.filingReason || "غير مسجل"}
          </Text>
          <Text style={styles.text}>
            تاريخ الحفظ: {time(record.data.filedAt)} · المسؤول:{" "}
            {record.data.filedByName || "غير مسجل"}
          </Text>
        </>
      ) : null}
    </View>
  );
}

export function ProductionOrderInboxCard(
  props: PanelProps & {
    record: OpRecord;
    requestMaterials?: () => void;
    /** Reuse the signed decision flow without repeating the order or sender controls. */
    decisionOnly?: boolean;
  },
) {
  const { record, decisionOnly = false } = props;
  const router = useRouter();
  const { user } = useAuth();
  const [decision, setDecision] = useState<"" | "receive" | "return">("");
  const [notes, setNotes] = useState("");
  const [returnNotes, setReturnNotes] = useState("");
  const [reason, setReason] = useState("");
  const [signature, setSignature] = useState("");
  const [reassigning, setReassigning] = useState(false);
  const [receiver, setReceiver] = useState(String(record.assigneeId ?? ""));
  const [sendSignature, setSendSignature] = useState("");
  const assigned = !!user && record.assigneeId === user.id;
  const canReceive = assigned && canManageProducts(user);
  const canExecute =
    !!user &&
    user.isActive !== 0 &&
    (user.role === "admin" || operationDepartment(user) === "production");
  const received = orderReceiptIsCurrent(record);
  const hasEffects = orderHasVisibleEffects(
    props.accountingSnapshot ?? props.snapshot,
    record.id,
  );
  const reviewable =
    record.status === "sent" &&
    !hasEffects &&
    record.data.returnPending !== true;
  const pending = reviewable && !received;
  const canReassign =
    pending &&
    !!user &&
    user.isActive !== 0 &&
    (user.role === "admin" || record.ownerId === user.id);
  const receiverName =
    props.snapshot.staff.find((person) => person.id === record.assigneeId)
      ?.name ||
    (assigned ? user?.name : record.data.assigneeName) ||
    `الحساب #${record.assigneeId ?? "غير معيّن"}`;
  const currentName = user ? `${user.name} (#${user.id})` : "غير مسجل الدخول";
  const action = useAction(async (command) => {
    const result = await props.run(command);
    if (!result) throw new Error("تعذر تأكيد القرار؛ احتُفظ بالحقول والتوقيع");
    return result;
  }, props.busy);
  const decide = () =>
    action.perform(
      async () => {
        if (!canReceive)
          throw new Error(
            "الاستلام لمدير أو مشرف الإنتاج النشط المعيّن أو الأدمن المعيّن فقط",
          );
        if (!reviewable || (decision === "receive" && received))
          throw new Error(
            "الإرسال الحالي مستلم أو له آثار إنتاج أو صرف أو لم يعد متاحًا؛ حدّث البيانات",
          );
        if (!decision)
          throw new Error("اختر استلام الأمر أو إعادته إلى المنشئ");
        if (decision === "return")
          requireText(reason, "سبب عدم الموافقة وملاحظات التعديل");
        requireSignature(signature);
        const result = await action.issue(
          decision === "receive" ? "order.receive" : "order.return",
          decision === "receive"
            ? { signature, ...(notes.trim() ? { notes: notes.trim() } : {}) }
            : {
                reason: reason.trim(),
                signature,
                ...(returnNotes.trim() ? { notes: returnNotes.trim() } : {}),
              },
          record,
        );
        if (
          !result?.record ||
          result.record.id !== record.id ||
          (decision === "receive"
            ? result.record.status !== "sent" ||
              !orderReceiptIsCurrent(result.record) ||
              result.record.data.receivedBy !== user?.id ||
              result.record.data.sendCount !== record.data.sendCount
            : result.record.status !== "returned" ||
              result.record.data.returnReason !== reason.trim() ||
              result.record.data.returnPending !== true ||
              result.record.data.returnedTo !== record.ownerId)
        )
          throw new Error(
            "تعذر تأكيد القرار من الخادم؛ بقيت الحقول والتوقيع. حدّث البيانات قبل التنفيذ",
          );
        setDecision("");
        setSignature("");
        setNotes("");
        setReason("");
        setReturnNotes("");
      },
      decision === "return"
        ? "تم الحفظ بدون تنفيذ — معاد إلى المرسل للمعالجة؛ لا يتاح التنفيذ قبل المعالجة وإعادة الإرسال والاستلام الجديد."
        : "تم الاستلام والحفظ بالتوقيع والموافقة؛ أصبح التنفيذ وطلب المواد الاختياري متاحين.",
    );
  const reassign = () =>
    action.perform(async () => {
      if (!canReassign)
        throw new Error(
          "تغيير المستلم للمنشئ أو الأدمن فقط قبل الاستلام وأي آثار",
        );
      const assigneeId = Number(receiver);
      if (
        !Number.isSafeInteger(assigneeId) ||
        assigneeId <= 0 ||
        !directorStaff(props.snapshot).some(
          (person) => person.id === assigneeId,
        )
      )
        throw new Error("اختر مدير الإنتاج المستلم من القائمة المفعّلة");
      requireSignature(sendSignature);
      const result = await action.issue(
        "order.send",
        { assigneeId, signature: sendSignature },
        record,
      );
      if (
        !result?.record ||
        result.record.id !== record.id ||
        result.record.status !== "sent" ||
        result.record.assigneeId !== assigneeId ||
        orderReceiptIsCurrent(result.record)
      )
        throw new Error(
          "تعذر تأكيد تغيير المستلم وإعادة الإرسال؛ بقي الاختيار والتوقيع",
        );
      setReassigning(false);
      setSendSignature("");
    }, "تم تغيير المستلم وإعادة إرسال الأمر صراحةً؛ يلزم استلام الإرسال الجديد بالتوقيع.");
  const executable =
    received &&
    canExecute &&
    record.status === "sent" &&
    record.data.returnPending !== true &&
    decision !== "return" &&
    !action.disabled;
  if (decisionOnly && (!canReceive || !reviewable)) return null;
  const content = (
    <>
      {!decisionOnly ? (
        <>
          <OrderDetails record={record} snapshot={props.snapshot} />
          <OrderReviewDetails record={record} />
          <Text style={styles.text}>
            المستلم المعيّن: {receiverName} · الحساب الحالي: {currentName}
          </Text>
          <Text style={styles.text}>
            استلام أمر الإنتاج:{" "}
            {received
              ? `تم الاستلام والحفظ · ${record.data.receivedByName || record.data.receivedBy} · ${time(record.data.receivedAt)}`
              : "مرسل — بانتظار الاستلام والموافقة"}
          </Text>
        </>
      ) : null}
      {record.status === "sent" && (!received || (canReceive && reviewable)) ? (
        <>
          <Notice
            text={
              decisionOnly
                ? "اختر «تم الاستلام والموافقة» أو «تعديل والإعادة للمرسل»، ثم أدخل ملاحظاتك ووقّع وأكّد بالزر الأخير. الضغط الأول لا يحفظ أو ينفذ الأمر."
                : hasEffects
                  ? `المستلم المعيّن: ${receiverName}؛ الحساب الحالي: ${currentName}. القرار غير متاح لوجود آثار إنتاج أو صرف؛ حدّث البيانات.`
                  : canReceive
                    ? `المستلم المعيّن: ${receiverName}؛ الحساب الحالي: ${currentName}. اختر «تم الاستلام والموافقة» أو «تعديل والإعادة للمرسل» بسبب عدم الموافقة وملاحظات التعديل، ثم وقّع وأكّد. عرض الأمر لا يعني استلامه.`
                    : `المستلم المعيّن: ${receiverName}؛ الحساب الحالي: ${currentName}. ${!assigned ? "حسابك ليس المستلم المعيّن؛ حتى الأدمن غير المعيّن لا يستلم أو يعيد نيابةً عنه." : "حسابك غير مفعّل أو لا يملك دور مدير/مشرف الإنتاج أو الأدمن المعيّن."}${canReassign ? " لتغيير التعيين افتح «تغيير المستلم وإعادة إرسال الأمر»، اختر المدير ثم وقّع وأكّد إعادة الإرسال صراحةً." : " القرار متاح للمستلم المعيّن المؤهل فقط."}`
            }
            tone="warning"
          />
          <View style={styles.orderActions}>
            <View style={styles.orderAction}>
              <Button
                title="تم الاستلام والموافقة"
                disabled={action.disabled || !canReceive || !pending}
                onPress={() => {
                  if (canReceive && pending && !action.disabled)
                    setDecision("receive");
                }}
              />
            </View>
            <View style={styles.orderAction}>
              <Button
                title="تعديل والإعادة للمرسل"
                secondary
                disabled={action.disabled || !canReceive || !reviewable}
                onPress={() => {
                  if (canReceive && reviewable && !action.disabled)
                    setDecision("return");
                }}
              />
            </View>
          </View>
          {decision &&
          canReceive &&
          reviewable &&
          (decision === "return" || !received) ? (
            <View style={styles.group}>
              <Text style={styles.title}>
                {decision === "receive"
                  ? "قرار استلام أمر الإنتاج"
                  : "قرار إعادة الأمر إلى المنشئ"}{" "}
                — {record.reference}
              </Text>
              {decision === "return" ? (
                <>
                  <Field
                    label="سبب عدم الموافقة وملاحظات التعديل"
                    value={reason}
                    onChange={setReason}
                    multiline
                  />
                  <Field
                    label="ملاحظات الإعادة (اختياري)"
                    value={returnNotes}
                    onChange={setReturnNotes}
                    multiline
                  />
                </>
              ) : (
                <Field
                  label="ملاحظات الاستلام (اختياري)"
                  value={notes}
                  onChange={setNotes}
                  multiline
                />
              )}
              <Text style={styles.muted}>
                راجع البيانات أعلاه، ثم وقّع قرارك وأكّده بالزر الأخير.
              </Text>
              <Signature value={signature} onChange={setSignature} />
              <Row>
                <Button
                  title={
                    decision === "receive"
                      ? "تأكيد استلام أمر الإنتاج"
                      : "تأكيد إعادة أمر الإنتاج"
                  }
                  disabled={action.disabled}
                  onPress={() => void decide()}
                />
                <Button
                  title="السابق"
                  secondary
                  disabled={action.disabled}
                  onPress={() => setDecision("")}
                />
              </Row>
            </View>
          ) : null}
          {!decisionOnly && canReassign ? (
            <>
              <Button
                title="تغيير المستلم وإعادة إرسال الأمر"
                secondary
                disabled={action.disabled}
                onPress={() => {
                  if (canReassign && !action.disabled)
                    setReassigning(!reassigning);
                }}
              />
              {reassigning ? (
                <View style={styles.group}>
                  <Notice text="إعادة التعيين إجراء إرسال جديد بتوقيعك، وليست استلامًا نيابةً عن المستلم. لا يحدث أي إرسال عند فتح هذا النموذج." />
                  <Select
                    label="مدير الإنتاج المستلم"
                    value={receiver}
                    onChange={setReceiver}
                    options={workerOptions(
                      directorStaff(props.snapshot),
                      "اختر المستلم المفعّل صراحةً",
                    )}
                  />
                  <Signature
                    value={sendSignature}
                    onChange={setSendSignature}
                  />
                  <Button
                    title="تأكيد تغيير المستلم وإعادة الإرسال"
                    disabled={action.disabled}
                    onPress={() => void reassign()}
                  />
                  <Button
                    title="السابق"
                    secondary
                    disabled={action.disabled}
                    onPress={() => setReassigning(false)}
                  />
                </View>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
      {action.notices}
      {!decisionOnly ? (
        <>
          {record.status === "sent" ? (
            <Row>
              <Button
                title={`تنفيذ الأمر ${record.reference}`}
                disabled={!executable}
                onPress={() => {
                  if (executable)
                    router.push(
                      `/operations/production?orderId=${encodeURIComponent(record.id)}` as any,
                    );
                }}
              />
              <Button
                title={`طلب مواد خام للأمر ${record.reference}`}
                secondary
                disabled={!executable}
                onPress={() => {
                  if (executable) props.requestMaterials?.();
                }}
              />
            </Row>
          ) : (
            <Notice text="هذا الأمر غير جاهز للإنتاج؛ «تم الحفظ بدون تنفيذ» يعني معادًا إلى المرسل للمعالجة في أوامر الإنتاج، أما المحفوظ دون تنفيذ نهائيًا فللقراءة والطباعة فقط." />
          )}
          <RecordPrint
            record={record}
            snapshot={props.snapshot}
            disabled={props.busy}
          />
        </>
      ) : null}
    </>
  );
  return decisionOnly ? (
    <View style={styles.group}>{content}</View>
  ) : (
    <Card title={`أمر محوّل للإنتاج — ${record.reference}`}>{content}</Card>
  );
}

export function YarnPanel(props: PanelProps) {
  const [open, setOpen] = useState(false);
  const [orderId, setOrderId] = useState("");
  const { user } = useAuth();
  const canProduce = materialsManager(user, "production");
  const orders = props.snapshot.records.filter(
    (record) =>
      record.kind === "production_order" &&
      record.status === "sent" &&
      record.data.returnPending !== true,
  );
  const requests = props.snapshot.records
    .filter((record) => record.kind === "yarn_request")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <View style={styles.panel}>
      <Notice text="الأمر يرسل لمدير الإنتاج؛ يلزم استلام أمر الإنتاج بالتوقيع أولًا. بعد الاستلام يبدأ التنفيذ مباشرة أو يطلب مواد خام من المستودع عند الحاجة فقط. طلب المواد لا يعني صرفها أو استلامها." />
      {orders.map((order) => (
        <ProductionOrderInboxCard
          key={order.id}
          {...props}
          record={order}
          requestMaterials={() => {
            setOrderId(order.id);
            setOpen(true);
          }}
        />
      ))}
      <Button
        title={open ? "إخفاء طلب المواد" : "طلب خيوط ومواد خام جديد"}
        onPress={() => {
          setOrderId("");
          setOpen(!open);
        }}
        disabled={props.busy || !canProduce}
      />
      {open ? (
        <Card title="طلب خيوط الإنتاج والمواد الخام">
          <YarnForm
            key={orderId || "new-materials-request"}
            {...props}
            initialOrderId={orderId}
            close={() => setOpen(false)}
          />
        </Card>
      ) : null}
      {!requests.length ? (
        <Empty text="لا توجد طلبات خيوط ومواد خام ضمن صلاحياتك." />
      ) : (
        requests.map((record) => (
          <YarnCard key={record.id} {...props} record={record} />
        ))
      )}
    </View>
  );
}
