import React, { useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "@/components/localized-text";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  ProductionFields,
  ProductionOrderFields,
} from "./production-order-fields";
import { OrderQuantity } from "./order-quantity";
import type { OpRecord } from "../../shared/operations-model";
import {
  orderKindLabel,
  pairsText,
  riyadhDate,
} from "../../shared/operations-model";
import { ORDER_YARN_TYPES } from "../../shared/operations-order-composition";
import { orderReceiptIsCurrent } from "../../shared/operations-order-receipt";
import {
  APPROVED_MACHINE_NAMES,
  sortMachines,
} from "../../shared/operations-machines";
import { canManageProducts } from "../../shared/operations-products";
import { calculateProductionYarnUsage } from "../../shared/operations-production-calculations";
import { getYarnCustodyBalance } from "../../shared/operations-yarn-custody";
import { sharedExecutionImageForRecord } from "../../shared/operations-order-media";
import {
  productionOrderUnallocatedPairs,
  productionSourceUnallocatedPairs,
  validateMachineAllocations,
} from "../../shared/operations-production-allocation";
import {
  orderDozensText,
  parseOrderDozens,
  parseOrderPairs,
} from "../../shared/operations-order-quantity";
import { productionPlanIsAvailable, productionPlanLineRecord, batchUsesProductionSource, type ProductionSourceKind } from "../../shared/operations-production-source";
import { useAuth } from "../../lib/auth-context";
import {
  Attachments,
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
  integer,
  number,
  OrderMediaGallery,
  ProductImage,
  PanelProps,
  RecordPrint,
  requireSignature,
  requireText,
  stageStaff,
  styles,
  useAction,
  workerOptions,
} from "./common";
const LEGACY_STANDARD = ["مطاط", "إسباندكس", "نايلون", "قطن", "بامبو", "إسبان"];
type Component = {
  name: string;
  grams: number;
  unitPricePerKg: number | null;
};
type RequestedComponent = { name: string; percentage: number };
const optionalCost = (value: unknown): number | null => {
  if (value == null || String(value).trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};
function requestedComposition(
  record: OpRecord,
  order?: OpRecord,
): RequestedComponent[] {
  const rows = [
    record.data.yarnComposition,
    record.data.productSnapshot?.yarnComposition,
    order?.data.yarnComposition,
    order?.data.productSnapshot?.yarnComposition,
  ].find(Array.isArray);
  return (rows ?? [])
    .filter(
      (row: any) =>
        row &&
        typeof row.name === "string" &&
        Number.isFinite(Number(row.percentage)),
    )
    .map((row: any) => ({
      name: row.name,
      percentage: Number(row.percentage),
    }));
}
function initialComponents(record: OpRecord, order?: OpRecord): Component[] {
  // Never rebuild a historical composition from today's master or discard legacy extras.
  const hasBatchComponents =
    Array.isArray(record.data.components) && record.data.components.length > 0;
  const saved = hasBatchComponents
    ? record.data.components
    : Array.isArray(record.data.technicalProfile?.components) &&
        record.data.technicalProfile.components.length
      ? record.data.technicalProfile.components
      : null;
  const requested = requestedComposition(record, order).filter((component) =>
    ORDER_YARN_TYPES.includes(
      component.name as (typeof ORDER_YARN_TYPES)[number],
    ),
  );
  if (saved) {
    const components: Component[] = saved.map((component: any) => ({
      name: String(component.name ?? ""),
      grams: number(component.grams),
      unitPricePerKg: optionalCost(component.unitPricePerKg),
    }));
    if (
      !hasBatchComponents &&
      components.some(
        (component) =>
          LEGACY_STANDARD.includes(component.name) &&
          !ORDER_YARN_TYPES.includes(
            component.name as (typeof ORDER_YARN_TYPES)[number],
          ),
      )
    ) {
      requested.forEach((component) => {
        if (
          components.length < 11 &&
          !components.some((item) => item.name === component.name)
        )
          components.push({
            name: component.name,
            grams: 0,
            unitPricePerKg: null,
          });
      });
    }
    return components;
  }
  return (
    requested.length
      ? requested.map((component) => component.name)
      : ORDER_YARN_TYPES
  ).map((name) => ({ name, grams: 0, unitPricePerKg: null }));
}
function savedManufacturing(record: OpRecord): number | null {
  for (const source of [
    record.data,
    record.data.costing,
    record.data.technicalProfile,
  ]) {
    if (
      source &&
      Object.prototype.hasOwnProperty.call(source, "manufacturingCostPerPair")
    )
      return optionalCost(source.manufacturingCostPerPair);
  }
  return null;
}
function technicalCosts(components: Component[], manufacturing: number | null) {
  const validGrams = components.every(
    (component) => Number.isFinite(component.grams) && component.grams >= 0,
  );
  const weight = validGrams
    ? components.reduce((sum, component) => sum + component.grams, 0)
    : null;
  const positive = components.filter((component) => component.grams > 0);
  const yarnCost =
    validGrams &&
    positive.length > 0 &&
    positive.every(
      (component) =>
        component.unitPricePerKg !== null &&
        Number.isFinite(component.unitPricePerKg) &&
        component.unitPricePerKg >= 0,
    )
      ? positive.reduce(
          (sum, component) =>
            sum + (component.grams * component.unitPricePerKg!) / 1000,
          0,
        )
      : null;
  return {
    weight,
    yarnCost,
    totalCost:
      yarnCost !== null && manufacturing !== null
        ? yarnCost + manufacturing
        : null,
  };
}
const costText = (value: number | null) =>
  value === null || !Number.isFinite(value) || value < 0
    ? "غير محسوب"
    : `${value.toFixed(4)} ر.س`;
function TechnicalSummary({
  components,
  manufacturing,
}: {
  components: Component[];
  manufacturing: number | null;
}) {
  const costs = technicalCosts(components, manufacturing);
  return (
    <View style={styles.group}>
      <Text style={styles.text}>
        وزن الزوج الآلي:{" "}
        {costs.weight === null || costs.weight <= 0
          ? "غير مسجل — أدخل الأوزان الفعلية"
          : `${costs.weight.toFixed(3)} جم`}
      </Text>
      <Text style={styles.text}>
        تكلفة خيوط الزوج: {costText(costs.yarnCost)} · تكلفة تصنيع الزوج:{" "}
        {costText(manufacturing)} · إجمالي تكلفة الزوج:{" "}
        {costText(costs.totalCost)}
      </Text>
      <Text style={styles.muted}>
        التكلفة اختيارية بالريال السعودي؛ يلزم سعر لكل مكون ذي وزن موجب لحساب
        الخيوط، وإدخال تكلفة التصنيع لحساب الإجمالي. الصفر المُدخل صراحةً قيمة
        مسجلة وليس سعرًا مفقودًا.
      </Text>
    </View>
  );
}
function useBatchAction(props: PanelProps) {
  return useAction(async (command) => {
    const result = await props.run(command);
    if (!result)
      throw new Error(
        "تعذر تأكيد العملية؛ احتُفظ بالمدخلات والتوقيع لإعادة المحاولة",
      );
    return result;
  }, props.busy);
}
const rtl = {
  direction: "rtl" as const,
  gap: 10,
  minWidth: 0,
  maxWidth: "100%" as const,
};
function MachineAllocationQuantity({
  name,
  value,
  onChange,
}: {
  name: string;
  value: number;
  onChange: (value: number) => void;
}) {
  const display = (pairs: number) => ({
    value: pairs,
    pairs: Number.isSafeInteger(pairs) && pairs >= 0 ? String(pairs) : "",
    dozens:
      Number.isSafeInteger(pairs) && pairs >= 0 ? orderDozensText(pairs) : "",
    error: "",
  });
  const [draft, setDraft] = useState(() => display(value));
  const current = Object.is(draft.value, value) ? draft : display(value);
  const change = (field: "pairs" | "dozens", input: string) => {
    try {
      const pairs =
        field === "pairs" ? parseOrderPairs(input) : parseOrderDozens(input);
      setDraft({ ...display(pairs), [field]: input });
      onChange(pairs);
    } catch (error) {
      setDraft({
        value: NaN,
        pairs: field === "pairs" ? input : "",
        dozens: field === "dozens" ? input : "",
        error: error instanceof Error ? error.message : "أدخل حصة صحيحة",
      });
      onChange(NaN);
    }
  };
  return (
    <View
      style={{ ...rtl, flexGrow: 1, flexBasis: 280, minWidth: 160 }}
      accessibilityLabel={`حصة الماكينة ${name}`}
    >
      <Text style={styles.title}>حصة الماكينة {name}</Text>
      <Row>
        <Field
          label={`حصة الماكينة ${name} (زوج)`}
          value={current.pairs}
          onChange={(input) => change("pairs", input)}
          keyboardType="number-pad"
        />
        <Field
          label={`حصة الماكينة ${name} (درزن)`}
          value={current.dozens}
          onChange={(input) => change("dozens", input)}
          keyboardType="decimal-pad"
        />
      </Row>
      {current.error ? <Notice tone="error" text={current.error} /> : null}
    </View>
  );
}
function machineAllocationError(
  record: OpRecord,
  first: number,
  second: number,
) {
  if (
    record.data.plannedPairs == null &&
    record.data.productionAllocationVersion == null
  )
    return null;
  if (record.data.productionAllocationVersion !== 1)
    return "نسخة توزيع حصة الماكينة غير معتمدة؛ راجع بيانات الحصة قبل الحفظ أو التحويل إلى الروسو. احتُفظ بالكميات دون تغيير.";
  const planned = record.data.plannedPairs;
  const valid =
    Number.isSafeInteger(first) &&
    first >= 0 &&
    Number.isSafeInteger(second) &&
    second >= 0 &&
    Number.isSafeInteger(first + second);
  const actual = valid ? first + second : null;
  if (!Number.isSafeInteger(planned) || planned <= 0 || actual !== planned)
    return `إنتاج الماكينة يجب أن يطابق حصتها دون زيادة أو نقص: المطلوب ${Number.isSafeInteger(planned) && planned > 0 ? planned : "حصة غير صالحة"} زوج، الفعلي ${actual ?? "غير صالح"}، الفرق (الفعلي − المطلوب) ${actual !== null && Number.isSafeInteger(planned) ? actual - planned : "غير محسوب"}. احتُفظ بالكميات؛ لا حفظ ولا تحويل إلى الروسو قبل المطابقة.`;
  return null;
}
function MachineCompletion(props: PanelProps) {
  const { user } = useAuth();
  const action = useBatchAction(props);
  const [review, setReview] = useState<string[] | null>(null);
  const registered = props.snapshot.records.filter(
    (record) => record.kind === "machine",
  );
  const missing = APPROVED_MACHINE_NAMES.filter(
    (name) => !registered.some((record) => record.data.name === name),
  );
  const permitted = Boolean(user && canManageProducts(user) &&
    (user.role === "admin" ||
      ["production", "الإنتاج", "machines", "المكائن"].includes(String(user.department ?? "").trim())));
  if (!missing.length) return null;
  const confirm = () =>
    action.perform(async () => {
      if (!permitted)
        throw new Error("استكمال المكائن للأدمن أو مدير الإنتاج المخوّل فقط");
      if (!review || JSON.stringify(review) !== JSON.stringify(missing))
        throw new Error(
          "تغيرت قائمة المكائن الناقصة؛ راجع الأسماء مجددًا قبل التأكيد",
        );
      const result = await action.issue("machine.syncApproved", {});
      const added: OpRecord[] = Array.isArray(result?.records)
        ? result.records
        : [];
      const known: OpRecord[] =
        result?.snapshot?.records ?? result?.state?.records ?? [];
      if (
        result?.record?.kind !== "machine" ||
        !Array.isArray(result?.records) ||
        !Array.isArray(known) ||
        !known.some(
          (item) => item.kind === "machine" && item.id === result.record.id,
        ) ||
        added.some(
          (item) =>
            item.kind !== "machine" ||
            !review.includes(item.data?.name) ||
            !known.some(
              (saved) =>
                saved.id === item.id &&
                saved.kind === "machine" &&
                saved.data?.name === item.data?.name,
            ),
        )
      )
        throw new Error(
          "رد استكمال المكائن غير مكتمل؛ بقيت قائمة المراجعة للتحقق دون افتراض إضافة الأسماء",
        );
      setReview(null);
    }, "تمت مراجعة استكمال الناقص فقط؛ لا حذف ولا إعادة تفعيل. قد يتجاوز الخادم اسمًا له سجل سابق محذوف أو أعيدت تسميته، فلا يفترض إضافة كل أسماء المراجعة.");
  return (
    <View style={rtl}>
      <Notice
        text={`المكائن المعتمدة غير المسجلة في القائمة المتاحة: ${missing.join("، ")}. لا يمكن اختيارها قبل تسجيلها؛ لا تُعاد تسمية المكائن أو تفعيل المعطلة تلقائيًا.`}
      />
      {permitted ? (
        <Row>
          <Button
            title="استكمال قائمة المكائن المعتمدة"
            secondary
            disabled={action.disabled}
            onPress={() => setReview([...missing])}
          />
          {review ? (
            <Button
              title="تأكيد استكمال قائمة المكائن المعتمدة"
              disabled={action.disabled}
              onPress={() => void confirm()}
            />
          ) : null}
          {review ? (
            <Button
              title="إلغاء استكمال المكائن"
              secondary
              disabled={action.disabled}
              onPress={() => setReview(null)}
            />
          ) : null}
        </Row>
      ) : null}
      {review ? (
        <Notice
          tone="warning"
          text={`مراجعة قبل الإضافة: ${review.join("، ")}. التأكيد يضيف الناقص من الأسماء الـ28 فقط دون حذف أو إعادة تفعيل أي سجل.`}
        />
      ) : null}
      {action.notices}
    </View>
  );
}
const RASTER_MIMES = ["image/png", "image/jpeg", "image/webp"];
function rasterAttachment(item: any) {
  return (
    typeof item?.key === "string" &&
    item.key.startsWith("private/operations/") &&
    RASTER_MIMES.includes(String(item.mime ?? "").toLowerCase()) &&
    !/\.(pdf|svg)(?:$|[?#])/i.test(item.key)
  );
}
function existingRaster(value: unknown, attachments: any[]) {
  if (typeof value !== "string") return false;
  const metadata = attachments.find((item) => item?.key === value);
  if (metadata) return rasterAttachment(metadata);
  return (
    /^private\/operations\/[^?#]+\.(png|jpe?g|webp)$/i.test(value) ||
    /^data:image\/(png|jpe?g|webp);base64,/.test(value)
  );
}
function initialBatchImage(record: OpRecord) {
  // An order reference is never evidence of the manager's actual execution image.
  // Preserve an explicit historical image only; do not auto-select any attachment.
  const value =
    typeof record.data.image === "string"
      ? record.data.image
      : record.data.image?.key;
  const attachments = Array.isArray(record.data.attachments)
    ? record.data.attachments
    : [];
  return existingRaster(value, attachments) ? String(value) : "";
}
function receivedYarn(record: OpRecord, orderId: string) {
  return (
    record.kind === "yarn_request" &&
    (record.data.materialsWorkflowVersion === 2
      ? number(record.data.receivedResponseCount) > 0 &&
        Boolean(record.data.receiveSignature)
      : number(record.data.receivedGrams) > 0) &&
    (!record.data.productionOrderId ||
      record.data.productionOrderId === orderId)
  );
}
function Directory(props: PanelProps) {
  const [machine, setMachine] = useState("");
  const [shift, setShift] = useState("");
  const action = useBatchAction(props);
  const save = (kind: "machine" | "shift") =>
    action.perform(async () => {
      const name = kind === "machine" ? machine : shift;
      requireText(name, kind === "machine" ? "اسم الماكينة" : "اسم الوردية");
      await action.issue(`${kind}.save`, { name: name.trim() });
      if (kind === "machine") setMachine("");
      else setShift("");
    });
  return (
    <Card title="دليل المكائن والورديات">
      <Text style={styles.muted}>
        الإضافة للأدمن أو مدير الإنتاج؛ التحقق من الصلاحية ومن تكرار الاسم في
        الخادم.
      </Text>
      <Row>
        <Field label="اسم ماكينة جديدة" value={machine} onChange={setMachine} />
        <Button
          title="إضافة ماكينة"
          disabled={action.disabled}
          onPress={() => void save("machine")}
        />
        <Field label="اسم وردية جديدة" value={shift} onChange={setShift} />
        <Button
          title="إضافة وردية"
          disabled={action.disabled}
          onPress={() => void save("shift")}
        />
      </Row>
      {action.notices}
      <Text style={styles.text}>
        المكائن:{" "}
        {sortMachines(
          props.snapshot.records.filter((record) => record.kind === "machine"),
        )
          .map((record) => record.data.name)
          .join("، ") || "لا توجد مكائن مسجلة"}
      </Text>
      <Text style={styles.text}>
        الورديات:{" "}
        {props.snapshot.records
          .filter((record) => record.kind === "shift")
          .map((record) => record.data.name)
          .join("، ") || "لا توجد ورديات مسجلة"}
      </Text>
      <MachineCompletion {...props} />
    </Card>
  );
}
function BatchStart(props: PanelProps & { initialOrderId?: string }) {
  const { snapshot } = props;
  const { user } = useAuth();
  const [sourceKind, setSourceKind] = useState<ProductionSourceKind>("order");
  const router = useRouter();
  const [machineIds, setMachineIds] = useState<string[]>([]);
  const [shiftId, setShiftId] = useState("");
  const [products, setProducts] = useState(() => {
    const orderId = props.initialOrderId ?? "";
    const candidates = snapshot.records.filter(
      (record) =>
        receivedYarn(record, orderId) &&
        record.data.productionOrderId === orderId,
    );
    return [
      {
        orderId,
        yarnRequestId: candidates.length === 1 ? candidates[0].id : "",
        image: "",
      },
    ];
  });
  const [signature, setSignature] = useState("");
  const [attachments, setAttachments] = useState<any[]>([]);
  const [allocations, setAllocations] = useState<Record<string, number>>({});
  const [startReview, setStartReview] = useState<string | null>(null);
  const [signedStart, setSignedStart] = useState("");
  const action = useBatchAction(props);
  const sourceSelectionKey = (record: OpRecord) => record.kind === "goal" && record.data.planLineId
    ? `${record.id}::${record.data.planLineId}` : record.id;
  const orders = snapshot.records.flatMap(record => {
    if (sourceKind === "order") return record.kind === "production_order" && record.status === "sent" && orderReceiptIsCurrent(record) ? [record] : [];
    if (!productionPlanIsAvailable(snapshot.records, record, user, snapshot.permissions.includes("production"))) return [];
    if (record.data.goalWorkflowVersion !== 2) return [record];
    return (record.data.lines ?? [])
      .filter((line: any) => productionPlanIsAvailable(snapshot.records, record, user, snapshot.permissions.includes("production"), line.id))
      .map((line: any) => productionPlanLineRecord(record, line.id));
  });
  const initialOrder = snapshot.records.find(
    (record) =>
      record.id === props.initialOrderId && record.kind === "production_order",
  );
  const requiresInitialReceipt =
    initialOrder?.status === "sent" && !orderReceiptIsCurrent(initialOrder);
  const variant = (data: OpRecord["data"]) =>
    JSON.stringify([data.name, data.size, data.color, data.type]);
  const machines = sortMachines(
    snapshot.records.filter((record) => record.kind === "machine"),
  );
  // This snapshot is still permission-scoped, but includes accounting records hidden
  // from the active work list (for example disabled executed batches).
  const allocationRecords = (props.accountingSnapshot ?? snapshot).records;
  const selectedOrder = orders.find(
    (record) => sourceSelectionKey(record) === products[0]?.orderId,
  );
  const requiredPairs = selectedOrder
    ? productionSourceUnallocatedPairs(allocationRecords, selectedOrder)
    : null;
  const plannedRows = machineIds.map((machineId) => ({
    machineId,
    plannedPairs: allocations[machineId],
  }));
  const validAllocationTotal = plannedRows.every(
    (row) => Number.isSafeInteger(row.plannedPairs) && row.plannedPairs > 0,
  );
  const allocatedTotal =
    validAllocationTotal && plannedRows.length
      ? plannedRows.reduce((sum, row) => sum + row.plannedPairs, 0)
      : null;
  const startKey = JSON.stringify([
    user?.id,
    sourceKind,
    machineIds,
    shiftId,
    products,
    attachments,
    plannedRows,
    selectedOrder?.version,
    requiredPairs,
    allocationRecords.filter(
      (record) =>
        selectedOrder && batchUsesProductionSource(record, selectedOrder),
    ),
  ]);
  const liveStartKey = useRef(startKey);
  liveStartKey.current = startKey;
  const reviewingStart = startReview === startKey;
  const invalidateStart = () => {
    setSignature("");
    setSignedStart("");
    if (startReview !== null) setStartReview("invalidated");
  };
  const activeVariants = (machineId: string) =>
    new Set(
      snapshot.records
        .filter(
          (record) =>
            record.kind === "batch" &&
            record.data.machineId === machineId &&
            record.data.shiftId === shiftId &&
            riyadhDate(record.data.startedAt || record.createdAt) ===
              riyadhDate(snapshot.serverTime),
        )
        .map((record) => variant(record.data)),
    );
  const update = (index: number, field: string, value: string) => {
    invalidateStart();
    if (field === "orderId") {
      setAttachments([]);
      const nextOrder = orders.find((record) => sourceSelectionKey(record) === value);
      const remaining = nextOrder
        ? productionSourceUnallocatedPairs(allocationRecords, nextOrder)
        : null;
      setAllocations(
        machineIds.length === 1 && remaining !== null && remaining > 0
          ? { [machineIds[0]]: remaining }
          : {},
      );
    }
    setProducts((previous) =>
      previous.map((product, i) =>
        i === index
          ? {
              ...product,
              [field]: value,
              ...(field === "orderId"
                ? {
                    image: "",
                    yarnRequestId: (() => {
                      const candidates = snapshot.records.filter(
                        (record) =>
                          receivedYarn(record, value) &&
                          record.data.productionOrderId === value,
                      );
                      return candidates.length === 1 ? candidates[0].id : "";
                    })(),
                  }
                : {}),
            }
          : product,
      ),
    );
  };
  const validateStart = () => {
    if (!machineIds.length) throw new Error("اختر ماكينة واحدة على الأقل");
    if (
      new Set(machineIds).size !== machineIds.length ||
      machineIds.some((id) => !machines.some((machine) => machine.id === id))
    )
      throw new Error(
        "اختر مكائن مسجلة حاليًا فقط؛ لا يمكن استعمال اسم أو معرّف افتراضي",
      );
    requireText(shiftId, "الوردية");
    if (
      !snapshot.records.some(
        (record) => record.kind === "shift" && record.id === shiftId,
      )
    )
      throw new Error("اختر وردية مسجلة");
    if (products.length !== 1)
      throw new Error(
        "اختر مصدر إنتاج واحدًا؛ منتجه يأتي تلقائيًا من المصدر المعتمد",
      );
    const selected = products.map((product, index) => {
      const order = orders.find((record) => sourceSelectionKey(record) === product.orderId);
      if (!order)
        throw new Error(
          `اختر مصدر إنتاج مخولًا: أمرًا معتمدًا ومستلمًا أو خطة إنتاج معتمدة مكتملة للنسخة الحالية`,
        );
      if (
        product.yarnRequestId &&
        (sourceKind === "plan" || !snapshot.records.some(
          (record) =>
            record.id === product.yarnRequestId &&
            receivedYarn(record, order.id),
        ))
      )
        throw new Error(
          `عهدة المنتج ${index + 1} غير مستلمة بإقرار أو غير مرتبطة بأمره`,
        );
      if (
        product.image &&
        !attachments.some(
          (item) => item.key === product.image && rasterAttachment(item),
        )
      )
        throw new Error("صورة المنتج يجب أن تكون من المرفقات الخاصة الحالية");
      return { product, order };
    });
    if (new Set(selected.map(({ order }) => order.id)).size !== selected.length)
      throw new Error("لا تكرر أمر الإنتاج في المنتجات المحددة");
    for (const machineId of machineIds) {
      if (
        new Set([
          ...activeVariants(machineId),
          ...selected.map(({ order }) => variant(order.data)),
        ]).size > 5
      )
        throw new Error(
          `الحد خمسة أنواع منتجات على الماكينة ${machines.find((machine) => machine.id === machineId)?.data.name} والوردية خلال يوم التشغيل بتوقيت الرياض؛ الخادم هو المرجع النهائي`,
        );
    }
    if (requiredPairs === null)
      throw new Error(
        "المتبقي للتوزيع غير محسوب؛ توجد بيانات تاريخية غير موثقة أو كمية غير صالحة. لا تُفترض حصة حتى المراجعة الخادمية الصريحة.",
      );
    if (requiredPairs <= 0)
      throw new Error(
        "لا توجد كمية متبقية للتوزيع لهذا الأمر؛ الكمية محجوزة أو منفذة بالفعل.",
      );
    if (allocatedTotal !== requiredPairs)
      throw new Error(
        `يلزم تطابق حصص المكائن مع المتبقي للتوزيع: المطلوب ${requiredPairs} زوج، إجمالي الموزع ${allocatedTotal ?? "غير صالح أو غير مكتمل"}، الفرق (الموزع − المطلوب) ${allocatedTotal === null ? "غير محسوب" : allocatedTotal - requiredPairs}. لا حفظ حتى التطابق.`,
      );
    const machineAllocations = validateMachineAllocations(
      machineIds,
      plannedRows,
      requiredPairs,
    );
    return { selected, machineAllocations };
  };
  const reviewStart = () =>
    action.perform(async () => {
      validateStart();
      setStartReview(startKey);
      setSignature("");
      setSignedStart("");
    }, "راجع حصص جميع المكائن ثم وقّع وأكد البدء أخيرًا. لم تُحفظ أي دفعة بعد.");
  const start = () =>
    action.perform(async () => {
      const { selected, machineAllocations } = validateStart();
      if (!reviewingStart || liveStartKey.current !== startKey)
        throw new Error(
          "تغير المصدر أو المستخدم أو المكائن أو الحصص؛ راجع التوزيع ووقّع مجددًا قبل البدء.",
        );
      requireSignature(signature);
      if (signedStart !== startKey)
        throw new Error("تغير توزيع المكائن بعد التوقيع؛ راجع ووقّع مجددًا.");
      const result = await action.issue("batch.startGroup", {
        productionEntryVersion: 3,
        sourceKind,
        machineIds,
        machineAllocations,
        shiftId,
        products: selected.map(({ product, order }) => ({
          ...(sourceKind === "plan" ? { planId: order.id, ...(order.data.planLineId ? { planLineId: order.data.planLineId } : {}) } : { orderId: order.id }),
          ...(product.yarnRequestId
            ? { yarnRequestId: product.yarnRequestId }
            : {}),
          ...(product.image ? { image: product.image } : {}),
        })),
        signature,
        attachments,
      });
      const created: OpRecord[] = Array.isArray(result?.records)
        ? result.records
        : [];
      const expected = machineIds.flatMap((machineId) =>
        selected.map(({ order }) => ({ machineId, orderId: order.id, planLineId: order.data.planLineId })),
      );
      if (
        created.length !== expected.length ||
        new Set(created.map((record) => record.id)).size !== expected.length ||
        !expected.every(
          (combination) =>
            created.filter(
              (record) =>
                record.kind === "batch" &&
                record.status === "running" &&
                record.data?.machineId === combination.machineId &&
                (sourceKind === "plan" ? record.data?.sourceKind === "plan" && record.data?.planId === combination.orderId && record.data?.planLineId === combination.planLineId && !record.data?.orderId : record.data?.orderId === combination.orderId) &&
                record.data?.shiftId === shiftId &&
                record.data?.productionAllocationVersion === 1 &&
                record.data?.plannedPairs ===
                  machineAllocations.find(
                    (row) => row.machineId === combination.machineId,
                  )?.plannedPairs,
            ).length === 1,
        )
      )
        throw new Error(
          "رد البدء الجماعي غير مكتمل أو غير مطابق لجميع المكائن والمنتجات؛ احتُفظ بالمدخلات والتوقيع، تحقق من السجلات قبل إعادة المحاولة",
        );
      setProducts([{ orderId: "", yarnRequestId: "", image: "" }]);
      setSignature("");
      setAttachments([]);
      setAllocations({});
      setSignedStart("");
      setStartReview(null);
    }, "بدأت جميع تركيبات المكائن والمنتجات ذريًا؛ أوقات البداية والباركود من الخادم.");
  return (
    <Card title="بدء تنفيذ إنتاج من مصدر معتمد">
      <View style={{ direction: "rtl", flexDirection: "row", flexWrap: "wrap", gap: 8 }} accessibilityLabel="نوع مصدر الإنتاج">
        {([{ value: "order", label: "أمر إنتاج معتمد" }, { value: "plan", label: "خطة إنتاج معتمدة" }] as const).map(option =>
          <Button key={option.value} title={option.label} secondary={sourceKind !== option.value} disabled={action.disabled} onPress={() => {
            invalidateStart(); setSourceKind(option.value); setProducts([{ orderId: "", yarnRequestId: "", image: "" }]); setAttachments([]); setAllocations({});
          }} />)}
      </View>
      {sourceKind === "order" && requiresInitialReceipt ? (
        <Notice
          tone="warning"
          text={`الأمر ${initialOrder.reference} لم يُستلم لإرساله الحالي. افتح صندوق أوامر الإنتاج واستلم الأمر بتوقيعك، ثم عُد لبدء الإنتاج؛ لا يمكن البدء قبل الاستلام.`}
        />
      ) : sourceKind === "order" && props.initialOrderId && !initialOrder ? (
        <Notice
          tone="warning"
          text="أمر الإنتاج المحدد غير متاح ضمن صلاحياتك؛ تحقق منه واستلمه من صندوق أوامر الإنتاج قبل البدء."
        />
      ) : null}
      {!orders.length ? (
        <Notice text={sourceKind === "plan" ? "لا توجد بنود إنتاج معتمدة ومستلمة ومخولة لك. استكمل ربط المنتج واعتماد المدير العام ثم استلام مسؤول التنفيذ في الأهداف الشهرية؛ لا يسمح بإنتاج حر أو تشغيل بند تصنيع خاص مجمل." : "لا توجد أوامر مرسلة ومستلمة لإرسالها الحالي. استلم الأمر أولًا، أو اختر خطة إنتاج معتمدة مستقلة."} />
      ) : null}
      {sourceKind === "order" && (requiresInitialReceipt || !orders.length) ? (
        <Button
          title="فتح أوامر الإنتاج للاستلام"
          secondary
          onPress={() => router.push("/operations/orders")}
        />
      ) : null}
      <MachineCompletion {...props} />
      <Text style={styles.title}>المكائن — اختيار متعدد</Text>
      <View
        style={{
          direction: "rtl",
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
          maxWidth: "100%",
        }}
        accessibilityLabel="المكائن المسجلة للاختيار المتعدد"
      >
        {machines.map((machine) => (
          <Pressable
            key={machine.id}
            accessibilityRole="checkbox"
            accessibilityLabel={`اختيار الماكينة ${machine.data.name}`}
            aria-checked={machineIds.includes(machine.id)}
            aria-disabled={action.disabled}
            accessibilityState={{
              checked: machineIds.includes(machine.id),
              disabled: action.disabled,
            }}
            disabled={action.disabled}
            onPress={() => {
              if (action.disabled) return;
              invalidateStart();
              const nextIds = machineIds.includes(machine.id)
                ? machineIds.filter((id) => id !== machine.id)
                : [...machineIds, machine.id];
              setMachineIds(nextIds);
              // Only one selected machine can safely inherit the documented remainder.
              // Multiple machines always require the manager's explicit distribution.
              setAllocations(
                nextIds.length === 1 &&
                  requiredPairs !== null &&
                  requiredPairs > 0
                  ? { [nextIds[0]]: requiredPairs }
                  : {},
              );
            }}
            style={{
              direction: "rtl",
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              minHeight: 44,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: machineIds.includes(machine.id)
                ? "#237451"
                : "#DDE5DF",
              backgroundColor: machineIds.includes(machine.id)
                ? "#E8F3ED"
                : "#FFFFFF",
              maxWidth: "100%",
            }}
          >
            <Text style={styles.text}>
              {machineIds.includes(machine.id) ? "☑" : "☐"}
            </Text>
            <Text
              style={[styles.text, { writingDirection: "ltr", flexShrink: 1 }]}
            >
              {machine.data.name}
            </Text>
          </Pressable>
        ))}
      </View>
      <Text accessibilityLabel="عدد المكائن المختارة" style={styles.text}>
        عدد المكائن المختارة: {machineIds.length} — لكل ماكينة ومنتج دفعة
        مستقلة؛ لا سقف عددي للمكائن المسجلة النشطة.
      </Text>
      <Row>
        <Select
          label="الوردية"
          value={shiftId}
          onChange={(value) => {
            invalidateStart();
            setShiftId(value);
          }}
          options={[
            { label: "اختر وردية", value: "" },
            ...snapshot.records
              .filter((record) => record.kind === "shift")
              .map((record) => ({ label: record.data.name, value: record.id })),
          ]}
        />
      </Row>
      {machines
        .filter((machine) => machineIds.includes(machine.id))
        .map((machine) => (
          <Text key={machine.id} style={styles.muted}>
            {machine.data.name}: منتجات مسجلة على الماكينة والوردية اليوم:{" "}
            {activeVariants(machine.id).size} / 5 أنواع؛ بعد الاختيار{" "}
            {
              new Set([
                ...activeVariants(machine.id),
                ...products.flatMap((product) => {
                  const order = orders.find(
                    (record) => sourceSelectionKey(record) === product.orderId,
                  );
                  return order ? [variant(order.data)] : [];
                }),
              ]).size
            }{" "}
            / 5.
          </Text>
        ))}
      <Text style={styles.muted}>
        منتج الأمر المختار ينفذ على جميع المكائن المحددة في الوردية نفسها، بدفعة
        مستقلة لكل تركيبة. لا تتضاعف كمية أمر الإنتاج بعدد المكائن؛ الخادم يراجع
        إجمالي الإنتاج الفعلي. أوقات التشغيل من الخادم.
      </Text>
      {selectedOrder ? (
        <View style={rtl}>
          <Text style={styles.title}>توزيع حصص المكائن قبل البدء</Text>
          <ProductionFields
            fields={[
              { label: "المطلوب للمصدر (زوج)", value: sourceKind === "plan" ? selectedOrder.data.target : selectedOrder.data.pairs },
              {
                label: "المحجوز / المنفذ (زوج)",
                value:
                  requiredPairs === null
                    ? "غير محسوب"
                    : Number(sourceKind === "plan" ? selectedOrder.data.target : selectedOrder.data.pairs) - requiredPairs,
              },
              {
                label: "المتبقي للتوزيع (زوج)",
                value: requiredPairs ?? "غير محسوب",
              },
              {
                label: "إجمالي الموزع (زوج)",
                value: allocatedTotal ?? "غير مكتمل",
              },
              {
                label: "الفرق: الموزع − المتبقي (زوج)",
                value:
                  allocatedTotal !== null && requiredPairs !== null
                    ? allocatedTotal - requiredPairs
                    : "غير محسوب",
              },
            ]}
          />
          {requiredPairs === null ? (
            <Notice
              tone="warning"
              text="المتبقي غير محسوب؛ التاريخ غير مكتمل، لا نفترض حصة أو نعيد توزيع إنتاج سابق."
            />
          ) : null}
          <View
            style={{ ...rtl, flexDirection: "row", flexWrap: "wrap" }}
            accessibilityLabel="حقول حصص المكائن المختارة"
          >
            {machines
              .filter((machine) => machineIds.includes(machine.id))
              .map((machine) => (
                <MachineAllocationQuantity
                  key={`${sourceSelectionKey(selectedOrder)}:${machine.id}`}
                  name={machine.data.name}
                  value={allocations[machine.id] ?? NaN}
                  onChange={(value) => {
                    invalidateStart();
                    setAllocations((previous) => ({
                      ...previous,
                      [machine.id]: value,
                    }));
                  }}
                />
              ))}
          </View>
          <Text style={styles.muted}>
            أدخل حصة موجبة لكل ماكينة؛ مجموع الحصص يساوي المتبقي فقط، وليس كامل
            الأمر لكل ماكينة. الدرزن 1.1 = 13 زوجًا، وما بعد النقطة باقي أزواج
            من 0 إلى 11. لا توزيع آلي لعدة مكائن.
          </Text>
        </View>
      ) : null}
      {products.map((product, index) => {
        const order = orders.find((record) => sourceSelectionKey(record) === product.orderId);
        const yarns = snapshot.records.filter((record) =>
          receivedYarn(record, product.orderId),
        );
        return (
          <View key={index} style={styles.group}>
            <Text style={styles.title}>منتج المصدر المعتمد — يظهر تلقائيًا</Text>
            <Row>
              <Select
                label={sourceKind === "plan" ? "خطة الإنتاج المعتمدة — اختر البند" : "أمر الإنتاج"}
                value={product.orderId}
                onChange={(value) => update(index, "orderId", value)}
                options={[
                  { label: sourceKind === "plan" ? "اختر خطة إنتاج معتمدة" : "اختر أمرًا مرسلًا ومستلمًا", value: "" },
                  ...orders.map((record) => ({
                    label: `${record.reference} · ${sourceKind === "plan" ? "بند هدف" : orderKindLabel(record.data.orderKind)} · ${record.data.name} · ${record.data.size} · ${record.data.color}${sourceKind === "plan" ? ` · ${pairsText(record.data.target)}` : ""}`,
                    value: sourceSelectionKey(record),
                  })),
                ]}
              />
              {sourceKind === "order" ? <Select
                label="عهدة خيوط مستلمة مرتبطة"
                value={product.yarnRequestId}
                onChange={(value) => update(index, "yarnRequestId", value)}
                options={[
                  {
                    label: "لا يحتاج مواد خام من المستودع — إنتاج مباشر",
                    value: "",
                  },
                  ...yarns.map((record) => ({
                    label:
                      record.data.materialsWorkflowVersion === 2
                        ? `${record.reference} · رد مستلم بإقرار — ${number(record.data.receivedResponseCount)} جولة`
                        : `${record.reference} · مستلم ${record.data.receivedGrams} جم`,
                    value: record.id,
                  })),
                ]}
              /> : null}
            </Row>
            {order ? (
              <>
                {sourceKind === "order" ? <OrderMediaGallery
                  record={order}
                  snapshot={snapshot}
                  executionImage={product.image}
                  executionAttachments={attachments}
                /> : <ProductImage value={order.data.productSnapshot?.image} attachments={order.data.productSnapshot?.attachments} scopeKey={`${user?.id}:${order.id}:${order.version}`} label="صورة المنتج المرجعية للخطة — اختيارية وليست صورة تنفيذ" />}
                <Select
                  label="صورة التنفيذ من المرفقات الخاصة — منفصلة عن الأصل"
                  value={product.image}
                  onChange={(value) => update(index, "image", value)}
                  options={[
                    { label: "تضاف عند إنهاء التشغيل", value: "" },
                    ...attachments
                      .filter((item) => rasterAttachment(item))
                      .map((item) => ({
                        label: item.name || "صورة مرفوعة",
                        value: item.key,
                      })),
                  ]}
                />
                {sourceKind === "order" ? <ProductionOrderFields
                  record={order}
                  snapshot={snapshot}
                  machineNames={
                    machines
                      .filter((machine) => machineIds.includes(machine.id))
                      .map((machine) => machine.data.name)
                      .join("، ") || "لم تُحدد"
                  }
                  shiftName={
                    snapshot.records.find(
                      (item) => item.kind === "shift" && item.id === shiftId,
                    )?.data.name ?? "لم تُحدد"
                  }
                /> : <ProductionFields fields={[
                  { label: "رقم خطة الإنتاج", value: order.reference }, { label: "تاريخ الخطة", value: order.createdAt },
                  { label: "إصدار الاعتماد", value: order.data.goalWorkflowVersion === 2 ? order.data.generalApprovedContentVersion : order.data.managerSignedVersion },
                  ...(order.data.planLineId ? [{ label: "معرّف بند الهدف", value: order.data.planLineId }, { label: "كمية البند", value: pairsText(order.data.target) }] : []),
                  { label: "المنتج", value: order.data.name },
                  { label: "المقاس", value: order.data.size }, { label: "اسم اللون", value: order.data.color },
                  { label: "رقم اللون", value: order.data.colorNumber }, { label: "نوع المنتج", value: order.data.type },
                  { label: "تركيبة الخيوط", value: (order.data.yarnComposition ?? []).map((r: any) => `${r.name} ${r.percentage}%`).join("، ") },
                ]} />}
              </>
            ) : null}
          </View>
        );
      })}
      <Text style={styles.muted}>
        مرفقات التنفيذ منفصلة عن أصل الأمر؛ الرفع من الجهاز والكاميرا متاح هنا
        وعند الإنهاء.
      </Text>
      <Attachments
        value={attachments}
        onChange={(values) => {
          invalidateStart();
          setAttachments(values);
          const image = values.find((item) => rasterAttachment(item));
          if (image?.key)
            setProducts((previous) =>
              previous.map((item, index) =>
                index === 0 && !item.image
                  ? { ...item, image: image.key }
                  : item,
              ),
            );
        }}
      />
      <Notice text="يحفظ البدء جميع المكائن والمنتجات في معاملة واحدة أو لا يحفظ شيئًا؛ تبقى المدخلات والتوقيع عند الخطأ أو الرد الناقص. راجع البيانات ثم وقّع وأكد البدء أخيرًا." />
      <Row>
        <Button
          title="بدء المنتجات المحددة الآن"
          disabled={
            action.disabled ||
            products.length === 0 ||
            products.some(
              (product) =>
                !orders.some((order) => sourceSelectionKey(order) === product.orderId),
            )
          }
          onPress={() => void reviewStart()}
        />
      </Row>
      {startReview !== null && !reviewingStart ? (
        <Notice
          tone="warning"
          text="تغير المصدر أو المستخدم أو المكائن أو الحصص؛ ألغيت صلاحية المراجعة والتوقيع السابقين. راجع التوزيع مجددًا دون فقد مدخلاتك."
        />
      ) : null}
      {reviewingStart ? (
        <View style={styles.group}>
          <Notice
            tone="warning"
            text={`مراجعة حصص المصدر ${selectedOrder?.reference}: ${plannedRows.map((row) => `${machines.find((machine) => machine.id === row.machineId)?.data.name}: ${row.plannedPairs} زوج`).join("، ")}. الإجمالي ${allocatedTotal} زوج. لا حفظ قبل التأكيد الأخير.`}
          />
          <Signature
            value={signedStart === startKey ? signature : ""}
            onChange={(value) => {
              setSignature(value);
              setSignedStart(startKey);
            }}
          />
          <Row>
            <Button
              title="تأكيد بدء المكائن بالحصص المحددة"
              disabled={action.disabled}
              onPress={() => void start()}
            />
            <Button
              title="إلغاء مراجعة بدء المكائن"
              secondary
              disabled={action.disabled}
              onPress={() => {
                setStartReview(null);
                setSignature("");
                setSignedStart("");
              }}
            />
          </Row>
        </View>
      ) : null}
      {action.notices}
    </Card>
  );
}
function WasteSummary({
  used,
  waste,
  rate,
  historical = false,
}: {
  used: unknown;
  waste: unknown;
  rate: number | null;
  historical?: boolean;
}) {
  const atLimit = rate !== null && rate === 5;
  const color =
    rate === null
      ? "#66776E"
      : atLimit
        ? "#946200"
        : rate < 5
          ? "#237451"
          : "#AA3434";
  return (
    <Text accessibilityLiveRegion="polite" style={[styles.text, { color }]}>
      {historical
        ? "الخيوط المستخدمة المسجلة بالجرام"
        : "الخيوط المستخدمة بالجرام — محسوبة آليًا"}
      : {used == null ? "غير محسوب" : String(used)} · كمية الهدر:{" "}
      {waste == null ? "غير مسجلة" : String(waste)} جم · نسبة الهدر:{" "}
      {rate === null
        ? "غير محسوب — لا مقام موجب مكتمل"
        : `${rate.toFixed(2)}% — ${atLimit ? "عند الحد 5%" : rate < 5 ? "أقل من الحد 5%" : "يتجاوز الحد 5% — تحذير لا يمنع الحفظ"}`}
    </Text>
  );
}
function BatchCard(props: PanelProps & { record: OpRecord }) {
  const { record, snapshot } = props;
  const { user } = useAuth();
  const order = snapshot.records.find(
    (item) =>
      (record.data.sourceKind === "plan" ? item.id === record.data.planId && item.kind === "goal" : item.id === record.data.orderId && item.kind === "production_order"),
  );
  const requested = requestedComposition(record, order);
  const hasSavedComponents =
    Array.isArray(record.data.components) && record.data.components.length > 0;
  const hasReusedProfile =
    Array.isArray(record.data.technicalProfile?.components) &&
    record.data.technicalProfile.components.length > 0;
  const [components, setComponentsDraft] = useState<Component[]>(() =>
    initialComponents(record, order),
  );
  const [manufacturing, setManufacturingDraft] = useState(() => {
    const cost = savedManufacturing(record);
    return cost === null ? "" : String(cost);
  });
  const [firstPairs, setFirstDraft] = useState(number(record.data.firstPairs));
  const [secondPairs, setSecondDraft] = useState(
    number(record.data.secondPairs),
  );
  const [needles, setNeedlesDraft] = useState(number(record.data.needles));
  const [image, setImageDraft] = useState(() => initialBatchImage(record));
  const [attachments, setAttachmentsDraft] = useState<any[]>(() =>
    Array.isArray(record.data.attachments) ? [...record.data.attachments] : [],
  );
  const sharedImage = sharedExecutionImageForRecord(snapshot.records, record);
  const effectiveImage = image || sharedImage?.file.key || "";
  const usesSharedImage = !!sharedImage && effectiveImage === sharedImage.file.key;
  const effectiveImageAttachments = usesSharedImage
    ? [...attachments, sharedImage.file]
    : attachments;
  const [waste, setWasteDraft] = useState(String(record.data.wasteGrams ?? ""));
  const [receiver, setReceiver] = useState("");
  const [signature, setSignature] = useState("");
  const [signedDraft, setSignedDraft] = useState("");
  const [finishReview, setFinishReview] = useState<string | null>(null);
  const [editingFinished, setEditingFinished] = useState(false);
  const editBase = useRef(record);
  const action = useBatchAction(props);
  const [reviewedTechnicalProductVersion, setReviewedTechnicalProductVersion] =
    useState<number | null>(null);
  const currentMaster = (snapshot.productCatalog ?? snapshot.records).find(
    (item) =>
      item.kind === "product" &&
      item.id === record.data.productId &&
      item.status === "active",
  );
  const costs = technicalCosts(components, optionalCost(manufacturing));
  const weight = costs.weight;
  const knownComponent = (name: string) =>
    LEGACY_STANDARD.includes(name) ||
    ORDER_YARN_TYPES.includes(name as (typeof ORDER_YARN_TYPES)[number]);
  const savedComponents = initialComponents(record, order);
  const savedWeight = technicalCosts(savedComponents, null).weight;
  const usage = calculateProductionYarnUsage(
    firstPairs,
    secondPairs,
    components,
    waste.trim() ? Number(waste) : NaN,
  );
  const accountingSnapshot = props.accountingSnapshot ?? snapshot;
  const custodyRequest = accountingSnapshot.records.find(
    (item) =>
      item.kind === "yarn_request" && item.id === record.data.yarnRequestId,
  );
  const custody = record.data.yarnRequestId
    ? getYarnCustodyBalance(accountingSnapshot, record.data.yarnRequestId)
    : null;
  const projectedCustody = record.data.yarnRequestId
    ? getYarnCustodyBalance(
        {
          ...accountingSnapshot,
          records: accountingSnapshot.records.map((item) =>
            item.id === record.id
              ? {
                  ...record,
                  status: "finished",
                  data: {
                    ...record.data,
                    firstPairs,
                    secondPairs,
                    components,
                    wasteGrams: Number(waste),
                  },
                }
              : item,
          ),
        },
        record.data.yarnRequestId,
      )
    : null;
  const custodyFingerprint = JSON.stringify([
    custodyRequest?.version,
    custodyRequest?.data.productionOrderId,
    custody,
    accountingSnapshot.records
      .filter(
        (item) =>
          item.kind === "batch" &&
          item.data.yarnRequestId === record.data.yarnRequestId,
      )
      .map((item) => [item.id, item.version]),
  ]);
  const rossoWorkers = stageStaff(snapshot, "rosso").filter(
    (worker) =>
      (worker as typeof worker & { isActive?: number }).isActive !== 0,
  );
  const draftKey = JSON.stringify([
    user?.id,
    record.version,
    record.data.productionAllocationVersion,
    record.data.plannedPairs,
    currentMaster?.version,
    reviewedTechnicalProductVersion,
    components,
    manufacturing,
    firstPairs,
    secondPairs,
    needles,
    effectiveImage,
    usesSharedImage ? sharedImage?.sourceBatchId : null,
    attachments,
    custodyFingerprint,
    waste,
  ]);
  const signatureKey = JSON.stringify([draftKey, receiver]);
  const reviewing = record.status === "running" && finishReview === draftKey;
  const invalidateReview = () => {
    setSignature("");
    setSignedDraft("");
    if (finishReview !== null) setFinishReview("invalidated");
  };
  const setComponents = (value: React.SetStateAction<Component[]>) => {
    invalidateReview();
    setComponentsDraft(value);
  };
  const setManufacturing = (value: string) => {
    invalidateReview();
    setManufacturingDraft(value);
  };
  const setFirst = (value: number) => {
    invalidateReview();
    setFirstDraft(value);
  };
  const setSecond = (value: number) => {
    invalidateReview();
    setSecondDraft(value);
  };
  const setNeedles = (value: number) => {
    invalidateReview();
    setNeedlesDraft(value);
  };
  const setImage = (value: string) => {
    invalidateReview();
    setImageDraft(value);
  };
  const setAttachments = (values: any[]) => {
    invalidateReview();
    setAttachmentsDraft(values);
    if (
      !values.some((item) => item.key === image) &&
      attachments.some((item) => item.key === image)
    )
      setImageDraft("");
    if (!image) {
      const first = values.find(rasterAttachment);
      if (first) setImageDraft(first.key);
    }
  };
  const setWaste = (value: string) => {
    invalidateReview();
    setWasteDraft(value);
  };
  const changeReceiver = (value: string) => {
    setReceiver(value);
    setSignature("");
    setSignedDraft("");
  };
  const sign = (value: string) => {
    setSignature(value);
    setSignedDraft(signatureKey);
  };
  const validateFinish = () => {
    const allocationError = machineAllocationError(
      record,
      firstPairs,
      secondPairs,
    );
    if (allocationError) throw new Error(allocationError);
    if (
      ![firstPairs, secondPairs, needles].every(integer) ||
      firstPairs + secondPairs <= 0
    )
      throw new Error(
        "الأول والثاني والإبر أعداد صحيحة غير سالبة؛ أدخل كمية إنتاج موجبة",
      );
    if (
      !waste.trim() ||
      [Number(waste)].some((value) => !Number.isFinite(value) || value < 0)
    )
      throw new Error(
        "أدخل وزن الهدر بالجرام؛ القيم أرقام غير سالبة فقط، والاستهلاك يحسب آليًا من أوزان المكونات الفعلية",
      );
    if (
      !existingRaster(effectiveImage, effectiveImageAttachments) ||
      (!attachments.some(
        (item) => item.key === effectiveImage && rasterAttachment(item),
      ) &&
        effectiveImage !== initialBatchImage(record) &&
        !usesSharedImage)
    )
      throw new Error(
        "صورة المنتج الفعلية مطلوبة مرة واحدة لكل مصدر إنتاج؛ ارفع صورة PNG أو JPEG أو WebP، ولا تكفي صورة الأمر الأصلية أو PDF",
      );
    if (components.length > 11)
      throw new Error(
        "الحد 11 مكونًا؛ راجع الصفوف دون حذف الأوزان المحفوظة تلقائيًا",
      );
    components.forEach((component) => {
      requireText(component.name, "اسم المكون");
      if (!Number.isFinite(component.grams) || component.grams < 0)
        throw new Error("وزن المكون يجب أن يكون غير سالب");
      if (
        component.unitPricePerKg !== null &&
        (!Number.isFinite(component.unitPricePerKg) ||
          component.unitPricePerKg < 0)
      )
        throw new Error(
          "سعر كيلو المكون اختياري؛ عند إدخاله يجب أن يكون رقمًا غير سالب",
        );
    });
    if (weight === null || weight <= 0 || usage.yarnUsedGrams === null)
      throw new Error("يلزم وزن موجب لمكونات الزوج لحساب استهلاك الإنتاج");
    for (const component of requested.filter((item) => item.percentage > 0)) {
      if (
        !components.some(
          (item) =>
            item.name === component.name &&
            Number.isFinite(item.grams) &&
            item.grams > 0,
        )
      )
        throw new Error(`أدخل وزنًا موجبًا للخيط المطلوب: ${component.name}`);
    }
    if (record.data.yarnRequestId) {
      if (
        !custodyRequest ||
        !receivedYarn(custodyRequest, String(record.data.orderId ?? ""))
      )
        throw new Error(
          "العهدة المرتبطة غير متاحة أو غير مستلمة؛ راجع بياناتها دون اختلاق رصيد",
        );
      if (projectedCustody?.remainingGrams == null)
        throw new Error(
          "رصيد عهدة الخيوط غير محسوب؛ يلزم التحقق من الاستلام والاستهلاك السابق قبل الحفظ",
        );
      if (projectedCustody.remainingGrams < 0)
        throw new Error(
          "استهلاك الدفعة يتجاوز رصيد عهدة الخيوط المستلمة؛ راجع الأوزان والكميات والهدر",
        );
    }
    if (manufacturing.trim() && optionalCost(manufacturing) === null)
      throw new Error(
        "تكلفة تصنيع الزوج اختيارية؛ عند إدخالها يجب أن تكون رقمًا غير سالب",
      );
    if (
      new Set(components.map((component) => component.name.trim())).size !==
      components.length
    )
      throw new Error("لا تكرر اسم مكون");
    if (
      currentMaster &&
      currentMaster.version !== record.data.technicalProductVersion &&
      reviewedTechnicalProductVersion !== currentMaster.version
    )
      throw new Error(
        "راجع واعتمد أحدث إصدار فني للمنتج قبل المراجعة والتوقيع النهائي؛ احتُفظ بالمدخلات",
      );
  };
  const reviewFinish = () =>
    action.perform(async () => {
      validateFinish();
      editBase.current = record;
      setFinishReview(draftKey);
      setSignature("");
      setSignedDraft("");
    }, "راجع الكميات واختر موظف الروسو المستلم، ثم وقّع وأكد التحويل. لم يُحفظ إنهاء أو إرسال بعد.");
  const finish = () =>
    action.perform(async () => {
      validateFinish();
      const atomic = record.status === "running";
      if (atomic) {
        if (!reviewing)
          throw new Error(
            "تغيرت البيانات أو إصدار المنتج؛ افتح مراجعة الإنهاء مجددًا",
          );
        if (!rossoWorkers.some((worker) => worker.id === Number(receiver)))
          throw new Error("اختر موظف الروسو المستلم المفعّل");
      }
      requireSignature(signature);
      if (signedDraft !== signatureKey)
        throw new Error(
          "تغيرت البيانات أو المستلم أو إصدار المنتج بعد التوقيع؛ راجع ووقّع مجددًا",
        );
      const saved = await action.issue(
        atomic ? "batch.finishAndSend" : "batch.finish",
        {
          productionEntryVersion: 3,
          image: effectiveImage,
          attachments,
          components: components.map((component) => ({
            name: component.name.trim(),
            grams: component.grams,
            unitPricePerKg: component.unitPricePerKg,
          })),
          manufacturingCostPerPair: optionalCost(manufacturing),
          ...(reviewedTechnicalProductVersion !== null
            ? { reviewedTechnicalProductVersion }
            : {}),
          firstPairs,
          secondPairs,
          needles,
          yarnUsedGrams: usage.yarnUsedGrams ?? 0,
          yarnUsageCalculation: "production_components",
          wasteGrams: Number(waste),
          ...(atomic ? { receiverId: Number(receiver) } : {}),
          signature,
        },
        editBase.current,
      );
      const confirmed: OpRecord | undefined = saved?.record;
      if (
        !confirmed ||
        confirmed.id !== record.id ||
        confirmed.kind !== "batch" ||
        confirmed.version <= editBase.current.version ||
        confirmed.status !== (atomic ? "sent" : "finished") ||
        confirmed.data?.firstPairs !== firstPairs ||
        confirmed.data?.secondPairs !== secondPairs ||
        confirmed.data?.needles !== needles ||
        confirmed.data?.productionEntryVersion !== 3 ||
        confirmed.data?.image !== effectiveImage ||
        !Array.isArray(confirmed.data?.attachments) ||
        confirmed.data.attachments.length !== attachments.length ||
        attachments.some(
          (item) =>
            !confirmed.data.attachments.some(
              (saved: any) => saved.key === item.key,
            ),
        ) ||
        confirmed.data?.wasteGrams !== Number(waste) ||
        (confirmed.data?.yarnUsedGrams ?? null) !== usage.yarnUsedGrams
      )
        throw new Error(
          "رد حفظ الإنتاج غير مكتمل أو غير مطابق؛ احتُفظ بالمدخلات والتوقيع للتحقق وإعادة المحاولة",
        );
      if (custodyRequest && projectedCustody) {
        const known: OpRecord[] = [
          ...(Array.isArray(saved?.records) ? saved.records : []),
          ...(saved?.snapshot?.records ?? saved?.state?.records ?? []),
        ];
        const savedRequest = known.find(
          (item) =>
            item.kind === "yarn_request" && item.id === custodyRequest.id,
        );
        if (
          !savedRequest ||
          savedRequest.version <= custodyRequest.version ||
          savedRequest.data.productionConsumedGrams !==
            projectedCustody.consumedGrams ||
          savedRequest.data.productionRemainingGrams !==
            projectedCustody.remainingGrams
        )
          throw new Error(
            "لم يؤكد الرد رصيد عهدة الخيوط بعد الحفظ؛ احتُفظ بالمدخلات والتوقيع دون ادعاء الخصم",
          );
      }
      if (atomic) {
        const known: OpRecord[] = [
          ...(Array.isArray(saved?.records) ? saved.records : []),
          ...(saved?.snapshot?.records ?? saved?.state?.records ?? []),
        ];
        if (
          confirmed.data.receiverId !== Number(receiver) ||
          !known.some(
            (item) =>
              item.kind === "stage" &&
              item.data?.stage === "rosso" &&
              item.data?.batchId === record.id &&
              item.assigneeId === Number(receiver) &&
              item.data?.firstPairs === firstPairs &&
              item.data?.secondPairs === secondPairs,
          )
        )
          throw new Error(
            "لم يؤكد الرد عهدة الروسو المرتبطة بالدفعة والموظف المختار؛ احتُفظ بالمدخلات والتوقيع دون افتراض إتمام التحويل",
          );
      }
      editBase.current = confirmed;
      setSignature("");
      setSignedDraft("");
      setFinishReview(null);
      setEditingFinished(false);
    }, "حُفظت كميات الإنتاج ونتائج الملف الفني تلقائيًا؛ الدفعة الجارية تُنهى وتُحوّل إلى الروسو في معاملة واحدة، وتعديل المنتهية القديمة يبقى قبل الإرسال.");
  const send = () =>
    action.perform(async () => {
      const allocationError = machineAllocationError(
        record,
        record.data.firstPairs,
        record.data.secondPairs,
      );
      if (allocationError) throw new Error(allocationError);
      if (!rossoWorkers.some((worker) => worker.id === Number(receiver)))
        throw new Error("اختر موظفًا من الروسو");
      requireSignature(signature);
      if (signedDraft !== signatureKey)
        throw new Error("راجع المستلم ووقّع مجددًا بعد آخر تغيير");
      const saved = await action.issue(
        "batch.send",
        { receiverId: Number(receiver), signature },
        record,
      );
      if (
        saved?.record?.id !== record.id ||
        saved.record.status !== "sent" ||
        saved.record.data?.receiverId !== Number(receiver)
      )
        throw new Error(
          "رد إرسال الإنتاج غير مكتمل؛ احتُفظ بالمدخلات والتوقيع",
        );
      setSignature("");
      setSignedDraft("");
    });
  return (
    <Card title={`إنتاج ${record.reference}`}>
      <View style={rtl}>
        <ProductionOrderFields record={record} snapshot={snapshot} />
        <OrderMediaGallery
          record={record}
          snapshot={snapshot}
          executionImage={
            record.status === "running" || editingFinished
              ? effectiveImage
              : record.data.image
          }
          executionAttachments={effectiveImageAttachments}
        />
        {custody ? (
          <View style={styles.group}>
            <Text style={styles.title}>
              عهدة الخيوط المرتبطة — {custodyRequest?.reference ?? "غير متاحة"}
            </Text>
            <ProductionFields
              fields={[
                {
                  label: "الخيوط المستلمة فعليًا (جم)",
                  value: custody.receivedGrams ?? "غير محسوب",
                },
                {
                  label: "الخيوط المستهلكة المحفوظة (جم)",
                  value: custody.consumedGrams ?? "غير محسوب",
                },
                {
                  label: "رصيد العهدة الحالي (جم)",
                  value: custody.remainingGrams ?? "غير محسوب",
                },
                ...(record.status === "running" || editingFinished
                  ? [
                      {
                        label: "استهلاك هذه الدفعة المتوقع (جم)",
                        value: usage.yarnUsedGrams ?? "غير محسوب",
                      },
                      {
                        label: "المتبقي المتوقع بعد حفظ الدفعة (جم)",
                        value: projectedCustody?.remainingGrams ?? "غير محسوب",
                      },
                    ]
                  : []),
              ]}
            />
            {record.status === "running" || editingFinished ? (
              <Notice
                tone={
                  projectedCustody?.remainingGrams != null &&
                  projectedCustody.remainingGrams < 0
                    ? "warning"
                    : "info"
                }
                text="المتبقي توقع للمراجعة فقط؛ لا يثبت الخصم إلا بنجاح الحفظ والإنهاء والتحويل معًا. الجرامات إجمالي الخيوط فقط دون المواد الخام أو توزيع تخميني على الأصناف."
              />
            ) : null}
          </View>
        ) : (
          <Notice text="إنتاج مباشر — لا عهدة مرتبطة للخصم" />
        )}
        <ProductionFields
          fields={[
            {
              label: "حصة الماكينة (زوج) — للقراءة فقط",
              value:
                record.data.plannedPairs == null
                  ? "غير مسجلة — دفعة تاريخية؛ لا تُختلق حصة عند العرض"
                  : record.data.plannedPairs,
            },
            ...(record.data.plannedPairs != null
              ? [
                  {
                    label: "الفرق عن حصة الماكينة: الفعلي − المطلوب (زوج)",
                    value:
                      Number.isSafeInteger(firstPairs) &&
                      firstPairs >= 0 &&
                      Number.isSafeInteger(secondPairs) &&
                      secondPairs >= 0 &&
                      Number.isSafeInteger(record.data.plannedPairs)
                        ? firstPairs + secondPairs - record.data.plannedPairs
                        : "غير محسوب",
                  },
                ]
              : []),
          ]}
        />
        {record.status === "running" || editingFinished ? (
          machineAllocationError(record, firstPairs, secondPairs) ? (
            <Notice
              tone="warning"
              text={machineAllocationError(record, firstPairs, secondPairs)!}
            />
          ) : null
        ) : null}
        <Text style={styles.title}>بيان كميات الإنتاج</Text>
        {record.status === "running" || editingFinished ? (
          <>
            <Row>
              <OrderQuantity
                label="النخب الأول"
                value={firstPairs}
                onChange={setFirst}
              />
              <OrderQuantity
                label="النخب الثاني"
                value={secondPairs}
                onChange={setSecond}
              />
              <Field
                label="إبر تالفة أثناء الإنتاج"
                value={String(Number.isNaN(needles) ? "" : needles)}
                onChange={(value) =>
                  setNeedles(value.trim() ? Number(value) : NaN)
                }
                keyboardType="number-pad"
              />
              <Field
                label="الهدر بالجرام"
                value={waste}
                onChange={setWaste}
                keyboardType="decimal-pad"
              />
            </Row>
            <Text style={styles.text}>
              الإنتاج: {pairsText(firstPairs + secondPairs)}
            </Text>
            <WasteSummary
              used={usage.yarnUsedGrams}
              waste={waste.trim() || null}
              rate={usage.wastePercent}
            />
            <Text style={styles.muted}>
              الاستهلاك الآلي = (أزواج النخب الأول + أزواج النخب الثاني) × مجموع
              أوزان مكونات الزوج الفعلية + الهدر. النخب الثاني إنتاج وليس هدرًا؛
              دون وزن زوج فعلي مكتمل لا يحسب الاستهلاك أو النسبة، ولا تستخدم نسب
              الأمر أو صرف المواد كمقام.
            </Text>
          </>
        ) : (
          <>
            <ProductionFields
              fields={[
                {
                  label: "النخب الأول",
                  value:
                    record.data.firstPairs == null
                      ? null
                      : pairsText(number(record.data.firstPairs)),
                },
                {
                  label: "النخب الثاني",
                  value:
                    record.data.secondPairs == null
                      ? null
                      : pairsText(number(record.data.secondPairs)),
                },
                {
                  label: "إبر تالفة أثناء الإنتاج",
                  value: record.data.needles,
                },
              ]}
            />
            <WasteSummary
              historical
              used={record.data.yarnUsedGrams}
              waste={record.data.wasteGrams}
              rate={
                record.data.wastePercentage == null ||
                !Number.isFinite(Number(record.data.wastePercentage))
                  ? null
                  : Number(record.data.wastePercentage)
              }
            />
          </>
        )}
        {currentMaster &&
        currentMaster.version !== record.data.technicalProductVersion &&
        (record.status === "running" || editingFinished) ? (
          <View style={styles.group}>
            <Notice
              text={`ملف المنتج أصبح بالإصدار ${currentMaster.version}، وهذه الدفعة بدأت بالإصدار ${record.data.technicalProductVersion ?? "غير مسجل"}. راجع أحدث ملف قبل اعتماد نتائجك؛ لن تُستبدل أوزان المسودة تلقائيًا.`}
              tone="warning"
            />
            <TechnicalSummary
              components={currentMaster.data.technicalProfile?.components ?? []}
              manufacturing={
                currentMaster.data.technicalProfile?.manufacturingCostPerPair ??
                null
              }
            />
            <Row>
              <Button
                title="مراجعة واعتماد أحدث إصدار فني لهذه الدفعة"
                secondary
                disabled={action.disabled}
                onPress={() => {
                  setReviewedTechnicalProductVersion(currentMaster.version);
                  setFinishReview(null);
                  setSignature("");
                  setSignedDraft("");
                }}
              />
            </Row>
            {reviewedTechnicalProductVersion === currentMaster.version ? (
              <Text style={styles.muted}>
                تمت مراجعة الإصدار الحالي؛ أضف توقيعًا جديدًا لحفظ نتائج هذه
                الدفعة.
              </Text>
            ) : null}
          </View>
        ) : null}
        <Text style={styles.text} selectable>
          باركود التتبع الثابت: {record.data.barcode}
        </Text>
        {record.status === "running" || editingFinished ? (
          <View style={styles.group}>
            <Text style={styles.title}>
              {usesSharedImage
                ? "صورة المنتج الفعلية — معتمدة للأمر"
                : "صورة المنتج الفعلية — مطلوبة مرة واحدة للأمر"}
            </Text>
            <Text style={styles.muted}>
              {usesSharedImage
                ? `تُستخدم الصورة المحفوظة مع ${sharedImage.sourceBatchReference} للأمر نفسه؛ لا يلزم إرفاقها لهذه الماكينة. يمكنك إضافة صورة بديلة عند الحاجة.`
                : "ارفع صورة التنفيذ من الجهاز أو الكاميرا؛ بعد حفظها تكفي بقية مكائن الأمر نفسه. صورة الأمر الأصلية وPDF لا يستوفيان شرط الصورة الفعلية."}
            </Text>
            <Attachments value={attachments} onChange={setAttachments} />
            <Select
              label="صورة المنتج الفعلية من المرفقات الخاصة"
              value={image}
              onChange={setImage}
              options={[
                {
                  label: sharedImage
                    ? "استخدام الصورة الفعلية المحفوظة للأمر"
                    : "اختر صورة المنتج الفعلية",
                  value: "",
                },
                ...attachments.filter(rasterAttachment).map((item) => ({
                  label: item.name || "صورة مرفوعة",
                  value: item.key,
                })),
                ...(image &&
                !attachments.some((item) => item.key === image) &&
                existingRaster(image, attachments)
                  ? [{ label: "صورة المنتج الحالية المصرح بها", value: image }]
                  : []),
              ]}
            />
          </View>
        ) : null}
        <Text style={styles.muted}>
          {hasSavedComponents
            ? "المكونات محفوظة في هذه الدفعة؛ لا تُستبدل بتحديثات دليل المنتجات. الملف الفني المحفوظ يظهر بالأوزان والأسعار الفعلية."
            : hasReusedProfile
              ? "أُعيد استخدام الملف الفني المحفوظ عند بدء هذه الدفعة؛ الأوزان والأسعار قابلة للتحديث الفعلي."
              : "لا توجد أوزان فعلية محفوظة؛ نسب الأمر المطلوبة لا تُحوّل تلقائيًا إلى جرامات."}
          {record.data.technicalProductVersion != null
            ? ` · إصدار المنتج الفني: ${record.data.technicalProductVersion}`
            : ""}
          {record.data.productVersion != null
            ? ` · إصدار لقطة المنتج: ${record.data.productVersion}`
            : ""}
        </Text>
        {requested.length ? (
          <Text style={styles.muted}>
            تركيب الأمر المطلوب (للقراءة فقط):{" "}
            {requested
              .map((component) => `${component.name} ${component.percentage}%`)
              .join(" + ")}
          </Text>
        ) : null}
        {record.status === "finished" ? (
          <Row>
            <Button
              title={
                editingFinished
                  ? "إلغاء تعديل الكميات"
                  : "تعديل الكميات والمكونات قبل الإرسال"
              }
              secondary
              disabled={action.disabled}
              onPress={() => {
                if (!editingFinished) editBase.current = record;
                setEditingFinished(!editingFinished);
                setSignature("");
                setSignedDraft("");
                setFinishReview(null);
              }}
            />
            <Text style={styles.muted}>
              التعديل موثّق بإصدار جديد؛ البداية والنهاية الأصليتان والباركود لا
              تتغير.
            </Text>
          </Row>
        ) : null}
        {record.status === "running" || editingFinished ? (
          <>
            <Text style={styles.title}>
              مكونات الزوج — الوزن الفعلي والنسبة الفعلية والتكلفة
            </Text>
            {components.map((component, index) => (
              <View key={index} style={styles.group}>
                <Row>
                  {!knownComponent(component.name) ? (
                    <Field
                      label="مكون إضافي"
                      value={component.name}
                      onChange={(value) =>
                        setComponents((previous) =>
                          previous.map((item, i) =>
                            i === index ? { ...item, name: value } : item,
                          ),
                        )
                      }
                    />
                  ) : (
                    <Text style={styles.text}>{component.name}</Text>
                  )}
                  {requested.some((item) => item.name === component.name) ? (
                    <Text style={styles.muted}>
                      النسبة المطلوبة:{" "}
                      {
                        requested.find((item) => item.name === component.name)
                          ?.percentage
                      }
                      % (للقراءة فقط)
                    </Text>
                  ) : null}
                  <Field
                    label="وزن المكون بالجرام"
                    value={String(
                      Number.isNaN(component.grams)
                        ? ""
                        : component.grams || "",
                    )}
                    keyboardType="decimal-pad"
                    onChange={(value) =>
                      setComponents((previous) =>
                        previous.map((item, i) =>
                          i === index
                            ? { ...item, grams: Number(value) }
                            : item,
                        ),
                      )
                    }
                  />
                  <Field
                    label="سعر الكيلو للمكون (ر.س — اختياري)"
                    value={
                      component.unitPricePerKg === null
                        ? ""
                        : String(component.unitPricePerKg)
                    }
                    keyboardType="decimal-pad"
                    onChange={(value) =>
                      setComponents((previous) =>
                        previous.map((item, i) =>
                          i === index
                            ? {
                                ...item,
                                unitPricePerKg: value.trim()
                                  ? Number(value)
                                  : null,
                              }
                            : item,
                        ),
                      )
                    }
                  />
                  <Text style={styles.text}>
                    النسبة الفعلية:{" "}
                    {weight !== null && weight > 0
                      ? `${((component.grams / weight) * 100).toFixed(2)}%`
                      : "غير محسوبة"}
                  </Text>
                  {!knownComponent(component.name) ? (
                    <Button
                      title="حذف الإضافي"
                      danger
                      secondary
                      disabled={action.disabled}
                      onPress={() =>
                        setComponents((previous) =>
                          previous.filter((_, i) => i !== index),
                        )
                      }
                    />
                  ) : null}
                </Row>
              </View>
            ))}
            <Row>
              <Button
                title="إضافة مكون — 11 مكونًا كحد أقصى"
                secondary
                disabled={action.disabled || components.length >= 11}
                onPress={() =>
                  setComponents((previous) => [
                    ...previous,
                    { name: "", grams: 0, unitPricePerKg: null },
                  ])
                }
              />
              <Field
                label="تكلفة تصنيع الزوج (ر.س — اختياري)"
                value={manufacturing}
                onChange={setManufacturing}
                keyboardType="decimal-pad"
              />
            </Row>
            <TechnicalSummary
              components={components}
              manufacturing={optionalCost(manufacturing)}
            />
            <Notice text="عند إنهاء التشغيل بأوزان فعلية يحفظ الخادم الأوزان والأسعار تلقائيًا في الملف الفني للمنتج المرتبط المتوافق، دون تغيير أوامر الإنتاج أو الدفعات التاريخية." />
            {record.status === "running" ? (
              <Row>
                <Button
                  title="حفظ الكميات وإنهاء التشغيل الآن"
                  disabled={action.disabled}
                  onPress={() => void reviewFinish()}
                />
              </Row>
            ) : null}
            {finishReview !== null &&
            !reviewing &&
            record.status === "running" ? (
              <Notice
                tone="warning"
                text="تغيرت الكميات أو المكونات أو إصدار المنتج؛ ألغيت صلاحية التأكيد السابق. افتح مراجعة الإنهاء ووقّع مجددًا دون فقد المدخلات."
              />
            ) : null}
            {reviewing ? (
              <View style={styles.group}>
                <Notice
                  tone="warning"
                  text={`مراجعة إنهاء الدفعة ${record.reference}: النخب الأول ${firstPairs} زوج، النخب الثاني ${secondPairs} زوج، إبر تالفة ${needles}، الهدر ${waste} جم، وصورة المنتج محددة. لن ينفذ الحفظ أو التحويل إلا بالتأكيد الأخير.`}
                />
                <Row>
                  <Select
                    label="موظف الروسو المستلم"
                    value={receiver}
                    onChange={changeReceiver}
                    options={workerOptions(
                      rossoWorkers,
                      "اختر موظف الروسو المستلم",
                    )}
                  />
                  <Button
                    title="إلغاء مراجعة إنهاء التشغيل"
                    secondary
                    disabled={action.disabled}
                    onPress={() => {
                      setFinishReview(null);
                      setSignature("");
                      setSignedDraft("");
                    }}
                  />
                </Row>
                {!rossoWorkers.length ? (
                  <Notice
                    tone="warning"
                    text="لا يوجد موظف روسو مفعّل متاح؛ لا يمكن إنهاء التشغيل دون اختيار مستلم فعلي."
                  />
                ) : null}
                <Signature
                  value={signedDraft === signatureKey ? signature : ""}
                  onChange={sign}
                />
                <Row>
                  <Button
                    title="تأكيد إنهاء التشغيل والتحويل إلى الروسو"
                    disabled={action.disabled}
                    onPress={() => void finish()}
                  />
                </Row>
              </View>
            ) : record.status === "finished" ? (
              <>
                <Notice text="مراجعة تعديل دفعة منتهية قديمة: راجع الكميات والمكونات والاستهلاك الآلي ثم وقّع للحفظ فقط؛ لا يُنشأ تحويل إلى الروسو من زر التعديل." />
                <Signature
                  value={signedDraft === signatureKey ? signature : ""}
                  onChange={sign}
                />
                <Row>
                  <Button
                    title="حفظ تعديل الكميات والمكونات"
                    disabled={action.disabled}
                    onPress={() => void finish()}
                  />
                </Row>
              </>
            ) : null}
          </>
        ) : (
          <>
            <TechnicalSummary
              components={savedComponents}
              manufacturing={savedManufacturing(record)}
            />
            {savedComponents.map((component, index) => {
              return (
                <Text key={index} style={styles.text}>
                  {component.name} · الوزن الفعلي: {component.grams} جم · النسبة
                  الفعلية:{" "}
                  {savedWeight !== null && savedWeight > 0
                    ? `${((component.grams / savedWeight) * 100).toFixed(2)}%`
                    : "غير محسوبة"}{" "}
                  · سعر الكيلو: {costText(component.unitPricePerKg)}
                  {requested.some((item) => item.name === component.name)
                    ? ` · النسبة المطلوبة: ${requested.find((item) => item.name === component.name)?.percentage}%`
                    : ""}
                </Text>
              );
            })}
            {record.status === "finished" ? (
              <>
                <Row>
                  <Select
                    label="موظف الروسو المستلم"
                    value={receiver}
                    onChange={changeReceiver}
                    options={workerOptions(rossoWorkers)}
                  />
                </Row>
                <Notice text="راجع موظف الروسو المستلم ثم وقّع وأكد إرسال الدفعة القديمة المنتهية؛ لا يعاد إنهاؤها أو تغيير كمياتها عند الإرسال." />
                <Signature
                  value={signedDraft === signatureKey ? signature : ""}
                  onChange={sign}
                />
                <Row>
                  <Button
                    title="إرسال الإنتاج إلى الروسو"
                    disabled={action.disabled}
                    onPress={() => void send()}
                  />
                </Row>
              </>
            ) : (
              <Text style={styles.muted}>
                الإنتاج أُرسل؛ تابع الاستلام من صندوق مراحل التصنيع.
              </Text>
            )}
          </>
        )}
        {action.notices}
        <RecordPrint
          record={record}
          snapshot={snapshot}
          disabled={props.busy}
        />
      </View>
    </Card>
  );
}
export function BatchPanel(
  props: PanelProps & { headerActions?: React.ReactNode },
) {
  const params = useLocalSearchParams<{ orderId?: string }>();
  const initialOrderId =
    typeof params.orderId === "string" ? params.orderId : "";
  const [open, setOpen] = useState(Boolean(initialOrderId));
  const [directory, setDirectory] = useState(false);
  const [status, setStatus] = useState("");
  const [machine, setMachine] = useState("");
  const [shift, setShift] = useState("");
  const batches = props.snapshot.records
    .filter(
      (record) =>
        record.kind === "batch" &&
        (!status || record.status === status) &&
        (!machine || record.data.machineId === machine) &&
        (!shift || record.data.shiftId === shift),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const options = (kind: string) => [
    { label: "الكل", value: "" },
    ...(kind === "machine"
      ? sortMachines(
          props.snapshot.records.filter((record) => record.kind === kind),
        )
      : props.snapshot.records.filter((record) => record.kind === kind)
    ).map((record) => ({ label: record.data.name, value: record.id })),
  ];
  return (
    <View style={[styles.panel, { direction: "rtl" }]}>
      <Row>
        {props.headerActions}
        <Button
          title={open ? "إخفاء البدء" : "بدء إنتاج جديد"}
          disabled={props.busy}
          onPress={() => setOpen(!open)}
        />
        <Button
          title="دليل المكائن والورديات"
          secondary
          disabled={props.busy}
          onPress={() => setDirectory(!directory)}
        />
      </Row>
      {directory ? <Directory {...props} /> : null}
      {open ? (
        <BatchStart
          key={initialOrderId || "new"}
          {...props}
          initialOrderId={initialOrderId}
        />
      ) : null}
      <Row>
        <Select
          label="الحالة"
          value={status}
          onChange={setStatus}
          options={[
            { label: "الكل", value: "" },
            { label: "قيد التشغيل", value: "running" },
            { label: "منتهٍ ينتظر الروسو", value: "finished" },
            { label: "مرسل للروسو", value: "sent" },
          ]}
        />
        <Select
          label="الماكينة"
          value={machine}
          onChange={setMachine}
          options={options("machine")}
        />
        <Select
          label="الوردية"
          value={shift}
          onChange={setShift}
          options={options("shift")}
        />
      </Row>
      {!batches.length ? (
        <Empty text="لا توجد دفعات إنتاج تطابق الفلاتر ضمن صلاحياتك." />
      ) : (
        batches.map((record) => (
          <BatchCard key={record.id} {...props} record={record} />
        ))
      )}
    </View>
  );
}
