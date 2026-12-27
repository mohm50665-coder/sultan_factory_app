import React, { useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpData, OpRecord } from "@/shared/operations-model";
import { PRODUCT_TYPES, pairsText } from "@/shared/operations-model";
import {
  isGoalGeneralManager,
  monthlyGoalExecutorEligible,
  monthlyGoalStatusLabel,
  normalizeMonthlyGoal,
  type MonthlyGoalLine,
} from "@/shared/operations-goals";
import { DateField } from "../date-field";
import { TimeField } from "../time-field";
import { OrderQuantity } from "../operations-production/order-quantity";
import {
  Button,
  Card,
  Field,
  Notice,
  Row,
  Select,
  Signature,
} from "../operations-ui";
import {
  CommandConfirmation,
  dateTime,
  money,
  positivePairs,
  required,
  styles,
  useCommands,
  useCommercialActor,
  useCommercialSession,
  validDate,
  type PanelProps,
} from "./common";

export const GOAL_TABS = [
  { value: "production", label: "أهداف الإنتاج" },
  { value: "custom", label: "التصنيع الخاص" },
  { value: "sales", label: "أهداف المبيعات" },
  { value: "collection", label: "أهداف التحصيل" },
];
type GoalLine = MonthlyGoalLine;
type GoalDraft = {
  name: string;
  assigneeId: string;
  generalManagerId: string;
  phone: string;
  position: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  lines: GoalLine[];
  targetPairs: number;
  cashSalesAmount: string;
  creditSalesAmount: string;
  cashCollectionAmount: string;
  transferCollectionAmount: string;
  correctionReason: string;
};
const newLine = (kind: GoalLine["kind"]): GoalLine => ({
  id: `line-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  kind,
  name: "",
  type: "",
  size: kind === "custom" ? "مقاسات مختلفة" : "",
  color: kind === "custom" ? "ألوان مختلفة" : "",
  colorNumber: "",
  pairs: 0,
});
const clockParts = (value?: string) => {
  if (!value || !Number.isFinite(Date.parse(value))) return ["", ""];
  const riyadh = new Date(Date.parse(value) + 3 * 60 * 60 * 1000).toISOString();
  return [riyadh.slice(0, 10), riyadh.slice(11, 16)];
};
function draftFrom(record: OpRecord | undefined, goalType: string): GoalDraft {
  const d = record?.data ?? {},
    [startDate, startTime] = clockParts(d.startAt),
    [endDate, endTime] = clockParts(d.endAt);
  return {
    name: d.name || "",
    assigneeId: String(d.assigneeId ?? record?.assigneeId ?? ""),
    generalManagerId: String(d.generalManagerId ?? ""),
    phone: d.executionContact?.phone || "",
    position: d.executionContact?.position || "",
    startDate,
    startTime,
    endDate,
    endTime,
    lines: Array.isArray(d.lines)
      ? d.lines.map((line: GoalLine) => ({ ...line }))
      : [newLine(goalType === "custom" ? "custom" : "regular")],
    targetPairs: d.targetPairs ?? 0,
    cashSalesAmount: d.cashSalesAmount == null ? "" : String(d.cashSalesAmount),
    creditSalesAmount:
      d.creditSalesAmount == null ? "" : String(d.creditSalesAmount),
    cashCollectionAmount:
      d.cashCollectionAmount == null ? "" : String(d.cashCollectionAmount),
    transferCollectionAmount:
      d.transferCollectionAmount == null
        ? ""
        : String(d.transferCollectionAmount),
    correctionReason: "",
  };
}
const amountValid = (value: string) =>
  required(value) &&
  /^\d+(\.\d{1,2})?$/.test(value.trim()) &&
  Number.isFinite(Number(value)) &&
  Number(value) >= 0;
const timeValid = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** Data first, an explicit review, then only the real actor's signature. No users writes. */
export function MonthlyGoalForm({
  snapshot,
  run,
  busy,
  goalType,
  record,
  onClose,
}: PanelProps & { goalType: string; record?: OpRecord; onClose: () => void }) {
  const actor = useCommercialActor(snapshot);
  const session = useCommercialSession();
  const commands = useCommands(run, busy, session);
  const [saved, setSaved] = useState<OpRecord | null>(null);
  const [savedIdempotent, setSavedIdempotent] = useState(false);
  const [draft, setDraft] = useState(() => draftFrom(record, goalType));
  const [reviewed, setReviewed] = useState("");
  const [signed, setSigned] = useState({ key: "", value: "" });
  const [validation, setValidation] = useState("");
  const currentRecord =
    record && snapshot.records.find((row) => row.id === record.id);
  const catalog = (snapshot.productCatalog ?? snapshot.records).filter(
    (row) => row.kind === "product" && row.status === "active",
  );
  const staff = snapshot.staff.filter((person) => person.isActive === 1);
  const assignees = staff.filter(
    (person) =>
      person.id !== actor.user?.id &&
      person.id !== Number(draft.generalManagerId) &&
      monthlyGoalExecutorEligible(person, goalType),
  );
  const contact = staff.find(
    (person) => String(person.id) === draft.assigneeId,
  );
  const contactPhone = String(contact?.phone || "").trim();
  const contactPosition = String(contact?.position || "").trim();
  const key = JSON.stringify([
    session,
    actor.user,
    currentRecord?.version,
    draft,
    contact,
    draft.lines.map(
      (line) =>
        catalog.find((product) => product.id === line.productId)?.version,
    ),
  ]);
  const reviewCurrent = reviewed === key;
  const signature = reviewCurrent && signed.key === key ? signed.value : "";
  const update = (changes: Partial<GoalDraft>) => {
    setReviewed("");
    setSigned({ key: "", value: "" });
    setValidation("");
    setDraft((current) => ({ ...current, ...changes }));
  };
  const updateLine = (id: string, changes: Partial<GoalLine>) =>
    update({
      lines: draft.lines.map((line) =>
        line.id === id ? { ...line, ...changes } : line,
      ),
    });
  const totalPairs = draft.lines.reduce((sum, line) => sum + line.pairs, 0);
  const totalSales =
    Number(draft.cashSalesAmount) + Number(draft.creditSalesAmount);
  const totalCollection =
    Number(draft.cashCollectionAmount) + Number(draft.transferCollectionAmount);
  const validate = () => {
    if (!actor.user || actor.user.isActive === 0)
      return "الحساب الحالي غير متاح للإعداد.";
    if (record && (!currentRecord || currentRecord.version !== record.version))
      return "تغيرت نسخة الهدف؛ أغلق النموذج وراجع النسخة الجديدة قبل التوقيع.";
    if (!required(draft.name)) return "أدخل اسم الهدف الشهري.";
    if (
      !draft.generalManagerId ||
      !staff.some(
        (person) =>
          String(person.id) === draft.generalManagerId &&
          isGoalGeneralManager(person),
      ) ||
      Number(draft.generalManagerId) === actor.user.id
    )
      return "اختر المدير العام المخوّل صراحةً من حساب مستقل عن مُعدّ الهدف.";
    if (
      !draft.assigneeId ||
      !assignees.some((person) => String(person.id) === draft.assigneeId)
    )
      return "اختر منفذًا مخوّلًا من قائمة الحسابات للقسم المعني.";
    if (
      !required(contactPhone || draft.phone) ||
      !required(contactPosition || draft.position)
    )
      return "أدخل جوال ومنصب مسؤول التنفيذ الناقصين صراحةً؛ لن نعدل بيانات حسابه.";
    if (
      !validDate(draft.startDate) ||
      !validDate(draft.endDate) ||
      !timeValid(draft.startTime) ||
      !timeValid(draft.endTime)
    )
      return "اختر تاريخ ووقت البداية والنهاية إلكترونيًا بتوقيت الرياض.";
    if (
      `${draft.startDate}T${draft.startTime}` >=
      `${draft.endDate}T${draft.endTime}`
    )
      return "نهاية فترة الهدف لا تسبق بدايتها.";
    if (["production", "custom"].includes(goalType)) {
      if (
        !draft.lines.length ||
        draft.lines.some(
          (line) =>
            !required(line.name) ||
            !PRODUCT_TYPES.includes(line.type) ||
            !positivePairs(line.pairs),
        )
      )
        return "استكمل اسم ونوع وكمية صحيحة موجبة لكل بند.";
      for (const line of draft.lines.filter(
        (line) => line.kind === "regular",
      )) {
        const product = catalog.find((row) => row.id === line.productId);
        if (
          !product ||
          product.version !== line.productVersion ||
          ["name", "type", "size", "color", "colorNumber"].some(
            (field) =>
              String(product.data[field] ?? "") !==
              String((line as any)[field] ?? ""),
          )
        )
          return "اختر منتجًا محفوظًا صراحةً وراجع بياناته وإصداره لكل بند عادي.";
      }
      if (!positivePairs(totalPairs)) return "مجموع الأزواج غير صالح.";
    }
    if (
      goalType === "sales" &&
      (!positivePairs(draft.targetPairs) ||
        !amountValid(draft.cashSalesAmount) ||
        !amountValid(draft.creditSalesAmount) ||
        totalSales <= 0)
    )
      return "أدخل كمية مبيعات صحيحة وقيم النقدي والآجل بالريال؛ اكتب صفرًا صراحةً للبند غير المستهدف.";
    if (
      goalType === "collection" &&
      (!amountValid(draft.cashCollectionAmount) ||
        !amountValid(draft.transferCollectionAmount) ||
        totalCollection <= 0)
    )
      return "أدخل التحصيل النقدي والتحويل بالريال؛ المجموع موجب والصفر يكتب صراحةً.";
    if (record && !required(draft.correctionReason))
      return "بيان معالجة أو سبب تعديل الهدف إلزامي.";
    try {
      normalizeMonthlyGoal(payload(), actor.user, snapshot.staff, catalog);
    } catch (error) {
      return error instanceof Error
        ? error.message
        : "راجع بيانات الهدف وصلاحيات المكلّفين.";
    }
    return "";
  };
  const payload = (): OpData => ({
    goalWorkflowVersion: 2,
    goalType,
    name: draft.name.trim(),
    preparerId: actor.user!.id,
    generalManagerId: Number(draft.generalManagerId),
    assigneeId: Number(draft.assigneeId),
    executionContact: {
      phone: (contactPhone || draft.phone).trim(),
      position: (contactPosition || draft.position).trim(),
    },
    startAt: `${draft.startDate}T${draft.startTime}:00+03:00`,
    endAt: `${draft.endDate}T${draft.endTime}:00+03:00`,
    ...(["production", "custom"].includes(goalType)
      ? {
          lines: draft.lines.map((line) => ({
            id: line.id,
            kind: line.kind,
            name: line.name.trim(),
            type: line.type,
            size: line.kind === "custom" ? "مقاسات مختلفة" : line.size,
            color: line.kind === "custom" ? "ألوان مختلفة" : line.color,
            colorNumber: line.kind === "custom" ? "" : line.colorNumber,
            pairs: line.pairs,
            ...(line.kind === "regular"
              ? {
                  productId: line.productId,
                  productVersion: line.productVersion,
                }
              : {}),
          })),
          target: totalPairs,
        }
      : {}),
    ...(goalType === "sales"
      ? {
          targetPairs: draft.targetPairs,
          cashSalesAmount: Number(draft.cashSalesAmount),
          creditSalesAmount: Number(draft.creditSalesAmount),
          targetSalesAmount: totalSales,
          target: totalSales,
        }
      : {}),
    ...(goalType === "collection"
      ? {
          cashCollectionAmount: Number(draft.cashCollectionAmount),
          transferCollectionAmount: Number(draft.transferCollectionAmount),
          targetCollectionAmount: totalCollection,
          target: totalCollection,
        }
      : {}),
    ...(record ? { correctionReason: draft.correctionReason.trim() } : {}),
    signature,
  });
  const review = () => {
    const error = validate();
    setValidation(error);
    if (!error) setReviewed(key);
  };
  const save = async () => {
    const error = validate();
    if (error || !reviewCurrent || !signature) {
      setValidation(
        error || "راجع البيانات ثم وقّع من حسابك كآخر خطوة قبل الإرسال.",
      );
      return;
    }
    setValidation("");
    await commands.execute("goal.save", payload(), record, (result) => {
      setSaved(result.record);
      setSavedIdempotent(result.idempotent);
    });
  };
  if (saved)
    return (
      <View accessibilityLabel="نموذج الهدف الشهري">
        <Card title="تم إرسال الهدف الشهري">
          <Notice
            text={`تم الإرسال المؤكد — ${saved.reference} — ${monthlyGoalStatusLabel(saved.status)}. المدير العام المعيّن: ${staff.find((person) => person.id === saved.data.generalManagerId)?.name || `الحساب #${saved.data.generalManagerId}`} · وقت الخادم: ${dateTime(saved.data.submittedAt || saved.updatedAt)}${savedIdempotent ? " · نُفذ مسبقًا دون إرسال أو إشعار إضافي" : ""}`}
            tone="success"
          />
          <Button title="إغلاق نموذج الهدف" onPress={onClose} />
          <CommandConfirmation commands={commands} />
        </Card>
      </View>
    );
  return (
    <View accessibilityLabel="نموذج الهدف الشهري">
      <Card
        title={
          record ? `معالجة / تعديل ${record.reference}` : "إعداد هدف شهري جديد"
        }
      >
        <Field
          label="اسم الهدف الشهري"
          value={draft.name}
          onChange={(name) => update({ name })}
        />
        <Row>
          <Select
            label="مُعدّ الخطة — الحساب الحالي"
            value={String(actor.user?.id ?? "")}
            onChange={() => {}}
            options={
              actor.user
                ? [{ label: actor.user.name, value: String(actor.user.id) }]
                : []
            }
          />
          <Select
            label="المدير العام المعيّن للاعتماد"
            value={draft.generalManagerId}
            onChange={(generalManagerId) => update({ generalManagerId })}
            options={[
              { label: "اختر المدير العام المخوّل صراحةً", value: "" },
              ...staff
                .filter(
                  (person) =>
                    isGoalGeneralManager(person) &&
                    person.id !== actor.user?.id &&
                    person.id !== Number(draft.assigneeId),
                )
                .map((person) => ({
                  label: person.name,
                  value: String(person.id),
                })),
            ]}
          />
        </Row>
        <Select
          label="مسؤول التنفيذ / المستلم المعيّن"
          value={draft.assigneeId}
          onChange={(assigneeId) =>
            update({ assigneeId, phone: "", position: "" })
          }
          options={[
            { label: "اختر الحساب المسؤول", value: "" },
            ...assignees.map((person) => ({
              label: person.name,
              value: String(person.id),
            })),
          ]}
        />
        <Row>
          {contactPhone ? (
            <Text style={styles.text}>الجوال من الحساب: {contactPhone}</Text>
          ) : (
            <Field
              label="جوال مسؤول التنفيذ — غير مسجل بالحساب"
              value={draft.phone}
              onChange={(phone) => update({ phone })}
              keyboardType="phone-pad"
            />
          )}
          {contactPosition ? (
            <Text style={styles.text}>المنصب من الحساب: {contactPosition}</Text>
          ) : (
            <Field
              label="منصب مسؤول التنفيذ — غير مسجل بالحساب"
              value={draft.position}
              onChange={(position) => update({ position })}
            />
          )}
        </Row>
        <Text style={styles.meta}>
          الفترة بتوقيت الرياض. لا تاريخ أو وقت مفترض؛ وقت الإعداد والتوقيع
          يسجله الخادم عند الإرسال.
        </Text>
        <Row>
          <View style={{ flexGrow: 1, flexBasis: 160 }}>
            <DateField
              label="تاريخ بداية الهدف"
              value={draft.startDate}
              onChange={(startDate) => update({ startDate })}
              defaultToToday={false}
            />
          </View>
          <TimeField
            label="وقت بداية الهدف"
            value={draft.startTime}
            onChange={(startTime) => update({ startTime })}
          />
          <View style={{ flexGrow: 1, flexBasis: 160 }}>
            <DateField
              label="تاريخ نهاية الهدف"
              value={draft.endDate}
              onChange={(endDate) => update({ endDate })}
              defaultToToday={false}
            />
          </View>
          <TimeField
            label="وقت نهاية الهدف"
            value={draft.endTime}
            onChange={(endTime) => update({ endTime })}
          />
        </Row>
        {["production", "custom"].includes(goalType) ? (
          <>
            {draft.lines.map((line, index) => (
              <View key={line.id} style={styles.item}>
                <Text style={styles.title}>البند {index + 1}</Text>
                {goalType === "production" ? (
                  <Select
                    label="طبيعة بند الهدف"
                    value={line.kind}
                    onChange={(kind) =>
                      updateLine(line.id, {
                        ...newLine(kind as GoalLine["kind"]),
                        id: line.id,
                      })
                    }
                    options={[
                      { label: "منتج محفوظ", value: "regular" },
                      {
                        label: "تصنيع خاص — مقاسات وألوان مختلفة",
                        value: "custom",
                      },
                    ]}
                  />
                ) : null}
                {line.kind === "regular" ? (
                  <>
                    <Select
                      label="المنتج المحفوظ للبند"
                      value={line.productId || ""}
                      onChange={(productId) => {
                        const product = catalog.find(
                          (row) => row.id === productId,
                        );
                        updateLine(line.id, {
                          productId,
                          productVersion: product?.version,
                          name: product?.data.name || "",
                          type: product?.data.type || "",
                          size: product?.data.size || "",
                          color: product?.data.color || "",
                          colorNumber: product?.data.colorNumber || "",
                        });
                      }}
                      options={[
                        { label: "اختر منتجًا محفوظًا صراحةً", value: "" },
                        ...catalog.map((product) => ({
                          label: `${product.data.name} · ${product.data.type || "نوع غير مسجل"} · ${product.data.size} · ${product.data.color} · ${product.data.colorNumber || "بدون رقم"}`,
                          value: product.id,
                        })),
                      ]}
                    />
                    <Text style={styles.text}>
                      الاسم: {line.name || "غير محدد"} · النوع:{" "}
                      {line.type || "غير محدد"} · المقاس:{" "}
                      {line.size || "غير محدد"} · اللون:{" "}
                      {line.color || "غير محدد"} · رقم اللون:{" "}
                      {line.colorNumber || "بدون رقم"}
                    </Text>
                  </>
                ) : (
                  <>
                    <Row>
                      <Field
                        label="اسم صنف التصنيع الخاص"
                        value={line.name}
                        onChange={(name) => updateLine(line.id, { name })}
                      />
                      <Select
                        label="نوع صنف التصنيع الخاص"
                        value={line.type}
                        onChange={(type) => updateLine(line.id, { type })}
                        options={[
                          { label: "اختر النوع", value: "" },
                          ...PRODUCT_TYPES.map((type) => ({
                            label: type,
                            value: type,
                          })),
                        ]}
                      />
                    </Row>
                    <Text style={styles.text}>
                      المقاس: مقاسات مختلفة · اللون: ألوان مختلفة · رقم اللون:
                      بدون رقم
                    </Text>
                  </>
                )}
                <OrderQuantity
                  label={`كمية البند ${index + 1} — درزن / زوج`}
                  value={line.pairs}
                  onChange={(pairs) => updateLine(line.id, { pairs })}
                />
                <Button
                  title={`حذف البند ${index + 1}`}
                  secondary
                  onPress={() =>
                    update({
                      lines: draft.lines.filter((row) => row.id !== line.id),
                    })
                  }
                />
              </View>
            ))}
            <Button
              title="إضافة صنف للهدف"
              secondary
              onPress={() =>
                update({
                  lines: [
                    ...draft.lines,
                    newLine(goalType === "custom" ? "custom" : "regular"),
                  ],
                })
              }
            />
            <Text style={styles.title}>
              المجموع النهائي:{" "}
              {Number.isSafeInteger(totalPairs)
                ? `${pairsText(totalPairs)} — ${totalPairs} زوج إجمالًا`
                : "كمية غير صالحة"}
            </Text>
          </>
        ) : null}
        {goalType === "sales" ? (
          <>
            <OrderQuantity
              label="هدف كمية المبيعات — درزن / زوج"
              value={draft.targetPairs}
              onChange={(targetPairs) => update({ targetPairs })}
            />
            <Row>
              <Field
                label="هدف المبيعات النقدية (ريال)"
                value={draft.cashSalesAmount}
                onChange={(cashSalesAmount) => update({ cashSalesAmount })}
                keyboardType="decimal-pad"
              />
              <Field
                label="هدف المبيعات الآجلة (ريال)"
                value={draft.creditSalesAmount}
                onChange={(creditSalesAmount) => update({ creditSalesAmount })}
                keyboardType="decimal-pad"
              />
            </Row>
            <Text style={styles.title}>
              إجمالي هدف المبيعات: {money(totalSales)} ريال
            </Text>
          </>
        ) : null}
        {goalType === "collection" ? (
          <>
            <Row>
              <Field
                label="هدف التحصيل النقدي (ريال)"
                value={draft.cashCollectionAmount}
                onChange={(cashCollectionAmount) =>
                  update({ cashCollectionAmount })
                }
                keyboardType="decimal-pad"
              />
              <Field
                label="هدف التحصيل بالتحويل (ريال)"
                value={draft.transferCollectionAmount}
                onChange={(transferCollectionAmount) =>
                  update({ transferCollectionAmount })
                }
                keyboardType="decimal-pad"
              />
            </Row>
            <Text style={styles.title}>
              إجمالي هدف التحصيل: {money(totalCollection)} ريال
            </Text>
          </>
        ) : null}
        {record ? (
          <Field
            label="بيان المعالجة / سبب التعديل"
            value={draft.correctionReason}
            onChange={(correctionReason) => update({ correctionReason })}
            multiline
          />
        ) : null}
        <Notice text="الإرسال يطلب اعتماد المدير العام أولًا، ثم استلام المنفذ المعيّن بتوقيعه؛ لا تنفيذ أو حفظ نهائي قبل الخطوتين. تغيير البيانات أو الحساب أو النسخة يبطل التوقيع." />
        {!reviewCurrent ? (
          <Button
            title="مراجعة الهدف قبل التوقيع"
            onPress={review}
            disabled={commands.disabled}
          />
        ) : (
          <>
            <Notice
              text={`مراجعة جاهزة: ${draft.name} · المُعدّ ${actor.user?.name} · المدير العام ${staff.find((person) => String(person.id) === draft.generalManagerId)?.name} · المستلم ${contact?.name} · ${draft.startDate} ${draft.startTime} إلى ${draft.endDate} ${draft.endTime} بتوقيت الرياض.`}
            />
            <Text style={styles.meta}>
              التوقيع الأخير — {actor.user?.name} من حسابه الحقيقي فقط
            </Text>
            <Signature
              key={key}
              value={signature}
              onChange={(value) => setSigned({ key, value })}
            />
            <Row>
              <Button
                title={
                  record
                    ? "توقيع وإعادة إرسال الهدف للمدير العام"
                    : "توقيع وحفظ وإرسال الهدف للمدير العام"
                }
                onPress={save}
                disabled={commands.disabled}
              />
              <Button
                title="العودة لتعديل البيانات"
                secondary
                onPress={() => {
                  setReviewed("");
                  setSigned({ key: "", value: "" });
                }}
              />
            </Row>
          </>
        )}
        <Button
          title="إغلاق نموذج الهدف"
          secondary
          onPress={onClose}
          disabled={commands.disabled}
        />
        {validation || commands.errorFor(["goal.save"], record) ? (
          <Notice
            text={validation || commands.errorFor(["goal.save"], record)}
            tone="error"
          />
        ) : null}
        <CommandConfirmation commands={commands} />
      </Card>
    </View>
  );
}
