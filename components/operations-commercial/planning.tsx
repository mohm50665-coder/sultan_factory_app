import React, { useState } from "react";
import { Text, View } from "react-native";
import type { OpRecord } from "@/shared/operations-model";
import { calculateGoalProgress } from "@/shared/operations-reports";
import { GoalManagerSigning } from "./goal-signing";
import {
  Card,
  Field,
  Button,
  Select,
  Quantity,
  Signature,
  Notice,
  Empty,
  Row,
} from "../operations-ui";
import {
  CustomerFields,
  ModulePrint,
  RecordMeta,
  money,
  positivePairs,
  required,
  styles,
  useCommands,
  useCommercialActor,
  validDate,
  type PanelProps,
} from "./common";

type GoalForm = {
  goalType: string;
  name: string;
  size: string;
  color: string;
  customer: { name: string; phone: string };
  target: number;
  assigneeId: string;
  startDate: string;
  endDate: string;
  signature: string;
  correctionReason: string;
};
const emptyGoal = (): GoalForm => ({
  goalType: "production",
  name: "",
  size: "",
  color: "",
  customer: { name: "", phone: "" },
  target: 0,
  assigneeId: "",
  startDate: "",
  endDate: "",
  signature: "",
  correctionReason: "",
});
const goalTypes = [
  { label: "إنتاج", value: "production" },
  { label: "مبيعات", value: "sales" },
  { label: "تحصيل", value: "collection" },
  { label: "تصنيع خاص", value: "custom" },
];

export function PlanningPanel({ snapshot, run, busy }: PanelProps) {
  const actor = useCommercialActor(snapshot);
  const commands = useCommands(run, busy);
  const goals = snapshot.records.filter((r) => r.kind === "goal");
  const [editing, setEditing] = useState<string | null>(null);
  const [editBase, setEditBase] = useState<OpRecord | undefined>(undefined);
  const [form, setForm] = useState<GoalForm>(emptyGoal);
  const [validation, setValidation] = useState("");
  const commandError = commands.errorFor(["goal.save"], editBase);
  const record = goals.find((r) => r.id === editing);
  const update = (values: Partial<GoalForm>) =>
    setForm((current) => ({ ...current, ...values }));
  const reset = () => {
    setEditing(null);
    setEditBase(undefined);
    setForm(emptyGoal());
    setValidation("");
  };
  const edit = (r: OpRecord) => {
    const d = r.data;
    setEditing(r.id);
    setEditBase(r);
    setValidation("");
    setForm({
      ...emptyGoal(),
      ...d,
      goalType: d.goalType || "production",
      assigneeId: String(d.assigneeId ?? r.assigneeId ?? ""),
      customer: {
        name: d.customer?.name || "",
        phone: d.customer?.phone || "",
      },
      signature: "",
    } as GoalForm);
  };
  const save = async () => {
    if (
      !required(form.name) ||
      !required(form.size) ||
      !required(form.color) ||
      !form.assigneeId ||
      !snapshot.staff.some((s) => String(s.id) === form.assigneeId)
    ) {
      setValidation("أدخل اسم الهدف والمقاس واللون واختر مسؤولًا نشطًا.");
      return;
    }
    if (
      !(["sales", "collection"].includes(form.goalType)
        ? Number.isFinite(form.target) && form.target > 0
        : positivePairs(form.target))
    ) {
      setValidation("أدخل مستهدفًا موجبًا؛ كميات المنتجات أزواج صحيحة.");
      return;
    }
    if (
      !validDate(form.startDate) ||
      !validDate(form.endDate) ||
      form.startDate > form.endDate
    ) {
      setValidation(
        "أدخل فترة صحيحة بصيغة YYYY-MM-DD، النهاية لا تسبق البداية.",
      );
      return;
    }
    if (!required(form.signature)) {
      setValidation(
        "توقيع مُعدّ الهدف مطلوب؛ يوقّع مدير القسم لاحقًا من حسابه المستقل.",
      );
      return;
    }
    if (editing && !required(form.correctionReason)) {
      setValidation("سبب تعديل الهدف إلزامي لتوثيق التغيير.");
      return;
    }
    if (editing && !record) {
      setValidation("لم يعد الهدف متاحًا. حدّث السجلات.");
      return;
    }
    setValidation("");
    await commands.execute(
      "goal.save",
      {
        goalType: form.goalType,
        name: form.name.trim(),
        size: form.size.trim(),
        color: form.color.trim(),
        ...(form.customer.name.trim()
          ? {
              customer: {
                name: form.customer.name.trim(),
                phone: form.customer.phone.trim(),
              },
            }
          : {}),
        target: form.target,
        assigneeId: Number(form.assigneeId),
        startDate: form.startDate,
        endDate: form.endDate,
        signature: form.signature,
        ...(editing ? { correctionReason: form.correctionReason.trim() } : {}),
      },
      editBase,
      reset,
    );
  };
  if (!actor.allowed("planning"))
    return <Notice text="لا تملك صلاحية الوصول إلى التخطيط." tone="error" />;
  return (
    <View style={styles.stack}>
      {actor.planningWriter ? (
        <Card title={editing ? "تعديل هدف موثّق" : "هدف جديد"}>
          <Select
            label="نوع الهدف"
            value={form.goalType}
            onChange={(goalType) => update({ goalType, target: 0 })}
            options={goalTypes}
          />
          <Row>
            <Field
              label="اسم المنتج / الهدف"
              value={form.name}
              onChange={(name) => update({ name })}
            />
            <Field
              label="المقاس"
              value={form.size}
              onChange={(size) => update({ size })}
            />
            <Field
              label="اللون"
              value={form.color}
              onChange={(color) => update({ color })}
            />
          </Row>
          <CustomerFields
            value={form.customer}
            onChange={(customer) => update({ customer })}
          />
          <Select
            label="المسؤول"
            value={form.assigneeId}
            onChange={(assigneeId) => update({ assigneeId })}
            options={[
              { label: "اختر المسؤول", value: "" },
              ...snapshot.staff.map((s) => ({
                label: s.name,
                value: String(s.id),
              })),
            ]}
          />
          {["sales", "collection"].includes(form.goalType) ? (
            <Field
              label="المستهدف (ريال)"
              value={String(form.target || "")}
              onChange={(target) => update({ target: Number(target) })}
              keyboardType="decimal-pad"
            />
          ) : (
            <Quantity
              label="المستهدف بالأزواج"
              value={form.target}
              onChange={(target) => update({ target })}
            />
          )}
          <Row>
            <Field
              label="من تاريخ"
              value={form.startDate}
              onChange={(startDate) => update({ startDate })}
              type="date"
              placeholder="YYYY-MM-DD"
            />
            <Field
              label="إلى تاريخ"
              value={form.endDate}
              onChange={(endDate) => update({ endDate })}
              type="date"
              placeholder="YYYY-MM-DD"
            />
          </Row>
          <Text style={styles.meta}>
            توقيع مُعدّ الهدف الحالي —{" "}
            {actor.user?.name || "المستخدم المصادق عليه"}
          </Text>
          <Signature
            value={form.signature}
            onChange={(signature) => update({ signature })}
          />
          {editing ? (
            <Field
              label="سبب تعديل الهدف"
              value={form.correctionReason}
              onChange={(correctionReason) => update({ correctionReason })}
              multiline
            />
          ) : null}
          <Notice text="المتحقق يُحسب من العمليات الفعلية المرتبطة بالمسؤول والفترة دون إدخال يدوي. يُحفظ الهدف بتوقيع المُعدّ، ثم يوقّع مدير القسم من حساب مستقل. تعديل الهدف يتطلب توقيعًا جديدًا ويلغي اعتماد النسخة السابقة." />
          <Row>
            <Button
              title={editing ? "حفظ التعديل" : "حفظ الهدف"}
              onPress={save}
              disabled={commands.disabled || (!!record && !actor.own(record))}
            />
            {editing ? (
              <Button
                title="إلغاء التعديل"
                onPress={reset}
                secondary
                disabled={commands.disabled}
              />
            ) : null}
          </Row>
          {validation || commandError ? (
            <Notice text={validation || commandError} tone="error" />
          ) : null}
        </Card>
      ) : null}
      <Card title="الأهداف والتقدم الفعلي">
        <ModulePrint
          title="التخطيط — الأهداف والتقدم الفعلي"
          rows={goals.map((r) => ({
            ...r,
            progress: calculateGoalProgress(
              r,
              snapshot,
              new Date(snapshot.serverTime),
            ),
          }))}
        />
        {!goals.length ? (
          <Empty text="لم تسجل أهداف في النطاق الجديد." />
        ) : (
          goals.map((r) => {
            const progress = calculateGoalProgress(
              r,
              snapshot,
              new Date(snapshot.serverTime),
            );
            return (
              <View key={r.id} style={styles.item}>
                <Text style={styles.title}>
                  {r.reference} — {r.data.name}
                </Text>
                <RecordMeta
                  record={r}
                  snapshot={snapshot}
                  action={
                    actor.planningWriter && actor.own(r)
                      ? "مراقبة التقدم أو تعديل الهدف موثّقًا"
                      : "مراقبة التقدم ضمن الأهداف المخوّل بها — دون صلاحية تعديل"
                  }
                />
                <Text style={styles.text}>
                  {goalTypes.find((t) => t.value === r.data.goalType)?.label ||
                    r.data.goalType}{" "}
                  • {r.data.startDate} إلى {r.data.endDate}
                </Text>
                <Text style={styles.text}>
                  المستهدف: {money(r.data.target)}{" "}
                  {["sales", "collection"].includes(r.data.goalType)
                    ? "ريال"
                    : "ريال"}
                </Text>
                <Text style={styles.text}>
                  المتحقق: {money(progress.achieved)} {progress.unit} • التقدم:{" "}
                  {progress.percent === null
                    ? "غير محسوب"
                    : `${money(progress.percent)}%`}
                </Text>
                {progress.notes.map((note, index) => (
                  <Notice key={index} text={note} />
                ))}
                <GoalManagerSigning
                  key={`${r.id}:${r.version}`}
                  record={r}
                  snapshot={snapshot}
                  run={run}
                  busy={busy}
                />
                {actor.planningWriter && actor.own(r) ? (
                  <Button
                    title="تعديل الهدف"
                    onPress={() => edit(r)}
                    secondary
                    disabled={commands.disabled}
                  />
                ) : null}
              </View>
            );
          })
        )}
      </Card>
    </View>
  );
}
