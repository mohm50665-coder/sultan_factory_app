import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Pressable,
  StyleSheet,
  ScrollView,
  Modal,
  Platform,
  ActivityIndicator,
  Image,
  Linking,
  useWindowDimensions,
} from "react-native";
import {
  Text,
  TextInput,
  useDisplayLanguage,
} from "@/components/localized-text";
import { displayText, requestDisplayTexts } from "@/lib/i18n/display-store";
import { localizePrintHtml } from "@/lib/i18n/localized-print";
import { useLanguage } from "@/lib/language-context";
import { MaterialIcons } from "@expo/vector-icons";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import * as Print from "expo-print";
import bwipjs from "bwip-js";
import { SignaturePad } from "./signature-pad";
import {
  uploadOperationsFile,
  openOperationsFile,
} from "@/lib/operations-client";

export const palette = {
  primary: "#123D32",
  green: "#123D32",
  accent: "#B8944D",
  gold: "#B8944D",
  background: "#F4F6F4",
  surface: "#FFFFFF",
  text: "#172D25",
  muted: "#63746C",
  border: "#DDE5DF",
  danger: "#AA3434",
  success: "#237451",
};
export function Row({ children }: { children: React.ReactNode }) {
  const language = useDisplayLanguage();
  return (
    <View style={[s.row, { direction: language === "en" ? "ltr" : "rtl" }]}>
      {React.Children.map(children, (child) => {
        if (
          !React.isValidElement(child) ||
          ![Field, Select, Quantity].includes(child.type as any)
        )
          return child;
        const compact = Boolean((child.props as { compact?: boolean }).compact);
        return (
          <View
            style={{
              flexGrow: 1,
              flexBasis: compact ? 0 : child.type === Quantity ? 280 : 160,
              minWidth: compact ? 80 : 130,
              maxWidth: "100%",
            }}
          >
            {child}
          </View>
        );
      })}
    </View>
  );
}
export function Card({
  title,
  children,
  tone,
}: {
  title?: string;
  children: React.ReactNode;
  tone?: "success";
}) {
  return (
    <View
      style={[
        s.card,
        tone === "success" && {
          backgroundColor: "#EFF8F1",
          borderColor: palette.success,
          borderWidth: 2,
        },
      ]}
    >
      {title && <Text style={s.cardTitle}>{title}</Text>}
      {children}
    </View>
  );
}
export function Empty({ text }: { text: string }) {
  return (
    <View style={s.empty}>
      <MaterialIcons name="inbox" size={28} color={palette.muted} />
      <Text style={s.muted}>{text}</Text>
    </View>
  );
}
export function Notice({
  text,
  tone = "info",
  reveal = true,
}: {
  text: string;
  tone?: string;
  reveal?: boolean;
}) {
  const noticeRef = useRef<View>(null);
  useEffect(() => {
    if (!reveal || Platform.OS !== "web" || !["error", "danger"].includes(tone))
      return;
    const frame = requestAnimationFrame(() => {
      const element = noticeRef.current as unknown as HTMLElement | null;
      element?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [text, tone, reveal]);
  return (
    <View
      ref={noticeRef}
      style={[
        s.notice,
        tone === "error" || tone === "danger"
          ? { backgroundColor: "#FFF0F0", borderColor: "#F3D3D3" }
          : tone === "warning"
            ? { backgroundColor: "#FFF8E7" }
            : {},
      ]}
    >
      <Text
        accessibilityRole="alert"
        style={[
          s.text,
          {
            color:
              tone === "error" || tone === "danger"
                ? palette.danger
                : palette.primary,
          },
        ]}
      >
        {text}
      </Text>
    </View>
  );
}
export function Button({
  title,
  onPress,
  disabled,
  secondary,
  danger,
  icon,
}: {
  title: string;
  onPress: () => any;
  disabled?: boolean;
  secondary?: boolean;
  danger?: boolean;
  icon?: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const language = useDisplayLanguage();
  const act = async () => {
    if (pending || disabled) return;
    setError("");
    setPending(true);
    try {
      await onPress();
    } catch (e: any) {
      setError(e?.message || "تعذر تنفيذ الإجراء");
    } finally {
      setPending(false);
    }
  };
  return (
    <View style={{ maxWidth: "100%" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={displayText(title)}
        disabled={disabled || pending}
        onPress={act}
        style={({ pressed }) => [
          s.button,
          { direction: language === "en" ? "ltr" : "rtl" },
          secondary && s.secondary,
          danger && { backgroundColor: palette.danger },
          (pressed || disabled || pending) && { opacity: 0.6 },
        ]}
      >
        {pending ? (
          <ActivityIndicator
            size="small"
            color={secondary ? palette.primary : "white"}
          />
        ) : icon ? (
          <MaterialIcons
            name={icon as any}
            size={18}
            color={secondary ? palette.primary : "white"}
          />
        ) : null}
        <Text style={[s.buttonText, secondary && { color: palette.primary }]}>
          {title}
        </Text>
      </Pressable>
      {error ? <Text style={s.error}>{error}</Text> : null}
    </View>
  );
}
export function Field({
  label,
  value,
  onChange,
  keyboardType,
  placeholder,
  multiline,
  type,
}: {
  label: string;
  value: string | number;
  onChange: (v: string) => void;
  keyboardType?: any;
  placeholder?: string;
  multiline?: boolean;
  type?: string;
  compact?: boolean;
}) {
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      {Platform.OS === "web" &&
      ["date", "time", "datetime-local"].includes(type || "") ? (
        React.createElement("input", {
          "aria-label": label,
          type,
          value: String(value ?? ""),
          onChange: (e: any) => onChange(e.target.value),
          style: {
            width: "100%",
            minHeight: 44,
            boxSizing: "border-box",
            padding: "8px 10px",
            border: `1px solid ${palette.border}`,
            borderRadius: 8,
            background: "#fff",
            color: palette.text,
            fontSize: 14,
            fontFamily: "inherit",
            direction: "rtl",
            textAlign: "right",
          },
        })
      ) : (
        <TextInput
          accessibilityLabel={label}
          displayTranslation={Boolean(
            multiline ||
            /اسم|لون|ملاحظ|سبب|تعليمات|وصف|معالجة|رأي|منتج|صنف|name|note|reason|instruction|description|opinion|color/i.test(
              label,
            ),
          )}
          value={String(value ?? "")}
          onChangeText={onChange}
          keyboardType={keyboardType}
          placeholder={placeholder}
          placeholderTextColor="#93A298"
          multiline={multiline}
          style={[
            s.input,
            multiline && { minHeight: 78, textAlignVertical: "top" },
          ]}
        />
      )}
    </View>
  );
}
export function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string | number;
  onChange: (v: string) => void;
  options: { label: string; value: string | number }[];
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const language = useDisplayLanguage();
  useEffect(() => {
    if (open && language === "en")
      requestDisplayTexts(options.map((option) => option.label));
  }, [open, language, options]);
  const choice = options.find((o) => String(o.value) === String(value));
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={displayText(label)}
        onPress={() => {
          setSearch("");
          setOpen(true);
        }}
        style={s.select}
      >
        <Text style={[s.text, { flex: 1 }]}>
          {choice?.label || "اختر من القائمة"}
        </Text>
        <MaterialIcons name="expand-more" size={22} color={palette.muted} />
      </Pressable>
      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <View style={s.overlay}>
          <View style={s.dialog}>
            <Row>
              <Text style={[s.cardTitle, { flex: 1 }]}>{label}</Text>
              <Button title="إغلاق" secondary onPress={() => setOpen(false)} />
            </Row>
            <Field label="بحث في القائمة" value={search} onChange={setSearch} />
            <ScrollView
              style={{ maxHeight: 340 }}
              contentContainerStyle={[
                s.options,
                { direction: language === "en" ? "ltr" : "rtl" },
              ]}
              keyboardShouldPersistTaps="handled"
            >
              {options
                .filter(
                  (o) =>
                    o.label.toLowerCase().includes(search.toLowerCase()) ||
                    displayText(o.label)
                      .toLowerCase()
                      .includes(search.toLowerCase()),
                )
                .map((o) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={displayText(o.label)}
                    accessibilityState={{
                      selected: String(value) === String(o.value),
                    }}
                    key={o.value}
                    onPress={() => {
                      onChange(String(o.value));
                      setOpen(false);
                    }}
                    style={[
                      s.option,
                      String(value) === String(o.value) && {
                        backgroundColor: "#EFF6F0",
                      },
                    ]}
                  >
                    <Text style={s.text}>{o.label}</Text>
                  </Pressable>
                ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}
export function Quantity({
  label = "الكمية",
  value,
  onChange,
}: {
  label?: string;
  value: number;
  onChange: (n: number) => void;
}) {
  const [dozens, setDozens] = useState(String(Math.floor((value || 0) / 12)));
  const [pairs, setPairs] = useState(String((value || 0) % 12));
  const previous = useRef(value);
  useEffect(() => {
    if (value !== previous.current) {
      setDozens(String(Math.floor((value || 0) / 12)));
      setPairs(String((value || 0) % 12));
      previous.current = value;
    }
  }, [value]);
  const change = (kind: "dozen" | "pair", input: string) => {
    if (!/^\d*$/.test(input)) return;
    const d = kind === "dozen" ? input : dozens;
    const p = kind === "pair" ? input : pairs;
    if (kind === "dozen") setDozens(input);
    else setPairs(input);
    const total = Number(d || 0) * 12 + Number(p || 0);
    if (Number.isSafeInteger(total)) {
      previous.current = total;
      onChange(total);
    }
  };
  return (
    <View style={s.quantity}>
      <Text style={s.label}>{label}</Text>
      <Row>
        <Field
          compact
          label="درزن"
          value={dozens}
          onChange={(v) => change("dozen", v)}
          keyboardType="number-pad"
        />
        <Field
          compact
          label="زوج"
          value={pairs}
          onChange={(v) => change("pair", v)}
          keyboardType="number-pad"
        />
      </Row>
      <Text style={s.small}>{value || 0} زوج إجمالًا · الدرزن = 12 زوجًا</Text>
    </View>
  );
}
async function asDataUrl(uri: string) {
  const response = await fetch(uri);
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
export function Signature({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const pick = async () => {
    try {
      const file = await DocumentPicker.getDocumentAsync({
        type: ["image/png", "image/jpeg"],
        copyToCacheDirectory: true,
      });
      if (file.canceled) return;
      const data = await asDataUrl(file.assets[0].uri);
      if (data.length > 700000)
        throw new Error("صورة التوقيع كبيرة؛ استخدم صورة أصغر من 500 كيلوبايت");
      onChange(data);
    } catch (e: any) {
      setError(e.message);
    }
  };
  return (
    <View style={{ gap: 8 }}>
      <Row>
        <Text style={[s.label, { flex: 1 }]}>
          التوقيع الإلكتروني {value ? "· محفوظ مع الإجراء" : ""}
        </Text>
        <Button
          title={expanded ? "إخفاء الرسم" : "رسم التوقيع"}
          secondary
          onPress={() => setExpanded(!expanded)}
        />
        <Button title="إرفاق توقيع" secondary onPress={pick} />
        {value ? (
          <Button title="مسح" secondary onPress={() => onChange("")} />
        ) : null}
      </Row>
      {expanded && (
        <SignaturePad label="ارسم ثم اضغط اعتماد التوقيع" onSave={onChange} />
      )}{" "}
      {value ? (
        <Image
          source={{ uri: value }}
          style={{ height: 64, width: 180, alignSelf: "flex-end" }}
          resizeMode="contain"
        />
      ) : null}
      {error ? <Notice text={error} tone="error" /> : null}
    </View>
  );
}
export function Attachments({
  value,
  onChange,
}: {
  value: any[];
  onChange: (v: any[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choose = async (source: "file" | "camera") => {
    if (value.length >= 10) {
      setError("الحد الأقصى 10 مرفقات");
      return;
    }
    setBusy(true);
    setError("");
    try {
      let uri: string, name: string, mime: string;
      if (source === "camera") {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted)
          throw new Error("يرجى السماح باستخدام الكاميرا");
        const image = await ImagePicker.launchCameraAsync({ quality: 0.7 });
        if (image.canceled) return;
        uri = image.assets[0].uri;
        name = `photo-${Date.now()}.jpg`;
        mime = "image/jpeg";
      } else {
        const file = await DocumentPicker.getDocumentAsync({
          type: ["image/jpeg", "image/png", "image/webp", "application/pdf"],
          copyToCacheDirectory: true,
        });
        if (file.canceled) return;
        uri = file.assets[0].uri;
        name = file.assets[0].name;
        mime =
          file.assets[0].mimeType ||
          (name.endsWith(".pdf") ? "application/pdf" : "image/jpeg");
      }
      const dataUrl = await asDataUrl(uri);
      if (dataUrl.length > 14000000)
        throw new Error("حجم المرفق لا يتجاوز 10 ميجابايت");
      const file = await uploadOperationsFile({
        name,
        mime,
        base64: dataUrl.split(",")[1],
      });
      onChange([...value, file]);
    } catch (e: any) {
      setError(e.message || "تعذر رفع المرفق");
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 8 }}>
      <Row>
        <Text style={[s.label, { flex: 1 }]}>المرفقات · صور وPDF</Text>
        <Button
          title="من الجهاز"
          icon="attach-file"
          secondary
          disabled={busy}
          onPress={() => choose("file")}
        />
        <Button
          title="الكاميرا"
          icon="photo-camera"
          secondary
          disabled={busy}
          onPress={() => choose("camera")}
        />
      </Row>
      {value.map((file, i) => (
        <Row key={file.key || i}>
          <Button
            title={file.name || "فتح المرفق"}
            secondary
            onPress={async () => {
              const url = await openOperationsFile(file.key);
              await Linking.openURL(url);
            }}
          />
          <Button
            title="إزالة من الطلب"
            secondary
            onPress={() => onChange(value.filter((_, index) => index !== i))}
          />
        </Row>
      ))}
      {busy ? <ActivityIndicator color={palette.primary} /> : null}
      {error && <Notice text={error} tone="error" />}
    </View>
  );
}
export function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
export function barcodeSvg(value: string) {
  return bwipjs.toSVG({
    bcid: "code128",
    text: value,
    scale: 2,
    height: 10,
    includetext: true,
    textxalign: "center",
  });
}
export async function printHtmlDocument(html: string) {
  const documentHtml = html.includes("<html")
    ? html
    : `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>body{font:12px Arial,sans-serif;color:#172d25;margin:18px}h1{font-size:20px}h2{font-size:15px;margin-top:18px}table{width:100%;border-collapse:collapse}td,th{border:1px solid #ccd6cf;padding:6px;text-align:right;word-break:break-word}thead{display:table-header-group}tr{break-inside:avoid}svg{max-width:100%}@page{size:A4;margin:12mm}</style></head><body>${html}</body></html>`;
  const localizedHtml = await localizePrintHtml(documentHtml);
  if (Platform.OS !== "web") {
    await Print.printAsync({ html: localizedHtml });
    return;
  }
  const frame = document.createElement("iframe");
  frame.style.position = "fixed";
  frame.style.width = "1px";
  frame.style.height = "1px";
  frame.style.left = "-10000px";
  document.body.appendChild(frame);
  const target = frame.contentDocument;
  if (!target) {
    frame.remove();
    throw new Error("تعذر فتح الطباعة");
  }
  target.open();
  target.write(localizedHtml);
  target.close();
  await new Promise((resolve) => setTimeout(resolve, 300));
  frame.contentWindow?.focus();
  frame.contentWindow?.print();
  setTimeout(() => frame.remove(), 60000);
}
/** Preserve all existing report callers while sharing one localization boundary. */
export const printHtml = printHtmlDocument;
export async function printRecords(
  title: string,
  rows: any[],
  from?: string,
  to?: string,
) {
  const hidden = new Set([
    "signature",
    "managerSignature",
    "attachments",
    "image",
  ]);
  const keys = [
    ...new Set(rows.flatMap((row) => Object.keys(row || {}))),
  ].filter((k) => !hidden.has(k));
  const cell = (v: any) =>
    typeof v === "object" && v !== null ? JSON.stringify(v) : v;
  await printHtml(
    `<h1>${escapeHtml(title)}</h1><p>الأهداف وإجراءات التنفيذ والمراقبة · مصنع السلطان</p><p>الفترة: ${escapeHtml(from || "جميع السجلات المعروضة")} ${to ? "إلى " + escapeHtml(to) : ""}</p><table><thead><tr>${keys.map((k) => `<th>${escapeHtml(k)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${keys.map((k) => `<td>${escapeHtml(cell(row[k]))}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${Math.max(keys.length, 1)}">لا توجد حركة مسجلة للفترة</td></tr>`}</tbody></table><p>عدد السجلات: ${rows.length}</p>`,
  );
}
export function Page({
  title,
  subtitle,
  children,
  onBack,
  actions,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  onBack?: () => void;
  actions?: React.ReactNode;
}) {
  const { width } = useWindowDimensions();
  const { language, toggleLanguage } = useLanguage();
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: palette.background,
        direction: language === "en" ? "ltr" : "rtl",
      }}
    >
      <View style={[s.header, { paddingHorizontal: width < 600 ? 12 : 24 }]}>
        <Row>
          {onBack && (
            <Pressable
              onPress={onBack}
              accessibilityLabel={language === "en" ? "Back" : "العودة"}
              style={s.headerIcon}
            >
              <MaterialIcons
                name={language === "en" ? "arrow-back" : "arrow-forward"}
                size={24}
                color="white"
              />
            </Pressable>
          )}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={s.title}>{title}</Text>
            {subtitle ? <Text style={s.subtitle}>{subtitle}</Text> : null}
          </View>
          {actions}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              language === "en"
                ? "Switch language to Arabic"
                : "تبديل اللغة إلى الإنجليزية"
            }
            onPress={() => {
              void toggleLanguage();
            }}
            style={[
              s.headerIcon,
              {
                flexDirection: "row",
                gap: 6,
                paddingHorizontal: 10,
                minHeight: 44,
                minWidth: 44,
              },
            ]}
          >
            <MaterialIcons name="language" size={20} color="white" />
            <Text style={{ color: "white", fontSize: 13 }}>
              {language === "en" ? "العربية" : "English"}
            </Text>
          </Pressable>
        </Row>
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          padding: width < 600 ? 12 : 20,
          gap: 12,
          width: "100%",
          maxWidth: 1320,
          alignSelf: "center",
        }}
      >
        {children}
      </ScrollView>
    </View>
  );
}
const s = StyleSheet.create({
  row: {
    direction: "rtl",
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  card: {
    backgroundColor: palette.surface,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.border,
    gap: 12,
  },
  cardTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: palette.text,
    textAlign: "right",
    writingDirection: "rtl",
  },
  text: {
    fontSize: 14,
    color: palette.text,
    textAlign: "right",
    writingDirection: "rtl",
    lineHeight: 22,
  },
  muted: {
    color: palette.muted,
    fontSize: 14,
    textAlign: "center",
    lineHeight: 22,
  },
  small: { color: palette.muted, fontSize: 11, textAlign: "right" },
  empty: { alignItems: "center", padding: 24, gap: 8 },
  notice: {
    backgroundColor: "#EDF5EF",
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: palette.border,
  },
  button: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: palette.primary,
    direction: "rtl",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  secondary: {
    backgroundColor: "#EFF4EF",
    borderWidth: 1,
    borderColor: palette.border,
  },
  buttonText: {
    color: "white",
    fontSize: 13,
    fontWeight: "700",
    textAlign: "center",
    writingDirection: "rtl",
    flexShrink: 1,
  },
  error: {
    color: palette.danger,
    fontSize: 12,
    textAlign: "right",
    paddingTop: 4,
  },
  field: { minWidth: 0, maxWidth: "100%", gap: 5 },
  label: {
    color: palette.text,
    fontSize: 12,
    fontWeight: "600",
    textAlign: "right",
    writingDirection: "rtl",
  },
  input: {
    minHeight: 44,
    padding: 10,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 8,
    backgroundColor: "white",
    color: palette.text,
    fontSize: 14,
    textAlign: "right",
    writingDirection: "rtl",
  },
  select: {
    minHeight: 44,
    padding: 10,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 8,
    direction: "rtl",
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "white",
  },
  quantity: { gap: 6 },
  overlay: {
    flex: 1,
    backgroundColor: "#0008",
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  dialog: {
    width: "100%",
    maxWidth: 540,
    padding: 16,
    backgroundColor: "white",
    borderRadius: 14,
    gap: 12,
  },
  options: {
    direction: "rtl",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    paddingVertical: 4,
  },
  option: {
    padding: 10,
    minHeight: 44,
    flexBasis: 145,
    flexGrow: 1,
    minWidth: 120,
    maxWidth: "100%",
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 8,
    justifyContent: "center",
  },
  header: { backgroundColor: palette.primary, paddingVertical: 16 },
  title: {
    color: "white",
    fontSize: 20,
    fontWeight: "700",
    textAlign: "right",
  },
  subtitle: {
    color: "#CEDED3",
    fontSize: 12,
    marginTop: 4,
    textAlign: "right",
  },
  headerIcon: {
    padding: 8,
    minHeight: 44,
    minWidth: 44,
    justifyContent: "center",
    alignItems: "center",
  },
});
