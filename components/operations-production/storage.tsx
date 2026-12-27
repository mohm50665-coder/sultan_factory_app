import React, { useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord } from "../../shared/operations-model";
import { pairsText } from "../../shared/operations-model";
import { productionOrderIdentity } from "../../shared/operations-order-tracking";
import {
  barcodeSvg,
  Button,
  Field,
  Notice,
  printHtml,
  Row,
  Select,
  Signature,
} from "../operations-ui";
import {
  number,
  PanelProps,
  requireSignature,
  styles,
  time,
  useAction,
} from "./common";
const escape = (value: unknown) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
function labelsHtml(labels: OpRecord[], records: OpRecord[]) {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>ملصقات مصنع السلطان</title><style>@page{size:A4;margin:8mm}body{font:12px Arial;direction:rtl;color:#111}.grid{display:flex;flex-wrap:wrap;gap:3mm}.label{width:88mm;min-height:42mm;box-sizing:border-box;border:1px solid #222;padding:3mm;break-inside:avoid;text-align:center}.label p{margin:2mm 0;font-size:11px}.label svg{width:100%;height:18mm}h2{margin:0;font-size:14px}</style></head><body><div class="grid">${labels
    .map((label) => {
      const data = label.data;
      const identity = productionOrderIdentity(records, label);
      const tracking = identity
        ? `<p>رقم الطلب: ${escape(identity.orderNumber)}</p><p>تاريخ الطلب: ${escape(time(identity.orderDate))}</p>`
        : "";
      const value = String(
        data.labelBarcode || data.labelId || data.barcode || "",
      );
      if (!value) throw new Error("الملصق لا يحتوي باركودًا محفوظًا");
      return `<section class="label"><h2>مصنع السلطان · ${escape(data.name)}</h2><p>${escape(label.reference)} · ${escape(data.size)} · ${escape(data.color)}</p>${tracking}${barcodeSvg(value)}<p dir="ltr">${escape(value)}</p><p>العبوة: ${escape(data.packPairs)} أزواج · النخب: ${data.grade === "first" ? "أول" : "ثانٍ"}</p><p>السعر شامل الضريبة: ${escape(Number(data.price).toFixed(2))} ر.س</p><p>تتبع المنتج: ${escape(data.barcode)}</p></section>`;
    })
    .join("")}</div></body></html>`;
}
export function Storage(props: PanelProps & { record: OpRecord }) {
  const { record, snapshot } = props;
  const [pack, setPack] = useState("12");
  const [grade, setGrade] = useState("first");
  const [price, setPrice] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [attached, setAttached] = useState(false);
  const [signature, setSignature] = useState("");
  const [bulkConfirmation, setBulkConfirmation] = useState("");
  const action = useAction(props.run, props.busy);
  const labels = snapshot.records.filter(
    (item) => item.kind === "label" && item.data.stageId === record.id,
  );
  const untransferred = labels.filter((label) => label.status === "created");
  const selectedLabels = untransferred.filter((label) =>
    selected.includes(label.id),
  );
  const reserved = (value: string) =>
    untransferred
      .filter((label) => label.data.grade === value)
      .reduce((sum, label) => sum + number(label.data.packPairs), 0);
  const availableFirst =
    number(record.data.remainingFirstPairs) - reserved("first");
  const availableSecond =
    number(record.data.remainingSecondPairs) - reserved("second");
  const fullPacks = Math.floor(
    Math.max(0, grade === "first" ? availableFirst : availableSecond) /
      Number(pack),
  );
  const confirmation = JSON.stringify({
    grade,
    pack,
    price,
    fullPacks,
    version: record.version,
  });
  const create = (all = false) =>
    action.perform(async () => {
      if (!price.trim() || !Number.isFinite(Number(price)) || Number(price) < 0)
        throw new Error("أدخل سعر العبوة شامل الضريبة؛ الصفر مقبول");
      if (![12, 6, 3].includes(Number(pack)))
        throw new Error("حجم العبوة 12 أو 6 أو 3 فقط");
      if ((grade === "first" ? availableFirst : availableSecond) < Number(pack))
        throw new Error("الرصيد غير المعبأ لا يكفي للعبوة المختارة");
      if (all && bulkConfirmation !== confirmation)
        throw new Error("أكد عدد العبوات وسعرها قبل الإنشاء الجماعي");
      if (all && fullPacks > 1000)
        throw new Error(
          "الخادم يسمح حتى 1000 ملصق في الأمر الواحد. الكمية الكاملة تتجاوز الحد؛ يلزم تقسيمها بأمر تعبئة معتمد",
        );
      await action.issue(
        "label.create",
        {
          packPairs: Number(pack),
          price: Number(price),
          grade,
          ...(all ? { count: fullPacks } : {}),
        },
        record,
      );
      setAttached(false);
      setBulkConfirmation("");
    }, "حُفظت الملصقات المطلوبة بأمر واحد؛ لم تُضف حركة مخزون.");
  const print = (chosen: OpRecord[]) =>
    action.perform(async () => {
      if (!chosen.length) throw new Error("اختر ملصقًا محفوظًا للطباعة");
      const html = labelsHtml(chosen, snapshot.records);
      // label.print is explicitly supported by the shared architecture/engine and never moves stock.
      // Log each print against the label's real version; no synthetic label or stock is generated.
      for (const label of chosen) await action.issue("label.print", {}, label);
      await printHtml(html);
    }, "تم فتح الملصقات للطباعة. الطباعة وإعادتها لا تغير المخزون.");
  const transfer = () =>
    action.perform(async () => {
      requireSignature(signature);
      if (!attached) throw new Error("أكد تركيب الملصقات فعليًا قبل التحويل");
      if (!selectedLabels.length)
        throw new Error("حدد الملصقات غير المحوّلة المراد إضافتها للمخزون");
      await action.issue(
        "stock.transfer",
        {
          signature,
          labelsAttached: true,
          labelIds: selectedLabels.map((label) => label.id),
        },
        record,
      );
      setSelected([]);
      setAttached(false);
      setSignature("");
    }, "حُوّلت العبوات المختارة للمخزون مرة واحدة من الخادم؛ بقيت الأزواج غير المعبأة في التخزين.");
  const canAct =
    !!record.data.receivedAt && ["received", "partial"].includes(record.status);
  return (
    <View style={styles.panel}>
      <Text style={styles.title}>تعبئة التخزين وملصقات الأسعار</Text>
      <Text style={styles.text}>
        غير معبأ — أول: {pairsText(Math.max(0, availableFirst))} · ثانٍ:{" "}
        {pairsText(Math.max(0, availableSecond))}
      </Text>
      <Text style={styles.muted}>
        محجوز بملصقات لم تُحوّل: أول {reserved("first")} زوج · ثانٍ{" "}
        {reserved("second")} زوج
      </Text>
      <Row>
        <Select
          label="حجم العبوة بالأزواج"
          value={pack}
          onChange={setPack}
          options={[
            { label: "12 زوجًا", value: "12" },
            { label: "6 أزواج", value: "6" },
            { label: "3 أزواج", value: "3" },
          ]}
        />
        <Select
          label="النخب"
          value={grade}
          onChange={setGrade}
          options={[
            { label: "أول", value: "first" },
            { label: "ثانٍ", value: "second" },
          ]}
        />
        <Field
          label="سعر العبوة شامل الضريبة (ر.س)"
          value={price}
          onChange={setPrice}
          keyboardType="decimal-pad"
        />
        <Button
          title="إنشاء ملصق محفوظ للعبوة"
          disabled={action.disabled || !canAct}
          onPress={() => void create()}
        />
      </Row>
      <Text style={styles.muted}>
        بالاختيار الحالي:{" "}
        {Math.floor(
          Math.max(0, grade === "first" ? availableFirst : availableSecond) /
            Number(pack),
        )}{" "}
        عبوات كاملة ممكنة، وباقي{" "}
        {Math.max(0, grade === "first" ? availableFirst : availableSecond) %
          Number(pack)}{" "}
        أزواج. يمكن إنشاء ملصقات كل العبوات الكاملة دفعة واحدة دون نقل المخزون.
      </Text>
      <Row>
        <Button
          title={
            bulkConfirmation === confirmation
              ? "أُكد العدد والسعر — إلغاء التأكيد"
              : `أؤكد إنشاء ${fullPacks} ملصقات × ${pack} أزواج — ${grade === "first" ? "أول" : "ثانٍ"} — سعر العبوة ${price || "غير مدخل"} ر.س شامل الضريبة`
          }
          secondary
          disabled={action.disabled || !canAct || !fullPacks || !price.trim()}
          onPress={() =>
            setBulkConfirmation(
              bulkConfirmation === confirmation ? "" : confirmation,
            )
          }
        />
        <Button
          title={`إنشاء ملصقات جميع العبوات الكاملة (${fullPacks})`}
          disabled={
            action.disabled ||
            !canAct ||
            !fullPacks ||
            bulkConfirmation !== confirmation
          }
          onPress={() => void create(true)}
        />
      </Row>
      {!labels.length ? (
        <Notice text="لا توجد ملصقات محفوظة لهذه العهدة بعد." />
      ) : (
        labels.map((label) => {
          const labelIdentity = productionOrderIdentity(
            snapshot.records,
            label,
          );
          return (
            <View key={label.id} style={styles.group}>
              <Text style={styles.text}>
                {label.reference} · {label.data.packPairs} أزواج ·{" "}
                {label.data.grade === "first" ? "أول" : "ثانٍ"} ·{" "}
                {number(label.data.price).toFixed(2)} ر.س شامل الضريبة
              </Text>
              {labelIdentity ? (
                <>
                  <Text style={styles.text} selectable>
                    رقم الطلب: {labelIdentity.orderNumber}
                  </Text>
                  <Text style={styles.muted}>
                    تاريخ الطلب: {time(labelIdentity.orderDate)}
                  </Text>
                </>
              ) : null}
              <Text selectable style={styles.muted}>
                {label.data.labelBarcode ||
                  label.data.labelId ||
                  label.data.barcode}{" "}
                · طُبع {number(label.data.printCount)} مرة ·{" "}
                {label.status === "transferred"
                  ? `محول للمخزون ${time(label.data.transferredAt)}`
                  : "لم يُحوّل للمخزون"}
              </Text>
              <Row>
                {label.status === "created" ? (
                  <Button
                    title={
                      selected.includes(label.id)
                        ? "إلغاء تحديد العبوة"
                        : "تحديد العبوة للتحويل"
                    }
                    secondary
                    disabled={action.disabled}
                    onPress={() => {
                      setSelected((previous) =>
                        previous.includes(label.id)
                          ? previous.filter((id) => id !== label.id)
                          : [...previous, label.id],
                      );
                      setAttached(false);
                    }}
                  />
                ) : null}
                <Button
                  title={
                    number(label.data.printCount) > 0
                      ? "إعادة طباعة الملصق"
                      : "طباعة الملصق"
                  }
                  secondary
                  disabled={action.disabled}
                  onPress={() => void print([label])}
                />
              </Row>
            </View>
          );
        })
      )}
      <Row>
        <Button
          title="طباعة جميع الملصقات المحفوظة"
          secondary
          disabled={action.disabled || !labels.length}
          onPress={() => void print(labels)}
        />
        <Button
          title={
            selectedLabels.length === untransferred.length &&
            untransferred.length
              ? "إلغاء تحديد جميع العبوات"
              : "تحديد جميع العبوات غير المحولة"
          }
          secondary
          disabled={action.disabled || !canAct || !untransferred.length}
          onPress={() => {
            setSelected(
              selectedLabels.length === untransferred.length
                ? []
                : untransferred.map((label) => label.id),
            );
            setAttached(false);
          }}
        />
      </Row>
      <Text style={styles.text}>
        المحدد للتحويل: {selectedLabels.length} عبوات،{" "}
        {selectedLabels.reduce(
          (sum, label) => sum + number(label.data.packPairs),
          0,
        )}{" "}
        أزواج.
      </Text>
      <Button
        title={
          attached
            ? "تم التأكيد: الملصقات مركّبة (اضغط لإلغاء التأكيد)"
            : "أؤكد تركيب الملصقات فعليًا على العبوات المحددة"
        }
        secondary
        disabled={action.disabled || !canAct || !selectedLabels.length}
        onPress={() => setAttached(!attached)}
      />
      <Signature value={signature} onChange={setSignature} />
      <Button
        title="التحويل النهائي للعبوات المحددة إلى المخزون"
        disabled={
          action.disabled || !canAct || !attached || !selectedLabels.length
        }
        onPress={() => void transfer()}
      />
      {action.notices}
      <Notice
        text="الطباعة وحدها ليست حركة مخزون. التحويل يضيف العبوات ذات الملصقات المركّبة مرة واحدة؛ البقايا لا تُختلق لها عبوات ولا تُخفى."
        tone="warning"
      />
    </View>
  );
}
