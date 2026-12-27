import React, { useRef } from "react";
import { ActivityIndicator } from "react-native";
import { Text } from "@/components/localized-text";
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
  WarehousePanel,
  ReturnsPanel,
} from "@/components/operations-commercial";
import { ReportsPanel, KpisPanel } from "@/components/operations-reports";
import { OperationsCorrection } from "@/components/operations-correction";
import { OperationsAdminLifecycle } from "@/components/operations-admin-lifecycle";
import { operationalSnapshot } from "@/shared/operations-admin-lifecycle";
import {
  OP_MODULES,
  type OpCommand,
  type OpModule,
} from "@/shared/operations-model";
import { MODULE_DETAILS } from "../(tabs)/index";
const panels = {
  planning: PlanningPanel,
  orders: OrdersPanel,
  production: ProductionPanel,
  stages: StagesPanel,
  sales: SalesPanel,
  warehouse: WarehousePanel,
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
  const lastAction = useRef("");
  const execute = (command: OpCommand) => {
    lastAction.current = command.action;
    return run(command);
  };
  // These panels verify record quantities, assignment and child records before announcing success.
  const panelConfirmedAction = [
    "order.submit",
    "order.send",
    "order.approve",
    "order.reject",
    "order.deleteCascade",
    "record.delete",
    "record.disable",
    "record.restore",
    "yarn.submit",
    "yarn.warehouseReceive",
    "yarn.issue",
    "yarn.receive",
    "batch.startGroup",
    "batch.finishAndSend",
    "machine.syncApproved",
    "stage.deliver",
    "sales.save",
    "sales.send",
    "sales.approve",
    "sales.reject",
    "sales.sendWarehouse",
    "sales.file",
    "sales.deliver",
    "sales.toProduction",
    "invoice.save",
    "customer.save",
    "customer.importBatch",
    "stock.receive",
    "collection.save",
    "goal.save",
    "goal.approve",
    "goal.return",
    "goal.dispute",
    "goal.resolve",
    "goal.receive",
  ].includes(lastAction.current);
  const valid = OP_MODULES.includes(module);
  const Panel = valid ? panels[module] : null;
  // Never filter the raw snapshot used for reports, KPIs, corrections or administration.
  const panelSnapshot =
    snapshot &&
    ["planning", "orders", "production", "stages", "sales", "warehouse", "returns"].includes(
      module,
    )
      ? operationalSnapshot(snapshot)
      : snapshot;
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
      {error && (
        <Notice text={error} tone="error" reveal={!lastAction.current} />
      )}
      {message && !panelConfirmedAction && (
        <Notice text={message} tone="success" />
      )}
      {loading && <ActivityIndicator color={palette.primary} />}
      {snapshot && valid && snapshot.permissions.includes(module) && (
        <OperationsAdminLifecycle
          snapshot={snapshot}
          run={execute}
          busy={busy}
          module={module}
        />
      )}
      {snapshot &&
        (!valid || !snapshot.permissions.includes(module) ? (
          <Notice
            text="هذه الوحدة غير مخوّلة لحسابك. يحدد الأدمن الصلاحيات من إدارة المستخدمين."
            tone="error"
          />
        ) : (
          Panel &&
          panelSnapshot && (
            <Panel
              snapshot={panelSnapshot}
              {...(["production", "orders", "sales", "warehouse"].includes(module)
                ? { accountingSnapshot: snapshot }
                : {})}
              run={execute}
              busy={busy}
            />
          )
        ))}
      {snapshot && valid && snapshot.permissions.includes(module) && (
        <OperationsCorrection
          snapshot={snapshot}
          run={execute}
          busy={busy}
          module={module}
        />
      )}
    </Page>
  );
}
