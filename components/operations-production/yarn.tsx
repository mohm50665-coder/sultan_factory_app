import React, { useState } from "react";
import { Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useAuth } from "../../lib/auth-context";
import { operationDepartment } from "../../shared/operations-engine";
import { OrderDetails } from "./order-details";
import type { OpRecord } from "../../shared/operations-model";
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
  props: PanelProps & { record?: OpRecord; close?: () => void; initialOrderId?: string },
) {
  const { record, snapshot } = props;
  const [lines, setLines] = useState<YarnLine[]>(
    () =>
      record?.data.lines?.map((line: YarnLine) => ({ ...line })) ?? [
        emptyLine(),
      ],
  );
  const [orderId, setOrderId] = useState(record?.data.productionOrderId ?? props.initialOrderId ?? "");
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
            .filter((item) => item.kind === "production_order")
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
      {record.data.productionOrderId ? (
        <Text style={styles.muted}>
          أمر الإنتاج:{" "}
          {snapshot.records.find(
            (item) => item.id === record.data.productionOrderId,
          )?.reference ?? record.data.productionOrderId}
        </Text>
      ) : null}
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
export function YarnPanel(props: PanelProps) {
  const [open, setOpen] = useState(false);
  const [orderId, setOrderId] = useState("");
  const router = useRouter();
  const { user } = useAuth();
  const canProduce = user?.role === "admin" || (user && operationDepartment(user) === "production");
  const orders = props.snapshot.records.filter(record => record.kind === "production_order" && record.status === "sent");
  const requests = props.snapshot.records
    .filter((record) => record.kind === "yarn_request")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <View style={styles.panel}>
      <Notice text="الأمر يرسل لمدير الإنتاج. يطلب مواد خام من المستودع عند الحاجة فقط؛ إذا لم يحتجها يحدد الأمر ويبدأ الإنتاج مباشرة. طلب المواد لا يعني صرفها أو استلامها." />
      {orders.map(order => <Card key={order.id} title={`أمر محوّل للإنتاج — ${order.reference}`}>
        <OrderDetails record={order} snapshot={props.snapshot} />
        <Row>
          <Button title={`تنفيذ الأمر ${order.reference}`} disabled={props.busy || !canProduce}
            onPress={() => router.push(`/operations/production?orderId=${encodeURIComponent(order.id)}` as any)} />
          <Button title={`طلب مواد خام للأمر ${order.reference}`} secondary disabled={props.busy || !canProduce}
            onPress={() => { setOrderId(order.id); setOpen(true); }} />
        </Row>
        <RecordPrint record={order} snapshot={props.snapshot} disabled={props.busy} />
      </Card>)}
      <Button
        title={open ? "إخفاء طلب الخيوط" : "طلب خيوط جديد"}
        onPress={() => { setOrderId(""); setOpen(!open); }}
        disabled={props.busy || !canProduce}
      />
      {open ? (
        <Card title="طلب خيوط للإنتاج">
          <YarnForm key={orderId || "unlinked"} {...props} initialOrderId={orderId} close={() => setOpen(false)} />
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
