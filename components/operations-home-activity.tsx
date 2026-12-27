import React, { useEffect, useRef, useState } from "react";
import { Image, Linking, Modal, Pressable, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Text } from "@/components/localized-text";
import { MaterialIcons } from "@expo/vector-icons";
import { useAuth } from "../lib/auth-context";
import { openOperationsFile } from "../lib/operations-client";
import {
  dailyActivityEntries,
  type HomeActivityEntry,
} from "../shared/operations-home-activity";
import { riyadhTime, type OpSnapshot } from "../shared/operations-model";
import { Button, Empty, palette } from "./operations-ui";

interface DailyActivityCardProps {
  snapshot: OpSnapshot;
  day: string;
  style?: StyleProp<ViewStyle>;
}

/** Read-only activity from the current, already authorized snapshot. */
export function DailyActivityCard({
  snapshot,
  day,
  style,
}: DailyActivityCardProps) {
  const { user, isLoading } = useAuth();
  const canView = Boolean(user && user.isActive === 1 && !isLoading);
  const accessKey = JSON.stringify([
    user?.id,
    user?.role,
    user?.isActive,
    user?.department,
    user?.position,
    user?.allowedSections,
    user?.toolPermissions,
    snapshot.permissions,
    isLoading,
  ]);
  const [openedScope, setOpenedScope] = useState<number | null>(null);
  // Store only scope metadata and a prop reference, never a copy of records or
  // event details. Invalidate synchronously, before effects or a stale frame.
  const scope = useRef({
    snapshot,
    day,
    accessKey,
    version: 0,
    opened: false,
    alive: true,
  });
  if (
    scope.current.snapshot !== snapshot ||
    scope.current.day !== day ||
    scope.current.accessKey !== accessKey
  ) {
    scope.current = {
      snapshot,
      day,
      accessKey,
      version: scope.current.version + 1,
      opened: false,
      alive: true,
    };
  }
  useEffect(() => {
    scope.current.alive = true;
    return () => {
      scope.current.alive = false;
      scope.current.opened = false;
    };
  }, []);

  const entries = canView ? dailyActivityEntries(snapshot, day) : [];
  const visible = canView && openedScope === scope.current.version;
  const close = () => {
    scope.current.opened = false;
    scope.current = {
      ...scope.current,
      version: scope.current.version + 1,
    };
    setOpenedScope(null);
  };
  const openFile = async (key: string) => {
    const requestedScope = scope.current;
    if (!canView || !requestedScope.opened || !requestedScope.alive) return;
    const url = await openOperationsFile(key);
    // A delayed file resolution must not open anything after logout, closure,
    // a permission change, or replacement of the authorized snapshot.
    if (
      scope.current !== requestedScope ||
      !requestedScope.opened ||
      !requestedScope.alive
    )
      return;
    await Linking.openURL(url);
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="عرض إجراءات اليوم"
        accessibilityHint={`عرض ${entries.length} إجراء بتاريخ ${day} بتوقيت الرياض، ثم الضغط على الإجراء لعرض تفاصيله`}
        accessibilityState={{ expanded: visible, disabled: !canView }}
        disabled={!canView}
        onPress={() => {
          if (!canView) return;
          scope.current.opened = true;
          setOpenedScope(scope.current.version);
        }}
        style={({ pressed }) => [
          s.card,
          style,
          pressed && s.pressed,
        ]}
      >
        <Text style={s.count}>{entries.length}</Text>
        <Text style={s.cardTitle}>إجراءات اليوم</Text>
        <View style={s.affordance}>
          <Text style={s.small}>اضغط للعرض</Text>
          <MaterialIcons
            name="chevron-left"
            size={16}
            color={palette.muted}
          />
        </View>
      </Pressable>
      <Modal
        visible={visible}
        transparent
        animationType="fade"
        onRequestClose={close}
      >
        {visible ? (
          <View style={s.overlay}>
            <View style={s.dialog} accessibilityViewIsModal>
              <View style={s.header}>
                <View style={s.heading}>
                  <Text accessibilityRole="header" style={s.title}>
                    إجراءات اليوم
                  </Text>
                  <Text style={s.meta}>
                    {day} · توقيت الرياض · عدد الإجراءات: {entries.length}
                  </Text>
                </View>
                <Button
                  title="إغلاق إجراءات اليوم"
                  secondary
                  onPress={close}
                />
              </View>
              <DailyActivityList
                key={scope.current.version}
                entries={entries}
                onOpenFile={openFile}
              />
            </View>
          </View>
        ) : null}
      </Modal>
    </>
  );
}

function DailyActivityList({
  entries,
  onOpenFile,
}: {
  entries: HomeActivityEntry[];
  onOpenFile: (key: string) => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Details always come from these current entries, not a selected-record copy.
  const visibleSelectedId = entries.some((entry) => entry.event.id === selectedId)
    ? selectedId
    : null;

  return (
    <ScrollView
      style={s.scroll}
      contentContainerStyle={s.list}
      keyboardShouldPersistTaps="handled"
    >
      {entries.length === 0 ? (
        <Empty text="لا توجد إجراءات متاحة لك في هذا اليوم بتوقيت الرياض." />
      ) : (
        entries.map((entry) => {
          const expanded = visibleSelectedId === entry.event.id;
          return (
            <View key={entry.event.id} style={s.entry}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`عرض تفاصيل الإجراء ${entry.event.id}`}
                accessibilityHint={
                  expanded
                    ? "إخفاء تفاصيل هذا الإجراء فقط"
                    : "عرض تفاصيل الإجراء ومرفقاته دون مغادرة القائمة"
                }
                accessibilityState={{ expanded }}
                onPress={() =>
                  setSelectedId(expanded ? null : entry.event.id)
                }
                style={({ pressed }) => [
                  s.entryButton,
                  pressed && s.pressed,
                ]}
              >
                <View style={s.entryHeading}>
                  <Text style={s.entryTitle}>{entry.title}</Text>
                  <MaterialIcons
                    name={expanded ? "expand-less" : "expand-more"}
                    size={22}
                    color={palette.primary}
                  />
                </View>
                <Text style={s.reference}>المرجع: {entry.reference}</Text>
                <Text style={s.meta}>
                  المسؤول: {entry.event.actorName || "غير مسجل"}
                </Text>
                <Text style={s.meta}>
                  {riyadhTime(entry.event.at)} · توقيت الرياض
                </Text>
                <Text style={s.small}>
                  {expanded ? "إخفاء التفاصيل" : "اضغط لعرض التفاصيل"}
                </Text>
              </Pressable>
              {expanded ? (
                <View style={s.details}>
                  <Text style={s.detailsTitle}>تفاصيل الإجراء وقت تنفيذه</Text>
                  {entry.fields.length ? (
                    entry.fields.map((field, index) => (
                      <View key={`${field.label}-${index}`} style={s.field}>
                        <Text style={s.fieldLabel}>{field.label}</Text>
                        <Text selectable style={s.fieldValue}>
                          {field.value}
                        </Text>
                      </View>
                    ))
                  ) : (
                    <Text style={s.meta}>لا توجد تفاصيل إضافية لهذا الإجراء.</Text>
                  )}
                  {entry.files.length ? (
                    <View style={s.files}>
                      <Text style={s.detailsTitle}>المرفقات</Text>
                      {entry.files.map((file, index) => (
                        <Button
                          key={`${file.key}-${index}`}
                          title={`فتح المرفق ${file.name}`}
                          secondary
                          icon="attach-file"
                          onPress={() => onOpenFile(file.key)}
                        />
                      ))}
                    </View>
                  ) : null}
                  {entry.signature ? (
                    <View style={s.signature}>
                      <Text style={s.detailsTitle}>التوقيع المحفوظ مع الإجراء</Text>
                      <Image
                        accessibilityLabel="التوقيع المحفوظ مع الإجراء للقراءة فقط"
                        source={{ uri: entry.signature }}
                        resizeMode="contain"
                        style={s.signatureImage}
                      />
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  card: {
    flex: 1,
    minWidth: 90,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 10,
    padding: 12,
    backgroundColor: palette.surface,
    direction: "rtl",
    gap: 2,
  },
  pressed: { backgroundColor: "#EEF4EF" },
  count: {
    color: palette.primary,
    fontSize: 24,
    fontWeight: "700",
    textAlign: "right",
  },
  cardTitle: {
    color: palette.muted,
    fontSize: 12,
    lineHeight: 20,
    textAlign: "right",
    writingDirection: "rtl",
  },
  affordance: {
    direction: "rtl",
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  small: {
    color: palette.muted,
    fontSize: 11,
    lineHeight: 18,
    textAlign: "right",
    writingDirection: "rtl",
  },
  overlay: {
    flex: 1,
    direction: "rtl",
    backgroundColor: "#0008",
    alignItems: "center",
    justifyContent: "center",
    padding: 12,
  },
  dialog: {
    direction: "rtl",
    width: "100%",
    maxWidth: 920,
    height: "90%",
    backgroundColor: palette.surface,
    borderRadius: 14,
    overflow: "hidden",
  },
  header: {
    direction: "rtl",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: palette.border,
  },
  heading: { flexGrow: 1, flexBasis: 240, minWidth: 0, gap: 4 },
  title: {
    color: palette.text,
    fontSize: 20,
    fontWeight: "700",
    textAlign: "right",
    writingDirection: "rtl",
  },
  meta: {
    color: palette.muted,
    fontSize: 12,
    lineHeight: 21,
    textAlign: "right",
    writingDirection: "rtl",
  },
  scroll: { flex: 1, minHeight: 0 },
  list: { padding: 12, gap: 10 },
  entry: {
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 10,
    overflow: "hidden",
  },
  entryButton: { padding: 12, gap: 4 },
  entryHeading: {
    direction: "rtl",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  entryTitle: {
    flex: 1,
    minWidth: 0,
    color: palette.text,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 23,
    textAlign: "right",
    writingDirection: "rtl",
  },
  reference: {
    color: palette.primary,
    fontSize: 13,
    lineHeight: 22,
    textAlign: "right",
    writingDirection: "rtl",
  },
  details: {
    padding: 12,
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: palette.border,
    backgroundColor: "#F8FAF8",
  },
  detailsTitle: {
    color: palette.text,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 21,
    textAlign: "right",
    writingDirection: "rtl",
  },
  field: { gap: 2 },
  fieldLabel: {
    color: palette.muted,
    fontSize: 12,
    lineHeight: 20,
    textAlign: "right",
    writingDirection: "rtl",
  },
  fieldValue: {
    color: palette.text,
    fontSize: 14,
    lineHeight: 23,
    textAlign: "right",
    writingDirection: "rtl",
  },
  files: { gap: 8 },
  signature: { gap: 6 },
  signatureImage: {
    width: 240,
    maxWidth: "100%",
    height: 100,
    alignSelf: "flex-start",
    backgroundColor: "white",
    borderRadius: 6,
  },
});
