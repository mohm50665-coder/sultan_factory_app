import React, { useRef, useState } from "react";
import { Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { OrderDetails } from "./order-details";
import type { OpRecord } from "../../shared/operations-model";
import { orderKindLabel, pairsText, riyadhDate } from "../../shared/operations-model";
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
const STANDARD = ["مطاط", "إسباندكس", "نايلون", "قطن", "بامبو", "إسبان"];
type Component = { name: string; grams: number };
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
  const [machineId, setMachineId] = useState("");
  const [shiftId, setShiftId] = useState("");
  const [products, setProducts] = useState([
    { orderId: props.initialOrderId ?? "", yarnRequestId: "", image: "" },
  ]);
  const [signature, setSignature] = useState("");
  const [attachments, setAttachments] = useState<any[]>([]);
  const action = useBatchAction(props);
  const orders = snapshot.records.filter(
    (record) => record.kind === "production_order" && record.status === "sent",
  );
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
          throw new Error(`اختر أمر إنتاج مرسلًا للمنتج ${index + 1}`);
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
                { label: "اختر أمرًا مرسلًا", value: "" },
                ...orders.map((record) => ({
                  label: `${record.reference} · ${orderKindLabel(record.data.orderKind)} · ${record.data.name} · ${record.data.size} · ${record.data.color}`,
                  value: record.id,
                })),
              ]}
            />
            {order ? (
              <OrderDetails record={order} snapshot={snapshot} />
            ) : null}
            <Select
              label="عهدة خيوط مستلمة مرتبطة"
              value={product.yarnRequestId}
              onChange={(value) => update(index, "yarnRequestId", value)}
              options={[
                { label: "لا يحتاج مواد خام من المستودع — إنتاج مباشر", value: "" },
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
          disabled={action.disabled || products.length >= 5}
          onPress={() =>
            setProducts((previous) => [
              ...previous,
              { orderId: "", yarnRequestId: "", image: "" },
            ])
          }
        />
        <Button
          title="بدء المنتجات المحددة الآن"
          disabled={action.disabled || products.length === 0}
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
  const [components, setComponents] = useState<Component[]>(() => [
    ...STANDARD.map((name) => ({
      name,
      grams: number(
        record.data.components?.find(
          (component: Component) => component.name === name,
        )?.grams,
      ),
    })),
    ...(record.data.components ?? [])
      .filter((component: Component) => !STANDARD.includes(component.name))
      .map((component: Component) => ({ ...component })),
  ]);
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
  const weight = components.reduce(
    (sum, component) => sum + number(component.grams),
    0,
  );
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
      components.forEach((component) => {
        requireText(component.name, "اسم المكون");
        if (!Number.isFinite(component.grams) || component.grams < 0)
          throw new Error("وزن المكون يجب أن يكون غير سالب");
      });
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
          })),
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
    }, "حُفظت كميات الإنتاج؛ أوقات التشغيل والباركود من الخادم. اختر موظف الروسو ثم أرسل من السجل المحدث.");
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
      <Text style={styles.text} selectable>
        باركود التتبع الثابت: {record.data.barcode}
      </Text>
      <ProductImage value={record.data.image} />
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
          <Text style={styles.title}>مكونات الزوج — الجرام والنسبة الآلية</Text>
          {components.map((component, index) => (
            <View key={index} style={styles.group}>
              <Row>
                {index >= STANDARD.length ? (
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
                <Field
                  label="وزن المكون بالجرام"
                  value={String(component.grams || "")}
                  keyboardType="decimal-pad"
                  onChange={(value) =>
                    setComponents((previous) =>
                      previous.map((item, i) =>
                        i === index ? { ...item, grams: Number(value) } : item,
                      ),
                    )
                  }
                />
                <Text style={styles.text}>
                  {weight > 0
                    ? `${((number(component.grams) / weight) * 100).toFixed(2)}%`
                    : "النسبة غير محسوبة"}
                </Text>
                {index >= STANDARD.length ? (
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
            title="إضافة مكون — خمسة إضافية كحد أقصى"
            secondary
            disabled={action.disabled || components.length >= 11}
            onPress={() =>
              setComponents((previous) => [...previous, { name: "", grams: 0 }])
            }
          />
          <Text style={styles.text}>
            وزن الزوج الآلي: {weight.toFixed(3)} جم
          </Text>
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
          <Text style={styles.text}>
            أول: {pairsText(number(record.data.firstPairs))} · ثانٍ:{" "}
            {pairsText(number(record.data.secondPairs))} · إبر:{" "}
            {number(record.data.needles)}
          </Text>
          <Text style={styles.text}>
            وزن الزوج {record.data.pairWeightGrams ?? "—"} جم · مستخدم{" "}
            {record.data.yarnUsedGrams ?? "—"} جم · هدر{" "}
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
  const initialOrderId = typeof params.orderId === "string" ? params.orderId : "";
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
      {open ? <BatchStart key={initialOrderId || "new"} {...props} initialOrderId={initialOrderId} /> : null}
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
