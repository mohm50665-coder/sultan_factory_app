import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ os: "web" }));
vi.mock("react-native", () => ({ Platform: { get OS() { return platform.os; } } }));
vi.mock("expo-linking", () => ({ createURL: vi.fn() }));

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("getApiBaseUrl integration", () => {
  it.each(["android", "ios"])("keeps configured native API on %s", async os => {
    platform.os = os;
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "https://configured-api.example.test/");
    const { getApiBaseUrl } = await import("../constants/oauth");
    expect(getApiBaseUrl()).toBe("https://configured-api.example.test");
  });
  it.each(["android", "ios"])("keeps existing native fallback on %s", async os => {
    platform.os = os;
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "");
    const { getApiBaseUrl } = await import("../constants/oauth");
    expect(getApiBaseUrl()).toBe("https://sultanapp-paotprzy.manus.space");
  });
  it("uses managed Preview API rather than a stale configured environment", async () => {
    platform.os = "web";
    vi.stubGlobal("window", { location: { protocol: "https:", hostname: "8328-session.sg1.manus.computer", port: "" } });
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "https://stale-api.example.test");
    const { getApiBaseUrl } = await import("../constants/oauth");
    expect(getApiBaseUrl()).toBe("https://3000-session.sg1.manus.computer");
  });
  it("keeps deployed web same-origin instead of a development API", async () => {
    platform.os = "web";
    vi.stubGlobal("window", { location: { protocol: "https:", hostname: "www.almaghrbi.com", port: "" } });
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "https://3000-old.sg1.manus.computer");
    const { getApiBaseUrl } = await import("../constants/oauth");
    expect(getApiBaseUrl()).toBe("https://www.almaghrbi.com");
  });
});
