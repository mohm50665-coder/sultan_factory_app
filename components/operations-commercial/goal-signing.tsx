import React, { useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord } from "@/shared/operations-model";
import { operationDepartment } from "@/shared/operations-engine";
import { isMonthlyGoal, monthlyGoalActions } from "@/shared/operations-goals";
import {
  Button,
  Field,
  Notice,
  Row,
  Select,
  Signature,
} from "../operations-ui";
import {
  CommandConfirmation,
  useCommands,
  useCommercialActor,
  useCommercialSession,
  type PanelProps,
  styles,
  dateTime,
  required,
} from "./common";

const actions: Record<string, string> = {
  "goal.approve": "اعتماد المدير العام وإرسال للمستلم",
  "goal.receive": "تم الاستلام والموافقة — الحفظ النهائي",
  "goal.return": "إعادة الهدف للمُعدّ للمعالجة",
  "goal.dispute": "اعتراض مدير التسويق ورفعه للمدير العام",
  "goal.resolve": "حسم خلاف الهدف — المدير العام",
};

export function GoalManagerSigning(props: PanelProps & { record: OpRecord }) {
  return isMonthlyGoal(props.record) ? (
    <MonthlyGoalSigning {...props} />
  ) : (
    <LegacyGoalSigning {...props} />
  );
}

function MonthlyGoalSigning({
  record,
  snapshot,
  run,
  busy,
}: PanelProps & { record: OpRecord }) {
  const actor = useCommercialActor(snapshot);
  const session = useCommercialSession();
  const commands = useCommands(run, busy, session);
  const [action, setAction] = useState("");
  const [notes, setNotes] = useState("");
  const [decision, setDecision] = useState("");
  const [reviewed, setReviewed] = useState("");
  const [signed, setSigned] = useState({ key: "", value: "" });
  const [validation, setValidation] = useState("");
  const allowed = monthlyGoalActions(record, actor.user, snapshot.staff).filter(
    (item) => item !== "goal.save",
  );
  const key = JSON.stringify([
    session,
    record.id,
    record.version,
    record.data.contentVersion,
    action,
    notes,
    decision,
    allowed,
  ]);
  const reviewCurrent = reviewed === key;
  const signature = reviewCurrent && signed.key === key ? signed.value : "";
  const invalidate = () => {
    setReviewed("");
    setSigned({ key: "", value: "" });
    setValidation("");
  };
  const validate = () => {
    if (!allowed.includes(action))
      return "هذا القرار للحساب المعيّن فقط وبنسخة الهدف الحالية.";
    if (
      ["goal.return", "goal.dispute", "goal.resolve"].includes(action) &&
      !required(notes)
    )
      return "ملاحظات الإعادة أو الاعتراض أو الحسم إلزامية قبل التوقيع.";
    if (action === "goal.resolve" && !["revise", "execute"].includes(decision))
      return "اختر قرار الحسم صراحةً: إعادة المعالجة أو التنفيذ.";
    return "";
  };
  const submit = async () => {
    const error = validate();
    if (error || !signature || !reviewCurrent) {
      setValidation(error || "راجع القرار ثم وقّع كآخر خطوة لتأكيده.");
      return;
    }
    setValidation("");
    await commands.execute(
      action,
      {
        signature,
        notes: notes.trim(),
        ...(action === "goal.resolve" ? { decision } : {}),
      },
      record,
      () => {
        setAction("");
        setNotes("");
        setDecision("");
        invalidate();
      },
    );
  };
  return (
    <View
      style={styles.stack}
      accessibilityLabel={`إجراء الهدف الشهري ${record.reference}`}
    >
      {allowed.length ? (
        <Row>
          {allowed.map((item) => (
            <Button
              key={item}
              title={actions[item]}
              secondary
              disabled={commands.disabled}
              onPress={() => {
                setAction(item);
                setNotes("");
                setDecision("");
                invalidate();
              }}
            />
          ))}
        </Row>
      ) : (
        <Notice text="الاطلاع لا يعني استلامًا أو توقيعًا نيابةً عن المعيّن؛ لا إجراء متاح لهذا الحساب في الحالة الحالية." />
      )}
      {action && allowed.includes(action) ? (
        <View style={styles.item}>
          <Text style={styles.title}>{actions[action]}</Text>
          <Text style={styles.meta}>
            الموقّع الحقيقي: {actor.user?.name} · إصدار السجل {record.version} ·
            نسخة المحتوى {record.data.contentVersion}
          </Text>
          <Field
            label={
              ["goal.return", "goal.dispute", "goal.resolve"].includes(action)
                ? "ملاحظات القرار — إلزامية"
                : "ملاحظات القرار — اختيارية"
            }
            value={notes}
            onChange={(value) => {
              setNotes(value);
              invalidate();
            }}
            multiline
          />
          {action === "goal.resolve" ? (
            <Select
              label="قرار المدير العام في الخلاف"
              value={decision}
              onChange={(value) => {
                setDecision(value);
                invalidate();
              }}
              options={[
                { label: "اختر قرار الحسم", value: "" },
                { label: "إعادة للمُعدّ لتعديل الهدف", value: "revise" },
                { label: "التنفيذ وإعادة العرض للمستلم", value: "execute" },
              ]}
            />
          ) : null}
          {!reviewCurrent ? (
            <Button
              title="مراجعة القرار قبل التوقيع"
              disabled={commands.disabled}
              onPress={() => {
                const error = validate();
                setValidation(error);
                if (!error) setReviewed(key);
              }}
            />
          ) : (
            <>
              <Notice
                text={`مراجعة القرار: ${actions[action]} · ${notes.trim() || "دون ملاحظات إضافية"}${decision ? ` · ${decision === "execute" ? "التنفيذ" : "إعادة المعالجة"}` : ""}. لا ينفذ القرار قبل التأكيد الموقّع.`}
              />
              <Signature
                key={key}
                value={signature}
                onChange={(value) => setSigned({ key, value })}
              />
              <Button
                title="توقيع وتأكيد قرار الهدف"
                onPress={submit}
                disabled={commands.disabled}
              />
            </>
          )}
          <Button
            title="إلغاء قرار الهدف"
            secondary
            onPress={() => {
              setAction("");
              invalidate();
            }}
            disabled={commands.disabled}
          />
          {validation || commands.errorFor(Object.keys(actions), record) ? (
            <Notice
              text={
                validation || commands.errorFor(Object.keys(actions), record)
              }
              tone="error"
            />
          ) : null}
        </View>
      ) : null}
      <CommandConfirmation commands={commands} />
    </View>
  );
}

/** Historical goals retain their original independent-manager path, never upgraded by reading. */
function LegacyGoalSigning({
  record,
  snapshot,
  run,
  busy,
}: PanelProps & { record: OpRecord }) {
  const actor = useCommercialActor(snapshot);
  const session = useCommercialSession();
  const commands = useCommands(run, busy, session);
  const [open, setOpen] = useState(false);
  const [reviewed, setReviewed] = useState("");
  const [signed, setSigned] = useState({ key: "", value: "" });
  const key = JSON.stringify([session, record.id, record.version]);
  const commandError = commands.errorFor(["goal.signManager"], record);
  const signer = snapshot.staff.find(
    (person) => person.id === record.data.managerSignatureActorId,
  );
  const canSign =
    actor.allowed("planning") &&
    (actor.admin || actor.manager) &&
    actor.user?.id !== record.ownerId &&
    actor.user?.id !== record.data.signatureActorId &&
    !record.data.managerSignatureActorId &&
    (actor.admin ||
      (actor.user &&
        operationDepartment(actor.user) === record.data.signingDepartment));
  if (record.data.managerSignatureActorId)
    return (
      <Text style={styles.meta}>
        توقيع مدير مستقل:{" "}
        {signer?.name || `المستخدم #${record.data.managerSignatureActorId}`} ·{" "}
        {dateTime(record.data.managerSignedAt)} · إصدار{" "}
        {record.data.managerSignedVersion}
      </Text>
    );
  return (
    <View style={styles.stack}>
      <Notice text="هدف سابق — ينتظر توقيع مدير القسم المستقل وفق مساره الأصلي؛ لا يُفعّل أو يُرحّل بمجرد عرضه." />
      {canSign ? (
        !open ? (
          <Button
            title="توقيع مدير القسم — هدف سابق"
            secondary
            disabled={commands.disabled}
            onPress={() => setOpen(true)}
          />
        ) : (
          <>
            <Text style={styles.meta}>
              الموقّع: {actor.user?.name} · نسخة الهدف {record.version}
            </Text>
            {reviewed !== key ? (
              <Button
                title="مراجعة اعتماد الهدف السابق"
                onPress={() => setReviewed(key)}
              />
            ) : (
              <>
                <Signature
                  key={key}
                  value={signed.key === key ? signed.value : ""}
                  onChange={(value) => setSigned({ key, value })}
                />
                <Button
                  title="حفظ توقيع المدير الموثّق"
                  disabled={
                    commands.disabled || signed.key !== key || !signed.value
                  }
                  onPress={async () => {
                    await commands.execute(
                      "goal.signManager",
                      { signature: signed.value },
                      record,
                      () => {
                        setSigned({ key: "", value: "" });
                        setOpen(false);
                      },
                    );
                  }}
                />
              </>
            )}
            {commandError ? <Notice text={commandError} tone="error" /> : null}
          </>
        )
      ) : null}
      <CommandConfirmation commands={commands} />
    </View>
  );
}
