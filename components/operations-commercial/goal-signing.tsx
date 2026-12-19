import React, { useState } from "react";
import { Text, View } from "react-native";
import type { OpRecord } from "@/shared/operations-model";
import { operationDepartment } from "@/shared/operations-engine";
import { Button, Notice, Signature } from "../operations-ui";
import {
  useCommands,
  useCommercialActor,
  type PanelProps,
  styles,
  dateTime,
} from "./common";

/** Mount keyed by record version, so a signature cannot silently apply to a newer goal. */
export function GoalManagerSigning({
  record,
  snapshot,
  run,
  busy,
}: PanelProps & { record: OpRecord }) {
  const actor = useCommercialActor(snapshot);
  const commands = useCommands(run, busy);
  const [open, setOpen] = useState(false);
  const [signature, setSignature] = useState("");
  const commandError = commands.errorFor(["goal.signManager"], record);
  const signer = snapshot.staff.find(
    (s) => s.id === record.data.managerSignatureActorId,
  );
  const canSign =
    actor.allowed("planning") &&
    (actor.admin || actor.manager) &&
    actor.user?.id !== record.ownerId &&
    actor.user?.id !== record.data.signatureActorId &&
    !record.data.managerSignatureActorId &&
    (actor.admin ||
      (actor.user &&
        operationDepartment(actor.user) === record.data.signingDepartment));
  if (record.data.managerSignatureActorId)
    return (
      <Text style={styles.meta}>
        توقيع مدير مستقل:{" "}
        {signer?.name || `المستخدم #${record.data.managerSignatureActorId}`} ·{" "}
        {dateTime(record.data.managerSignedAt)} · إصدار{" "}
        {record.data.managerSignedVersion}
      </Text>
    );
  return (
    <View style={{ gap: 8 }}>
      <Notice text="بانتظار توقيع مدير القسم من حساب مستقل. حفظ مُعدّ الهدف لا يُعد توقيعًا عن المدير." />
      {canSign ? (
        !open ? (
          <Button
            title="توقيع مدير القسم"
            secondary
            disabled={commands.disabled}
            onPress={() => setOpen(true)}
          />
        ) : (
          <>
            <Text style={styles.meta}>
              الموقّع: {actor.user?.name} · نسخة الهدف {record.version}
            </Text>
            <Signature value={signature} onChange={setSignature} />
            <Button
              title="حفظ توقيع المدير الموثّق"
              disabled={commands.disabled || !signature}
              onPress={async () => {
                await commands.execute(
                  "goal.signManager",
                  { signature },
                  record,
                  () => {
                    setSignature("");
                    setOpen(false);
                  },
                );
              }}
            />
            {commandError ? <Notice text={commandError} tone="error" /> : null}
          </>
        )
      ) : null}
    </View>
  );
}
