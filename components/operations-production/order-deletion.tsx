import React, { useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/localized-text";
import { useAuth } from "../../lib/auth-context";
import { isRecordVoided } from "../../shared/operations-engine";
import type {
  OpCommand,
  OpRecord,
  OpSnapshot,
} from "../../shared/operations-model";
import { pairsText, STAGE_NAMES } from "../../shared/operations-model";
import {
  isProductionOrderCascadeDeleted,
  productionOrderDeletionPlan,
} from "../../shared/operations-order-cascade";
import { validateProductionOrderDeletionResponse } from "../../shared/operations-order-cascade-response";
import {
  Button,
  Field,
  Notice,
  Row,
  Select,
  Signature,
  palette,
} from "../operations-ui";
import { key, styles } from "./common";

export const ORDER_DELETION_SUCCESS =
  "تم حذف أمر الإنتاج وجميع عملياته المرتبطة بنجاح";

type Props = {
  record: OpRecord;
  snapshot: OpSnapshot;
  run: (command: OpCommand) => Promise<any>;
  busy: boolean;
  onDeleted: (message: string, record: OpRecord) => void;
  onEdit?: () => void;
  editDisabled?: boolean;
  renderActions?: (actions: React.ReactNode) => React.ReactNode;
};
type Review = {
  fingerprint: string;
  before: OpSnapshot;
  record: OpRecord;
  financialAdjustments: { recordId: string; amount: number }[];
  financialRequirements: FinancialRequirement[];
  reason: string;
  signature: string;
};
type FinancialRequirement = {
  recordId: string;
  kind: "invoice" | "return" | "collection";
  reference: string;
  originalAmount: number;
  removedAmount: number | null;
  remainingAmount: number | null;
  requiresAmount: boolean;
};

const riyals = (amount: number | null) =>
  amount === null ? "لم يحدد بعد" : `${amount.toFixed(2)} ريال`;

/** Parse the actual removed value, never a quantity ratio or an inferred price. */
function actualAmount(value: string, original: number): number | null {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) return null;
  const amount = Number(value.trim());
  return Number.isFinite(amount) &&
    Number.isSafeInteger(Math.round(amount * 100)) &&
    amount >= 0 &&
    amount <= original
    ? amount
    : null;
}

/** Short labels stay side-by-side; native and web receive the full order reference. */
function OrderAction({
  title,
  reference,
  disabled,
  danger,
  onPress,
}: {
  title: string;
  reference: string;
  disabled: boolean;
  danger?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title} أمر الإنتاج ${reference}`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        if (!disabled) onPress();
      }}
      style={[
        local.action,
        danger ? local.danger : local.secondary,
        disabled && local.disabled,
      ]}
    >
      <Text style={[local.actionText, !danger && { color: palette.primary }]}>
        {title}
      </Text>
    </Pressable>
  );
}

/** Opening, cancelling and reviewing are local only; only the final signed review writes. */
export function ProductionOrderDeletion({
  record,
  snapshot,
  run,
  busy,
  onDeleted,
  onEdit,
  editDisabled = false,
  renderActions,
}: Props) {
  const { user, isLoading } = useAuth();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [signature, setSignature] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [collectionIds, setCollectionIds] = useState<string[]>([]);
  const [collectionChoice, setCollectionChoice] = useState("");
  const locked = useRef(false);
  const retry = useRef({ fingerprint: "", key: "" });
  const validReview = useRef<Review | null>(null);
  const previous = useRef("");
  const authorized =
    !isLoading && user?.role === "admin" && user.isActive === 1;
  const root = snapshot.records.find((item) => item.id === record.id);
  const available =
    record.kind === "production_order" &&
    root?.kind === "production_order" &&
    root.version === record.version &&
    root.reference === record.reference &&
    !isProductionOrderCascadeDeleted(root) &&
    root.data.adminLifecycle?.state !== "deleted";
  const collections = snapshot.records.filter(
    (item) =>
      item.kind === "collection" &&
      item.status === "collected" &&
      item.data.adminLifecycle?.state !== "deleted" &&
      typeof item.data.amount === "number" &&
      Number.isFinite(item.data.amount) &&
      item.data.amount >= 0 &&
      actualAmount(String(item.data.amount), item.data.amount) !== null &&
      !isRecordVoided(snapshot, item.id),
  );
  let plan: ReturnType<typeof productionOrderDeletionPlan> | null = null;
  let planError = "";
  let financialError = "";
  let financialRequirements: FinancialRequirement[] = [];
  const financialAdjustments: { recordId: string; amount: number }[] = [];
  try {
    if (available) {
      const initial = productionOrderDeletionPlan(snapshot, record.id, {
        preview: true,
      });
      const requirements = initial.financialRequirements ?? [];
      const selected = collectionIds.map((id) => {
        const item = snapshot.records.find(
          (row) => row.id === id && row.kind === "collection",
        );
        return {
          recordId: id,
          kind: "collection" as const,
          reference: item?.reference ?? id,
          originalAmount:
            typeof item?.data.amount === "number" &&
            Number.isFinite(item.data.amount)
              ? item.data.amount
              : 0,
          removedAmount: null,
          remainingAmount: null,
          requiresAmount: true,
        };
      });
      // A disappeared/voided selection remains removable rather than trapping the draft.
      financialRequirements = selected;
      if (
        collectionIds.some((id) => !collections.some((item) => item.id === id))
      )
        throw new Error(
          "سند التحصيل المختار لم يعد صالحًا؛ أزله وراجع الاختيار",
        );
      const required = [
        ...requirements.filter(
          (item) => item.requiresAmount && item.kind !== "collection",
        ),
        ...selected,
      ];
      for (const item of required) {
        const amount = actualAmount(
          amounts[item.recordId] ?? "",
          item.originalAmount,
        );
        if (amount === null)
          financialError =
            "حدد المبلغ الفعلي المحذوف لكل مستند مطلوب بالريال (حتى منزلتين، من صفر إلى المبلغ الأصلي)؛ لا يقدّر النظام القيمة.";
        else financialAdjustments.push({ recordId: item.recordId, amount });
      }
      plan = productionOrderDeletionPlan(snapshot, record.id, {
        preview: true,
        ...(financialAdjustments.length ? { financialAdjustments } : {}),
      });
      financialRequirements = [
        ...(plan.financialRequirements ?? []).filter(
          (item) => item.kind !== "collection",
        ),
        ...selected.map((item) => {
          const removed = actualAmount(
            amounts[item.recordId] ?? "",
            item.originalAmount,
          );
          return {
            ...item,
            removedAmount: removed,
            remainingAmount:
              removed === null
                ? null
                : Math.round((item.originalAmount - removed) * 100) / 100,
          };
        }),
      ];
    }
  } catch (cause) {
    planError =
      cause instanceof Error
        ? cause.message
        : "تعذر تحديد نطاق الحذف؛ راجع البيانات من جديد";
  }
  const context = JSON.stringify({
    id: record.id,
    reference: record.reference,
    version: record.version,
    reason,
    signature,
    actor: user,
    authorized,
    open,
    amounts,
    collectionIds,
    collectionChoice,
    financialRequirements,
  });
  const fingerprint = JSON.stringify({ context, snapshot });
  if (previous.current !== fingerprint) {
    validReview.current = null;
    previous.current = fingerprint;
  }
  const current = useRef({ fingerprint, context, busy, authorized, available });
  current.current = { fingerprint, context, busy, authorized, available };
  const disabled = busy || pending;
  const ready =
    authorized &&
    available &&
    !!plan &&
    !planError &&
    !financialError &&
    !!reason.trim() &&
    !!signature.trim();
  const confirmed =
    !!review &&
    validReview.current === review &&
    review.fingerprint === fingerprint;
  const invalidate = () => {
    validReview.current = null;
    current.current.fingerprint = "";
    current.current.context = "";
    setReview(null);
    setError("");
  };
  const close = () => {
    if (locked.current || current.current.busy) return;
    invalidate();
    setOpen(false);
  };
  const reviewDeletion = () => {
    if (
      !ready ||
      disabled ||
      locked.current ||
      current.current.fingerprint !== fingerprint
    )
      return;
    const frozen: OpSnapshot = JSON.parse(JSON.stringify(snapshot));
    let strictPlan: ReturnType<typeof productionOrderDeletionPlan>;
    try {
      strictPlan = productionOrderDeletionPlan(frozen, record.id, {
        ...(financialAdjustments.length ? { financialAdjustments } : {}),
      });
      if (
        (strictPlan.financialRequirements ?? []).some(
          (item) =>
            item.removedAmount === null || item.remainingAmount === null,
        )
      )
        throw new Error("حدد جميع المبالغ الفعلية قبل مراجعة الحذف");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "تعذر اعتماد الأثر المالي",
      );
      return;
    }
    const next = {
      fingerprint,
      before: frozen,
      record: frozen.records.find((item) => item.id === record.id)!,
      financialAdjustments: JSON.parse(JSON.stringify(financialAdjustments)),
      financialRequirements: JSON.parse(
        JSON.stringify(strictPlan.financialRequirements ?? []),
      ),
      reason: reason.trim(),
      signature,
    };
    validReview.current = next;
    setReview(next);
    setError("");
  };
  const confirm = async () => {
    if (
      !ready ||
      !confirmed ||
      disabled ||
      locked.current ||
      !user ||
      validReview.current !== review ||
      current.current.fingerprint !== fingerprint ||
      !current.current.authorized ||
      !current.current.available ||
      current.current.busy
    )
      return;
    try {
      const strict = productionOrderDeletionPlan(
        review!.before,
        review!.record.id,
        {
          ...(review!.financialAdjustments.length
            ? { financialAdjustments: review!.financialAdjustments }
            : {}),
        },
      );
      if (
        JSON.stringify(strict.financialRequirements ?? []) !==
        JSON.stringify(review!.financialRequirements)
      )
        throw new Error("تغير الأثر المالي؛ راجع الحذف من جديد");
    } catch (cause) {
      invalidate();
      setError(
        cause instanceof Error ? cause.message : "تعذر اعتماد الأثر المالي",
      );
      return;
    }
    locked.current = true;
    setPending(true);
    setError("");
    const submittedContext = context;
    const reviewed = review!;
    if (retry.current.fingerprint !== reviewed.fingerprint)
      retry.current = { fingerprint: reviewed.fingerprint, key: key() };
    const command: OpCommand = {
      key: retry.current.key,
      action: "order.deleteCascade",
      id: reviewed.record.id,
      version: reviewed.record.version,
      data: {
        reason: reviewed.reason,
        signature: reviewed.signature,
        confirmCascade: true,
        expectedRevision: reviewed.before.revision,
        ...(reviewed.financialAdjustments.length
          ? { financialAdjustments: reviewed.financialAdjustments }
          : {}),
      },
    };
    const actor = { id: user.id, name: user.name };
    try {
      const result = await run(command);
      validateProductionOrderDeletionResponse(
        result,
        command,
        reviewed.before,
        actor,
      );
      // A late receipt must never clear a different order, actor or newly edited signed draft.
      if (current.current.context !== submittedContext) return;
      retry.current = { fingerprint: "", key: "" };
      validReview.current = null;
      setReview(null);
      setOpen(false);
      setReason("");
      setSignature("");
      setAmounts({});
      setCollectionIds([]);
      setCollectionChoice("");
      onDeleted(
        result.idempotent === true
          ? "تم تنفيذه مسبقًا"
          : ORDER_DELETION_SUCCESS,
        result.record,
      );
    } catch (cause) {
      if (current.current.context === submittedContext)
        setError(
          cause instanceof Error
            ? cause.message
            : String(cause || "تعذر تأكيد الحذف؛ بقي السبب والتوقيع دون مسح"),
        );
    } finally {
      locked.current = false;
      setPending(false);
    }
  };
  const stages = plan
    ? [
        ...new Set(
          snapshot.records
            .filter(
              (item) =>
                plan.recordIds.includes(item.id) && item.kind === "stage",
            )
            .map(
              (item) =>
                STAGE_NAMES[item.data.stage] ??
                item.data.stage ??
                "مرحلة تصنيع",
            ),
        ),
      ]
    : [];
  const kindLabels: Record<string, string> = {
    production_order: "أمر الإنتاج",
    batch: "دفعات الإنتاج",
    yarn_request: "عهد المواد",
    purchase_request: "طلبات شراء النواقص",
    stage: "مراحل التصنيع",
    label: "الملصقات",
    sales_order: "طلبات البيع المرتبطة",
    invoice: "الفواتير المرتبطة",
    collection: "التحصيل المرتبط",
    return: "المرتجعات المرتبطة",
    correction: "التصحيحات المرتبطة",
  };
  const actions = (
    <>
      {onEdit ? (
        <OrderAction
          title="تعديل"
          reference={record.reference}
          disabled={disabled || editDisabled || open}
          onPress={onEdit}
        />
      ) : null}
      {authorized ? (
        <OrderAction
          title="حذف"
          reference={record.reference}
          danger
          disabled={disabled || !available}
          onPress={() => {
            if (
              !current.current.authorized ||
              !current.current.available ||
              current.current.busy ||
              locked.current
            )
              return;
            invalidate();
            setOpen(true);
          }}
        />
      ) : null}
    </>
  );
  return (
    <View style={styles.panel}>
      {renderActions ? (
        renderActions(actions)
      ) : (
        <View
          accessibilityLabel={`إجراءات أمر الإنتاج ${record.reference}`}
          style={local.actions}
        >
          {actions}
        </View>
      )}
      {open && authorized ? (
        <View style={local.confirmation}>
          <Text style={styles.title}>
            حذف أمر الإنتاج وجميع عملياته المرتبطة
          </Text>
          <Text style={styles.text}>
            المرجع: {record.reference} · المنتج:{" "}
            {record.data.name || "غير مسجل"} · المقاس:{" "}
            {record.data.size || "غير مسجل"} · اللون:{" "}
            {record.data.color || "غير مسجل"}
            {record.data.colorNumber
              ? ` · رقم اللون: ${record.data.colorNumber}`
              : ""}
          </Text>
          <Text style={styles.text}>
            الكمية: {record.data.pairs ?? "غير مسجلة"} زوج ·{" "}
            {pairsText(Number(record.data.pairs ?? 0))}
          </Text>
          {plan ? (
            <>
              <Text style={styles.text}>
                نطاق الحذف: {plan.counts.records} سجلًا (الأمر و
                {Math.max(0, plan.counts.records - 1)} تابعًا) ·{" "}
                {plan.counts.events} حدثًا · {plan.counts.movements} حركة مخزون
                · {stages.length} مراحل تصنيع مرتبطة.
              </Text>
              <Text style={styles.text}>
                {Object.entries(plan.byKind)
                  .map(
                    ([kind, count]) => `${kindLabels[kind] ?? kind}: ${count}`,
                  )
                  .join(" · ")}
              </Text>
              {stages.length ? (
                <Text style={styles.text}>المراحل: {stages.join("، ")}</Text>
              ) : null}
            </>
          ) : (
            <Notice
              text={
                planError ||
                "تغير الأمر أو لم يعد متاحًا؛ حدّث البيانات ثم راجع النطاق من جديد."
              }
              tone="warning"
            />
          )}
          <Notice
            text="الحذف نهائي ويشمل عمليات الإنتاج على جميع المكائن وعهد المواد وطلبات نواقصها وجميع المراحل والملصقات وحركات المخزون المرتبطة؛ تزال آثارها من التشغيل والتقارير والحسابات والمجاميع. لا يحذف دليل المنتجات أو الحسابات أو الأرشيف السابق أو المكائن والورديات والأهداف المشتركة أو أوامر إنتاج أخرى أو ملفات مشتركة؛ تبقى الأجزاء غير المرتبطة من أي مستند مشترك وشاهد تدقيق مختصر يحمي المرجع. الحذف للبيانات التشغيلية لهذا الأمر فقط؛ لا يمس ميزات التطبيق أو تعديلاته البرمجية أو إعداداته."
            tone="warning"
          />
          <Text style={styles.title}>الأثر المالي الفعلي</Text>
          <Notice
            text="حدد التحصيل المتعلق بهذا الأمر فقط، ولا يربطه النظام بالعميل تلقائيا"
            tone="warning"
          />
          <Select
            label="سند التحصيل المرتبط بأمر الإنتاج"
            value={collectionChoice}
            options={[
              { value: "", label: "اختر سند تحصيل فعليًا (اختياري)" },
              ...collections
                .filter((item) => !collectionIds.includes(item.id))
                .map((item) => ({
                  value: item.id,
                  label: `${item.reference} · ${item.data.customer?.name || "عميل غير مسجل"} · ${riyals(item.data.amount)} · ${item.createdAt.slice(0, 10)}${item.data.adminLifecycle?.state === "disabled" ? " · معطل" : ""}`,
                })),
            ]}
            onChange={(value) => {
              if (value === collectionChoice) return;
              invalidate();
              setCollectionChoice(value);
            }}
          />
          <Button
            title="إضافة سند التحصيل المحدد"
            secondary
            disabled={
              disabled ||
              !collectionChoice ||
              collectionIds.includes(collectionChoice) ||
              !collections.some((item) => item.id === collectionChoice)
            }
            onPress={() => {
              if (
                disabled ||
                !collections.some((item) => item.id === collectionChoice) ||
                collectionIds.includes(collectionChoice)
              )
                return;
              invalidate();
              setCollectionIds([...collectionIds, collectionChoice]);
              setAmounts({ ...amounts, [collectionChoice]: "" });
              setCollectionChoice("");
            }}
          />
          {financialRequirements.map((item) => {
            const financialRecord = snapshot.records.find(
              (row) => row.id === item.recordId,
            );
            const update = plan?.recordUpdates.find(
              (row) => row.id === item.recordId,
            );
            const removedPairs =
              financialRecord && item.kind !== "collection"
                ? Number(financialRecord.data.pairs ?? 0) -
                  Number(update?.data.pairs ?? 0)
                : null;
            return (
              <View key={item.recordId} style={local.financial}>
                <Text style={styles.text}>
                  {kindLabels[item.kind]}: {item.reference}
                </Text>
                <Text style={styles.text}>
                  الأصلي: {riyals(item.originalAmount)} · المحذوف:{" "}
                  {riyals(item.removedAmount)} · الباقي:{" "}
                  {riyals(item.remainingAmount)}
                </Text>
                {removedPairs !== null ? (
                  <Text style={styles.text}>
                    الكمية المرتبطة المحذوفة: {removedPairs} زوج من{" "}
                    {financialRecord?.data.pairs} زوج. لا تقدير للأسعار أو توزيع
                    نسبي للمبلغ.
                  </Text>
                ) : null}
                {item.requiresAmount ? (
                  <Field
                    label={`المبلغ الفعلي المحذوف من ${item.reference} (ريال)`}
                    value={amounts[item.recordId] ?? ""}
                    keyboardType="decimal-pad"
                    placeholder="مطلوب؛ أدخل صفرًا صراحة للجزء المجاني"
                    onChange={(value) => {
                      if (value === (amounts[item.recordId] ?? "")) return;
                      invalidate();
                      setAmounts({ ...amounts, [item.recordId]: value });
                    }}
                  />
                ) : null}
                {item.kind === "collection" ? (
                  <Button
                    title={`إزالة سند التحصيل ${item.reference}`}
                    secondary
                    disabled={disabled}
                    onPress={() => {
                      if (disabled) return;
                      invalidate();
                      setCollectionIds(
                        collectionIds.filter((id) => id !== item.recordId),
                      );
                      const next = { ...amounts };
                      delete next[item.recordId];
                      setAmounts(next);
                    }}
                  />
                ) : null}
              </View>
            );
          })}
          {financialError ? (
            <Notice text={financialError} tone="warning" />
          ) : null}
          <Field
            label="سبب حذف أمر الإنتاج"
            value={reason}
            onChange={(value) => {
              if (value === reason) return;
              invalidate();
              setReason(value);
            }}
            multiline
          />
          <Signature
            value={signature}
            onChange={(value) => {
              if (value === signature) return;
              invalidate();
              setSignature(value);
            }}
          />
          {confirmed ? (
            <>
              <Text style={styles.title}>
                التأكيد الأخير — حذف نهائي بعد المراجعة
              </Text>
              <Text style={styles.text}>
                المرجع: {review!.record.reference} · الإصدار:{" "}
                {review!.record.version} · نسخة البيانات:{" "}
                {review!.before.revision} · السبب: {reason.trim()} · المنفذ:{" "}
                {user?.name}
              </Text>
              <Row>
                <Button
                  title="تأكيد الحذف النهائي لأمر الإنتاج وتوابعه"
                  danger
                  disabled={disabled || !ready}
                  onPress={confirm}
                />
                <Button
                  title="العودة لمراجعة الحذف"
                  secondary
                  disabled={disabled}
                  onPress={() => {
                    if (!locked.current) invalidate();
                  }}
                />
              </Row>
            </>
          ) : (
            <Button
              title="مراجعة الحذف الكامل"
              secondary
              disabled={disabled || !ready}
              onPress={reviewDeletion}
            />
          )}
          <Button
            title="إلغاء الحذف"
            secondary
            disabled={disabled}
            onPress={close}
          />
          {error ? <Notice text={error} tone="error" /> : null}
        </View>
      ) : null}
    </View>
  );
}
const local = StyleSheet.create({
  actions: {
    direction: "rtl",
    flexDirection: "row",
    flexWrap: "nowrap",
    alignItems: "stretch",
    gap: 8,
    width: "100%",
    minWidth: 0,
  },
  action: {
    flex: 1,
    flexBasis: 120,
    maxWidth: "100%",
    minWidth: 0,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  actionText: {
    color: "white",
    fontSize: 13,
    fontWeight: "700",
    textAlign: "center",
    writingDirection: "rtl",
    flexShrink: 1,
  },
  secondary: {
    backgroundColor: "#EFF4EF",
    borderWidth: 1,
    borderColor: palette.border,
  },
  danger: { backgroundColor: palette.danger },
  disabled: { opacity: 0.6 },
  financial: {
    direction: "rtl",
    gap: 8,
    padding: 10,
    minWidth: 0,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 8,
    backgroundColor: "white",
  },
  confirmation: {
    padding: 12,
    borderWidth: 2,
    borderColor: palette.accent,
    borderRadius: 10,
    gap: 10,
    backgroundColor: "#FFF9ED",
  },
});
