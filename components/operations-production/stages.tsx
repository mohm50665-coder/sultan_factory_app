import React, { useEffect, useRef, useState } from "react";
import { Modal, ScrollView, View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord } from "../../shared/operations-model";
import { pairsText, STAGE_NAMES } from "../../shared/operations-model";
import { productionOrderIdentity } from "../../shared/operations-order-tracking";
import { useAuth } from "../../lib/auth-context";
import {
  isCompletedStageCustody,
  validateStageDeliveryResponse,
} from "../../shared/operations-stage-delivery-response";
import type { OpCommand } from "../../shared/operations-model";
import {
  Button,
  Card,
  Empty,
  Field,
  Notice,
  Quantity,
  Row,
  Select,
  Signature,
  printRecords,
} from "../operations-ui";
import {
  Header,
  integer,
  number,
  OrderMediaGallery,
  PanelProps,
  RecordPrint,
  requireSignature,
  stageStaff,
  styles,
  time,
  useAction,
  workerOptions,
} from "./common";
import { Storage } from "./storage";
const normalRoute = [
  "rosso",
  "qalb",
  "kawiya",
  "inspection",
  "packing",
  "storage",
];
const antiSlipRoute = [
  "rosso",
  "qalb",
  "antislip",
  "kawiya",
  "inspection",
  "packing",
  "storage",
];
type DeliveryConfirmation = {
  actorId: number;
  record: OpRecord;
  receiver: string;
  repeated: boolean;
};
function StageCard(
  props: PanelProps & {
    record: OpRecord;
    onSaved?: (confirmation: DeliveryConfirmation) => void;
  },
) {
  const { record, snapshot } = props;
  const [first, setFirst] = useState(0);
  const [second, setSecond] = useState(0);
  const [damagedFirst, setDamagedFirst] = useState(0);
  const [damagedSecond, setDamagedSecond] = useState(0);
  const [converted, setConverted] = useState(0);
  const [damageReason, setDamageReason] = useState("");
  const [receiver, setReceiver] = useState("");
  const [signature, setSignature] = useState("");
  const { user } = useAuth();
  const retry = useRef<{ fingerprint: string; command: OpCommand } | null>(
    null,
  );
  const action = useAction(async (command) => {
    if (command.action !== "stage.deliver") return props.run(command);
    const fingerprint = JSON.stringify([
      command.id,
      command.version,
      command.data,
    ]);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, command };
    const submitted = retry.current!.command;
    const result = await props.run(submitted);
    validateStageDeliveryResponse(result, submitted, snapshot, user?.id);
    retry.current = null;
    return result;
  }, props.busy);
  const change =
    <T,>(setter: (value: T) => void) =>
    (value: T) => {
      setter(value);
      setSignature("");
    };
  const convertPairs = record.data.stage === "inspection" ? converted : 0;
  const hasDamage = damagedFirst + damagedSecond > 0;
  const route =
    record.data.type === "مانع انزلاق" ? antiSlipRoute : normalRoute;
  const next = route[route.indexOf(record.data.stage) + 1];
  const remainingFirst = number(record.data.remainingFirstPairs);
  const remainingSecond = number(record.data.remainingSecondPairs);
  const afterFirst = remainingFirst - first - damagedFirst - convertPairs;
  const afterSecond = remainingSecond + convertPairs - second - damagedSecond;
  const canDeliver =
    !!record.data.receivedAt && ["received", "partial"].includes(record.status);
  const lastDamageReason =
    record.data.damageReason ||
    snapshot.events
      .filter(
        (event) =>
          event.recordId === record.id &&
          event.action === "stage.deliver" &&
          typeof event.snapshot.damageReason === "string" &&
          event.snapshot.damageReason.trim(),
      )
      .sort((a, b) => b.version - a.version || b.at.localeCompare(a.at))[0]
      ?.snapshot.damageReason;
  const receive = () =>
    action.perform(async () => {
      requireSignature(signature);
      await action.issue("stage.receive", { signature }, record);
      setSignature("");
    });
  const deliver = () =>
    action.perform(async () => {
      requireSignature(signature);
      if (!canDeliver)
        throw new Error("استلم العهدة أولًا؛ لا تسليم قبل الاستلام");
      if (
        ![first, second, damagedFirst, damagedSecond, convertPairs].every(
          integer,
        )
      )
        throw new Error(
          "جميع كميات الأزواج يجب أن تكون أعدادًا صحيحة غير سالبة",
        );
      if (afterFirst < 0 || afterSecond < 0)
        throw new Error(
          "الكميات تتجاوز الرصيد؛ التحويل يخصم من الأول ويضيف للثاني مرة واحدة",
        );
      if (first + second + damagedFirst + damagedSecond + convertPairs <= 0)
        throw new Error("أدخل كمية للتسليم أو التالف أو التحويل");
      if (hasDamage && !damageReason.trim())
        throw new Error(
          "سبب التالف مطلوب عند تسجيل تالف النخب الأول أو الثاني",
        );
      if (
        hasDamage &&
        (damageReason.length > 2000 ||
          /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(damageReason))
      )
        throw new Error(
          "سبب التالف يجب أن يكون نصًا صالحًا لا يتجاوز 2000 حرف",
        );
      if (
        !next ||
        !stageStaff(snapshot, next).some(
          (person) => person.id === Number(receiver),
        )
      )
        throw new Error(
          `اختر موظفًا من المرحلة التالية: ${STAGE_NAMES[next] ?? "—"}`,
        );
      const result = await action.issue(
        "stage.deliver",
        {
          firstPairs: first,
          secondPairs: second,
          damagedFirstPairs: damagedFirst,
          damagedSecondPairs: damagedSecond,
          convertPairs,
          damageReason: hasDamage ? damageReason.trim() : "",
          receiverId: Number(receiver),
          signature,
        },
        record,
      );
      if (user && user.isActive !== 0)
        props.onSaved?.({
          actorId: user.id,
          record: result.record,
          repeated: result.idempotent,
          receiver:
            snapshot.staff.find((person) => person.id === Number(receiver))
              ?.name ?? receiver,
        });
      setFirst(0);
      setSecond(0);
      setDamagedFirst(0);
      setDamagedSecond(0);
      setConverted(0);
      setDamageReason("");
      setSignature("");
    });
  return (
    <Card
      title={`${STAGE_NAMES[record.data.stage] ?? record.data.stage} · ${record.reference}`}
      tone={isCompletedStageCustody(record) ? "success" : undefined}
    >
      {isCompletedStageCustody(record) ? (
        <Text style={styles.title}>تم الحفظ — أُنجزت العهدة</Text>
      ) : record.status === "partial" ? (
        <Text style={styles.title}>عهدة جزئية — لم تُنجز بعد</Text>
      ) : null}
      <Header record={record} snapshot={snapshot} />
      <Text style={styles.text}>
        {record.data.name} · {record.data.size} · {record.data.color} ·{" "}
        {record.data.type}
      </Text>
      <Text style={styles.muted}>
        المسار: {route.map((stage) => STAGE_NAMES[stage]).join(" ← ")}
      </Text>
      <Text style={styles.text} selectable>
        باركود التتبع: {record.data.barcode}
      </Text>
      <OrderMediaGallery record={record} snapshot={snapshot} />
      <Text style={styles.muted}>
        الاستلام: {time(record.data.receivedAt)} · التسليم الأخير:{" "}
        {time(record.data.deliveredAt)}
      </Text>
      <View style={styles.summary}>
        <Text style={styles.text}>رصيد أول: {pairsText(remainingFirst)}</Text>
        <Text style={styles.text}>رصيد ثانٍ: {pairsText(remainingSecond)}</Text>
      </View>
      <Text style={styles.muted}>
        الكمية الواردة: أول {number(record.data.firstPairs)} · ثانٍ{" "}
        {number(record.data.secondPairs)} | المسلّم: أول{" "}
        {number(record.data.deliveredFirstPairs)} · ثانٍ{" "}
        {number(record.data.deliveredSecondPairs)} | تالف{" "}
        {number(record.data.damagedPairs)} · محوّل إلى ثانٍ{" "}
        {number(record.data.convertedPairs)}
      </Text>
      {lastDamageReason ? (
        <Text style={styles.text}>
          آخر سبب تالف محفوظ: {String(lastDamageReason)}
        </Text>
      ) : null}
      {record.status === "pending" ? (
        <>
          <Notice text="الإجراء المطلوب: توقيع استلام العهدة. لا يمكن إرسالها للمرحلة التالية قبل الاستلام." />
          <Signature value={signature} onChange={setSignature} />
          <Button
            title="استلام العهدة وتوثيق الوقت"
            disabled={action.disabled}
            onPress={() => void receive()}
          />
        </>
      ) : record.data.stage === "storage" ? (
        <Storage {...props} />
      ) : canDeliver ? (
        <>
          <Notice
            text={`الإجراء المطلوب: تسليم جزئي أو كامل إلى ${STAGE_NAMES[next] ?? "المرحلة التالية"} مع حفظ التالف والمتبقي.`}
          />
          <Row>
            <Quantity
              label="تسليم نخب أول"
              value={first}
              onChange={change(setFirst)}
            />
            <Quantity
              label="تسليم نخب ثاني"
              value={second}
              onChange={change(setSecond)}
            />
            <Quantity
              label="تالف نخب أول"
              value={damagedFirst}
              onChange={change(setDamagedFirst)}
            />
            <Quantity
              label="تالف نخب ثاني"
              value={damagedSecond}
              onChange={change(setDamagedSecond)}
            />
            {record.data.stage === "inspection" ? (
              <Quantity
                label="تحويل نخب أول إلى نخب ثاني"
                value={converted}
                onChange={change(setConverted)}
              />
            ) : null}
          </Row>
          {hasDamage ? (
            <Field
              label="سبب التالف"
              multiline
              value={damageReason}
              onChange={change(setDamageReason)}
            />
          ) : null}
          <Text style={styles.text}>
            المتبقي بعد الإجراء المقترح: أول {afterFirst} زوج · ثانٍ{" "}
            {afterSecond} زوج
          </Text>
          {afterFirst < 0 || afterSecond < 0 ? (
            <Notice
              text="الكميات تتجاوز الرصيد؛ عدّلها قبل الإرسال."
              tone="error"
            />
          ) : null}
          <Row>
            <Button
              title="تعبئة كامل الرصيد للتسليم"
              secondary
              disabled={action.disabled}
              onPress={() => {
                setFirst(remainingFirst);
                setSecond(remainingSecond);
                setDamagedFirst(0);
                setDamagedSecond(0);
                setConverted(0);
                setDamageReason("");
                setSignature("");
              }}
            />
            <Button
              title="مسح كميات الإجراء"
              secondary
              disabled={action.disabled}
              onPress={() => {
                setFirst(0);
                setSecond(0);
                setDamagedFirst(0);
                setDamagedSecond(0);
                setConverted(0);
                setDamageReason("");
                setSignature("");
              }}
            />
          </Row>
          <Select
            label={`الموظف المستلم — ${STAGE_NAMES[next] ?? "—"}`}
            value={receiver}
            onChange={change(setReceiver)}
            options={workerOptions(stageStaff(snapshot, next))}
          />
          {!stageStaff(snapshot, next).length ? (
            <Notice
              text="لا يوجد موظف نشط مسجل للمرحلة التالية. اطلب من الإدارة ضبط قسم الموظف؛ لا يتم التحويل إلى قسم آخر."
              tone="warning"
            />
          ) : null}
          {record.data.stage === "inspection" ? (
            <Text style={styles.muted}>
              التحويل إلى ثانٍ لا يضاعف الإنتاج. يمكن تسليم الأزواج المحوّلة ضمن
              كمية الثاني أو إبقاؤها في رصيده.
            </Text>
          ) : null}
          <Signature value={signature} onChange={setSignature} />
          <Button
            title="حفظ التسوية وإرسال للمرحلة التالية"
            disabled={action.disabled || afterFirst < 0 || afterSecond < 0}
            onPress={() => void deliver()}
          />
        </>
      ) : (
        <Notice text="لا يوجد تسليم متاح لهذه الحالة؛ السجل مكتمل أو يحتاج استلامًا صحيحًا." />
      )}
      {action.notices}
      <RecordPrint record={record} snapshot={snapshot} disabled={props.busy} />
    </Card>
  );
}
export function StagesPanel(props: PanelProps) {
  const [stage, setStage] = useState("");
  const [status, setStatus] = useState("open");
  const [worker, setWorker] = useState("");
  const [search, setSearch] = useState("");
  const { user } = useAuth();
  const actorId = user && user.isActive !== 0 ? user.id : null;
  const scope = useRef({ actorId, generation: 0 });
  if (scope.current.actorId !== actorId)
    scope.current = { actorId, generation: scope.current.generation + 1 };
  const generation = scope.current.generation;
  const mounted = useRef(true);
  const [confirmation, setConfirmation] = useState<
    (DeliveryConfirmation & { generation: number }) | null
  >(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setConfirmation(null);
  }, [actorId]);
  const saved = (receipt: DeliveryConfirmation) => {
    if (
      mounted.current &&
      actorId !== null &&
      receipt.actorId === actorId &&
      scope.current.actorId === actorId &&
      scope.current.generation === generation
    )
      setConfirmation({ ...receipt, generation });
  };
  const visibleConfirmation =
    confirmation &&
    confirmation.actorId === actorId &&
    confirmation.generation === generation
      ? confirmation
      : null;
  const action = useAction(props.run, props.busy);
  const records = props.snapshot.records
    .filter(
      (record) =>
        record.kind === "stage" &&
        (!stage || record.data.stage === stage) &&
        (!worker || String(record.assigneeId) === worker) &&
        (!status || status === "open"
          ? !status ||
            !["delivered", "stored", "transferred", "completed"].includes(
              record.status,
            )
          : record.status === status) &&
        `${record.reference} ${record.data.name} ${record.data.barcode} ${productionOrderIdentity(props.snapshot.records, record)?.orderNumber ?? ""}`.includes(
          search,
        ),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const workers = props.snapshot.staff.filter((person) =>
    props.snapshot.records.some(
      (record) => record.kind === "stage" && record.assigneeId === person.id,
    ),
  );
  return (
    <View style={styles.panel}>
      <Notice text="صندوق عهد المراحل المعيّنة حسب صلاحيات الخادم. يظهر المسؤول والرصيد والإجراء المطلوب لكل سجل؛ لا يتاح التسليم قبل الاستلام." />
      <Row>
        <Select
          label="المرحلة"
          value={stage}
          onChange={setStage}
          options={[
            { label: "جميع المراحل", value: "" },
            ...Object.entries(STAGE_NAMES).map(([value, label]) => ({
              label,
              value,
            })),
          ]}
        />
        <Select
          label="الحالة"
          value={status}
          onChange={setStatus}
          options={[
            { label: "العهد المفتوحة", value: "open" },
            { label: "جميع الحالات", value: "" },
            { label: "بانتظار الاستلام", value: "pending" },
            { label: "مستلمة", value: "received" },
            { label: "جزئية", value: "partial" },
            { label: "مسلمة بالكامل", value: "delivered" },
            { label: "محولة للمخزون", value: "stored" },
          ]}
        />
        <Select
          label="الموظف المسؤول"
          value={worker}
          onChange={setWorker}
          options={workerOptions(workers, "جميع الموظفين المعروضين")}
        />
        <Field
          label="بحث برقم الطلب أو المرجع أو المنتج أو الباركود"
          value={search}
          onChange={setSearch}
        />
      </Row>
      <Button
        title="طباعة تفاصيل المراحل المعروضة"
        secondary
        disabled={action.disabled}
        onPress={() =>
          void action.perform(
            () =>
              Promise.resolve(
                printRecords(
                  "تقرير عهد مراحل التصنيع — الفلاتر المعروضة",
                  records.map((record) => {
                    const identity = productionOrderIdentity(
                      props.snapshot.records,
                      record,
                    );
                    return {
                      المرجع: record.reference,
                      ...(identity
                        ? {
                            "رقم الطلب": identity.orderNumber,
                            "تاريخ الطلب": time(identity.orderDate),
                          }
                        : {}),
                      المرحلة: STAGE_NAMES[record.data.stage],
                      المسؤول:
                        props.snapshot.staff.find(
                          (person) => person.id === record.assigneeId,
                        )?.name ?? record.assigneeId,
                      الحالة: record.status,
                      المنتج: record.data.name,
                      المقاس: record.data.size,
                      اللون: record.data.color,
                      الباركود: record.data.barcode,
                      أول: record.data.firstPairs,
                      ثان: record.data.secondPairs,
                      متبقي_أول: record.data.remainingFirstPairs,
                      متبقي_ثان: record.data.remainingSecondPairs,
                      تالف: record.data.damagedPairs,
                      محول_للثاني: record.data.convertedPairs,
                      الاستلام: time(record.data.receivedAt),
                      آخر_تسليم: time(record.data.deliveredAt),
                    };
                  }),
                ),
              ),
            "تم فتح تقرير المراحل المعروضة للطباعة.",
          )
        }
      />
      {action.notices}
      {!records.length ? (
        <Empty text="لا توجد عهد مراحل تطابق الفلاتر في صندوقك المخوّل." />
      ) : (
        records.map((record) => (
          <StageCard
            key={`${actorId}:${generation}:${record.id}:${record.version}`}
            {...props}
            record={record}
            onSaved={saved}
          />
        ))
      )}
      {visibleConfirmation ? (
        <Modal
          transparent
          visible
          animationType="fade"
          onRequestClose={() => setConfirmation(null)}
        >
          <View
            style={{
              flex: 1,
              backgroundColor: "rgba(0,0,0,0.35)",
              padding: 16,
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <View
              accessibilityViewIsModal
              style={{
                width: "100%",
                maxWidth: 480,
                maxHeight: "90%",
                backgroundColor: "white",
                borderRadius: 14,
                padding: 20,
                gap: 12,
                direction: "rtl",
              }}
            >
              <ScrollView contentContainerStyle={{ gap: 12 }}>
                <Text accessibilityRole="alert" style={styles.title}>
                  تم الحفظ
                </Text>
                <Text style={styles.text}>
                  {visibleConfirmation.repeated
                    ? "سبق حفظ هذه التسوية؛ لم يتكرر التسليم أو خصم العهدة."
                    : "تم حفظ تسوية العهدة وتوثيقها."}
                </Text>
                <Text style={styles.text}>
                  مرجع العهدة: {visibleConfirmation.record.reference}
                </Text>
                <Text style={styles.text}>
                  {isCompletedStageCustody(visibleConfirmation.record)
                    ? "تم الحفظ — أُنجزت العهدة"
                    : "الحالة: جزئية — لم تُنجز العهدة بعد"}
                </Text>
                <Text style={styles.text}>
                  وقت الحفظ: {time(visibleConfirmation.record.data.deliveredAt)}
                </Text>
                <Text style={styles.text}>
                  المستلم المعيّن: {visibleConfirmation.receiver}
                </Text>
                <Text style={styles.text}>
                  المتبقي: نخب أول{" "}
                  {pairsText(
                    visibleConfirmation.record.data.remainingFirstPairs,
                  )}{" "}
                  · نخب ثاني{" "}
                  {pairsText(
                    visibleConfirmation.record.data.remainingSecondPairs,
                  )}
                </Text>
                <Text style={styles.muted}>
                  هذه النتيجة تخص العهدة فقط، ولا تعني اكتمال أمر الإنتاج.
                </Text>
              </ScrollView>
              {isCompletedStageCustody(visibleConfirmation.record) ? (
                <Button
                  title="عرض العهدة المنجزة"
                  secondary
                  onPress={() => {
                    setStatus("delivered");
                    setConfirmation(null);
                  }}
                />
              ) : null}
              <Button
                title="إغلاق تأكيد الحفظ"
                onPress={() => setConfirmation(null)}
              />
            </View>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}
