import { Stack, useRouter, useSegments } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Platform, View, Text } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { trpc, createTRPCClient } from "@/lib/trpc";

import { AuthProvider, useAuth } from "@/lib/auth-context";
import { LanguageProvider } from "@/lib/language-context";
import { DisplayTranslationBoundary } from "@/components/display-translation-boundary";
import {
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
  SafeAreaProvider,
  initialWindowMetrics,
} from "react-native-safe-area-context";
import type { EdgeInsets, Metrics, Rect } from "react-native-safe-area-context";

import { initManusRuntime, subscribeSafeAreaInsets } from "@/lib/_core/manus-runtime";
import { operationsRedirect } from "@/shared/operations-navigation";

const DEFAULT_WEB_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const DEFAULT_WEB_FRAME: Rect = { x: 0, y: 0, width: 0, height: 0 };

export const unstable_settings = {
  anchor: "(tabs)",
};

// Error Boundary to prevent white screen crash
class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }
  componentDidCatch(error: Error, errorInfo: any) {
    console.error("App Error:", error, errorInfo);
  }
  render() {
    if (this.state.hasError) {
      return (
        <View
          style={{
            flex: 1,
            justifyContent: "center",
            alignItems: "center",
            padding: 20,
            backgroundColor: "#fff",
          }}
        >
          <Text style={{ fontSize: 18, fontWeight: "bold", marginBottom: 10 }}>
            حدث خطأ
          </Text>
          <Text style={{ fontSize: 14, color: "#666", textAlign: "center" }}>
            {this.state.error?.message || "خطأ غير معروف"}
          </Text>
        </View>
      );
    }
    return this.props.children;
  }
}

// Navigation component that uses useAuth
function NavigationContent() {
  const { isSignedIn, isLoading, user } = useAuth();
  const segments = useSegments();
  const router = useRouter();
  const destination = operationsRedirect(segments[0], isSignedIn, user?.role);

  useEffect(() => {
    if (isLoading) return;
    if (destination) router.replace(destination);
  }, [destination, isLoading, router]);

  if (isLoading || destination) return <View style={{ flex: 1, backgroundColor: "#F4F6F4", justifyContent: "center", alignItems: "center" }}><Text style={{ color: "#123D32" }}>جارٍ التحقق من الحساب…</Text></View>;

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="operations/[module]" />
      <Stack.Screen name="login" options={{ presentation: "fullScreenModal" }} />
      <Stack.Screen name="register" options={{ presentation: "fullScreenModal" }} />
      <Stack.Screen name="forgot-password" options={{ presentation: "fullScreenModal" }} />
      <Stack.Screen name="oauth/callback" />
      <Stack.Screen name="custody-workbench" />
          <Stack.Screen name="custody-legacy-review" options={{headerShown:false}}/>
      <Stack.Screen name="custody-batch-entry" />
      <Stack.Screen name="custody-reports" />
      <Stack.Screen name="custody-samples" />
      <Stack.Screen name="my-custody" />
      <Stack.Screen name="overdue-custody-report" />
      <Stack.Screen name="manufacturing" />
      <Stack.Screen name="manufacturing-stage" />
      <Stack.Screen name="product-tracking" />
      <Stack.Screen name="daily-summary" />
      <Stack.Screen name="production" />
      <Stack.Screen name="production-totals" />
      <Stack.Screen name="sales" />
      <Stack.Screen name="sales-management" />
      <Stack.Screen name="collection" />
      <Stack.Screen name="warehouse" />
      <Stack.Screen name="warehouse-finished" />
      <Stack.Screen name="finished-warehouse-inventory" />
      <Stack.Screen name="warehouse-representative-orders" />
      <Stack.Screen name="warehouse-overdue-orders" />
      <Stack.Screen name="product-manufacturing-request" />
      <Stack.Screen name="warehouse-raw" />
      <Stack.Screen name="warehouse-out" />
      <Stack.Screen name="maintenance" />
      <Stack.Screen name="maintenance-section" />
      <Stack.Screen name="administrative" />
      <Stack.Screen name="financial" />
      <Stack.Screen name="tasks" />
      <Stack.Screen name="reports" />
      <Stack.Screen name="monthly-reports" />
      <Stack.Screen name="notifications-center" />
      <Stack.Screen name="notifications" />
      <Stack.Screen name="export-data" />
      <Stack.Screen name="search" />
      <Stack.Screen name="profile" />
      <Stack.Screen name="admin-dashboard" />
      <Stack.Screen name="admin-settings" />
      <Stack.Screen name="dashboard-analytics" />
      <Stack.Screen name="role-management" />
      <Stack.Screen name="users-management" />
      <Stack.Screen name="activity-log" />
      <Stack.Screen name="activity-log-viewer" />
      <Stack.Screen name="product-cost-calculator" />
      <Stack.Screen name="production-export" />
      <Stack.Screen name="waste-alerts" />
      <Stack.Screen name="settings" />
      <Stack.Screen name="in-app-notifications" />
      <Stack.Screen name="reports-analytics" />
      <Stack.Screen name="global-search" />
      <Stack.Screen name="section-reports" />
      <Stack.Screen name="employee-performance" />
      <Stack.Screen name="representative-performance" />
      <Stack.Screen name="representative-customers" />
      <Stack.Screen name="representative-transactions" />
      <Stack.Screen name="representative-collections" />
      <Stack.Screen name="representative-approvals" />
      <Stack.Screen name="representative-reports" />
      <Stack.Screen name="backup-restore" />
      <Stack.Screen name="machines-comparison" />
      <Stack.Screen name="share-reports" />
      <Stack.Screen name="production-costs" />
      <Stack.Screen name="cost-comparison-report" />
      <Stack.Screen name="board-representative" />
      <Stack.Screen name="board-representative-dashboard" />
      <Stack.Screen name="admin-control-panel" />
      <Stack.Screen name="admin-tools-permissions" />
      <Stack.Screen name="export-reports" />
      <Stack.Screen name="server-notifications" />
      <Stack.Screen name="advanced-analytics" />
      <Stack.Screen name="government-tenders" />
      <Stack.Screen name="meeting-request" />
      <Stack.Screen name="meeting-outputs" />
      <Stack.Screen name="admin-goals-kpis" />
      <Stack.Screen name="comprehensive-admin-panel" />
      <Stack.Screen name="board-monthly-report" />
      <Stack.Screen name="orders-visits" />
      <Stack.Screen name="production-requests" />
      <Stack.Screen name="custom-manufacturing" />
      <Stack.Screen name="sample-requests" />
      <Stack.Screen name="sample-approval" />
    </Stack>
  );
}

function RootLayoutContent() {
  const initialInsets = initialWindowMetrics?.insets ?? DEFAULT_WEB_INSETS;
  const initialFrame = initialWindowMetrics?.frame ?? DEFAULT_WEB_FRAME;

  const [insets, setInsets] = useState<EdgeInsets>(initialInsets);
  const [frame, setFrame] = useState<Rect>(initialFrame);

  useEffect(() => {
    initManusRuntime();
  }, []);

  const handleSafeAreaUpdate = useCallback((metrics: Metrics) => {
    setInsets(metrics.insets);
    setFrame(metrics.frame);
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const unsubscribe = subscribeSafeAreaInsets(handleSafeAreaUpdate);
    return () => unsubscribe();
  }, [handleSafeAreaUpdate]);

  const providerInitialMetrics = useMemo(() => {
    const metrics = initialWindowMetrics ?? {
      insets: initialInsets,
      frame: initialFrame,
    };
    return {
      ...metrics,
      insets: {
        ...metrics.insets,
        top: Math.max(metrics.insets.top, 16),
        bottom: Math.max(metrics.insets.bottom, 12),
      },
    };
  }, [initialInsets, initialFrame]);

  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        refetchOnWindowFocus: false,
      },
    },
  }));
  const [trpcClient] = useState(() => createTRPCClient());

  const content = (
    <View style={{ flex: 1 }}>
      <trpc.Provider client={trpcClient} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <LanguageProvider>
            <AuthProvider>
              <DisplayTranslationBoundary />
              <NavigationContent />
              <StatusBar style="auto" />
            </AuthProvider>
          </LanguageProvider>
        </QueryClientProvider>
      </trpc.Provider>
    </View>
  );

  const shouldOverrideSafeArea = Platform.OS === "web";

  if (shouldOverrideSafeArea) {
    return (
      <SafeAreaProvider initialMetrics={providerInitialMetrics}>
        <SafeAreaFrameContext.Provider value={frame}>
          <SafeAreaInsetsContext.Provider value={insets}>
            {content}
          </SafeAreaInsetsContext.Provider>
        </SafeAreaFrameContext.Provider>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider initialMetrics={providerInitialMetrics}>
      {content}
    </SafeAreaProvider>
  );
}

export default function RootLayout() {
  return (
    <ErrorBoundary>
      <RootLayoutContent />
    </ErrorBoundary>
  );
}
