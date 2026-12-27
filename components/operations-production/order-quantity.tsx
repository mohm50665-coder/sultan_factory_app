import React, { useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import {
  orderDozensText,
  parseOrderDozens,
  parseOrderPairs,
} from "../../shared/operations-order-quantity";
import { Field, Notice, Row } from "../operations-ui";
import { styles } from "./common";

/** Order and production-grade quantity: pairs is the total, never an additive remainder. */
export function OrderQuantity({
  value,
  onChange,
  label = "الكمية بالأزواج",
}: {
  value: number;
  onChange: (pairs: number) => void;
  label?: string;
}) {
  const display = (pairs: number) => ({
    value: pairs,
    dozens:
      Number.isSafeInteger(pairs) && pairs >= 0 ? orderDozensText(pairs) : "",
    pairs: Number.isSafeInteger(pairs) && pairs >= 0 ? String(pairs) : "",
    error: "",
  });
  const [draft, setDraft] = useState(() => display(value));
  // A new form/reset may replace the controlled quantity. Local drafts belong only
  // to the last emitted value, including NaN while an input is incomplete/invalid.
  const current = Object.is(draft.value, value) ? draft : display(value);
  const change = (field: "dozens" | "pairs", input: string) => {
    try {
      const pairs =
        field === "dozens" ? parseOrderDozens(input) : parseOrderPairs(input);
      setDraft({ ...display(pairs), [field]: input });
      onChange(pairs);
    } catch (error) {
      setDraft({
        value: Number.NaN,
        dozens: field === "dozens" ? input : "",
        pairs: field === "pairs" ? input : "",
        error: error instanceof Error ? error.message : "أدخل كمية صحيحة",
      });
      // OrderForm validates before issuing a command; NaN never reaches the API.
      onChange(Number.NaN);
    }
  };
  return (
    <View
      style={{
        flexGrow: 1,
        flexBasis: 260,
        minWidth: 160,
        maxWidth: "100%",
        gap: 6,
      }}
      accessibilityLabel={label}
    >
      <Text style={styles.title}>{label}</Text>
      <Row>
        <Field
          label="درزن"
          value={current.dozens}
          onChange={(input) => change("dozens", input)}
          keyboardType="decimal-pad"
        />
        <Field
          label="زوج"
          value={current.pairs}
          onChange={(input) => change("pairs", input)}
          keyboardType="number-pad"
        />
      </Row>
      <Text style={styles.muted}>
        الأزواج هي الإجمالي. الدرزن 1.1 = 13 زوجًا، و1.11 = 23 زوجًا، و2 = 24
        زوجًا؛ ما بعد النقطة أزواج من 0 إلى 11 وليس كسرًا عشريًا.
      </Text>
      {current.error ? <Notice text={current.error} tone="error" /> : null}
    </View>
  );
}
