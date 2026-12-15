import React from "react";
import { ActivityIndicator, Text } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useOperations } from "@/lib/operations-client";
import { Page, Row, Button, Notice, palette } from "@/components/operations-ui";
import {
  OrdersPanel,
  ProductionPanel,
  StagesPanel,
} from "@/components/operations-production";
import {
  PlanningPanel,
  SalesPanel,
  ReturnsPanel,
} from "@/components/operations-commercial";
import { ReportsPanel, KpisPanel } from "@/components/operations-reports";
import { OperationsCorrection } from "@/components/operations-correction";
import { OP_MODULES, type OpModule } from "@/shared/operations-model";
import { MODULE_DETAILS } from "../(tabs)/index";
const panels = {
  planning: PlanningPanel,
  orders: OrdersPanel,
  production: ProductionPanel,
  stages: StagesPanel,
  sales: SalesPanel,
  returns: ReturnsPanel,
  reports: ReportsPanel,
  kpis: KpisPanel,
};
export default function OperationsModuleScreen() {
  const params = useLocalSearchParams<{ module: string }>();
  const module = String(params.module) as OpModule;
  const router = useRouter();
  const { snapshot, loading, busy, error, message, reload, run } =
    useOperations();
  const valid = OP_MODULES.includes(module);
  const Panel = valid ? panels[module] : null;
  return (
    <Page
      title={valid ? MODULE_DETAILS[module].label : "وحدة غير موجودة"}
      subtitle="الأهداف وإجراءات التنفيذ والمراقبة · مصنع السلطان"
      onBack={() => router.replace("/(tabs)")}
    >
      <Row>
        <Button
          title="تحديث البيانات"
          secondary
          icon="refresh"
          onPress={reload}
        />
        {busy && <ActivityIndicator color={palette.primary} />}
      </Row>
      {error && <Notice text={error} tone="error" />}
      {message && <Notice text={message} tone="success" />}
      {loading && <ActivityIndicator color={palette.primary} />}
      {snapshot &&
        (!valid || !snapshot.permissions.includes(module) ? (
          <Notice
            text="هذه الوحدة غير مخوّلة لحسابك. يحدد الأدمن الصلاحيات من إدارة المستخدمين."
            tone="error"
          />
        ) : (
          Panel && <Panel snapshot={snapshot} run={run} busy={busy} />
        ))}
      {snapshot && valid && snapshot.permissions.includes(module) && (
        <OperationsCorrection
          snapshot={snapshot}
          run={run}
          busy={busy}
          module={module}
        />
      )}
    </Page>
  );
}
