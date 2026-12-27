import React from "react";
import { View, Pressable, StyleSheet, ActivityIndicator, useWindowDimensions } from "react-native";
import { Text } from "@/components/localized-text";
import { MaterialIcons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useAuth } from "@/lib/auth-context";
import { useOperations } from "@/lib/operations-client";
import { DailyActivityCard } from "@/components/operations-home-activity";
import { pendingProductionCustodies } from "@/shared/operations-production-inbox";
import { pendingProductionOrderApprovals } from "@/shared/operations-order-approval";
import {
  Page,
  Card,
  Row,
  Button,
  Notice,
  palette,
} from "@/components/operations-ui";
import {
  OPERATIONS_NAME,
  type OpModule,
  riyadhDate,
  riyadhTime,
} from "@/shared/operations-model";

export const MODULE_DETAILS: Record<
  OpModule,
  { label: string; icon: string; description: string }
> = {
  planning: {
    label: "الأهداف الشهرية",
    icon: "flag",
    description: "إعداد الأهداف واعتماد المدير العام والاستلام والإنجاز",
  },
  orders: {
    label: "أمر إنتاج",
    icon: "assignment",
    description: "طلب المنتج ومصدره وموعده واعتماد التسويق ثم الإنتاج",
  },
  production: {
    label: "الإنتاج",
    icon: "factory",
    description: "عهد الخيوط والماكينة والوردية والجودة والهدر",
  },
  stages: {
    label: "مراحل التصنيع",
    icon: "account-tree",
    description: "استلام وتسليم وتتبع باركود وتخزين",
  },
  sales: {
    label: "المبيعات والتحصيل",
    icon: "payments",
    description: "طلبات واعتماد وفواتير وصرف وتحصيل",
  },
  warehouse: {
    label: "المستودعات",
    icon: "warehouse",
    description: "الأرصدة واستيراد المنتجات وطلبات العملاء والصرف الفعلي",
  },
  returns: {
    label: "المرتجعات",
    icon: "assignment-return",
    description: "استلام المرتجع وفاتورته وأثر المخزون",
  },
  reports: {
    label: "التقارير",
    icon: "description",
    description: "تفاصيل كل مرحلة وتقرير شامل قابل للطباعة",
  },
  kpis: {
    label: "مؤشرات الأداء",
    icon: "insights",
    description: "مؤشرات من السجلات مع ملخص ذكي مخوّل",
  },
};
export default function HomeScreen() {
  const router = useRouter();
  const { user, logout } = useAuth();
  const { width } = useWindowDimensions();
  const { snapshot, loading, error, reload } = useOperations();
  const pendingProduction = pendingProductionCustodies(snapshot, user).length;
  const pendingApprovals = pendingProductionOrderApprovals(
    snapshot,
    user,
  ).length;
  const columns = width >= 1050 ? 4 : width >= 700 ? 3 : 2;
  const moduleWidth =
    (Math.min(width, 1320) - (width < 600 ? 24 : 40) - 12 * (columns - 1)) /
    columns;
  const assigned =
    snapshot?.records.filter(
      (r) =>
        r.assigneeId === user?.id &&
        ![
          "completed",
          "delivered",
          "received",
          "transferred",
          "closed",
          "filed",
        ].includes(r.status),
    ) || [];
  const today = riyadhDate();
  const navigate = (module: OpModule) =>
    router.push(`/operations/${module}` as any);
  return (
    <Page
      title={OPERATIONS_NAME}
      subtitle={`مصنع السلطان للجوارب · ${user?.name || ""} · توقيت الرياض`}
      actions={
        <Pressable
          accessibilityLabel="تسجيل الخروج"
          onPress={async () => {
            await logout();
            router.replace("/login");
          }}
          style={s.iconButton}
        >
          <MaterialIcons name="logout" size={22} color="white" />
        </Pressable>
      }
    >
      <Row>
        <View style={width < 600 ? { width: "100%" } : { flex: 1 }}>
          <Text style={s.heading}>لوحة المتابعة التنفيذية</Text>
          <Text style={s.subtitle}>
            الطلب، المسؤول، والخطوة التالية في مكان واحد
          </Text>
        </View>
        <Button title="تحديث" secondary icon="refresh" onPress={reload} />
        {user?.role === "admin" && (
          <Button
            title="إدارة المستخدمين"
            secondary
            icon="manage-accounts"
            onPress={() => router.push("/operations-users")}
          />
        )}
      </Row>
      {error && (
        <Notice
          text={error + " · لم تُحوّل البيانات غير المتاحة إلى أصفار."}
          tone="error"
        />
      )}
      {loading && <ActivityIndicator color={palette.primary} />}
      {snapshot && (
        <>
          <Row>
            <View style={s.stat}>
              <Text style={s.statValue}>{assigned.length}</Text>
              <Text style={s.subtitle}>في صندوقي</Text>
            </View>
            <DailyActivityCard
              key={user?.id}
              snapshot={snapshot}
              day={today}
              style={s.stat}
            />
            <View style={s.stat}>
              <Text style={s.statValue}>{snapshot.permissions.length}</Text>
              <Text style={s.subtitle}>الوحدات المتاحة</Text>
            </View>
          </Row>
          <View style={s.modules}>
            {snapshot.permissions.map((module) => (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={MODULE_DETAILS[module].label}
                accessibilityHint={
                  module === "production" && pendingProduction > 0
                    ? `لديك ${pendingProduction} عهدة جديدة بانتظار الاستلام والموافقة`
                    : module === "orders" && pendingApprovals > 0
                      ? `لديك ${pendingApprovals} أمر إنتاج بانتظار تعميدك`
                      : MODULE_DETAILS[module].description
                }
                key={module}
                onPress={() => navigate(module)}
                style={({ pressed }) => [
                  s.module,
                  { width: moduleWidth },
                  module === "production" &&
                    pendingProduction > 0 &&
                    s.moduleAlert,
                  module === "orders" && pendingApprovals > 0 && s.moduleAlert,
                  pressed && { backgroundColor: "#EEF4EF" },
                ]}
              >
                <View style={s.moduleTop}>
                  <View
                    style={[
                      s.moduleIcon,
                      ((module === "production" && pendingProduction > 0) ||
                        (module === "orders" && pendingApprovals > 0)) &&
                        s.moduleIconAlert,
                    ]}
                  >
                    <MaterialIcons
                      name={MODULE_DETAILS[module].icon as any}
                      size={25}
                      color={
                        (module === "production" && pendingProduction > 0) ||
                        (module === "orders" && pendingApprovals > 0)
                          ? palette.danger
                          : palette.primary
                      }
                    />
                  </View>
                  <MaterialIcons
                    name="chevron-left"
                    size={20}
                    color={palette.muted}
                  />
                </View>
                <Text style={s.moduleTitle}>
                  {MODULE_DETAILS[module].label}
                </Text>
                <Text style={s.moduleDescription}>
                  {MODULE_DETAILS[module].description}
                </Text>
                {module === "production" && pendingProduction > 0 ? (
                  <Text style={s.alertText}>
                    {pendingProduction} عهدة جديدة بانتظار استلامك
                  </Text>
                ) : null}
                {module === "orders" && pendingApprovals > 0 ? (
                  <Text style={s.alertText}>
                    {pendingApprovals} أمر إنتاج بانتظار تعميدك
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </View>
          {!snapshot.permissions.length && (
            <Notice text="حسابك نشط، ولم تُمنح له وحدات تشغيلية بعد. يحدد الأدمن الصلاحيات من إدارة المستخدمين." />
          )}
          {assigned.length > 0 && (
            <Card title="الإجراءات التي تنتظرني">
              {assigned.slice(0, 10).map((r) => (
                <Pressable
                  accessibilityRole="button"
                  key={r.id}
                  onPress={() =>
                    navigate(
                      r.kind === "goal"
                        ? "kpis"
                        : r.kind === "stage"
                          ? "stages"
                          : r.kind === "sales_order"
                            ? "sales"
                            : r.kind === "return"
                              ? "returns"
                              : r.kind === "production_order"
                                ? "orders"
                                : "production",
                    )
                  }
                  style={s.inbox}
                >
                  <Text style={s.inboxTitle}>
                    {r.reference} ·{" "}
                    {r.data.name || r.data.customer?.name || "طلب"}
                  </Text>
                  <Text style={s.subtitle}>
                    {r.status} · آخر إجراء: {riyadhTime(r.updatedAt)}
                  </Text>
                </Pressable>
              ))}
            </Card>
          )}
          {!snapshot.records.some(
            (r) => !["machine", "shift"].includes(r.kind),
          ) && (
            <Notice text="النطاق التشغيلي الجديد فارغ. حسابات الموظفين محفوظة، والعمليات السابقة مؤرشفة ولا تدخل في تقارير هذه النسخة." />
          )}
          <Text style={s.footer}>
            كل إجراء موثّق باسم المسؤول ووقته · الدرزن = 12 زوجًا · لا مخزون أو
            مبيعات بلا حركة فعلية
          </Text>
        </>
      )}
    </Page>
  );
}
const s = StyleSheet.create({
  iconButton: {
    width: 44,
    height: 44,
    justifyContent: "center",
    alignItems: "center",
  },
  heading: {
    fontSize: 19,
    fontWeight: "700",
    color: palette.text,
    textAlign: "right",
  },
  subtitle: {
    color: palette.muted,
    fontSize: 12,
    textAlign: "right",
    lineHeight: 20,
  },
  modules: {
    // RTL already starts a row on the right; row-reverse would reverse it twice.
    direction: "rtl",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    justifyContent: "space-between",
  },
  module: {
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 12,
    padding: 14,
    backgroundColor: "white",
    gap: 8,
  },
  moduleTop: {
    flexDirection: "row-reverse",
    alignItems: "center",
    justifyContent: "space-between",
  },
  moduleIcon: {
    width: 44,
    height: 44,
    borderRadius: 10,
    backgroundColor: "#EDF4ED",
    alignItems: "center",
    justifyContent: "center",
  },
  moduleAlert: { borderColor: palette.danger, backgroundColor: "#FFF5F5" },
  moduleIconAlert: { backgroundColor: "#FCE4E4" },
  alertText: {
    color: palette.danger,
    fontSize: 12,
    fontWeight: "700",
    textAlign: "right",
  },
  moduleTitle: {
    color: palette.text,
    fontSize: 16,
    fontWeight: "700",
    textAlign: "right",
  },
  moduleDescription: {
    color: palette.muted,
    fontSize: 12,
    lineHeight: 19,
    textAlign: "right",
  },
  stat: {
    flex: 1,
    minWidth: 90,
    borderWidth: 1,
    borderColor: palette.border,
    padding: 12,
    borderRadius: 10,
    backgroundColor: "white",
  },
  statValue: {
    color: palette.primary,
    fontSize: 24,
    fontWeight: "700",
    textAlign: "right",
  },
  inbox: {
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: palette.border,
  },
  inboxTitle: {
    color: palette.text,
    fontSize: 14,
    fontWeight: "600",
    textAlign: "right",
  },
  footer: {
    color: palette.muted,
    fontSize: 11,
    textAlign: "center",
    paddingVertical: 8,
  },
});
