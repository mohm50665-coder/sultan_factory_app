import React, { useState } from "react";
import { Linking, View } from "react-native";
import { Text } from "@/components/localized-text";
import { openOperationsFile } from "../../lib/operations-client";
import { useAuth } from "../../lib/auth-context";
import { operationDepartment } from "../../shared/operations-engine";
import type { OpActor, OpData, OpRecord } from "../../shared/operations-model";
import { pairsText } from "../../shared/operations-model";
import { orderReceiptIsCurrent } from "../../shared/operations-order-receipt";
import { orderReceiptAt } from "../../shared/operations-order-input";
import { buildMaterialsRequestHistory } from "../../shared/operations-order-timeline";
import { getYarnCustodyBalance } from "../../shared/operations-yarn-custody";
import {
  MAX_MATERIAL_REQUEST_LINES,
  MATERIAL_UNITS,
  MATERIALS_REQUEST_TERMS,
} from "../../shared/operations-materials";
import { DateField } from "../date-field";
import { TimeField } from "../time-field";
import {
  Attachments,
  Button,
  Card,
  Field,
  Notice,
  Row,
  Select,
  Signature,
} from "../operations-ui";
import {
  Header,
  number,
  OrderEventSignature,
  PanelProps,
  ProductImage,
  RecordPrint,
  requireSignature,
  requireText,
  styles,
  time,
  useAction,
  workerOptions,
} from "./common";

type YarnLine = {
  name: string;
  number: string;
  color: string;
  colorNumber?: string;
  grams: number;
  issuedGrams?: number;
  receivedGrams?: number;
};
type MaterialLine = {
  name: string;
  number: string;
  quantity: number;
  unit: string;
  otherUnit?: string;
  issuedQuantity?: number;
  receivedQuantity?: number;
};
const emptyYarn = (): YarnLine => ({
  name: "",
  number: "",
  color: "",
  colorNumber: "",
  grams: 0,
});
const emptyMaterial = (): MaterialLine => ({
  name: "",
  number: "",
  quantity: 0,
  unit: "",
});
const normalize = (value: unknown) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, "ا");
const warehouseAliases = [
  "warehouse",
  "warehouses",
  "storage",
  "التخزين",
  "المخازن",
  "المستودع",
  "المستودعات",
  "ادارة المستودعات",
  "مدير المستودعات",
  "قسم المستودعات",
];
/** Snapshot staff are active server-filtered accounts; explicit inactive flags still fail closed. */
export function materialsManager(
  actor: OpActor | null | undefined,
  department: "production" | "warehouse",
) {
  if (!actor || actor.isActive === 0) return false;
  if (actor.role === "admin") return true;
  if (!["manager", "supervisor"].includes(actor.role)) return false;
  const fields = [
    operationDepartment(actor),
    actor.department,
    actor.position,
  ].map(normalize);
  return department === "production"
    ? fields.some((value) =>
        [
          "production",
          "الانتاج",
          "قسم الانتاج",
          "ادارة الانتاج",
          "مدير الانتاج",
        ].includes(value),
      )
    : fields.some((value) => warehouseAliases.includes(value));
}
function requestNotes(value: string, label: string) {
  requireText(value, label);
  if (value.trim().length > 4000)
    throw new Error(`${label}: الحد الأقصى 4000 حرف`);
  return value.trim();
}
const materialInt = (value: unknown) => Math.round(number(value) * 1000);
const materialRemaining = (requested: unknown, issued: unknown) =>
  Math.max(0, materialInt(requested) - materialInt(issued)) / 1000;
const materialSum = (left: unknown, right: unknown) =>
  (materialInt(left) + materialInt(right)) / 1000;
const validQuantity = (value: number) =>
  Number.isFinite(value) &&
  Math.abs(value * 1000 - Math.round(value * 1000)) < 0.0001;
const unitText = (line: MaterialLine) =>
  line.unit === "أخرى" ? line.otherUnit || "أخرى" : line.unit;
const invalidResponse = () =>
  new Error(
    "تعذر تأكيد الرد الكامل من الخادم؛ احتُفظ بالحقول والتوقيع. حدّث البيانات قبل التنفيذ",
  );
function validResponseRecord(
  value: any,
  original?: OpRecord,
): value is OpRecord {
  return (
    !!value &&
    typeof value.id === "string" &&
    !!value.id &&
    value.kind === "yarn_request" &&
    Number.isSafeInteger(value.version) &&
    (!original ||
      (value.id === original.id && value.version > original.version)) &&
    value.data?.materialsWorkflowVersion === 2 &&
    typeof value.data.productionOrderId === "string" &&
    Number.isSafeInteger(value.data.productionManagerId) &&
    Number.isSafeInteger(value.data.warehouseManagerId) &&
    typeof value.data.productionManagerName === "string" &&
    !!value.data.productionManagerName.trim() &&
    typeof value.data.warehouseManagerName === "string" &&
    !!value.data.warehouseManagerName.trim() &&
    Number.isSafeInteger(value.data.responseCount) &&
    value.data.responseCount >= 0 &&
    Number.isSafeInteger(value.data.receivedResponseCount) &&
    value.data.receivedResponseCount >= 0 &&
    value.data.receivedResponseCount <= value.data.responseCount &&
    Number.isFinite(Date.parse(value.data.sentAt)) &&
    Number.isFinite(Date.parse(value.data.supplyDeadlineAt)) &&
    Array.isArray(value.data.lines) &&
    Array.isArray(value.data.materials) &&
    value.data.lines.every(
      (line: YarnLine) =>
        typeof line.name === "string" &&
        typeof line.number === "string" &&
        typeof line.color === "string" &&
        Number.isFinite(line.grams) &&
        line.grams > 0 &&
        Number.isFinite(line.issuedGrams) &&
        Number.isFinite(line.receivedGrams),
    ) &&
    value.data.materials.every(
      (line: MaterialLine) =>
        typeof line.name === "string" &&
        typeof line.number === "string" &&
        typeof line.unit === "string" &&
        Number.isFinite(line.quantity) &&
        line.quantity > 0 &&
        Number.isFinite(line.issuedQuantity) &&
        Number.isFinite(line.receivedQuantity),
    )
  );
}
function OrderIdentity({ record }: { record?: OpRecord }) {
  if (!record) return null;
  const data = record.data;
  return (
    <View style={styles.group}>
      <Text style={styles.title}>أمر الإنتاج: {record.reference}</Text>
      <Text style={styles.text}>
        تاريخ أمر الإنتاج: {time(record.createdAt)}
      </Text>
      <Text style={styles.text}>
        المنتج: {data.name} · المقاس: {data.size} · اللون: {data.color}
        {data.colorNumber ? ` · رقم اللون: ${data.colorNumber}` : ""}
      </Text>
      <Text style={styles.text}>
        الكمية: {number(data.pairs)} زوج · {pairsText(number(data.pairs))}
      </Text>
    </View>
  );
}
function Terms() {
  return (
    <View style={styles.group}>
      {MATERIALS_REQUEST_TERMS.map((term, index) => (
        <Text key={index} style={styles.text}>
          {term}
        </Text>
      ))}
      <Text style={styles.muted}>
        دوام المستودعات: الأحد–الخميس، 10 صباحًا–7 مساءً بتوقيت الرياض. الجمعة
        والسبت خارج الدوام. الموعد الأساسي يثبته الخادم عند الإرسال؛ موعد
        النواقص مستقل.
      </Text>
    </View>
  );
}

export function YarnForm(
  props: PanelProps & {
    record?: OpRecord;
    close?: () => void;
    initialOrderId?: string;
  },
) {
  const { snapshot, record } = props;
  const { user } = useAuth();
  const [content, setContent] = useState(
    record?.data.materials?.length
      ? record.data.lines?.length
        ? "both"
        : "materials"
      : "yarn",
  );
  const [lines, setLines] = useState<YarnLine[]>(
    () =>
      record?.data.lines?.map((line: YarnLine) => ({ ...line })) ?? [
        emptyYarn(),
      ],
  );
  const [materials, setMaterials] = useState<MaterialLine[]>(
    () =>
      record?.data.materials?.map((line: MaterialLine) => ({ ...line })) ?? [],
  );
  const [orderId, setOrderId] = useState(
    record?.data.productionOrderId ?? props.initialOrderId ?? "",
  );
  const [warehouseId, setWarehouseId] = useState(
    String(record?.data.warehouseManagerId ?? ""),
  );
  const [notes, setNotes] = useState(record?.data.requestNotes ?? "");
  const [signature, setSignature] = useState("");
  const [attachments, setAttachments] = useState<any[]>(
    record?.data.attachments ?? [],
  );
  const [review, setReview] = useState(false);
  const action = useAction(props.run, props.busy);
  const hasYarn = content !== "materials";
  const hasMaterials = content !== "yarn";
  const selectedLines = hasYarn ? lines : [];
  const selectedMaterials = hasMaterials ? materials : [];
  const count = selectedLines.length + selectedMaterials.length;
  const eligibleOrder = (item: OpRecord) =>
    item.kind === "production_order" &&
    item.status === "sent" &&
    item.data.returnPending !== true &&
    orderReceiptIsCurrent(item) &&
    materialsManager(user, "production") &&
    item.assigneeId === user?.id;
  const orders = snapshot.records.filter(eligibleOrder);
  const order = snapshot.records.find(
    (item) => item.id === orderId && item.kind === "production_order",
  );
  const warehouses = snapshot.staff.filter((person) =>
    materialsManager(person, "warehouse"),
  );
  const canCreate = materialsManager(user, "production") && !record;
  const chooseContent = (value: string) => {
    if (!["yarn", "materials", "both"].includes(value)) return;
    const nextCount =
      (value !== "materials" ? Math.max(1, lines.length) : 0) +
      (value !== "yarn" ? Math.max(1, materials.length) : 0);
    if (nextCount > MAX_MATERIAL_REQUEST_LINES) {
      void action.perform(async () => {
        throw new Error(
          "احذف بندًا أو أكثر قبل جمع القسمين؛ الحد الإجمالي 15 بندًا دون فقد المدخلات",
        );
      });
      return;
    }
    setContent(value);
    if (
      value !== "materials" &&
      lines.length === 0 &&
      (value === "yarn" || materials.length < MAX_MATERIAL_REQUEST_LINES)
    )
      setLines([emptyYarn()]);
    if (
      value !== "yarn" &&
      materials.length === 0 &&
      (value === "materials" || lines.length < MAX_MATERIAL_REQUEST_LINES)
    )
      setMaterials([emptyMaterial()]);
  };
  const validate = () => {
    if (!canCreate)
      throw new Error(
        "إنشاء الطلب لمدير أو مشرف الإنتاج النشط المعيّن أو الأدمن المعيّن فقط؛ السجل المحفوظ للقراءة دون تغيير آثاره",
      );
    if (!order || !eligibleOrder(order))
      throw new Error(
        "اختر أمر إنتاج مستلمًا من مديره المعيّن؛ استلم الإرسال الحالي بالتوقيع قبل طلب المواد",
      );
    if (!warehouses.some((person) => person.id === Number(warehouseId)))
      throw new Error("اختر مدير المستودعات المفعّل من القائمة");
    if (!count || count > MAX_MATERIAL_REQUEST_LINES)
      throw new Error(
        `أضف من 1 إلى ${MAX_MATERIAL_REQUEST_LINES} بندًا إجمالًا بين القسمين`,
      );
    if ((hasYarn && !lines.length) || (hasMaterials && !materials.length))
      throw new Error("أضف بندًا لكل قسم مختار أو غيّر محتوى الطلب");
    selectedLines.forEach((line, i) => {
      requireText(line.name, `اسم صنف الخيط ${i + 1}`);
      requireText(line.number, `رقم صنف الخيط ${i + 1}`);
      requireText(line.color, `لون الخيط ${i + 1}`);
      if ((line.colorNumber ?? "").length > 100)
        throw new Error("رقم اللون لا يتجاوز 100 حرف");
      if (!validQuantity(line.grams) || line.grams <= 0)
        throw new Error(
          `كمية الخيط ${i + 1} يجب أن تكون موجبة وبحد أقصى ثلاث خانات عشرية`,
        );
    });
    selectedMaterials.forEach((line, i) => {
      requireText(line.name, `اسم المادة الخام ${i + 1}`);
      requireText(line.number, `رقم صنف المادة الخام ${i + 1}`);
      if (!validQuantity(line.quantity) || line.quantity <= 0)
        throw new Error(
          `كمية المادة الخام ${i + 1} يجب أن تكون موجبة وبحد أقصى ثلاث خانات عشرية`,
        );
      if (!(MATERIAL_UNITS as readonly string[]).includes(line.unit))
        throw new Error(`اختر وحدة المادة الخام ${i + 1}`);
      if (line.unit === "أخرى")
        requireText(line.otherUnit, `اسم الوحدة الأخرى ${i + 1}`);
    });
    requestNotes(notes, "ملاحظات الطلب والإجراءات");
  };
  const save = () =>
    action.perform(async () => {
      validate();
      if (!review) throw new Error("راجع الطلب قبل التوقيع والإرسال");
      requireSignature(signature);
      const payloadLines = selectedLines.map((line) => ({
        name: line.name.trim(),
        number: line.number.trim(),
        color: line.color.trim(),
        colorNumber: (line.colorNumber ?? "").trim(),
        grams: line.grams,
      }));
      const payloadMaterials = selectedMaterials.map((line) => ({
        name: line.name.trim(),
        number: line.number.trim(),
        quantity: line.quantity,
        unit: line.unit,
        ...(line.unit === "أخرى" ? { otherUnit: line.otherUnit!.trim() } : {}),
      }));
      const result = await action.issue("yarn.submit", {
        productionOrderId: orderId,
        warehouseManagerId: Number(warehouseId),
        lines: payloadLines,
        materials: payloadMaterials,
        notes: notes.trim(),
        signature,
        attachments,
      });
      const saved = result?.record;
      if (
        !validResponseRecord(saved) ||
        saved.status !== "sent" ||
        saved.assigneeId !== Number(warehouseId) ||
        saved.data.productionManagerId !== user?.id ||
        saved.data.warehouseManagerId !== Number(warehouseId) ||
        saved.data.productionOrderId !== orderId ||
        saved.data.requestNotes !== notes.trim() ||
        saved.data.signature !== signature ||
        !saved.data.sentAt ||
        !saved.data.supplyDeadlineAt ||
        saved.data.lines.length !== payloadLines.length ||
        saved.data.materials.length !== payloadMaterials.length ||
        !payloadLines.every((line, i) =>
          Object.entries(line).every(
            ([key, value]) => (saved.data.lines[i][key] ?? "") === value,
          ),
        ) ||
        !payloadMaterials.every((line, i) =>
          Object.entries(line).every(
            ([key, value]) => saved.data.materials[i][key] === value,
          ),
        )
      )
        throw invalidResponse();
      setLines([emptyYarn()]);
      setMaterials([]);
      setContent("yarn");
      setOrderId("");
      setWarehouseId("");
      setNotes("");
      setSignature("");
      setAttachments([]);
      setReview(false);
      props.close?.();
    }, "تم إرسال طلب المواد إلى مدير المستودعات المعيّن.");
  return (
    <View style={styles.panel} testID="materials-request-form">
      {!canCreate ? (
        <Notice
          text="إنشاء الطلب متاح لمدير/مشرف الإنتاج النشط المعيّن على أمر مستلم أو الأدمن المعيّن فقط. الطلبات السابقة للقراءة ولا يغيّر عرضها المصروف أو المستلم."
          tone="warning"
        />
      ) : null}
      {review ? (
        <>
          <Text style={styles.title}>مراجعة طلب المواد</Text>
          <OrderIdentity record={order} />
          <Text style={styles.text}>
            مدير المستودعات المستلم:{" "}
            {
              warehouses.find((person) => String(person.id) === warehouseId)
                ?.name
            }
          </Text>
          <Text style={styles.text}>ملاحظات الطلب والإجراءات: {notes}</Text>
          {selectedLines.map((line, i) => (
            <Text key={`y-${i}`} style={styles.text}>
              خيط {i + 1}: {line.name} · {line.number} · {line.color} · رقم
              اللون: {line.colorNumber || "غير مسجل"} · {line.grams} جم
            </Text>
          ))}
          {selectedMaterials.map((line, i) => (
            <Text key={`m-${i}`} style={styles.text}>
              مادة {i + 1}: {line.name} · {line.number} · {line.quantity}{" "}
              {unitText(line)}
            </Text>
          ))}
          <Text style={styles.text}>
            إجمالي البنود: {count} / {MAX_MATERIAL_REQUEST_LINES}
          </Text>
          <Terms />
          <Text style={styles.muted}>
            المُعدّ والموقّع: {user?.name} (#{user?.id}). راجع التفاصيل ثم وقّع؛
            لا إرسال قبل زر التأكيد الأخير.
          </Text>
          <Signature value={signature} onChange={setSignature} />
          <Row>
            <Button
              title="تأكيد إرسال طلب المواد للمستودعات"
              disabled={action.disabled || !canCreate}
              onPress={() => void save()}
            />
            <Button
              title="السابق"
              secondary
              disabled={action.disabled}
              onPress={() => setReview(false)}
            />
          </Row>
        </>
      ) : (
        <>
          <Select
            label="أمر الإنتاج المرتبط"
            value={orderId}
            onChange={setOrderId}
            options={[
              { label: "اختر أمر إنتاج مستلمًا", value: "" },
              ...orders.map((item) => ({
                label: `${item.reference} · ${time(item.createdAt)} · ${item.data.name} · ${item.data.size} · ${item.data.color} · ${number(item.data.pairs)} زوج (${pairsText(number(item.data.pairs))})`,
                value: item.id,
              })),
            ]}
          />
          <OrderIdentity record={order} />
          <Row>
            <Select
              label="مدير المستودعات المستلم"
              value={warehouseId}
              onChange={setWarehouseId}
              options={workerOptions(
                warehouses,
                "اختر مدير المستودعات المفعّل صراحةً",
              )}
            />
            <Select
              label="محتوى طلب المواد"
              value={content}
              onChange={chooseContent}
              options={[
                { label: "خيوط فقط", value: "yarn" },
                { label: "مواد خام فقط", value: "materials" },
                { label: "خيوط ومواد خام", value: "both" },
              ]}
            />
          </Row>
          <Text style={styles.title}>
            إجمالي البنود: {count} / {MAX_MATERIAL_REQUEST_LINES} — الحد مشترك
            بين الخيوط والمواد الخام
          </Text>
          {hasYarn ? (
            <View style={styles.group}>
              <Text style={styles.title}>خيوط الإنتاج</Text>
              {lines.map((line, index) => (
                <View key={index} style={styles.group}>
                  <Text style={styles.muted}>بند خيط {index + 1}</Text>
                  <Row>
                    <Field
                      label={`اسم صنف الخيط ${index + 1}`}
                      value={line.name}
                      onChange={(value) =>
                        setLines((rows) =>
                          rows.map((row, i) =>
                            i === index ? { ...row, name: value } : row,
                          ),
                        )
                      }
                    />
                    <Field
                      label={`رقم صنف الخيط ${index + 1}`}
                      value={line.number}
                      onChange={(value) =>
                        setLines((rows) =>
                          rows.map((row, i) =>
                            i === index ? { ...row, number: value } : row,
                          ),
                        )
                      }
                    />
                  </Row>
                  <Row>
                    <Field
                      label={`لون الخيط ${index + 1}`}
                      value={line.color}
                      onChange={(value) =>
                        setLines((rows) =>
                          rows.map((row, i) =>
                            i === index ? { ...row, color: value } : row,
                          ),
                        )
                      }
                    />
                    <Field
                      label={`رقم لون الخيط ${index + 1}`}
                      value={line.colorNumber ?? ""}
                      onChange={(value) =>
                        setLines((rows) =>
                          rows.map((row, i) =>
                            i === index ? { ...row, colorNumber: value } : row,
                          ),
                        )
                      }
                    />
                    <Field
                      label={`كمية الخيط بالجرام ${index + 1}`}
                      value={String(line.grams || "")}
                      keyboardType="decimal-pad"
                      onChange={(value) =>
                        setLines((rows) =>
                          rows.map((row, i) =>
                            i === index
                              ? { ...row, grams: Number(value) }
                              : row,
                          ),
                        )
                      }
                    />
                  </Row>
                  <Button
                    title={`حذف بند الخيط ${index + 1}`}
                    secondary
                    danger
                    disabled={action.disabled || number(line.issuedGrams) > 0}
                    onPress={() =>
                      setLines((rows) => rows.filter((_, i) => i !== index))
                    }
                  />
                </View>
              ))}
              <Button
                title="إضافة بند خيوط"
                secondary
                disabled={
                  action.disabled || count >= MAX_MATERIAL_REQUEST_LINES
                }
                onPress={() => {
                  if (!action.disabled && count < MAX_MATERIAL_REQUEST_LINES)
                    setLines((rows) => [...rows, emptyYarn()]);
                }}
              />
            </View>
          ) : null}
          {hasMaterials ? (
            <View style={styles.group}>
              <Text style={styles.title}>المواد الخام</Text>
              {materials.map((line, index) => (
                <View key={index} style={styles.group}>
                  <Text style={styles.muted}>بند مادة خام {index + 1}</Text>
                  <Row>
                    <Field
                      label={`اسم المادة الخام ${index + 1}`}
                      value={line.name}
                      onChange={(value) =>
                        setMaterials((rows) =>
                          rows.map((row, i) =>
                            i === index ? { ...row, name: value } : row,
                          ),
                        )
                      }
                    />
                    <Field
                      label={`رقم صنف المادة الخام ${index + 1}`}
                      value={line.number}
                      onChange={(value) =>
                        setMaterials((rows) =>
                          rows.map((row, i) =>
                            i === index ? { ...row, number: value } : row,
                          ),
                        )
                      }
                    />
                  </Row>
                  <Row>
                    <Field
                      label={`كمية المادة الخام ${index + 1}`}
                      value={String(line.quantity || "")}
                      keyboardType="decimal-pad"
                      onChange={(value) =>
                        setMaterials((rows) =>
                          rows.map((row, i) =>
                            i === index
                              ? { ...row, quantity: Number(value) }
                              : row,
                          ),
                        )
                      }
                    />
                    <Select
                      label={`وحدة المادة الخام ${index + 1}`}
                      value={line.unit}
                      onChange={(value) =>
                        setMaterials((rows) =>
                          rows.map((row, i) =>
                            i === index ? { ...row, unit: value } : row,
                          ),
                        )
                      }
                      options={[
                        { label: "اختر الوحدة", value: "" },
                        ...MATERIAL_UNITS.map((unit) => ({
                          label: unit,
                          value: unit,
                        })),
                      ]}
                    />
                  </Row>
                  {line.unit === "أخرى" ? (
                    <Field
                      label={`اسم الوحدة الأخرى ${index + 1}`}
                      value={line.otherUnit ?? ""}
                      onChange={(value) =>
                        setMaterials((rows) =>
                          rows.map((row, i) =>
                            i === index ? { ...row, otherUnit: value } : row,
                          ),
                        )
                      }
                    />
                  ) : null}
                  <Button
                    title={`حذف بند المادة الخام ${index + 1}`}
                    secondary
                    danger
                    disabled={
                      action.disabled || number(line.issuedQuantity) > 0
                    }
                    onPress={() =>
                      setMaterials((rows) => rows.filter((_, i) => i !== index))
                    }
                  />
                </View>
              ))}
              <Button
                title="إضافة بند مادة خام"
                secondary
                disabled={
                  action.disabled || count >= MAX_MATERIAL_REQUEST_LINES
                }
                onPress={() => {
                  if (!action.disabled && count < MAX_MATERIAL_REQUEST_LINES)
                    setMaterials((rows) => [...rows, emptyMaterial()]);
                }}
              />
            </View>
          ) : null}
          <Field
            label="ملاحظات الطلب والإجراءات"
            value={notes}
            onChange={setNotes}
            multiline
          />
          <Text style={styles.muted}>
            {notes.length} / 4000 حرف — الملاحظات والإجراءات إلزامية
          </Text>
          <Text style={styles.muted}>
            المرفقات اختيارية: يمكن إرفاق صورة أو ملف من الجهاز أو الكاميرا.
          </Text>
          <Attachments value={attachments} onChange={setAttachments} />
          <Terms />
          <Button
            title="مراجعة طلب المواد"
            disabled={action.disabled || !canCreate}
            onPress={() => {
              void action.perform(async () => {
                validate();
                setReview(true);
              }, "راجع الطلب ثم وقّع وأكّد الإرسال.");
            }}
          />
        </>
      )}
      {props.close ? (
        <Button
          title="إلغاء"
          secondary
          disabled={action.disabled}
          onPress={props.close}
        />
      ) : null}
      {action.notices}
    </View>
  );
}

const eventLabels: Record<string, string> = {
  "yarn.submit": "حفظ وإرسال طلب المواد",
  "yarn.save": "حفظ طلب سابق",
  "yarn.send": "إرسال طلب سابق",
  "yarn.warehouseReceive": "استلام المستودع",
  "yarn.issue": "تجهيز وإرسال الرد للإنتاج",
  "yarn.receive": "استلام الإنتاج",
  "yarn.consume": "خصم استهلاك الإنتاج من عهدة الخيوط",
};
export function YarnCard(props: PanelProps & { record: OpRecord }) {
  const { record, snapshot } = props;
  const { user } = useAuth();
  const data = record.data;
  const lines: YarnLine[] = Array.isArray(data.lines) ? data.lines : [];
  const materials: MaterialLine[] = Array.isArray(data.materials)
    ? data.materials
    : [];
  const [step, setStep] = useState<
    "" | "warehouseReceive" | "issue" | "receive"
  >("");
  const [notes, setNotes] = useState("");
  const [signature, setSignature] = useState("");
  const [mode, setMode] = useState("partial");
  const [quantities, setQuantities] = useState<string[]>(() =>
    lines.map(() => ""),
  );
  const [materialQuantities, setMaterialQuantities] = useState<string[]>(() =>
    materials.map(() => ""),
  );
  const [shortageDate, setShortageDate] = useState("");
  const [shortageTime, setShortageTime] = useState("");
  const action = useAction(props.run, props.busy);
  const v2 = data.materialsWorkflowVersion === 2;
  const pendingResponse =
    v2 && number(data.responseCount) > number(data.receivedResponseCount);
  const warehouseAssigned =
    materialsManager(user, "warehouse") &&
    data.warehouseManagerId === user?.id &&
    record.assigneeId === user?.id;
  const productionAssigned =
    materialsManager(user, "production") &&
    data.productionManagerId === user?.id &&
    record.assigneeId === user?.id;
  const canWarehouseReceive =
    v2 &&
    warehouseAssigned &&
    record.status === "sent" &&
    !data.warehouseReceivedAt;
  const remaining = lines.map((line) =>
    materialRemaining(line.grams, line.issuedGrams),
  );
  const remainingMaterials = materials.map((line) =>
    materialRemaining(line.quantity, line.issuedQuantity),
  );
  const hasShortage = [...remaining, ...remainingMaterials].some(
    (value) => value > 0,
  );
  const canIssue =
    v2 &&
    warehouseAssigned &&
    !!data.warehouseReceivedAt &&
    !pendingResponse &&
    ["warehouse_received", "partial"].includes(record.status) &&
    hasShortage;
  const canReceive =
    v2 &&
    productionAssigned &&
    pendingResponse &&
    ["partial", "issued"].includes(record.status);
  const warehouseName =
    data.warehouseManagerName ||
    snapshot.staff.find((person) => person.id === data.warehouseManagerId)
      ?.name ||
    "غير مسجل";
  const productionName =
    data.productionManagerName ||
    snapshot.staff.find((person) => person.id === data.productionManagerId)
      ?.name ||
    "غير مسجل";
  const order = snapshot.records.find(
    (item) =>
      item.kind === "production_order" && item.id === data.productionOrderId,
  );
  const purchases = snapshot.records.filter(
    (item) =>
      item.kind === "purchase_request" &&
      (item.data.yarnRequestId === record.id ||
        item.data.sourceId === record.id),
  );
  const history = buildMaterialsRequestHistory(snapshot, {
    requestId: record.id,
  });
  const custody = getYarnCustodyBalance(
    props.accountingSnapshot ?? snapshot,
    record.id,
  );
  const custodyText = (value: number | null) =>
    value === null ? "غير محسوب / غير مسجل" : String(value);
  const openStep = (value: typeof step, permitted: boolean) => {
    if (permitted && !action.disabled) setStep(value);
  };
  const notesLabel =
    step === "warehouseReceive"
      ? "ملاحظات وإجراءات استلام المستودع"
      : step === "issue"
        ? "ملاحظات التجهيز والرد"
        : "ملاحظات وإجراءات استلام الإنتاج";
  const confirm = () =>
    action.perform(async () => {
      if (
        (step === "warehouseReceive" && !canWarehouseReceive) ||
        (step === "issue" && !canIssue) ||
        (step === "receive" && !canReceive) ||
        !step
      )
        throw new Error(
          "الإجراء للمستلم المعيّن المؤهل فقط وفي مرحلته الحالية؛ لا يستلم أدمن غير معيّن نيابة عنه",
        );
      const trimmedNotes = requestNotes(notes, notesLabel);
      requireSignature(signature);
      let payload: OpData = { notes: trimmedNotes, signature };
      if (step === "issue") {
        const picked = remaining.map((max, i) =>
          mode === "full" ? max : Number(quantities[i] || 0),
        );
        const pickedMaterials = remainingMaterials.map((max, i) =>
          mode === "full" ? max : Number(materialQuantities[i] || 0),
        );
        if (
          picked.some(
            (value, i) =>
              !validQuantity(value) ||
              value < 0 ||
              materialInt(value) > materialInt(remaining[i]),
          ) ||
          pickedMaterials.some(
            (value, i) =>
              !validQuantity(value) ||
              value < 0 ||
              materialInt(value) > materialInt(remainingMaterials[i]),
          )
        )
          throw new Error(
            "كمية الصرف الآن يجب أن تكون من صفر إلى المتبقي لكل بند بوحدته، وبحد أقصى ثلاث خانات عشرية",
          );
        const missing =
          picked.some(
            (value, i) => materialInt(value) < materialInt(remaining[i]),
          ) ||
          pickedMaterials.some(
            (value, i) =>
              materialInt(value) < materialInt(remainingMaterials[i]),
          );
        if (mode === "partial" && !missing)
          throw new Error(
            "المتوفر جزئيًا يجب أن يترك نقصًا فعليًا؛ اختر متوفر كامل لصرف كل المتبقي",
          );
        if (!["full", "partial"].includes(mode))
          throw new Error("اختر متوفر كامل أو متوفر جزئي");
        if (mode === "partial" && (!shortageDate || !shortageTime))
          throw new Error(
            "اختر تاريخ ووقت توفير النواقص بتوقيت الرياض دون موعد افتراضي",
          );
        payload = {
          ...payload,
          mode,
          lines: picked.map((issuedGrams, index) => ({ index, issuedGrams })),
          materials: pickedMaterials.map((issuedQuantity, index) => ({
            index,
            issuedQuantity,
          })),
          ...(mode === "partial"
            ? { shortageDueAt: orderReceiptAt(shortageDate, shortageTime) }
            : {}),
        };
      }
      if (
        step === "issue" &&
        mode === "partial" &&
        Date.parse(payload.shortageDueAt) <= Date.parse(snapshot.serverTime)
      )
        throw new Error("موعد توفير النواقص يجب أن يكون بعد وقت الخادم الحالي");
      const result = await action.issue(`yarn.${step}`, payload, record);
      const saved = result?.record;
      if (
        !validResponseRecord(saved, record) ||
        saved.data.productionOrderId !== data.productionOrderId ||
        saved.data.productionManagerId !== data.productionManagerId ||
        saved.data.warehouseManagerId !== data.warehouseManagerId ||
        saved.data.lines.length !== lines.length ||
        saved.data.materials.length !== materials.length
      )
        throw invalidResponse();
      if (
        step === "warehouseReceive" &&
        (saved.status !== "warehouse_received" ||
          saved.assigneeId !== data.warehouseManagerId ||
          saved.data.warehouseReceiptNotes !== trimmedNotes ||
          saved.data.warehouseReceivedBy !== user?.id ||
          !saved.data.warehouseReceivedAt ||
          saved.data.warehouseReceiveSignature !== signature)
      )
        throw invalidResponse();
      if (
        step === "issue" &&
        (saved.status !== (mode === "full" ? "issued" : "partial") ||
          saved.assigneeId !== data.productionManagerId ||
          saved.data.warehouseNotes !== trimmedNotes ||
          saved.data.respondedBy !== user?.id ||
          !saved.data.respondedAt ||
          saved.data.issueSignature !== signature ||
          saved.data.responseCount !== number(data.responseCount) + 1 ||
          saved.data.receivedResponseCount !==
            number(data.receivedResponseCount) ||
          (mode === "partial" &&
            saved.data.shortageDueAt !== payload.shortageDueAt) ||
          !lines.every(
            (line, i) =>
              saved.data.lines[i].issuedGrams ===
                materialSum(line.issuedGrams, payload.lines[i].issuedGrams) &&
              saved.data.lines[i].receivedGrams === number(line.receivedGrams),
          ) ||
          !materials.every(
            (line, i) =>
              saved.data.materials[i].issuedQuantity ===
                materialSum(
                  line.issuedQuantity,
                  payload.materials[i].issuedQuantity,
                ) &&
              saved.data.materials[i].receivedQuantity ===
                number(line.receivedQuantity),
          ))
      )
        throw invalidResponse();
      if (
        step === "receive" &&
        (saved.status !== (hasShortage ? "partial" : "received") ||
          saved.assigneeId !==
            (hasShortage
              ? data.warehouseManagerId
              : data.productionManagerId) ||
          saved.data.receiptNotes !== trimmedNotes ||
          saved.data.receivedBy !== user?.id ||
          !saved.data.receivedAt ||
          saved.data.receiveSignature !== signature ||
          saved.data.responseCount !== data.responseCount ||
          saved.data.receivedResponseCount !== data.responseCount ||
          !lines.every(
            (line, i) =>
              saved.data.lines[i].receivedGrams === number(line.issuedGrams) &&
              saved.data.lines[i].issuedGrams === number(line.issuedGrams),
          ) ||
          !materials.every(
            (line, i) =>
              saved.data.materials[i].receivedQuantity ===
                number(line.issuedQuantity) &&
              saved.data.materials[i].issuedQuantity ===
                number(line.issuedQuantity),
          ))
      )
        throw invalidResponse();
      setStep("");
      setNotes("");
      setSignature("");
      setQuantities(lines.map(() => ""));
      setMaterialQuantities(materials.map(() => ""));
      setShortageDate("");
      setShortageTime("");
    });
  return (
    <Card title={`طلب خيوط الإنتاج والمواد الخام — ${record.reference}`}>
      <View style={styles.panel} testID={`materials-card-${record.id}`}>
        <Header record={record} snapshot={snapshot} />
        <OrderIdentity
          record={
            order ||
            (data.orderNumber && data.orderDate
              ? {
                  ...record,
                  reference: data.orderNumber,
                  createdAt: data.orderDate,
                  data,
                }
              : undefined)
          }
        />
        {!order ? (
          <Text style={styles.text}>
            أمر الإنتاج: {data.orderNumber || "غير متاح ضمن صلاحيات العرض"} ·
            تاريخه: {time(data.orderDate)}
          </Text>
        ) : null}
        <Text style={styles.text}>
          مدير الإنتاج المعيّن: {productionName} · مدير المستودعات المعيّن:{" "}
          {warehouseName}
        </Text>
        <Text style={styles.text}>
          الحساب الحالي: {user?.name || "غير مسجل الدخول"} (#{user?.id ?? "—"})
          · مسؤول المتابعة الحالي:{" "}
          {snapshot.staff.find((person) => person.id === record.assigneeId)
            ?.name || "غير مسجل"}
        </Text>
        <Text style={styles.text}>
          ملاحظات الطلب والإجراءات:{" "}
          {data.requestNotes || "غير مسجلة في الطلب السابق"}
        </Text>
        <OrderEventSignature signature={data.signature} />
        {(data.attachments ?? []).map((file: OpData, i: number) => (
          <View key={file.key || i} style={styles.group}>
            <Text style={styles.muted}>
              مرفق الطلب: {file.name || "ملف مرفق"}
            </Text>
            {String(file.mime || "").startsWith("image/") ||
            /\.(png|jpe?g|webp)$/i.test(file.name || "") ? (
              <ProductImage value={file.key} />
            ) : null}
            <Button
              title={`فتح مرفق الطلب ${i + 1}`}
              secondary
              disabled={action.disabled}
              onPress={() => {
                void action.perform(async () => {
                  if (
                    typeof file.key !== "string" ||
                    !file.key.startsWith("private/operations/")
                  )
                    throw new Error("المرفق يحتاج مفتاح ملف خاص معتمد");
                  await Linking.openURL(await openOperationsFile(file.key));
                }, "تم فتح المرفق الخاص.");
              }}
            />
          </View>
        ))}
        <Text style={styles.text}>
          إجمالي البنود: {lines.length + materials.length}
          {v2 ? ` / ${MAX_MATERIAL_REQUEST_LINES}` : " — سجل سابق محفوظ كاملًا"}
        </Text>
        <Terms />
        <Text style={styles.text}>
          وقت إرسال الطلب: {time(data.sentAt)} · الموعد الأساسي لتوفير المواد
          (من الخادم): {time(data.supplyDeadlineAt)}
        </Text>
        {data.shortageDueAt ? (
          <Text style={styles.text}>
            موعد توفير النواقص الموعود: {time(data.shortageDueAt)}
          </Text>
        ) : null}
        <Text style={styles.muted}>
          الجولات المرسلة: {number(data.responseCount)} · الجولات المستلمة:{" "}
          {number(data.receivedResponseCount)}
        </Text>
        {lines.length ? (
          <View style={styles.group}>
            <Text style={styles.title}>
              رصيد عهدة خيوط الإنتاج — الجرامات فقط
            </Text>
            <Text style={styles.text}>
              المستلم فعليًا: {custodyText(custody.receivedGrams)} جم ·
              المستهلك: {custodyText(custody.consumedGrams)} جم · المتبقي:{" "}
              {custodyText(custody.remainingGrams)} جم
            </Text>
            <Text style={styles.muted}>
              عرض الرصيد لا ينشئ خصمًا أو استلامًا جديدًا، ولا يضم وحدات المواد
              الخام.
            </Text>
          </View>
        ) : null}
        {pendingResponse ? (
          <Notice
            text="بانتظار استلام مدير الإنتاج المعيّن للرد الحالي؛ لا يتاح صرف جديد حتى تأكيد استلام هذه الجولة."
            tone="warning"
          />
        ) : null}
        {!v2 ? (
          <Notice
            text="سجل سابق للقراءة: جميع البنود والمصروف والتوقيعات محفوظة دون اقتطاع أو ترحيل تلقائي."
            tone="warning"
          />
        ) : null}
        {lines.map((line, i) => (
          <View key={`y-${i}`} style={styles.group}>
            <Text style={styles.title}>
              خيط {i + 1}: {line.name} · رقم الصنف: {line.number}
            </Text>
            <Text style={styles.text}>
              اللون: {line.color} · رقم اللون: {line.colorNumber || "غير مسجل"}
            </Text>
            <Text style={styles.text}>
              المطلوب {number(line.grams)} جم · المصروف{" "}
              {number(line.issuedGrams)} جم · المستلم{" "}
              {number(line.receivedGrams)} جم · الناقص {remaining[i]} جم
            </Text>
            {step === "issue" && canIssue ? (
              <Field
                label={`كمية صرف الخيط ${i + 1} بالجرام`}
                keyboardType="decimal-pad"
                value={
                  mode === "full" ? String(remaining[i]) : (quantities[i] ?? "")
                }
                onChange={(value) => {
                  setMode("partial");
                  setQuantities((rows) =>
                    rows.map((row, index) => (index === i ? value : row)),
                  );
                }}
              />
            ) : null}
          </View>
        ))}
        {materials.map((line, i) => (
          <View key={`m-${i}`} style={styles.group}>
            <Text style={styles.title}>
              مادة خام {i + 1}: {line.name} · رقم الصنف: {line.number}
            </Text>
            <Text style={styles.text}>
              المطلوب {number(line.quantity)} {unitText(line)} · المصروف{" "}
              {number(line.issuedQuantity)} {unitText(line)} · المستلم{" "}
              {number(line.receivedQuantity)} {unitText(line)} · الناقص{" "}
              {remainingMaterials[i]} {unitText(line)}
            </Text>
            {step === "issue" && canIssue ? (
              <Field
                label={`كمية صرف المادة الخام ${i + 1}`}
                keyboardType="decimal-pad"
                value={
                  mode === "full"
                    ? String(remainingMaterials[i])
                    : (materialQuantities[i] ?? "")
                }
                onChange={(value) => {
                  setMode("partial");
                  setMaterialQuantities((rows) =>
                    rows.map((row, index) => (index === i ? value : row)),
                  );
                }}
              />
            ) : null}
          </View>
        ))}
        {purchases.map((purchase) => (
          <View key={purchase.id} style={styles.group}>
            <Text style={styles.title}>
              نموذج شراء النواقص — {purchase.reference}
            </Text>
            <Text style={styles.text}>
              {purchase.status === "pending"
                ? "بانتظار تأمين النواقص"
                : purchase.status}{" "}
              — نموذج مرتبط داخل النظام، وليس إثبات شراء خارجي أو اعتماد
              مشتريات.
            </Text>
            {(purchase.data.lines ?? []).map((line: OpData, i: number) => (
              <Text key={`y-${i}`} style={styles.text}>
                {line.name} · {line.number} · {line.color} · الناقص:{" "}
                {line.missingGrams ??
                  materialRemaining(line.grams, line.issuedGrams)}{" "}
                جم
              </Text>
            ))}
            {(purchase.data.materials ?? []).map((line: OpData, i: number) => (
              <Text key={`m-${i}`} style={styles.text}>
                {line.name} · {line.number} · الناقص:{" "}
                {line.missingQuantity ??
                  materialRemaining(line.quantity, line.issuedQuantity)}{" "}
                {unitText(line as MaterialLine)}
              </Text>
            ))}
            <Text style={styles.text}>
              مُعد نموذج الشراء: {purchase.data.preparedByName || "غير مسجل"} ·
              تاريخ الإعداد: {time(purchase.data.preparedAt)}
            </Text>
            <OrderEventSignature signature={purchase.data.signature} />
            <RecordPrint
              record={purchase}
              snapshot={snapshot}
              disabled={props.busy}
            />
          </View>
        ))}
        {data.warehouseReceivedAt ? (
          <View style={styles.group}>
            <Text style={styles.text}>
              استلام المستودع: {time(data.warehouseReceivedAt)} ·{" "}
              {data.warehouseReceivedByName || "غير مسجل"}
            </Text>
            <Text style={styles.text}>
              ملاحظات وإجراءات استلام المستودع: {data.warehouseReceiptNotes}
            </Text>
            <OrderEventSignature signature={data.warehouseReceiveSignature} />
          </View>
        ) : null}
        {data.respondedAt ? (
          <View style={styles.group}>
            <Text style={styles.text}>
              التجهيز والرد: {time(data.respondedAt)} ·{" "}
              {data.respondedByName || "غير مسجل"}
            </Text>
            <Text style={styles.text}>
              ملاحظات التجهيز والرد: {data.warehouseNotes}
            </Text>
            <OrderEventSignature signature={data.issueSignature} />
          </View>
        ) : null}
        {data.receivedAt ? (
          <View style={styles.group}>
            <Text style={styles.text}>
              استلام الإنتاج: {time(data.receivedAt)} ·{" "}
              {data.receivedByName || "غير مسجل"}
            </Text>
            <Text style={styles.text}>
              ملاحظات وإجراءات استلام الإنتاج: {data.receiptNotes}
            </Text>
            <OrderEventSignature signature={data.receiveSignature} />
          </View>
        ) : null}
        {!step ? (
          <Row>
            {canWarehouseReceive ? (
              <Button
                title="استلام طلب المواد"
                disabled={action.disabled}
                onPress={() =>
                  openStep("warehouseReceive", canWarehouseReceive)
                }
              />
            ) : null}
            {canIssue ? (
              <Button
                title="تجهيز طلب المواد"
                disabled={action.disabled}
                onPress={() => openStep("issue", canIssue)}
              />
            ) : null}
            {canReceive ? (
              <Button
                title="تم الاستلام"
                disabled={action.disabled}
                onPress={() => openStep("receive", canReceive)}
              />
            ) : null}
          </Row>
        ) : (
          <View style={styles.group}>
            <Text style={styles.title}>
              {step === "warehouseReceive"
                ? "استلام طلب المواد"
                : step === "issue"
                  ? "تجهيز طلب المواد والرد للإنتاج"
                  : "مراجعة استلام الإنتاج"}
            </Text>
            {step === "issue" ? (
              <>
                <Select
                  label="حالة توفر الطلب"
                  value={mode}
                  onChange={setMode}
                  options={[
                    { label: "متوفر كامل", value: "full" },
                    { label: "متوفر جزئي", value: "partial" },
                  ]}
                />
                {mode === "partial" ? (
                  <>
                    <Row>
                      <DateField
                        label="تاريخ توفير النواقص"
                        defaultToToday={false}
                        value={shortageDate}
                        onChange={setShortageDate}
                      />
                      <TimeField
                        label="وقت توفير النواقص"
                        value={shortageTime}
                        onChange={setShortageTime}
                      />
                    </Row>
                    <Text style={styles.muted}>
                      الموعد بتوقيت الرياض. يمكن تحديد المتاح بصفر عند عدم توفر
                      أي بند، مع موعد وملاحظات تأمين النواقص.
                    </Text>
                  </>
                ) : (
                  <Text style={styles.muted}>
                    متوفر كامل: سيصرف كل المتبقي المعروض لكل بند بوحدته، دون جمع
                    الوحدات المختلفة.
                  </Text>
                )}
              </>
            ) : null}
            <Field
              label={notesLabel}
              value={notes}
              onChange={setNotes}
              multiline
            />
            <Text style={styles.muted}>
              {notes.length} / 4000 حرف — إلزامي. الموقّع: {user?.name} (#
              {user?.id}). راجع الكميات والناقص والموعد أعلاه قبل التوقيع.
            </Text>
            <Signature value={signature} onChange={setSignature} />
            <Row>
              <Button
                title={
                  step === "warehouseReceive"
                    ? "تأكيد استلام المستودع"
                    : step === "issue"
                      ? "تأكيد التجهيز وإرسال الرد للإنتاج"
                      : "تأكيد استلام الإنتاج وحفظ الملاحظات"
                }
                disabled={action.disabled}
                onPress={() => void confirm()}
              />
              <Button
                title="السابق"
                secondary
                disabled={action.disabled}
                onPress={() => setStep("")}
              />
            </Row>
          </View>
        )}
        {action.notices}
        <View style={styles.group}>
          <Text style={styles.title}>سجل أحداث طلب المواد وجولاته</Text>
          {snapshot.events
            .filter((event) => event.recordId === record.id)
            .sort((a, b) => a.at.localeCompare(b.at) || a.version - b.version)
            .map((event) => (
              <View key={event.id} style={styles.group}>
                <Text style={styles.text}>
                  {eventLabels[event.action] || event.action} · {time(event.at)}{" "}
                  · {event.actorName} · الإصدار {event.version}
                </Text>
                <Text style={styles.text}>
                  الملاحظات والإجراءات:{" "}
                  {event.action === "yarn.consume"
                    ? "خصم آلي موثق مع حفظ إنهاء الدفعة؛ ليس صرف مستودع جديدًا"
                    : event.action === "yarn.submit" ||
                        event.action === "yarn.save" ||
                        event.action === "yarn.send"
                      ? event.snapshot.requestNotes || event.snapshot.notes
                      : event.action === "yarn.warehouseReceive"
                        ? event.snapshot.warehouseReceiptNotes ||
                          event.snapshot.notes
                        : event.action === "yarn.issue"
                          ? event.snapshot.warehouseNotes ||
                            event.snapshot.notes
                          : event.snapshot.receiptNotes ||
                            event.snapshot.notes ||
                            "غير مسجلة"}
                </Text>
                {event.action === "yarn.consume"
                  ? Object.entries(
                      history.find((entry) => entry.eventId === event.id)
                        ?.values ?? {},
                    )
                      .filter(
                        ([label, value]) =>
                          value != null &&
                          (label.includes("العهدة") ||
                            label.includes("دفعة") ||
                            label.includes("الدفعة")),
                      )
                      .map(([label, value]) => (
                        <Text key={label} style={styles.text}>
                          {label}: {value}
                        </Text>
                      ))
                  : null}
                {event.snapshot.shortageDueAt ? (
                  <Text style={styles.text}>
                    موعد النواقص لهذه الجولة:{" "}
                    {time(event.snapshot.shortageDueAt)}
                  </Text>
                ) : null}
                {(event.action === "yarn.consume"
                  ? []
                  : (event.snapshot.lines ?? [])
                ).map((line: YarnLine, i: number) => (
                  <Text key={`y-${i}`} style={styles.muted}>
                    {line.name} · {line.number} · {line.color} · رقم اللون{" "}
                    {line.colorNumber || "غير مسجل"} · المطلوب{" "}
                    {number(line.grams)} جم · المصروف {number(line.issuedGrams)}{" "}
                    جم · المستلم {number(line.receivedGrams)} جم
                  </Text>
                ))}
                {(event.action === "yarn.consume"
                  ? []
                  : (event.snapshot.materials ?? [])
                ).map((line: MaterialLine, i: number) => (
                  <Text key={`m-${i}`} style={styles.muted}>
                    {line.name} · {line.number} · المطلوب{" "}
                    {number(line.quantity)} {unitText(line)} · المصروف{" "}
                    {number(line.issuedQuantity)} {unitText(line)} · المستلم{" "}
                    {number(line.receivedQuantity)} {unitText(line)}
                  </Text>
                ))}
                {history
                  .find((entry) => entry.eventId === event.id)
                  ?.lines.map((line, index) => (
                    <Text key={`delta-${index}`} style={styles.text}>
                      {line.name} · مصروف هذه الجولة: {line.issueDelta}{" "}
                      {line.unit} · مستلم هذه الجولة: {line.receiveDelta}{" "}
                      {line.unit}
                    </Text>
                  ))}
                <OrderEventSignature signature={event.signature} />
              </View>
            ))}
        </View>
        <RecordPrint
          record={record}
          snapshot={snapshot}
          disabled={props.busy}
        />
      </View>
    </Card>
  );
}
