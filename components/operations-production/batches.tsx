import React, { useRef, useState } from "react";
import { Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { OrderDetails } from "./order-details";
import type { OpRecord } from "../../shared/operations-model";
import {
  orderKindLabel,
  pairsText,
  riyadhDate,
} from "../../shared/operations-model";
import { ORDER_YARN_TYPES } from "../../shared/operations-order-composition";
import { orderReceiptIsCurrent } from "../../shared/operations-order-receipt";
import {
  Attachments,
  Button,
  Card,
  Empty,
  Field,
  Notice,
  Quantity,
  Row,
  Select,
  Signature,
} from "../operations-ui";
import {
  Header,
  integer,
  number,
  PanelProps,
  ProductImage,
  RecordPrint,
  requireSignature,
  requireText,
  stageStaff,
  styles,
  time,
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
        if (components.length < 11 && !components.some((item) => item.name === component.name))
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
      {action.notices}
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
      <Text style={styles.text}>
        المكائن:{" "}
        {props.snapshot.records
          .filter((record) => record.kind === "machine")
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
    </Card>
  );
}
function BatchStart(props: PanelProps & { initialOrderId?: string }) {
  const { snapshot } = props;
  const router = useRouter();
  const [machineId, setMachineId] = useState("");
  const [shiftId, setShiftId] = useState("");
  const [products, setProducts] = useState([
    { orderId: props.initialOrderId ?? "", yarnRequestId: "", image: "" },
  ]);
  const [signature, setSignature] = useState("");
  const [attachments, setAttachments] = useState<any[]>([]);
  const action = useBatchAction(props);
  const orders = snapshot.records.filter(
    (record) =>
      record.kind === "production_order" &&
      record.status === "sent" &&
      orderReceiptIsCurrent(record),
  );
  const initialOrder = snapshot.records.find(
    (record) =>
      record.id === props.initialOrderId && record.kind === "production_order",
  );
  const requiresInitialReceipt =
    initialOrder?.status === "sent" && !orderReceiptIsCurrent(initialOrder);
  const variant = (data: OpRecord["data"]) =>
    JSON.stringify([data.name, data.size, data.color, data.type]);
  const activeVariants = new Set(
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
  const active = activeVariants.size;
  const update = (index: number, field: string, value: string) =>
    setProducts((previous) =>
      previous.map((product, i) =>
        i === index
          ? {
              ...product,
              [field]: value,
              ...(field === "orderId" ? { yarnRequestId: "" } : {}),
            }
          : product,
      ),
    );
  const start = () =>
    action.perform(async () => {
      requireText(machineId, "الماكينة");
      requireText(shiftId, "الوردية");
      requireSignature(signature);
      const selected = products.map((product, index) => {
        const order = orders.find((record) => record.id === product.orderId);
        if (!order)
          throw new Error(
            `استلام أمر الإنتاج مطلوب قبل بدء المنتج ${index + 1}؛ اختر أمرًا مرسلًا تم استلام إرساله الحالي من صندوق أوامر الإنتاج`,
          );
        return { product, order };
      });
      if (
        new Set([
          ...activeVariants,
          ...selected.map(({ order }) => variant(order.data)),
        ]).size > 5
      )
        throw new Error(
          "الحد خمسة أنواع منتجات على الماكينة والوردية خلال يوم التشغيل بتوقيت الرياض؛ الخادم هو المرجع النهائي",
        );
      // Each selected product is a separate server transaction. Remove completed entries immediately
      // so a later failure cannot cause an already-created product to be submitted again.
      let completed = 0;
      for (const { product, order } of selected) {
        try {
          await action.issue("batch.start", {
            machineId,
            shiftId,
            orderId: order.id,
            yarnRequestId: product.yarnRequestId || undefined,
            planId: order.data.planId,
            name: order.data.name,
            size: order.data.size,
            color: order.data.color,
            type: order.data.type,
            image: product.image || undefined,
            signature,
            attachments,
          });
        } catch (cause) {
          throw new Error(
            `بدأ ${completed} من ${selected.length} منتجات. لم يبدأ المنتج ${completed + 1}: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        }
        completed++;
        setProducts((previous) => previous.slice(1));
      }
      setProducts([{ orderId: "", yarnRequestId: "", image: "" }]);
      setSignature("");
      setAttachments([]);
    }, "بدأت المنتجات المحفوظة؛ أوقات البداية والباركود من الخادم.");
  const directory = (kind: "machine" | "shift") => [
    { label: kind === "machine" ? "اختر ماكينة" : "اختر وردية", value: "" },
    ...snapshot.records
      .filter((record) => record.kind === kind)
      .map((record) => ({ label: record.data.name, value: record.id })),
  ];
  return (
    <Card title="بدء تشغيل — حتى خمسة منتجات">
      {action.notices}
      {requiresInitialReceipt ? (
        <Notice
          tone="warning"
          text={`الأمر ${initialOrder.reference} لم يُستلم لإرساله الحالي. افتح صندوق أوامر الإنتاج واستلم الأمر بتوقيعك، ثم عُد لبدء الإنتاج؛ لا يمكن البدء قبل الاستلام.`}
        />
      ) : props.initialOrderId && !initialOrder ? (
        <Notice
          tone="warning"
          text="أمر الإنتاج المحدد غير متاح ضمن صلاحياتك؛ تحقق منه واستلمه من صندوق أوامر الإنتاج قبل البدء."
        />
      ) : null}
      {!orders.length ? (
        <Notice text="لا توجد أوامر مرسلة ومستلمة لإرسالها الحالي. استلم أمر الإنتاج أولًا من صندوق أوامر الإنتاج؛ لا يُنشأ إنتاج حر دون أمر." />
      ) : null}
      {requiresInitialReceipt || !orders.length ? (
        <Button
          title="فتح أوامر الإنتاج للاستلام"
          secondary
          onPress={() => router.push("/operations/orders")}
        />
      ) : null}
      <Row>
        <Select
          label="الماكينة"
          value={machineId}
          onChange={setMachineId}
          options={directory("machine")}
        />
        <Select
          label="الوردية"
          value={shiftId}
          onChange={setShiftId}
          options={directory("shift")}
        />
      </Row>
      <Text style={styles.muted}>
        منتجات مسجلة على الماكينة والوردية اليوم: {active} أنواع. لا تُدخل
        أوقاتًا؛ الخادم يسجلها تلقائيًا.
      </Text>
      {products.map((product, index) => {
        const order = orders.find((record) => record.id === product.orderId);
        const yarns = snapshot.records.filter(
          (record) =>
            record.kind === "yarn_request" &&
            number(record.data.receivedGrams) > 0 &&
            (!record.data.productionOrderId ||
              record.data.productionOrderId === product.orderId),
        );
        return (
          <View key={index} style={styles.group}>
            <Text style={styles.title}>منتج {index + 1}</Text>
            <Select
              label="أمر الإنتاج"
              value={product.orderId}
              onChange={(value) => update(index, "orderId", value)}
              options={[
                { label: "اختر أمرًا مرسلًا ومستلمًا", value: "" },
                ...orders.map((record) => ({
                  label: `${record.reference} · ${orderKindLabel(record.data.orderKind)} · ${record.data.name} · ${record.data.size} · ${record.data.color}`,
                  value: record.id,
                })),
              ]}
            />
            {order ? <OrderDetails record={order} snapshot={snapshot} /> : null}
            <Select
              label="عهدة خيوط مستلمة مرتبطة"
              value={product.yarnRequestId}
              onChange={(value) => update(index, "yarnRequestId", value)}
              options={[
                {
                  label: "لا يحتاج مواد خام من المستودع — إنتاج مباشر",
                  value: "",
                },
                ...yarns.map((record) => ({
                  label: `${record.reference} · مستلم ${record.data.receivedGrams} جم`,
                  value: record.id,
                })),
              ]}
            />
            <Select
              label="صورة المنتج من المرفقات الخاصة"
              value={product.image}
              onChange={(value) => update(index, "image", value)}
              options={[
                { label: "بدون صورة", value: "" },
                ...attachments
                  .filter((item) =>
                    String(item.mime ?? "").startsWith("image/"),
                  )
                  .map((item) => ({
                    label: item.name || "صورة مرفوعة",
                    value: item.key,
                  })),
              ]}
            />
            {products.length > 1 ? (
              <Button
                title="إزالة المنتج"
                secondary
                danger
                disabled={action.disabled}
                onPress={() =>
                  setProducts((previous) =>
                    previous.filter((_, i) => i !== index),
                  )
                }
              />
            ) : null}
          </View>
        );
      })}
      <Row>
        <Button
          title="إضافة منتج للتشغيل نفسه"
          secondary
          disabled={action.disabled || products.length >= 5 || !orders.length}
          onPress={() =>
            setProducts((previous) => [
              ...previous,
              { orderId: "", yarnRequestId: "", image: "" },
            ])
          }
        />
        <Button
          title="بدء المنتجات المحددة الآن"
          disabled={
            action.disabled ||
            products.length === 0 ||
            products.some(
              (product) =>
                !orders.some((order) => order.id === product.orderId),
            )
          }
          onPress={() => void start()}
        />
      </Row>
      <Signature value={signature} onChange={setSignature} />
      <Attachments
        value={attachments}
        onChange={(values) => {
          setAttachments(values);
          const image = values.find((item) =>
            String(item.mime ?? "").startsWith("image/"),
          );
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
      <Notice text="كل منتج سجل مستقل؛ إذا فشل منتج لاحق، تبقى المنتجات التي بدأها الخادم وتُحذف من قائمة البدء فقط لمنع التكرار." />
    </Card>
  );
}
function BatchCard(props: PanelProps & { record: OpRecord }) {
  const { record, snapshot } = props;
  const order = snapshot.records.find(
    (item) =>
      item.id === record.data.orderId && item.kind === "production_order",
  );
  const requested = requestedComposition(record, order);
  const hasSavedComponents =
    Array.isArray(record.data.components) && record.data.components.length > 0;
  const hasReusedProfile =
    Array.isArray(record.data.technicalProfile?.components) &&
    record.data.technicalProfile.components.length > 0;
  const [components, setComponents] = useState<Component[]>(() =>
    initialComponents(record, order),
  );
  const [manufacturing, setManufacturing] = useState(() => {
    const cost = savedManufacturing(record);
    return cost === null ? "" : String(cost);
  });
  const [firstPairs, setFirst] = useState(number(record.data.firstPairs));
  const [secondPairs, setSecond] = useState(number(record.data.secondPairs));
  const [needles, setNeedles] = useState(number(record.data.needles));
  const [used, setUsed] = useState(String(record.data.yarnUsedGrams ?? ""));
  const [waste, setWaste] = useState(String(record.data.wasteGrams ?? ""));
  const [receiver, setReceiver] = useState(
    String(record.data.receiverId ?? ""),
  );
  const [signature, setSignature] = useState("");
  const [editingFinished, setEditingFinished] = useState(false);
  const editBase = useRef(record);
  const action = useBatchAction(props);
  const [reviewedTechnicalProductVersion, setReviewedTechnicalProductVersion] = useState<number | null>(null);
  const currentMaster = (snapshot.productCatalog ?? snapshot.records).find(item => item.kind === "product" && item.id === record.data.productId && item.status === "active");
  const costs = technicalCosts(components, optionalCost(manufacturing));
  const weight = costs.weight;
  const knownComponent = (name: string) =>
    LEGACY_STANDARD.includes(name) ||
    ORDER_YARN_TYPES.includes(name as (typeof ORDER_YARN_TYPES)[number]);
  const savedComponents = initialComponents(record, order);
  const savedWeight = technicalCosts(savedComponents, null).weight;
  const wastePercent =
    Number(used) > 0 ? (Number(waste || 0) / Number(used)) * 100 : null;
  const finish = () =>
    action.perform(async () => {
      requireSignature(signature);
      if (
        ![firstPairs, secondPairs, needles].every(integer) ||
        firstPairs + secondPairs <= 0
      )
        throw new Error(
          "الأول والثاني والإبر أعداد صحيحة غير سالبة؛ أدخل كمية إنتاج موجبة",
        );
      if (
        !waste.trim() ||
        [Number(used), Number(waste)].some(
          (value) => !Number.isFinite(value) || value < 0,
        )
      )
        throw new Error(
          "أدخل وزن الهدر بالجرام؛ الخيوط المستخدمة اختيارية، والقيم أرقام غير سالبة فقط",
        );
      if (components.length > 11) throw new Error("الحد 11 مكونًا؛ راجع الصفوف دون حذف الأوزان المحفوظة تلقائيًا");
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
      if (manufacturing.trim() && optionalCost(manufacturing) === null)
        throw new Error(
          "تكلفة تصنيع الزوج اختيارية؛ عند إدخالها يجب أن تكون رقمًا غير سالب",
        );
      if (
        new Set(components.map((component) => component.name.trim())).size !==
        components.length
      )
        throw new Error("لا تكرر اسم مكون");
      const saved = await action.issue(
        "batch.finish",
        {
          components: components.map((component) => ({
            name: component.name.trim(),
            grams: component.grams,
            unitPricePerKg: component.unitPricePerKg,
          })),
          manufacturingCostPerPair: optionalCost(manufacturing),
          ...(reviewedTechnicalProductVersion !== null ? { reviewedTechnicalProductVersion } : {}),
          firstPairs,
          secondPairs,
          needles,
          yarnUsedGrams: Number(used),
          wasteGrams: Number(waste),
          signature,
        },
        editBase.current,
      );
      if (saved?.record) editBase.current = saved.record;
      setSignature("");
      setEditingFinished(false);
    }, "حُفظت كميات الإنتاج؛ تُحفظ نتائج الملف الفني تلقائيًا للمنتج المتوافق عند تسجيل أوزان فعلية. اللقطات التاريخية لا تتغير. اختر موظف الروسو ثم أرسل من السجل المحدث.");
  const send = () =>
    action.perform(async () => {
      requireSignature(signature);
      if (
        !stageStaff(snapshot, "rosso").some(
          (worker) => worker.id === Number(receiver),
        )
      )
        throw new Error("اختر موظفًا من الروسو");
      await action.issue(
        "batch.send",
        { receiverId: Number(receiver), signature },
        record,
      );
      setSignature("");
    });
  return (
    <Card title={`إنتاج ${record.reference}`}>
      <Header record={record} snapshot={snapshot} />
      {action.notices}
      <Text style={styles.text}>
        {record.data.name} · {record.data.size} · {record.data.color} ·{" "}
        {record.data.type}
      </Text>
      <Text style={styles.muted}>
        الماكينة:{" "}
        {snapshot.records.find((item) => item.id === record.data.machineId)
          ?.data.name ?? record.data.machineId}{" "}
        · الوردية:{" "}
        {snapshot.records.find((item) => item.id === record.data.shiftId)?.data
          .name ?? record.data.shiftId}
      </Text>
      <Text style={styles.muted}>
        بداية: {time(record.data.startedAt)} · نهاية:{" "}
        {time(record.data.endedAt)}
      </Text>
      {currentMaster && currentMaster.version !== record.data.technicalProductVersion && (record.status === "running" || editingFinished) ? (
        <View style={styles.group}>
          <Notice text={`ملف المنتج أصبح بالإصدار ${currentMaster.version}، وهذه الدفعة بدأت بالإصدار ${record.data.technicalProductVersion ?? "غير مسجل"}. راجع أحدث ملف قبل اعتماد نتائجك؛ لن تُستبدل أوزان المسودة تلقائيًا.`} tone="warning" />
          <TechnicalSummary components={currentMaster.data.technicalProfile?.components ?? []} manufacturing={currentMaster.data.technicalProfile?.manufacturingCostPerPair ?? null} />
          <Button title="مراجعة واعتماد أحدث إصدار فني لهذه الدفعة" secondary disabled={action.disabled} onPress={() => { setReviewedTechnicalProductVersion(currentMaster.version); setSignature(""); }} />
          {reviewedTechnicalProductVersion === currentMaster.version ? <Text style={styles.muted}>تمت مراجعة الإصدار الحالي؛ أضف توقيعًا جديدًا لحفظ نتائج هذه الدفعة.</Text> : null}
        </View>
      ) : null}
      <Text style={styles.text} selectable>
        باركود التتبع الثابت: {record.data.barcode}
      </Text>
      <ProductImage value={record.data.image} />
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
                    Number.isNaN(component.grams) ? "" : component.grams || "",
                  )}
                  keyboardType="decimal-pad"
                  onChange={(value) =>
                    setComponents((previous) =>
                      previous.map((item, i) =>
                        i === index ? { ...item, grams: Number(value) } : item,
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
          <TechnicalSummary
            components={components}
            manufacturing={optionalCost(manufacturing)}
          />
          <Notice text="عند إنهاء التشغيل بأوزان فعلية يحفظ الخادم الأوزان والأسعار تلقائيًا في الملف الفني للمنتج المرتبط المتوافق، دون تغيير أوامر الإنتاج أو الدفعات التاريخية." />
          <Row>
            <Quantity
              label="أزواج أول"
              value={firstPairs}
              onChange={setFirst}
            />
            <Quantity
              label="أزواج ثانٍ"
              value={secondPairs}
              onChange={setSecond}
            />
            <Field
              label="عدد الإبر — عدد صحيح"
              value={String(needles)}
              onChange={(value) => setNeedles(Number(value))}
              keyboardType="number-pad"
            />
            <Field
              label="الخيوط المستخدمة بالجرام (اختياري)"
              value={used}
              onChange={setUsed}
              keyboardType="decimal-pad"
            />
            <Field
              label="الهدر بالجرام"
              value={waste}
              onChange={setWaste}
              keyboardType="decimal-pad"
            />
          </Row>
          <Text style={styles.text}>
            الإنتاج: {pairsText(firstPairs + secondPairs)} · الهدر:{" "}
            {wastePercent === null
              ? "غير محسوب — لا مقام موجب"
              : `${wastePercent.toFixed(2)}%`}
          </Text>
          {wastePercent !== null && wastePercent > 5 ? (
            <Notice
              text="تحذير: الهدر يتجاوز 5%. تبقى القيمة كما أُدخلت ولا يُمنع حفظها بسبب التحذير."
              tone="warning"
            />
          ) : null}
          <Signature value={signature} onChange={setSignature} />
          <Button
            title={
              record.status === "finished"
                ? "حفظ تعديل الكميات والمكونات"
                : "حفظ الكميات وإنهاء التشغيل الآن"
            }
            disabled={action.disabled}
            onPress={() => void finish()}
          />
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
          <Text style={styles.text}>
            أول: {pairsText(number(record.data.firstPairs))} · ثانٍ:{" "}
            {pairsText(number(record.data.secondPairs))} · إبر:{" "}
            {number(record.data.needles)}
          </Text>
          <Text style={styles.text}>
            الخيوط المستخدمة {record.data.yarnUsedGrams ?? "—"} جم · هدر{" "}
            {record.data.wasteGrams ?? "—"} جم ·{" "}
            {record.data.wastePercentage == null
              ? "النسبة غير محسوبة"
              : `${number(record.data.wastePercentage).toFixed(2)}%`}
          </Text>
          {record.data.wasteWarning ? (
            <Notice text="الهدر المسجل يتجاوز 5%." tone="warning" />
          ) : null}
          {record.status === "finished" ? (
            <>
              <Select
                label="موظف الروسو المستلم"
                value={receiver}
                onChange={setReceiver}
                options={workerOptions(stageStaff(snapshot, "rosso"))}
              />
              <Signature value={signature} onChange={setSignature} />
              <Button
                title="إرسال الإنتاج إلى الروسو"
                disabled={action.disabled}
                onPress={() => void send()}
              />
            </>
          ) : (
            <Text style={styles.muted}>
              الإنتاج أُرسل؛ تابع الاستلام من صندوق مراحل التصنيع.
            </Text>
          )}
        </>
      )}
      <RecordPrint record={record} snapshot={snapshot} disabled={props.busy} />
    </Card>
  );
}
export function BatchPanel(props: PanelProps) {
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
    ...props.snapshot.records
      .filter((record) => record.kind === kind)
      .map((record) => ({ label: record.data.name, value: record.id })),
  ];
  return (
    <View style={styles.panel}>
      <Row>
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
