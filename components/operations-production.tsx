import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useAuth } from "../lib/auth-context";
import { pendingProductionCustodies } from "../shared/operations-production-inbox";
import { Button, Notice, Row } from "./operations-ui";
import { BatchPanel } from "./operations-production/batches";
import { YarnPanel } from "./operations-production/yarn";
import type { PanelProps } from "./operations-production/common";
import { styles } from "./operations-production/common";

export { OrdersPanel } from "./operations-production/orders";
export { StagesPanel } from "./operations-production/stages";
export function ProductionPanel(props: PanelProps) {
  const params = useLocalSearchParams<{ orderId?: string }>();
  const { user } = useAuth();
  const pending = pendingProductionCustodies(props.snapshot, user).length;
  const [tab, setTab] = useState<"batches" | "yarn">("batches");
  useEffect(() => { if (params.orderId) setTab("batches"); }, [params.orderId]);
  const tabs = <>
    <Button
      title="التشغيل والإنتاج"
      secondary={tab !== "batches"}
      disabled={props.busy}
      onPress={() => setTab("batches")}
    />
    <Button
      title="عهدة الإنتاج والمواد الخام"
      danger={pending > 0}
      secondary={pending === 0 && tab !== "yarn"}
      icon={pending > 0 ? "notifications-active" : undefined}
      disabled={props.busy}
      onPress={() => setTab("yarn")}
    />
  </>;
  return (
    <View style={styles.panel}>
      {pending > 0 ? <Notice text={`لديك ${pending} عهدة جديدة بانتظار الاستلام والموافقة. افتح «عهدة الإنتاج والمواد الخام» لمراجعتها؛ يختفي التنبيه بعد تأكيد الاستلام، لا بمجرد فتحها.`} tone="warning" /> : null}
      {tab === "batches" ? <BatchPanel {...props} headerActions={tabs} /> : <>
        <Row>{tabs}</Row>
        <YarnPanel {...props} />
      </>}
    </View>
  );
}
