import React, { useState } from "react";
import { Image, View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpData, OpRecord } from "@/shared/operations-model";
import { pairsText } from "@/shared/operations-model";
import { calculateGoalProgress } from "@/shared/operations-reports";
import {
  monthlyGoalActions,
  monthlyGoalStatusLabel,
} from "@/shared/operations-goals";
import { productionPlanHasEffects } from "@/shared/operations-production-source";
import { operationsSignatureError } from "@/shared/operations-order-approval";
import { Button, Notice, Row } from "../operations-ui";
import {
  dateTime,
  money,
  styles,
  useCommercialActor,
  type PanelProps,
} from "./common";
import { GoalManagerSigning } from "./goal-signing";

const eventTitles: Record<string, string> = {
  "goal.save": "إعداد الهدف وإرساله / إعادة إرساله للمدير العام",
  "goal.approve": "اعتماد المدير العام",
  "goal.return": "إعادة مسؤول التنفيذ للمعالجة",
  "goal.dispute": "اعتراض مدير التسويق",
  "goal.resolve": "حسم المدير العام للخلاف",
  "goal.receive": "استلام مسؤول التنفيذ والحفظ النهائي",
};
function SignedEvidence({
  label,
  signature,
  name,
  at,
  version,
  notes,
}: {
  label: string;
  signature?: string;
  name?: string;
  at?: string;
  version?: number;
  notes?: string;
}) {
  return (
    <View style={styles.item}>
      <Text style={styles.meta}>
        {label} · {name || "غير مسجل"} · {dateTime(at)}
        {version ? ` · نسخة المحتوى ${version}` : ""}
      </Text>
      {notes ? <Text style={styles.text}>{notes}</Text> : null}
      {signature && operationsSignatureError(signature) === null ? (
        <Image
          source={{ uri: signature }}
          accessibilityLabel={`توقيع ${label} — ${name || "الموقّع المسجل"}`}
          resizeMode="contain"
          style={{
            width: 220,
            maxWidth: "100%",
            height: 75,
            alignSelf: "flex-end",
          }}
        />
      ) : null}
    </View>
  );
}

export function MonthlyGoalDetails({
  record,
  snapshot,
  run,
  busy,
  onEdit,
}: PanelProps & { record: OpRecord; onEdit: () => void }) {
  const actor = useCommercialActor(snapshot);
  const [historyOpen, setHistoryOpen] = useState(false);
  const d = record.data;
  const progress = calculateGoalProgress(
    record,
    snapshot,
    new Date(snapshot.serverTime),
  ) as ReturnType<typeof calculateGoalProgress> & {
    metrics?: OpData[];
    items?: OpData[];
    itemsProgress?: OpData[];
  };
  const evidenceIncomplete = progress.evidenceComplete === false;
  const measured = (value: unknown) =>
    evidenceIncomplete ? "غير محسوب" : money(value);
  const percentage = (value: unknown) =>
    evidenceIncomplete || value == null ? "غير محسوب" : `${money(value)}%`;
  const person = (id: number) =>
    snapshot.staff.find((row) => row.id === id)?.name || `الحساب #${id}`;
  const pending = d.pendingActorId;
  const hasEffects = productionPlanHasEffects(snapshot, record);
  const allowed = monthlyGoalActions(record, actor.user, snapshot.staff);
  const events = snapshot.events
    .filter(
      (event) =>
        event.recordId === record.id && event.action.startsWith("goal."),
    )
    .slice()
    .sort(
      (a, b) => Date.parse(a.at) - Date.parse(b.at) || a.version - b.version,
    );
  const nextAction =
    record.status === "pending_general_approval"
      ? "اعتماد المدير العام"
      : record.status === "pending_executor_receipt"
        ? "الاستلام والموافقة أو الإعادة للمعالجة"
        : record.status === "returned_to_preparer"
          ? "معالجة الهدف وإعادة إرساله، أو اعتراض مدير التسويق الموثّق"
          : record.status === "pending_general_resolution"
            ? "حسم المدير العام للخلاف"
            : "المتابعة الفعلية — لا قبول أو تشغيل تلقائي";
  return (
    <View style={styles.item}>
      <Text style={styles.title}>
        {record.reference} — {d.name}
      </Text>
      <Text style={styles.text}>
        الحالة: {monthlyGoalStatusLabel(record.status)}
      </Text>
      <Text style={styles.meta}>
        الإجراء الآن عند:{" "}
        {pending ? person(pending) : "لا قرار معلّق — مستلم ومحفوظ نهائيًا"} ·
        المطلوب: {nextAction}
      </Text>
      <Text style={styles.meta}>
        مُعدّ الهدف: {d.preparerName || person(d.preparerId)} · المدير العام
        المعيّن: {person(d.generalManagerId)} · مسؤول التنفيذ:{" "}
        {d.executionName || person(d.executorId ?? record.assigneeId!)}
      </Text>
      <Text style={styles.meta}>
        الجوال: {d.executionContact?.phone || "غير مسجل"} · المنصب:{" "}
        {d.executionContact?.position || "غير مسجل"} · إصدار السجل{" "}
        {record.version} · نسخة المحتوى {d.contentVersion}
      </Text>
      <Text style={styles.text}>
        البداية: {dateTime(d.startAt)} · النهاية: {dateTime(d.endAt)} — الرياض
      </Text>
      <Text style={styles.meta}>
        إعداد الخادم: {dateTime(d.preparedAt)} · الحفظ النهائي:{" "}
        {dateTime(d.finalSavedAt)}
      </Text>
      {Array.isArray(d.lines)
        ? d.lines.map((line: OpData, index: number) => (
            <Text key={line.id || index} style={styles.text}>
              البند {index + 1}: {line.name} · النوع: {line.type} · المقاس:{" "}
              {line.size} · اللون: {line.color} · رقم اللون:{" "}
              {line.colorNumber || "بدون رقم"} · {pairsText(line.pairs)} —{" "}
              {line.pairs} زوج
            </Text>
          ))
        : null}
      {d.goalType === "sales" ? (
        <Text style={styles.text}>
          هدف الكمية: {pairsText(d.targetPairs || 0)} — {d.targetPairs} زوج ·
          نقدي {money(d.cashSalesAmount)} · آجل {money(d.creditSalesAmount)} ·
          الإجمالي {money(d.targetSalesAmount)} ريال
        </Text>
      ) : null}
      {d.goalType === "collection" ? (
        <Text style={styles.text}>
          التحصيل النقدي {money(d.cashCollectionAmount)} · التحويل{" "}
          {money(d.transferCollectionAmount)} · الإجمالي{" "}
          {money(d.targetCollectionAmount)} ريال
        </Text>
      ) : null}
      <Text style={styles.text}>
        المستهدف: {money(progress.target)} {progress.unit} · المتحقق:{" "}
        {measured(progress.achieved)} · المتبقي: {measured(progress.remaining)} ·
        الإنجاز: {percentage(progress.percent)}
      </Text>
      {evidenceIncomplete ? (
        <Notice text="أدلة التقدم غير مكتملة للفترة أو النسخة الحالية؛ المتحقق والمتبقي والزيادة والفرق والنسب غير محسوبة، ولا يُفترض صفر." />
      ) : null}
      {(progress.metrics || []).map((metric, index) => (
        <View key={metric.key || index} style={styles.item}>
          <Text style={styles.title}>
            {metric.label || metric.key || "مقياس الهدف"}
          </Text>
          <Text style={styles.text}>
            المستهدف: {money(metric.target)} · المتحقق: {measured(metric.achieved)}{" "}
            · المتبقي: {measured(metric.remaining)} · الزيادة:{" "}
            {measured(metric.excess)} · الفرق: {measured(metric.difference)}{" "}
            {metric.unit}
          </Text>
          <Text style={styles.meta}>
            الإنجاز: {percentage(metric.percent)} · الزيادة:{" "}
            {percentage(metric.excessPercent)}
          </Text>
        </View>
      ))}
      {(progress.itemsProgress || progress.items || []).map((item, index) => (
        <Text key={item.lineId || item.id || index} style={styles.text}>
          تقدم الصنف: {item.name || item.line?.name || `البند ${index + 1}`} ·
          مستهدف {money(item.target)} · متحقق {measured(item.achieved)} · متبقٍّ{" "}
          {measured(item.remaining)} · زيادة {measured(item.excess)} · فرق{" "}
          {measured(item.difference)} {item.unit || "زوج"} · الإنجاز{" "}
          {percentage(item.percent)} · نسبة الزيادة{" "}
          {percentage(item.excessPercent)}
        </Text>
      ))}
      {progress.notes.map((note, index) => (
        <Notice key={index} text={note} />
      ))}
      {d.generalApprovalNotes ? (
        <Notice text={`رأي المدير العام: ${d.generalApprovalNotes}`} />
      ) : null}
      {d.returnNotes ? (
        <Notice text={`رد مسؤول التنفيذ / الإنتاج: ${d.returnNotes}`} />
      ) : null}
      {d.disputeNotes ? (
        <Notice text={`اعتراض مدير التسويق: ${d.disputeNotes}`} />
      ) : null}
      {d.resolutionNotes ? (
        <Notice
          text={`حسم المدير العام: ${d.resolutionDecision === "execute" ? "التنفيذ" : "إعادة المعالجة"} — ${d.resolutionNotes}`}
        />
      ) : null}
      {d.receiptNotes ? (
        <Notice text={`ملاحظات الاستلام: ${d.receiptNotes}`} />
      ) : null}
      {hasEffects ? (
        <Notice text="للهدف آثار إنتاج فعلية؛ المصدر ثابت ولا يتاح تعديله أو إعادة توقيعه." />
      ) : (
        <GoalManagerSigning
          key={`${record.id}:${actor.user?.id}`}
          record={record}
          snapshot={snapshot}
          run={run}
          busy={busy}
        />
      )}
      <Row>
        {!hasEffects && allowed.includes("goal.save") ? (
          <Button
            title="معالجة / تعديل الهدف"
            secondary
            onPress={onEdit}
            disabled={busy}
          />
        ) : null}
        <Button
          title={
            historyOpen
              ? "إخفاء السجل الزمني والتوقيعات"
              : `عرض السجل الزمني والتوقيعات (${events.length})`
          }
          secondary
          onPress={() => setHistoryOpen(!historyOpen)}
        />
      </Row>
      {historyOpen ? (
        <View style={styles.stack}>
          <SignedEvidence
            label="إعداد الهدف"
            name={d.preparerName || person(d.preparerId)}
            signature={d.preparerSignature}
            at={d.preparedAt}
            version={d.preparedContentVersion}
          />
          {d.generalApprovedAt ? (
            <SignedEvidence
              label="اعتماد المدير العام"
              name={
                d.generalManagerName || person(d.generalManagerSignatureActorId)
              }
              signature={d.generalManagerSignature}
              at={d.generalApprovedAt}
              version={d.generalApprovedContentVersion}
              notes={d.generalApprovalNotes}
            />
          ) : null}
          {d.receivedAt ? (
            <SignedEvidence
              label="استلام المنفذ"
              name={d.receiptActorName || person(d.receiptActorId)}
              signature={d.receiptSignature}
              at={d.receivedAt}
              version={d.receiptContentVersion}
              notes={d.receiptNotes}
            />
          ) : null}
          {events.length ? (
            events.map((event) => {
              const s = event.snapshot;
              const notes =
                event.action === "goal.return"
                  ? s.returnNotes
                  : event.action === "goal.dispute"
                    ? s.disputeNotes
                    : event.action === "goal.resolve"
                      ? s.resolutionNotes
                      : event.action === "goal.approve"
                        ? s.generalApprovalNotes
                        : event.action === "goal.receive"
                          ? s.receiptNotes
                          : s.correctionReason;
              return (
                <View key={event.id} style={styles.item}>
                  <SignedEvidence
                    label={eventTitles[event.action] || event.action}
                    name={event.actorName || person(event.actorId)}
                    at={event.at}
                    signature={event.signature}
                    version={s.contentVersion}
                    notes={notes}
                  />
                  <Text style={styles.meta}>
                    إصدار السجل {event.version} ·{" "}
                    {monthlyGoalStatusLabel(s._status || "")}{" "}
                    {s.resolutionDecision
                      ? `· قرار الحسم ${s.resolutionDecision === "execute" ? "التنفيذ" : "إعادة المعالجة"}`
                      : ""}
                  </Text>
                </View>
              );
            })
          ) : (
            <Notice text="لا أحداث متاحة ضمن نطاق السجلات الحالي؛ لا تختلق أوقات أو قرارات." />
          )}
        </View>
      ) : null}
    </View>
  );
}
