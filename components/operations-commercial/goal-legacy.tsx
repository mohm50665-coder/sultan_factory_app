import React, { useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord } from "@/shared/operations-model";
import { calculateGoalProgress } from "@/shared/operations-reports";
import {
  productionPlanHasEffects,
  productionPlanProductBinding,
  productionPlanProductIsComplete,
  productionPlanApprovalIsCurrent,
} from "@/shared/operations-production-source";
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
  productId: string;
  productVersion?: number;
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
  productId: "",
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

export function LegacyGoalsPanel({ snapshot, run, busy }: PanelProps) {
  const actor = useCommercialActor(snapshot);
  const commands = useCommands(run, busy);
  const goals = snapshot.records.filter(
    (r) => r.kind === "goal" && r.data.goalWorkflowVersion !== 2,
  );
  const [editing, setEditing] = useState<string | null>(null);
  const [editBase, setEditBase] = useState<OpRecord | undefined>(undefined);
  const [form, setForm] = useState<GoalForm>(emptyGoal);
  const [validation, setValidation] = useState("");
  const [signedDraft, setSignedDraft] = useState("");
  const [reviewedDraft, setReviewedDraft] = useState("");
  const commandError = commands.errorFor(["goal.save"], editBase);
  const record = goals.find((r) => r.id === editing);
  const catalog = (snapshot.productCatalog ?? snapshot.records).filter(
    (r) => r.kind === "product" && r.status === "active",
  );
  const selectedProduct = catalog.find((r) => r.id === form.productId);
  const formKey = JSON.stringify([
    actor.user?.id,
    editing,
    record?.version,
    selectedProduct?.version,
    { ...form, signature: "" },
  ]);
  const update = (values: Partial<GoalForm>) => {
    setReviewedDraft("");
    setForm((current) => ({ ...current, ...values, signature: "" }));
  };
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
      record &&
      record.data.goalType === "production" &&
      productionPlanHasEffects(snapshot, record)
    ) {
      setValidation(
        "لا يمكن تعديل خطة إنتاج لها دفعات أو آثار؛ هوية المصدر وكميته واعتماده ثابتة.",
      );
      return;
    }
    if (form.goalType === "production" && (!editing || form.productId)) {
      try {
        productionPlanProductBinding(
          {
            productId: form.productId,
            productVersion: form.productVersion,
            name: form.name,
            size: form.size,
            color: form.color,
          },
          catalog,
        );
      } catch (error) {
        setValidation(
          error instanceof Error
            ? error.message
            : "اختر منتجًا محفوظًا مكتملًا.",
        );
        return;
      }
    }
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
    if (!required(form.signature) || signedDraft !== formKey) {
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
        ...(form.goalType === "production" && form.productId
          ? { productId: form.productId, productVersion: form.productVersion }
          : {}),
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
      {actor.planningWriter && editing ? (
        <Card title={editing ? "تعديل هدف موثّق" : "هدف جديد"}>
          <Select
            label="نوع الهدف"
            value={form.goalType}
            onChange={(goalType) => update({ goalType, target: 0 })}
            options={goalTypes}
          />
          {form.goalType === "production" ? (
            <>
              <Select
                label="منتج محفوظ لخطة الإنتاج"
                value={form.productId}
                onChange={(productId) => {
                  const selected = catalog.find((r) => r.id === productId);
                  update({
                    productId,
                    productVersion: selected?.version,
                    ...(selected
                      ? {
                          name: selected.data.name,
                          size: selected.data.size,
                          color: selected.data.color,
                        }
                      : {}),
                  });
                }}
                options={[
                  { label: "اختر منتجًا محفوظًا صراحةً", value: "" },
                  ...(form.productId && !selectedProduct
                    ? [
                        {
                          label: `المنتج الحالي غير متاح — ${form.name}؛ يلزم المراجعة`,
                          value: form.productId,
                        },
                      ]
                    : []),
                  ...catalog.map((r) => ({
                    label: `${r.data.name} · ${r.data.size} · ${r.data.color} · ${r.data.type || "نوع غير مكتمل"}`,
                    value: r.id,
                  })),
                ]}
              />
              <Notice
                text={
                  selectedProduct
                    ? `مواصفات محفوظة: ${selectedProduct.data.type || "النوع غير مكتمل"} · رقم اللون: ${selectedProduct.data.colorNumber || "غير مسجل"} · التركيبة: ${(selectedProduct.data.yarnComposition ?? []).map((r: any) => `${r.name} ${r.percentage}%`).join("، ") || "غير مكتملة؛ استكمل ملف المنتج أولًا"}. إصدار المنتج ${selectedProduct.version}.`
                    : "الأهداف القديمة تبقى للمتابعة؛ لا تكون مصدر إنتاج قبل ربط منتج محفوظ بتركيبة 100% ونوع صريح ثم إعادة اعتماد الخطة."
                }
              />
            </>
          ) : null}
          {form.goalType === "production" && form.productId ? (
            <Text style={styles.text}>
              {form.name} · {form.size} · {form.color}
            </Text>
          ) : (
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
          )}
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
          {editing ? (
            <Field
              label="سبب تعديل الهدف"
              value={form.correctionReason}
              onChange={(correctionReason) => update({ correctionReason })}
              multiline
            />
          ) : null}
          <Notice text="المتحقق يُحسب من العمليات الفعلية المرتبطة بالمسؤول والفترة دون إدخال يدوي. يُحفظ الهدف بتوقيع المُعدّ، ثم يوقّع مدير القسم من حساب مستقل. تعديل الهدف يتطلب توقيعًا جديدًا ويلغي اعتماد النسخة السابقة." />
          <Button
            title="مراجعة تعديل الهدف السابق"
            secondary
            onPress={() => setReviewedDraft(formKey)}
          />
          {reviewedDraft === formKey ? (
            <>
              <Text style={styles.meta}>
                توقيع مُعدّ الهدف الحالي —{" "}
                {actor.user?.name || "المستخدم المصادق عليه"}
              </Text>
              <Signature
                key={`${actor.user?.id}:${editing || "new"}:${record?.version || 0}`}
                value={signedDraft === formKey ? form.signature : ""}
                onChange={(signature) => {
                  setForm((current) => ({ ...current, signature }));
                  setSignedDraft(formKey);
                }}
              />
            </>
          ) : null}
          <Row>
            <Button
              title={editing ? "حفظ التعديل" : "حفظ الهدف"}
              onPress={save}
              disabled={
                commands.disabled ||
                reviewedDraft !== formKey ||
                (!!record && !actor.own(record))
              }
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
      <Card title="الأهداف السابقة — عرض وتعديل صريح دون ترحيل">
        <ModulePrint
          title="الأهداف الشهرية — الأهداف السابقة والتقدم الفعلي"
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
                    : "زوج"}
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
                {r.data.goalType === "production" ? (
                  <Notice
                    text={
                      productionPlanProductIsComplete(r)
                        ? productionPlanApprovalIsCurrent(r)
                          ? "خطة إنتاج معتمدة للنسخة الحالية — منتج المصدر محفوظ."
                          : "المنتج مربوط؛ ينتظر اعتماد مدير مستقل للنسخة الحالية."
                        : "هدف متابعة قديم؛ استكمل ربط منتج محفوظ صراحةً وأعد اعتماده ليصبح مصدر إنتاج."
                    }
                  />
                ) : null}
                {!(
                  r.data.goalType === "production" &&
                  productionPlanHasEffects(snapshot, r)
                ) ? (
                  <GoalManagerSigning
                    key={`${actor.user?.id}:${r.id}:${r.version}`}
                    record={r}
                    snapshot={snapshot}
                    run={run}
                    busy={busy}
                  />
                ) : (
                  <Notice text="هذه الخطة لها آثار إنتاج؛ لا تعديل للمصدر أو إعادة توقيعه." />
                )}
                {actor.planningWriter &&
                actor.own(r) &&
                !(
                  r.data.goalType === "production" &&
                  productionPlanHasEffects(snapshot, r)
                ) ? (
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
