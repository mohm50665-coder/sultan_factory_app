import React, { useRef, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { Text } from "@/components/localized-text";
import { useAuth } from "@/lib/auth-context";
import {
  type OpCommand,
  type OpData,
  type OpModule,
  type OpRecord,
  type OpSnapshot,
  type RecordKind,
  pairsText,
  riyadhTime,
} from "@/shared/operations-model";
import {
  adminLifecycleState,
  recordAdminPolicy,
} from "@/shared/operations-admin-lifecycle";
import { useAction } from "./operations-production/common";
import { ProductionOrderDeletion } from "./operations-production/order-deletion";
import {
  Button,
  Card,
  Field,
  Notice,
  Row,
  Select,
  Signature,
  palette,
} from "./operations-ui";

const kinds: Record<RecordKind, string> = {
  product: "ملف منتج",
  production_order: "أمر إنتاج",
  yarn_request: "عهدة خيوط",
  purchase_request: "طلب شراء",
  batch: "دفعة إنتاج",
  stage: "مرحلة تصنيع",
  sales_order: "طلب بيع",
  customer: "ملف عميل",
  stock_entry: "إضافة مخزون مستودع",
  sales_dispatch: "تسليم مستودع فعلي",
  invoice: "فاتورة",
  collection: "تحصيل",
  return: "مرتجع",
  goal: "هدف",
  machine: "ماكينة",
  shift: "وردية",
  label: "ملصق",
  correction: "تصحيح موثّق",
};
const moduleKinds: Partial<Record<OpModule, RecordKind[]>> = {
  planning: ["goal"],
  orders: ["production_order", "product"],
  production: [
    "batch",
    "yarn_request",
    "purchase_request",
    "product",
    "machine",
    "shift",
  ],
  stages: ["stage", "label"],
  sales: ["sales_order", "sales_dispatch", "invoice", "collection", "customer", "stock_entry"],
  warehouse: ["stock_entry", "sales_order", "sales_dispatch", "customer"],
  returns: ["return"],
};
const lifecycleLabels = {
  active: "نشط",
  disabled: "معطل",
  deleted: "محذوف نهائيًا من التشغيل",
};
const actions = {
  delete: {
    label: "حذف العمل غير المنفذ",
    confirm: "تأكيد حذف العمل غير المنفذ",
    state: "deleted",
    effect:
      "سيُحذف العمل غير المنفذ من التشغيل والاختيار، مع بقاء شاهد التدقيق والمرجع وأحداثه ومرفقاته. الحذف نهائي ولا يمكن إعادة تفعيل المحذوف، ولا يحذف سجل التدقيق أو أي سجل تابع.",
  },
  disable: {
    label: "تعطيل العمل مع حفظ آثاره",
    confirm: "تأكيد تعطيل العمل مع حفظ آثاره",
    state: "disabled",
    effect:
      "ستُمنع الإجراءات الجديدة على العمل مع حفظ حالته التشغيلية وحركاته وكمياته ومخزونه وقيمه المالية وتواريخها الأصلية. السجلات التابعة، ومنها دفعات أمر الإنتاج، لا تُمحى؛ يتوقف العمل عليها ما دام أصلها معطلًا، وتعود أهليتها بعد إعادة تفعيل الأصل وفق حالاتها وصلاحياتها. التعطيل ليس إلغاءً أو عكسًا للأثر، ويمكن إعادة تفعيله بتوقيع جديد.",
  },
  restore: {
    label: "إعادة تفعيل العمل",
    confirm: "تأكيد إعادة تفعيل العمل",
    state: "active",
    effect:
      "سيُعاد إتاحة العمل المعطل وفق حالته التشغيلية وصلاحيات الأقسام الأصلية، دون إنشاء أو تكرار أي حركة. لا يعيد هذا الإجراء عملًا محذوفًا نهائيًا.",
  },
} as const;
type AdminAction = keyof typeof actions;
const statusLabels: Record<string, string> = {
  active: "نشط",
  draft: "مسودة",
  sent: "مرسل",
  received: "مستلم",
  returned: "معاد إلى منشئه للمعالجة",
  filed: "محفوظ دون تنفيذ",
  approved: "معتمد",
  approved_returned: "معتمد — عاد للمندوب للإرسال",
  needs_review: "مستورد — يحتاج استكمالًا ومراجعة",
  rejected: "مرفوض",
  partial: "جزئي",
  partially_delivered: "تسليم جزئي",
  running: "قيد الإنتاج",
  started: "بدأ التشغيل",
  finished: "منتهي",
  completed: "مكتمل",
  pending: "بانتظار الاستلام",
  issued: "مصروف / مفوتر",
  collected: "محصل",
  delivered: "مسلم",
  transferred: "محول للمخزون",
  applied: "مطبق",
  deleted: "محذوف مرجعيًا",
};
const time = (value: unknown) => {
  if (!value) return "غير مسجل";
  try {
    return riyadhTime(String(value));
  } catch {
    return String(value);
  }
};

/** Read the product frozen on the work itself, never replace it with today's catalog identity. */
function productLines(
  record: OpRecord,
  snapshot: OpSnapshot,
  seen = new Set<string>(),
): OpData[] {
  if (seen.has(record.id)) return [];
  seen.add(record.id);
  const data = record.data;
  const rows =
    Array.isArray(data.lines) && data.lines.length
      ? data.lines
      : Array.isArray(data.products) && data.products.length
        ? data.products
        : [data];
  const products = rows
    .map((row: OpData) => {
      const frozen = row.productSnapshot?.data ?? row.productSnapshot ?? {};
      const produced =
        row.firstPairs != null || row.secondPairs != null
          ? Number(row.firstPairs ?? 0) + Number(row.secondPairs ?? 0)
          : undefined;
      return {
        ...row,
        ...frozen,
        pairs: row.pairs ?? produced ?? frozen.pairs,
      };
    })
    .filter(
      (row: OpData) =>
        row.name != null ||
        row.size != null ||
        row.color != null ||
        row.pairs != null,
    );
  if (products.length) return products;
  for (const field of [
    "orderId",
    "productionOrderId",
    "batchId",
    "saleId",
    "salesOrderId",
    "invoiceId",
    "productId",
  ]) {
    const linked = snapshot.records.find((item) => item.id === data[field]);
    if (linked) {
      const lines = productLines(linked, snapshot, seen);
      if (lines.length) return lines;
    }
  }
  return [];
}
function productText(line: OpData) {
  const quantity =
    line.pairs == null
      ? ""
      : Number.isSafeInteger(Number(line.pairs)) && Number(line.pairs) >= 0
        ? ` · الكمية: ${Number(line.pairs)} زوج · ${pairsText(Number(line.pairs))}`
        : ` · الكمية: ${String(line.pairs)} زوج`;
  return `اسم المنتج: ${line.name ?? "غير مسجل"} · المقاس: ${line.size ?? "غير مسجل"} · اللون: ${line.color ?? "غير مسجل"}${line.colorNumber != null && line.colorNumber !== "" ? ` · رقم اللون: ${line.colorNumber}` : ""}${quantity}`;
}
function recordLabel(record: OpRecord, snapshot: OpSnapshot) {
  return `${record.reference} · ${kinds[record.kind]} · ${productLines(record, snapshot).map(productText).join(" / ")} · ${lifecycleLabels[adminLifecycleState(record)]}`;
}
function AdminRecordDetails({
  record,
  snapshot,
}: {
  record: OpRecord;
  snapshot: OpSnapshot;
}) {
  const lifecycle = record.data.adminLifecycle;
  return (
    <View style={styles.stack}>
      <Text style={styles.title}>
        {record.reference} · {kinds[record.kind]}
      </Text>
      <Text style={styles.text}>
        الحالة الإدارية: {lifecycleLabels[adminLifecycleState(record)]} · الحالة
        التشغيلية المحفوظة: {statusLabels[record.status] ?? record.status}
      </Text>
      {productLines(record, snapshot).map((line, index) => (
        <Text key={index} style={styles.text}>
          {productText(line)}
        </Text>
      ))}
      <Text style={styles.meta}>
        الإصدار: {record.version} · تاريخ الأصل: {time(record.createdAt)}
      </Text>
      {lifecycle ? (
        <Text style={styles.meta}>
          السبب: {lifecycle.reason || "غير مسجل"} · المنفذ:{" "}
          {lifecycle.byName || `#${lifecycle.by}`} · الوقت: {time(lifecycle.at)}{" "}
          · التوقيع: {lifecycle.signature ? "موثق" : "غير مسجل"}
        </Text>
      ) : null}
    </View>
  );
}

/** Only the final, fingerprint-bound confirmation writes. The raw snapshot is intentional. */
export function OperationsAdminLifecycle({
  snapshot,
  run,
  busy,
  module,
}: {
  snapshot: OpSnapshot;
  run: (command: OpCommand) => Promise<any>;
  busy: boolean;
  module: OpModule;
}) {
  const { user, isLoading } = useAuth();
  const action = useAction(run, busy);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("module");
  const [filter, setFilter] = useState("active");
  const [id, setId] = useState("");
  const [operation, setOperation] = useState<AdminAction>("disable");
  const [reason, setReason] = useState("");
  const [signature, setSignature] = useState("");
  const [review, setReview] = useState("");
  const [deletionMessage, setDeletionMessage] = useState("");
  const draft = useRef("");
  const selectedOrder = useRef({ id, actor: user?.id, name: user?.name });
  selectedOrder.current = { id, actor: user?.id, name: user?.name };
  const retry = useRef({ fingerprint: "", key: "" });
  const authorized =
    !isLoading && user?.role === "admin" && user.isActive === 1;
  const allModules =
    module === "reports" || module === "kpis" || scope === "all";
  const records = snapshot.records.filter(
    (record) =>
      (allModules || moduleKinds[module]?.includes(record.kind)) &&
      (filter === "all" || adminLifecycleState(record) === filter) &&
      `${recordLabel(record, snapshot)} ${record.data.customer?.name ?? ""} ${record.data.type ?? ""}`
        .toLocaleLowerCase()
        .includes(search.trim().toLocaleLowerCase()),
  );
  const record = records.find((item) => item.id === id);
  const policy = record ? recordAdminPolicy(snapshot, record) : null;
  const allowed =
    !!policy &&
    (operation === "delete"
      ? policy.canDelete
      : operation === "disable"
        ? policy.canDisable
        : policy.canRestore);
  const fingerprint = JSON.stringify({
    id: record?.id,
    version: record?.version,
    operation,
    reason,
    signature,
    actor: user?.id,
    authorized,
    allowed,
  });
  draft.current = fingerprint;
  const confirmed = review === fingerprint;
  const invalidate = () => {
    draft.current = "";
    setReview("");
  };
  const ready =
    authorized && !!record && allowed && !!reason.trim() && !!signature.trim();

  const reviewAction = () => {
    if (action.disabled || !ready) return;
    setReview(fingerprint);
  };
  const confirmAction = async () => {
    if (
      action.disabled ||
      !ready ||
      !confirmed ||
      draft.current !== fingerprint ||
      !record ||
      !user
    )
      return;
    const selected = record;
    const requested = operation;
    const actorId = user.id;
    const actorName = user.name;
    const submittedReason = reason.trim();
    const submittedSignature = signature;
    const submittedFingerprint = fingerprint;
    if (retry.current.fingerprint !== submittedFingerprint)
      retry.current = {
        fingerprint: submittedFingerprint,
        key:
          globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
      };
    await action.perform(async () => {
      const result = await run({
        key: retry.current.key,
        action: `record.${requested}`,
        id: selected.id,
        version: selected.version,
        data: { reason: submittedReason, signature: submittedSignature },
      });
      const saved = result?.record;
      const lifecycle = saved?.data?.adminLifecycle;
      if (
        saved?.id !== selected.id ||
        lifecycle?.state !== actions[requested].state ||
        lifecycle?.by !== actorId ||
        lifecycle?.byName !== actorName ||
        lifecycle?.reason !== submittedReason ||
        lifecycle?.signature !== submittedSignature ||
        !lifecycle?.at ||
        !Number.isFinite(Date.parse(lifecycle.at)) ||
        !Number.isSafeInteger(saved?.version) ||
        saved.version <= selected.version
      ) {
        throw new Error(
          "تعذر تأكيد الإجراء من استجابة الخادم؛ احتُفظ بالسبب والتوقيع. حدّث البيانات وراجع سجل الإجراءات قبل إعادة المحاولة.",
        );
      }
      if (draft.current === submittedFingerprint) {
        setReview("");
        setId("");
        setReason("");
        setSignature("");
      }
      retry.current = { fingerprint: "", key: "" };
    }, "تم تأكيد الإجراء الإداري؛ تم تحديث البيانات مع حفظ الأصل وسجل التدقيق والآثار المنفذة.");
  };
  if (!authorized) return null;
  const history = record
    ? snapshot.events.filter(
        (event) =>
          event.recordId === record.id &&
          ["record.delete", "record.disable", "record.restore"].includes(
            event.action,
          ),
      )
    : [];
  return (
    <Card title="إدارة الأعمال — للأدمن">
      <Notice text="أمر الإنتاج: حذف كامل للأمر وجميع عملياته المرتبطة، بما فيها الإنتاج وكل المراحل. بقية الأعمال: حذف غير المنفذ أو تعطيل المنفذ مع حفظ آثاره. هذه الإدارة لا تحذف الحسابات ولا الأرشيف القديم. الفتح والمراجعة لا يرسلان أي إجراء." />
      {deletionMessage ? (
        <Notice text={deletionMessage} tone="success" />
      ) : null}
      {!open ? (
        <Button
          title="حذف أو تعطيل عمل"
          secondary
          icon="admin-panel-settings"
          onPress={() => {
            if (authorized && !action.disabled) setOpen(true);
          }}
          disabled={action.disabled}
        />
      ) : (
        <>
          <Row>
            <Field
              label="بحث في الأعمال"
              value={search}
              onChange={(value) => {
                setSearch(value);
                invalidate();
              }}
              placeholder="المرجع أو النوع أو اسم المنتج أو المقاس أو اللون"
            />
            <Select
              label="نطاق الأعمال"
              value={allModules ? "all" : "module"}
              onChange={(value) => {
                setScope(value);
                setId("");
                invalidate();
              }}
              options={
                module === "reports" || module === "kpis"
                  ? [{ label: "جميع الوحدات", value: "all" }]
                  : [
                      { label: "سجلات هذه الوحدة", value: "module" },
                      { label: "جميع الوحدات", value: "all" },
                    ]
              }
            />
            <Select
              label="حالة الأعمال"
              value={filter}
              onChange={(value) => {
                setFilter(value);
                setId("");
                invalidate();
              }}
              options={[
                { label: "النشطة", value: "active" },
                { label: "المعطلة", value: "disabled" },
                { label: "المحذوفة", value: "deleted" },
                { label: "جميع الحالات", value: "all" },
              ]}
            />
          </Row>
          {filter === "deleted" ? (
            <Notice
              text="أرشيف الحذف — شواهد تدقيق نهائية خارج التشغيل، لا يمكن استعادتها. تبقى الأسباب والمنفذون والأوقات والإصدارات وتواريخ الأصول محفوظة."
              tone="warning"
            />
          ) : null}
          <Select
            label="العمل المطلوب إدارته"
            value={id}
            onChange={(value) => {
              setId(value);
              const selected = records.find((item) => item.id === value);
              setOperation(
                selected && adminLifecycleState(selected) === "disabled"
                  ? "restore"
                  : "disable",
              );
              invalidate();
            }}
            options={[
              { label: "اختر العمل بالمرجع وبياناته", value: "" },
              ...records.map((item) => ({
                label: recordLabel(item, snapshot),
                value: item.id,
              })),
            ]}
          />
          {!records.length ? (
            <Notice text="لا توجد أعمال مطابقة للنطاق والحالة والبحث." />
          ) : null}
          {record ? (
            <>
              <AdminRecordDetails record={record} snapshot={snapshot} />
              {record.kind !== "production_order" && policy?.hasEffects ? (
                <Notice
                  text="لهذا العمل آثار تنفيذ محفوظة؛ لا تُمحى بالحذف أو التعطيل. استخدم التعطيل لمنع إجراء جديد دون عكس الآثار."
                  tone="warning"
                />
              ) : null}
              {record.kind !== "production_order" && !policy?.canDelete ? (
                <Notice
                  text={`الحذف غير متاح: ${policy?.blockers.join(" · ") || "لا يجوز حذف هذا العمل وفق حالته الإدارية."}${policy?.canDisable ? " · التعطيل مع حفظ الآثار متاح." : ""}`}
                  tone="warning"
                />
              ) : null}
              {record.kind !== "production_order" && policy?.canDisable ? (
                <Notice text="تعطيل الأصل لا يمحو سجلاته التابعة أو حركاتها؛ يوقف الإجراءات التشغيلية الجديدة عليها حتى إعادة تفعيل الأصل، وفق الحالة والصلاحيات." />
              ) : null}
              {adminLifecycleState(record) === "deleted" ? (
                <Notice text="هذا شاهد حذف نهائي؛ لا حذف جديد ولا تعطيل ولا إعادة تفعيل." />
              ) : record.kind === "production_order" ? (
                <ProductionOrderDeletion
                  key={record.id}
                  record={record}
                  snapshot={snapshot}
                  run={run}
                  busy={action.disabled}
                  onDeleted={(message, deleted) => {
                    if (
                      selectedOrder.current.id !== deleted.id ||
                      selectedOrder.current.actor !== user.id ||
                      selectedOrder.current.name !== user.name
                    )
                      return;
                    setDeletionMessage(message);
                    setId("");
                    invalidate();
                  }}
                />
              ) : (
                <>
                  <Select
                    label="الإجراء الإداري"
                    value={operation}
                    onChange={(value) => {
                      if (value in actions) {
                        setOperation(value as AdminAction);
                        invalidate();
                      }
                    }}
                    options={
                      adminLifecycleState(record) === "disabled"
                        ? [{ label: actions.restore.label, value: "restore" }]
                        : [
                            { label: actions.delete.label, value: "delete" },
                            { label: actions.disable.label, value: "disable" },
                          ]
                    }
                  />
                  <Notice
                    text={`الإجراء المختار: ${actions[operation].label} · ${allowed ? "متاح وفق السياسة الحالية" : "غير متاح؛ اختر إجراءً مسموحًا"}`}
                  />
                  <Field
                    label="سبب الحذف أو التعطيل"
                    value={reason}
                    onChange={(value) => {
                      setReason(value);
                      invalidate();
                    }}
                    multiline
                  />
                  <Signature
                    value={signature}
                    onChange={(value) => {
                      setSignature(value);
                      invalidate();
                    }}
                  />
                  {!reason.trim() || !signature.trim() ? (
                    <Text style={styles.meta}>
                      السبب والتوقيع الجديد إلزاميان، بما في ذلك إعادة التفعيل.
                    </Text>
                  ) : null}
                  {confirmed ? (
                    <View style={styles.confirmation}>
                      <Text style={styles.title}>
                        تأكيد الإجراء الإداري — مراجعة نهائية
                      </Text>
                      <Text style={styles.text}>
                        نوع الإجراء: {actions[operation].label} · المرجع:{" "}
                        {record.reference} · الإصدار: {record.version}
                      </Text>
                      <Text style={styles.text}>
                        السبب: {reason.trim()} · المنفذ: {user.name}
                      </Text>
                      <Notice text={actions[operation].effect} tone="warning" />
                      <Row>
                        <Button
                          title={actions[operation].confirm}
                          danger={operation !== "restore"}
                          disabled={action.disabled || !ready}
                          onPress={confirmAction}
                        />
                        <Button
                          title="العودة للمراجعة"
                          secondary
                          disabled={action.disabled}
                          onPress={invalidate}
                        />
                      </Row>
                    </View>
                  ) : (
                    <Button
                      title="مراجعة الإجراء"
                      secondary
                      disabled={action.disabled || !ready}
                      onPress={reviewAction}
                    />
                  )}
                </>
              )}
            </>
          ) : null}
          {action.notices}
          {record ? (
            <>
              <Text style={styles.title}>سجل الإجراءات الإدارية</Text>
              <FlatList
                data={history}
                keyExtractor={(event) => event.id}
                scrollEnabled={false}
                ListEmptyComponent={
                  <Text style={styles.meta}>
                    لا توجد إجراءات إدارية مسجلة لهذا العمل.
                  </Text>
                }
                renderItem={({ item: event }) => {
                  const lifecycle =
                    event.snapshot.adminLifecycle ??
                    event.snapshot.data?.adminLifecycle ??
                    event.snapshot;
                  const operation = event.action.slice(
                    "record.".length,
                  ) as AdminAction;
                  return (
                    <Text style={styles.meta}>
                      {actions[operation].label} · السبب:{" "}
                      {lifecycle.reason ?? "غير مسجل"} · المنفذ:{" "}
                      {event.actorName} · الوقت: {time(event.at)} · الإصدار:{" "}
                      {event.version} · تاريخ الأصل: {time(record.createdAt)}
                    </Text>
                  );
                }}
              />
            </>
          ) : null}
          {filter === "deleted" ? (
            <FlatList
              data={records}
              keyExtractor={(item) => item.id}
              scrollEnabled={false}
              renderItem={({ item }) => (
                <View style={styles.archiveItem}>
                  <AdminRecordDetails record={item} snapshot={snapshot} />
                </View>
              )}
            />
          ) : null}
          <Button
            title="إغلاق إدارة الأعمال"
            secondary
            disabled={action.disabled}
            onPress={() => {
              setOpen(false);
              invalidate();
            }}
          />
        </>
      )}
    </Card>
  );
}
const styles = StyleSheet.create({
  stack: { gap: 8, width: "100%", minWidth: 0 },
  title: {
    fontSize: 15,
    lineHeight: 23,
    color: palette.text,
    fontWeight: "700",
    textAlign: "right",
    writingDirection: "rtl",
  },
  text: {
    fontSize: 14,
    lineHeight: 22,
    color: palette.text,
    textAlign: "right",
    writingDirection: "rtl",
  },
  meta: {
    fontSize: 12,
    lineHeight: 20,
    color: palette.muted,
    textAlign: "right",
    writingDirection: "rtl",
  },
  confirmation: {
    padding: 12,
    borderWidth: 2,
    borderColor: palette.accent,
    borderRadius: 10,
    gap: 10,
    backgroundColor: "#FFF9ED",
  },
  archiveItem: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: palette.border,
  },
});
