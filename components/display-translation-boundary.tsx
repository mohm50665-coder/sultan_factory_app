import React, { useLayoutEffect, useSyncExternalStore } from "react";
import { View, Text, Pressable } from "react-native";
import { useAuth } from "@/lib/auth-context";
import { displayQueueSummary, getDisplayVersion, retryDisplayTranslation, setDisplayScope, subscribeDisplay } from "@/lib/i18n/display-store";

export function DisplayTranslationBoundary() {
  const { user, isLoading } = useAuth();
  useLayoutEffect(() => {
    setDisplayScope(!isLoading && user?.isActive ? String(user.id) : "");
    return () => setDisplayScope("");
  }, [user?.id, user?.isActive, isLoading]);
  useSyncExternalStore(subscribeDisplay, getDisplayVersion, getDisplayVersion);
  const state = displayQueueSummary();
  if (state.language !== "en" || isLoading || !user || (!state.pending && !state.unavailable && !state.failed)) return null;
  return <View style={{ backgroundColor: "#FFF8E7", paddingHorizontal: 12, paddingVertical: 5 }} {...({ dataSet: { noTranslate: "true" } } as any)}>
    <Text style={{ fontSize: 12, color: "#604B20", textAlign: "left" }}>
      {state.unavailable || state.failed ? "Some new text could not be translated. Original records are unchanged; check the translation service and try again." : "Translating new text… Existing translations appear immediately; original records remain unchanged."}
    </Text>
    {state.unavailable || state.failed ? <Pressable accessibilityRole="button" onPress={retryDisplayTranslation} style={{ minHeight: 32, justifyContent: "center" }}><Text style={{ fontSize: 12, color: "#123D32", fontWeight: "700" }}>Retry translation</Text></Pressable> : null}
  </View>;
}
