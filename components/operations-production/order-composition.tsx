import React from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import {
  ORDER_YARN_TYPES,
  orderCompositionTotal,
  orderTechnicalSpecifications,
} from "../../shared/operations-order-composition";
import type { OrderYarnComponent } from "../../shared/operations-order-composition";
import { Button, Field, Row, Select } from "../operations-ui";
import { styles } from "./common";

export function OrderComposition({
  value,
  onChange,
}: {
  value: OrderYarnComponent[];
  onChange: (value: OrderYarnComponent[]) => void;
}) {
  const total = orderCompositionTotal(value);
  const summary = orderTechnicalSpecifications(value);
  const update = (
    index: number,
    field: keyof OrderYarnComponent,
    next: string,
  ) =>
    onChange(
      value.map((component, position) =>
        position === index ? { ...component, [field]: next } : component,
      ),
    );

  return (
    <View style={styles.group}>
      <Text style={styles.title}>تركيبة خيوط أمر الإنتاج</Text>
      {value.map((component, index) => (
        <Row key={index}>
          <Select
            label={`نوع الخيط ${index + 1}`}
            value={component.name}
            onChange={(name) => update(index, "name", name)}
            options={ORDER_YARN_TYPES.filter(
              (name) =>
                !value.some(
                  (other, position) =>
                    position !== index && other.name === name,
                ),
            ).map((name) => ({ label: name, value: name }))}
          />
          <Field
            label={`النسبة المئوية ${index + 1}`}
            value={component.percentage}
            onChange={(percentage) => update(index, "percentage", percentage)}
            keyboardType="decimal-pad"
            placeholder="مثال: 80 أو 33.33"
          />
          <Button
            title={`حذف نوع الخيط ${index + 1}`}
            secondary
            disabled={value.length <= 1}
            onPress={() => {
              if (value.length > 1)
                onChange(value.filter((_, position) => position !== index));
            }}
          />
        </Row>
      ))}
      <Button
        title="إضافة نوع خيط"
        secondary
        disabled={value.length >= ORDER_YARN_TYPES.length}
        onPress={() => {
          if (value.length < ORDER_YARN_TYPES.length)
            onChange([...value, { name: "", percentage: "" }]);
        }}
      />
      <Text style={styles.text}>
        مجموع النسب: {total === null ? "غير صالح" : `${total}%`}
      </Text>
      <Text style={styles.muted}>
        يجب أن يكون مجموع النسب 100% بالضبط للحفظ، وكل نسبة أكبر من صفر وبحد
        أقصى منزلتين عشريتين، دون تكرار نوع الخيط.
      </Text>
      <Text accessibilityLabel="المواصفات الفنية" style={styles.text}>
        المواصفات الفنية: {summary || "غير مسجلة"}
      </Text>
    </View>
  );
}
