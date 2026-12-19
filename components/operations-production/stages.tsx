import React, { useState } from "react";
import { Text, View } from "react-native";
import type { OpRecord } from "../../shared/operations-model";
import { pairsText, STAGE_NAMES } from "../../shared/operations-model";
import { productionOrderIdentity } from "../../shared/operations-order-tracking";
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
function StageCard(props: PanelProps & { record: OpRecord }) {
  const { record, snapshot } = props;
  const [first, setFirst] = useState(0);
  const [second, setSecond] = useState(0);
  const [damagedFirst, setDamagedFirst] = useState(0);
  const [damagedSecond, setDamagedSecond] = useState(0);
  const [converted, setConverted] = useState(0);
  const [receiver, setReceiver] = useState("");
  const [signature, setSignature] = useState("");
  const action = useAction(props.run, props.busy);
  const route =
    record.data.type === "مانع انزلاق" ? antiSlipRoute : normalRoute;
  const next = route[route.indexOf(record.data.stage) + 1];
  const remainingFirst = number(record.data.remainingFirstPairs);
  const remainingSecond = number(record.data.remainingSecondPairs);
  const afterFirst = remainingFirst - first - damagedFirst - converted;
  const afterSecond = remainingSecond + converted - second - damagedSecond;
  const canDeliver =
    !!record.data.receivedAt && ["received", "partial"].includes(record.status);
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
        ![first, second, damagedFirst, damagedSecond, converted].every(integer)
      )
        throw new Error(
          "جميع كميات الأزواج يجب أن تكون أعدادًا صحيحة غير سالبة",
        );
      if (afterFirst < 0 || afterSecond < 0)
        throw new Error(
          "الكميات تتجاوز الرصيد؛ التحويل يخصم من الأول ويضيف للثاني مرة واحدة",
        );
      if (first + second + damagedFirst + damagedSecond + converted <= 0)
        throw new Error("أدخل كمية للتسليم أو التالف أو التحويل");
      if (
        !next ||
        !stageStaff(snapshot, next).some(
          (person) => person.id === Number(receiver),
        )
      )
        throw new Error(
          `اختر موظفًا من المرحلة التالية: ${STAGE_NAMES[next] ?? "—"}`,
        );
      await action.issue(
        "stage.deliver",
        {
          firstPairs: first,
          secondPairs: second,
          damagedFirstPairs: damagedFirst,
          damagedSecondPairs: damagedSecond,
          convertPairs: converted,
          receiverId: Number(receiver),
          signature,
        },
        record,
      );
      setFirst(0);
      setSecond(0);
      setDamagedFirst(0);
      setDamagedSecond(0);
      setConverted(0);
      setSignature("");
    });
  return (
    <Card
      title={`${STAGE_NAMES[record.data.stage] ?? record.data.stage} · ${record.reference}`}
    >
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
              label="تسليم أول — أزواج"
              value={first}
              onChange={setFirst}
            />
            <Quantity
              label="تسليم ثانٍ — أزواج"
              value={second}
              onChange={setSecond}
            />
            <Quantity
              label="تالف من الأول"
              value={damagedFirst}
              onChange={setDamagedFirst}
            />
            <Quantity
              label="تالف من الثاني"
              value={damagedSecond}
              onChange={setDamagedSecond}
            />
            <Quantity
              label="تحويل أول إلى ثانٍ"
              value={converted}
              onChange={setConverted}
            />
          </Row>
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
              }}
            />
          </Row>
          <Select
            label={`الموظف المستلم — ${STAGE_NAMES[next] ?? "—"}`}
            value={receiver}
            onChange={setReceiver}
            options={workerOptions(stageStaff(snapshot, next))}
          />
          {!stageStaff(snapshot, next).length ? (
            <Notice
              text="لا يوجد موظف نشط مسجل للمرحلة التالية. اطلب من الإدارة ضبط قسم الموظف؛ لا يتم التحويل إلى قسم آخر."
              tone="warning"
            />
          ) : null}
          <Signature value={signature} onChange={setSignature} />
          <Button
            title="حفظ التسوية وإرسال للمرحلة التالية"
            disabled={action.disabled || afterFirst < 0 || afterSecond < 0}
            onPress={() => void deliver()}
          />
          <Text style={styles.muted}>
            التحويل إلى ثانٍ لا يضاعف الإنتاج. يمكن تسليم الأزواج المحوّلة ضمن
            كمية الثاني أو إبقاؤها في رصيده.
          </Text>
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
            key={`${record.id}:${record.version}`}
            {...props}
            record={record}
          />
        ))
      )}
    </View>
  );
}
