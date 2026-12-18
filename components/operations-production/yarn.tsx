import React, { useState } from "react";
import { Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useAuth } from "../../lib/auth-context";
import { operationDepartment } from "../../shared/operations-engine";
import { OrderDetails } from "./order-details";
import type { OpRecord } from "../../shared/operations-model";
import { orderReceiptIsCurrent } from "../../shared/operations-order-receipt";
import { canManageProducts } from "./product-catalog";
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
  Header,
  number,
  PanelProps,
  RecordPrint,
  requireSignature,
  requireText,
  styles,
  time,
  useAction,
} from "./common";
type YarnLine = {
  name: string;
  number: string;
  color: string;
  grams: number;
  issuedGrams: number;
};
const emptyLine = (): YarnLine => ({
  name: "",
  number: "",
  color: "",
  grams: 0,
  issuedGrams: 0,
});
export function YarnForm(
  props: PanelProps & {
    record?: OpRecord;
    close?: () => void;
    initialOrderId?: string;
  },
) {
  const { record, snapshot } = props;
  const [lines, setLines] = useState<YarnLine[]>(
    () =>
      record?.data.lines?.map((line: YarnLine) => ({ ...line })) ?? [
        emptyLine(),
      ],
  );
  const [orderId, setOrderId] = useState(
    record?.data.productionOrderId ?? props.initialOrderId ?? "",
  );
  const [signature, setSignature] = useState("");
  const [attachments, setAttachments] = useState<any[]>(
    record?.data.attachments ?? [],
  );
  const action = useAction(props.run, props.busy);
  const update = (index: number, field: keyof YarnLine, value: string) =>
    setLines((previous) =>
      previous.map((line, i) =>
        i === index
          ? { ...line, [field]: field === "grams" ? Number(value) : value }
          : line,
      ),
    );
  const save = () =>
    action.perform(async () => {
      requireSignature(signature);
      if (!lines.length) throw new Error("أضف بند خيوط واحدًا على الأقل");
      lines.forEach((line, index) => {
        requireText(line.name, `الصنف في البند ${index + 1}`);
        requireText(line.number, `رقم الخيط في البند ${index + 1}`);
        requireText(line.color, `لون الخيط في البند ${index + 1}`);
        if (!Number.isFinite(line.grams) || line.grams <= 0)
          throw new Error(`كمية البند ${index + 1} يجب أن تكون أكبر من صفر`);
      });
      if (orderId && !record) {
        const order = snapshot.records.find(
          (item) => item.id === orderId && item.kind === "production_order",
        );
        if (!order || order.status !== "sent" || !orderReceiptIsCurrent(order))
          throw new Error(
            "استلم الإرسال الحالي لأمر الإنتاج بالتوقيع قبل طلب المواد الخام",
          );
      }
      await action.issue(
        "yarn.save",
        {
          lines,
          productionOrderId: orderId || undefined,
          signature,
          attachments,
        },
        record,
      );
      if (!record) {
        setLines([emptyLine()]);
        setSignature("");
        setAttachments([]);
      }
      props.close?.();
    });
  return (
    <View style={styles.panel}>
      {action.notices}
      <Select
        label="أمر الإنتاج المرتبط"
        value={orderId}
        onChange={setOrderId}
        options={[
          { label: "بدون ربط", value: "" },
          ...snapshot.records
            .filter(
              (item) =>
                item.kind === "production_order" &&
                (item.id === record?.data.productionOrderId ||
                  (item.status === "sent" && orderReceiptIsCurrent(item))),
            )
            .map((item) => ({
              label: `${item.reference} · ${item.data.name}`,
              value: item.id,
            })),
        ]}
      />
      {lines.map((line, index) => (
        <View key={index} style={styles.group}>
          <Text style={styles.title}>بند {index + 1}</Text>
          <Row>
            <Field
              label="الصنف"
              value={line.name}
              onChange={(value) => update(index, "name", value)}
            />
            <Field
              label="رقم الخيط"
              value={line.number}
              onChange={(value) => update(index, "number", value)}
            />
            <Field
              label="اللون"
              value={line.color}
              onChange={(value) => update(index, "color", value)}
            />
            <Field
              label="الكمية المطلوبة بالجرام"
              value={String(line.grams || "")}
              keyboardType="decimal-pad"
              onChange={(value) => update(index, "grams", value)}
            />
          </Row>
          <Button
            title="حذف البند"
            danger
            secondary
            disabled={
              action.disabled || lines.length === 1 || line.issuedGrams > 0
            }
            onPress={() =>
              setLines((previous) => previous.filter((_, i) => i !== index))
            }
          />
        </View>
      ))}
      <Button
        title="إضافة بند خيوط"
        secondary
        disabled={action.disabled}
        onPress={() => setLines((previous) => [...previous, emptyLine()])}
      />
      <Signature value={signature} onChange={setSignature} />
      <Attachments value={attachments} onChange={setAttachments} />
      <Row>
        <Button
          title="حفظ طلب الخيوط"
          disabled={action.disabled}
          onPress={() => void save()}
        />
        {props.close ? (
          <Button
            title="إلغاء"
            secondary
            disabled={action.disabled}
            onPress={props.close}
          />
        ) : null}
      </Row>
      <Text style={styles.muted}>
        الإرسال من بطاقة الطلب المحفوظ؛ الصرف والاستلام مع توثيق منفصل من
        الخادم.
      </Text>
    </View>
  );
}
function YarnCard(props: PanelProps & { record: OpRecord }) {
  const { record, snapshot } = props;
  const lines: YarnLine[] = record.data.lines ?? [];
  const [editing, setEditing] = useState(false);
  const [signature, setSignature] = useState("");
  const [mode, setMode] = useState("partial");
  const [issue, setIssue] = useState<string[]>(() => lines.map(() => ""));
  const action = useAction(props.run, props.busy);
  const shortages = lines.map((line) =>
    Math.max(0, number(line.grams) - number(line.issuedGrams)),
  );
  const purchases = snapshot.records.filter(
    (item) =>
      item.kind === "purchase_request" &&
      (item.data.yarnRequestId === record.id ||
        item.data.sourceId === record.id),
  );
  const act = (name: string) =>
    action.perform(async () => {
      requireSignature(signature);
      if (name === "yarn.issue") {
        const selected = lines.map((line, index) => {
          const grams =
            mode === "full" ? shortages[index] : Number(issue[index] || 0);
          if (!Number.isFinite(grams) || grams < 0 || grams > shortages[index])
            throw new Error(
              `كمية صرف البند ${index + 1} تتجاوز الرصيد المطلوب أو غير صالحة`,
            );
          return { ...line, index, issuedGrams: grams };
        });
        if (!selected.some((line) => line.issuedGrams > 0))
          throw new Error("حدد كمية موجبة للصرف");
        await action.issue(name, { lines: selected, mode, signature }, record);
        setIssue(lines.map(() => ""));
      } else await action.issue(name, { signature }, record);
      setSignature("");
    });
  return (
    <Card title={`عهدة الخيوط ${record.reference}`}>
      <Header record={record} snapshot={snapshot} />
      {action.notices}
      {editing ? (
        <YarnForm
          key={`${record.id}:${record.version}`}
          {...props}
          close={() => setEditing(false)}
        />
      ) : (
        <>
          {lines.map((line, index) => (
            <View key={index} style={styles.group}>
              <Text style={styles.text}>
                {index + 1}. {line.name} · رقم {line.number} · {line.color}
              </Text>
              <Text style={styles.text}>
                مطلوب {number(line.grams)} جم · مصروف {number(line.issuedGrams)}{" "}
                جم · ناقص {shortages[index]} جم
              </Text>
              {shortages[index] > 0 &&
              ["sent", "partial"].includes(record.status) ? (
                <Field
                  label="كمية الصرف الآن بالجرام"
                  keyboardType="decimal-pad"
                  value={
                    mode === "full"
                      ? String(shortages[index])
                      : (issue[index] ?? "")
                  }
                  onChange={(value) => {
                    setMode("partial");
                    setIssue((previous) =>
                      previous.map((item, i) => (i === index ? value : item)),
                    );
                  }}
                />
              ) : null}
            </View>
          ))}
          {shortages.some((value) => value > 0) ? (
            <Notice
              text="النواقص يحسبها الخادم ويربطها بطلب شراء عند الصرف؛ لا يتم إنشاء شراء أو مخزون افتراضي من الواجهة."
              tone="warning"
            />
          ) : null}
          {purchases.map((item) => (
            <View key={item.id} style={styles.group}>
              <Text style={styles.text}>
                طلب شراء النواقص: {item.reference} · {item.status}
              </Text>
              {(item.data.lines ?? []).map(
                (line: YarnLine & { missingGrams?: number }, i: number) => (
                  <Text key={i} style={styles.muted}>
                    {line.name} · {line.number} · {line.color} · ناقص{" "}
                    {line.missingGrams ??
                      Math.max(
                        0,
                        number(line.grams) - number(line.issuedGrams),
                      )}{" "}
                    جم
                  </Text>
                ),
              )}
            </View>
          ))}
          {record.data.receivedAt ? (
            <Text style={styles.text}>
              آخر استلام إنتاج: {time(record.data.receivedAt)} · إجمالي المستلم{" "}
              {number(record.data.receivedGrams)} جم
            </Text>
          ) : null}
          {record.status !== "received" ? (
            <>
              <Select
                label="نمط صرف المستودع"
                value={mode}
                onChange={setMode}
                options={[
                  { label: "صرف جزئي حسب الكميات المحددة", value: "partial" },
                  { label: "صرف كامل المتبقي", value: "full" },
                ]}
              />
              <Signature value={signature} onChange={setSignature} />
              <Row>
                {record.status === "draft" ? (
                  <Button
                    title="تعديل الطلب"
                    secondary
                    disabled={action.disabled}
                    onPress={() => setEditing(true)}
                  />
                ) : null}
                <Button
                  title={
                    record.status === "draft"
                      ? "إرسال للمستودع"
                      : "إعادة إرسال للمستودع"
                  }
                  disabled={
                    action.disabled ||
                    !["draft", "sent"].includes(record.status)
                  }
                  onPress={() => void act("yarn.send")}
                />
                <Button
                  title="اعتماد صرف المستودع"
                  disabled={
                    action.disabled ||
                    !["sent", "partial"].includes(record.status) ||
                    !shortages.some((value) => value > 0)
                  }
                  onPress={() => void act("yarn.issue")}
                />
                <Button
                  title="تأكيد استلام الإنتاج"
                  disabled={
                    action.disabled ||
                    !["partial", "issued"].includes(record.status) ||
                    lines.reduce(
                      (sum, line) => sum + number(line.issuedGrams),
                      0,
                    ) <= number(record.data.receivedGrams)
                  }
                  onPress={() => void act("yarn.receive")}
                />
              </Row>
            </>
          ) : null}
        </>
      )}
      <RecordPrint record={record} snapshot={snapshot} disabled={props.busy} />
    </Card>
  );
}

function ProductionOrderInboxCard(
  props: PanelProps & {
    record: OpRecord;
    requestMaterials: () => void;
  },
) {
  const { record } = props;
  const router = useRouter();
  const { user } = useAuth();
  const [receiving, setReceiving] = useState(false);
  const [signature, setSignature] = useState("");
  const assigned = !!user && record.assigneeId === user.id;
  const canReceive = assigned && canManageProducts(user);
  const canExecute =
    !!user &&
    user.isActive !== 0 &&
    (user.role === "admin" || operationDepartment(user) === "production");
  const received = orderReceiptIsCurrent(record);
  const action = useAction(async (command) => {
    const result = await props.run(command);
    if (!result) throw new Error("تعذر تأكيد الاستلام؛ احتُفظ بالتوقيع");
    return result;
  }, props.busy);
  const receive = () =>
    action.perform(async () => {
      if (!canReceive)
        throw new Error(
          "الاستلام لمدير أو مشرف الإنتاج النشط المعيّن أو الأدمن المعيّن فقط",
        );
      if (record.status !== "sent" || received)
        throw new Error("الإرسال الحالي مستلم أو لم يعد متاحًا؛ حدّث البيانات");
      requireSignature(signature);
      const result = await action.issue("order.receive", { signature }, record);
      if (
        !result?.record ||
        result.record.status !== "sent" ||
        !orderReceiptIsCurrent(result.record)
      )
        throw new Error(
          "تعذر تأكيد استلام الإرسال الحالي؛ حدّث البيانات قبل التنفيذ",
        );
      setReceiving(false);
      setSignature("");
    }, "تم استلام أمر الإنتاج بالتوقيع؛ أصبح التنفيذ وطلب المواد الاختياري متاحين.");
  const executable =
    received && canExecute && record.status === "sent" && !action.disabled;
  return (
    <Card title={`أمر محوّل للإنتاج — ${record.reference}`}>
      {action.notices}
      <OrderDetails record={record} snapshot={props.snapshot} />
      <Text style={styles.text}>
        استلام أمر الإنتاج:{" "}
        {received
          ? `مستلم · ${record.data.receivedByName || record.data.receivedBy} · ${time(record.data.receivedAt)}`
          : "مرسل — بانتظار استلام الإرسال الحالي بالتوقيع"}
      </Text>
      {!received ? (
        <>
          <Notice
            text={
              canReceive
                ? "افتح نموذج استلام أمر الإنتاج ووقّع لتأكيد استلامه. عرض الأمر أو فتح الصندوق لا يعني استلامه؛ التعديل أو إعادة الإرسال يتطلب استلامًا جديدًا."
                : "استلام الأمر متاح للمستلم المعيّن فقط: مدير الإنتاج أو مشرف الإنتاج النشط أو الأدمن المعيّن."
            }
            tone="warning"
          />
          <Button
            title={
              receiving ? "إلغاء استلام أمر الإنتاج" : "استلام أمر الإنتاج"
            }
            disabled={action.disabled || !canReceive}
            onPress={() => {
              if (canReceive && !action.disabled) setReceiving(!receiving);
            }}
          />
          {receiving && canReceive ? (
            <View style={styles.group}>
              <Text style={styles.title}>
                توقيع استلام أمر الإنتاج — {record.reference}
              </Text>
              <Signature value={signature} onChange={setSignature} />
              <Button
                title="تأكيد استلام أمر الإنتاج"
                disabled={action.disabled}
                onPress={() => receive()}
              />
            </View>
          ) : null}
        </>
      ) : null}
      <Row>
        <Button
          title={`تنفيذ الأمر ${record.reference}`}
          disabled={!executable}
          onPress={() => {
            if (executable)
              router.push(
                `/operations/production?orderId=${encodeURIComponent(record.id)}` as any,
              );
          }}
        />
        <Button
          title={`طلب مواد خام للأمر ${record.reference}`}
          secondary
          disabled={!executable}
          onPress={() => {
            if (executable) props.requestMaterials();
          }}
        />
      </Row>
      <RecordPrint
        record={record}
        snapshot={props.snapshot}
        disabled={props.busy}
      />
    </Card>
  );
}

export function YarnPanel(props: PanelProps) {
  const [open, setOpen] = useState(false);
  const [orderId, setOrderId] = useState("");
  const { user } = useAuth();
  const canProduce =
    !!user &&
    user.isActive !== 0 &&
    (user.role === "admin" || operationDepartment(user) === "production");
  const orders = props.snapshot.records.filter(
    (record) => record.kind === "production_order" && record.status === "sent",
  );
  const requests = props.snapshot.records
    .filter((record) => record.kind === "yarn_request")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <View style={styles.panel}>
      <Notice text="الأمر يرسل لمدير الإنتاج؛ يلزم استلام أمر الإنتاج بالتوقيع أولًا. بعد الاستلام يبدأ التنفيذ مباشرة أو يطلب مواد خام من المستودع عند الحاجة فقط. طلب المواد لا يعني صرفها أو استلامها." />
      {orders.map((order) => (
        <ProductionOrderInboxCard
          key={`${order.id}:${order.version}`}
          {...props}
          record={order}
          requestMaterials={() => {
            setOrderId(order.id);
            setOpen(true);
          }}
        />
      ))}
      <Button
        title={open ? "إخفاء طلب الخيوط" : "طلب خيوط جديد"}
        onPress={() => {
          setOrderId("");
          setOpen(!open);
        }}
        disabled={props.busy || !canProduce}
      />
      {open ? (
        <Card title="طلب خيوط للإنتاج">
          <YarnForm
            key={orderId || "unlinked"}
            {...props}
            initialOrderId={orderId}
            close={() => setOpen(false)}
          />
        </Card>
      ) : null}
      {!requests.length ? (
        <Empty text="لا توجد عهد خيوط ضمن صلاحياتك." />
      ) : (
        requests.map((record) => (
          <YarnCard
            key={`${record.id}:${record.version}`}
            {...props}
            record={record}
          />
        ))
      )}
    </View>
  );
}
