import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord } from "@/shared/operations-model";
import { isMonthlyGoal, monthlyGoalWriter } from "@/shared/operations-goals";
import { calculateGoalProgress } from "@/shared/operations-reports";
import { Button, Card, Empty, Notice, Row } from "../operations-ui";
import {
  ModulePrint,
  styles,
  useCommercialActor,
  useCommercialSession,
  type PanelProps,
} from "./common";
import { GOAL_TABS, MonthlyGoalForm } from "./goal-form";
import { MonthlyGoalDetails } from "./goal-details";
import { LegacyGoalsPanel } from "./goal-legacy";

export function PlanningPanel(props: PanelProps) {
  const actor = useCommercialActor(props.snapshot);
  const session = useCommercialSession();
  if (!actor.allowed("planning"))
    return (
      <Notice text="لا تملك صلاحية الوصول إلى الأهداف الشهرية." tone="error" />
    );
  return <MonthlyGoalsWorkspace key={session} {...props} />;
}

function MonthlyGoalsWorkspace({ snapshot, run, busy }: PanelProps) {
  const actor = useCommercialActor(snapshot);
  const [tab, setTab] = useState("production");
  const [editor, setEditor] = useState<{ record?: OpRecord } | null>(null);
  const goals = snapshot.records.filter(isMonthlyGoal);
  const filtered = goals.filter((record) => record.data.goalType === tab);
  const legacyCount = snapshot.records.filter(
    (record) => record.kind === "goal" && !isMonthlyGoal(record),
  ).length;
  const canPrepare = monthlyGoalWriter(actor.user);
  const changeTab = (next: string) => {
    setTab(next);
  };
  return (
    <View style={[styles.stack, { direction: "rtl", minWidth: 0 }]}>
      <Text style={styles.title}>الأهداف الشهرية</Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator
        contentContainerStyle={{
          flexDirection: "row",
          direction: "rtl",
          gap: 6,
          paddingVertical: 4,
        }}
        style={{ width: "100%", flexGrow: 0 }}
      >
        {[
          ...GOAL_TABS,
          { value: "legacy", label: `الأهداف السابقة (${legacyCount})` },
        ].map((item) => (
          <Button
            key={item.value}
            title={item.label}
            secondary={tab !== item.value}
            onPress={() => changeTab(item.value)}
            disabled={!!editor}
          />
        ))}
      </ScrollView>
      {tab === "legacy" ? (
        <LegacyGoalsPanel snapshot={snapshot} run={run} busy={busy} />
      ) : (
        <>
          <Card title={GOAL_TABS.find((item) => item.value === tab)?.label}>
            <Notice text="المستهدف من الخطة، والمتحقق من السجلات الفعلية المخولة. لا اعتماد أو استلام أو انتقال تلقائي بمرور الوقت." />
            <Row>
              {canPrepare ? (
                <Button
                  title="إعداد هدف شهري"
                  onPress={() => setEditor({})}
                  disabled={busy || !!editor}
                />
              ) : null}
              <ModulePrint
                title={`الأهداف الشهرية — ${GOAL_TABS.find((item) => item.value === tab)?.label}`}
                rows={filtered.map((record) => ({
                  ...record,
                  progress: calculateGoalProgress(
                    record,
                    snapshot,
                    new Date(snapshot.serverTime),
                  ),
                }))}
              />
            </Row>
          </Card>
          {editor ? (
            <MonthlyGoalForm
              key={`${actor.user?.id}:${editor.record?.id || "new"}:${editor.record?.version || 0}`}
              snapshot={snapshot}
              run={run}
              busy={busy}
              record={editor.record}
              goalType={editor.record?.data.goalType || tab}
              onClose={() => setEditor(null)}
            />
          ) : null}
          {!filtered.length ? (
            <Empty text="لا توجد أهداف شهرية لهذا النوع ضمن صلاحياتك." />
          ) : (
            filtered.map((record) => (
              <MonthlyGoalDetails
                key={record.id}
                record={record}
                snapshot={snapshot}
                run={run}
                busy={busy}
                onEdit={() => setEditor({ record })}
              />
            ))
          )}
        </>
      )}
    </View>
  );
}
