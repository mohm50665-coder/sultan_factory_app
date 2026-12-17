import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { Button, Row } from "./operations-ui";
import { BatchPanel } from "./operations-production/batches";
import { YarnPanel } from "./operations-production/yarn";
import type { PanelProps } from "./operations-production/common";
import { styles } from "./operations-production/common";

export { OrdersPanel } from "./operations-production/orders";
export { StagesPanel } from "./operations-production/stages";
export function ProductionPanel(props: PanelProps) {
  const params = useLocalSearchParams<{ orderId?: string }>();
  const [tab, setTab] = useState<"batches" | "yarn">("batches");
  useEffect(() => { if (params.orderId) setTab("batches"); }, [params.orderId]);
  return (
    <View style={styles.panel}>
      <Row>
        <Button
          title="التشغيل والإنتاج"
          secondary={tab !== "batches"}
          disabled={props.busy}
          onPress={() => setTab("batches")}
        />
        <Button
          title="عهدة الإنتاج والمواد الخام"
          secondary={tab !== "yarn"}
          disabled={props.busy}
          onPress={() => setTab("yarn")}
        />
      </Row>
      {tab === "batches" ? <BatchPanel {...props} /> : <YarnPanel {...props} />}
    </View>
  );
}
