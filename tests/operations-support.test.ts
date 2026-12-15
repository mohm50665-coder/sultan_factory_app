import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpRecord, OpSnapshot } from "../shared/operations-model";

const mocks = vi.hoisted(() => ({ snapshot: vi.fn() }));
vi.mock("../server/operations-repository", () => ({ getOperationsSnapshot: mocks.snapshot }));
vi.mock("../server/db", () => ({ getDb: vi.fn() }));
vi.mock("../server/storage", () => ({ storagePut: vi.fn() }));
import { operationsFilesRouter, operationsInsightRouter } from "../server/operations-support-router";

const record = (kind: OpRecord["kind"], id: string, data: object, status = "active"): OpRecord => ({ id, kind, reference: `REF-${id}`, status, version: 1, ownerId: 10, assigneeId: null, data, createdAt: "2026-12-15T08:00:00Z", updatedAt: "2026-12-15T08:00:00Z" });
const snapshot = (): OpSnapshot => ({ revision: 1, permissions: ["reports", "kpis"], staff: [], serverTime: "2026-12-15T09:00:00Z", movements: [], events: [], records: [record("machine", "m1", { name: "ماكينة1" }), record("machine", "m2", { name: "ماكينة2" }), record("shift", "s1", { name: "صباحية" }), record("batch", "b1", { machineId: "m1", shiftId: "s1", name: "A", size: "L", color: "أبيض", firstPairs: 29, secondPairs: 0, endedAt: "2026-12-15T08:00:00Z" }, "finished"), record("batch", "b2", { machineId: "m2", shiftId: "s1", name: "B", size: "L", color: "أبيض", firstPairs: 99, secondPairs: 0, endedAt: "2026-12-15T08:00:00Z" }, "finished")] });
const context = (id: number, signedIn = true) => ({ user: signedIn ? { id, name: "اختبار", role: "admin", isActive: 1 } : null, req: { headers: {} }, res: { setHeader: vi.fn() } }) as any;
let nextId = 1000;
beforeEach(() => { vi.stubEnv("MANUS_API_URL", "https://example.invalid"); vi.stubEnv("MANUS_API_KEY", "test-key"); mocks.snapshot.mockResolvedValue(snapshot()); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("operations support authorization and factual AI", () => {
  it("recomputes the exact machine filter and sends 29 rather than unrelated 99 or 128", async () => {
    const call = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: "النتيجة 29 زوجًا" } }] }) });
    vi.stubGlobal("fetch", call);
    const result = await operationsInsightRouter.createCaller(context(nextId++)).summary({ from: "2026-12-15", to: "2026-12-15", filters: { machineId: "m1", shiftId: "s1" }, prompt: "لخص النتائج" });
    expect(result.text).toContain("29");
    const body = JSON.parse(call.mock.calls[0][1].body); const facts = JSON.parse(body.messages[1].content);
    expect(facts.report.metrics.productionPairs).toBe(29); expect(facts.report.filters.machine).toContain("1");
    expect(body.model).toBe("gpt-5-mini"); expect(body.max_completion_tokens).toBe(1200);
    expect(body.messages[0].content).toContain("لا تغير أي رقم");
    expect(JSON.stringify(facts)).not.toContain("data:image");
  });
  it("rejects unauthenticated and report-disabled users before making a paid request", async () => {
    const call = vi.fn(); vi.stubGlobal("fetch", call);
    await expect(operationsInsightRouter.createCaller(context(nextId++, false)).summary({ from: "2026-12-15", to: "2026-12-15" })).rejects.toThrow();
    mocks.snapshot.mockResolvedValue({ ...snapshot(), permissions: ["orders"] });
    await expect(operationsInsightRouter.createCaller(context(nextId++)).summary({ from: "2026-12-15", to: "2026-12-15" })).rejects.toThrow("غير مخوّل");
    expect(call).not.toHaveBeenCalled();
  });
  it("does not turn exhausted credits into a fabricated summary", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 412, json: async () => ({ error: { message: "usage exhausted" } }) }));
    await expect(operationsInsightRouter.createCaller(context(nextId++)).summary({ from: "2026-12-15", to: "2026-12-15" })).rejects.toThrow("استنفدت");
  });
  it("shows missing service and empty result as failures, never a numerical fallback", async () => {
    vi.stubEnv("MANUS_API_KEY", ""); vi.stubEnv("BUILT_IN_FORGE_API_KEY", "");
    await expect(operationsInsightRouter.createCaller(context(nextId++)).summary({ from: "2026-12-15", to: "2026-12-15" })).rejects.toThrow("غير متاحة");
    vi.stubEnv("MANUS_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: null } }] }) }));
    await expect(operationsInsightRouter.createCaller(context(nextId++)).summary({ from: "2026-12-15", to: "2026-12-15" })).rejects.toThrow("صالحًا");
  });
  it("rejects invalid dates and unreasonable prompts", async () => {
    await expect(operationsInsightRouter.createCaller(context(nextId++)).summary({ from: "2026-02-30", to: "2026-12-15" })).rejects.toThrow();
    await expect(operationsInsightRouter.createCaller(context(nextId++)).summary({ from: "2026-12-15", to: "2026-12-15", prompt: "x".repeat(1501) })).rejects.toThrow();
  });
  it("requires authentication and actual matching bytes for uploads", async () => {
    await expect(operationsFilesRouter.createCaller(context(nextId++, false)).upload({ name: "a.pdf", mime: "application/pdf", base64: "YWJj" })).rejects.toThrow();
    await expect(operationsFilesRouter.createCaller(context(nextId++)).upload({ name: "a.pdf", mime: "application/pdf", base64: "YWJj" })).rejects.toThrow("لا يطابق");
    await expect(operationsFilesRouter.createCaller(context(nextId++)).upload({ name: "a.png", mime: "image/png", base64: "YWJj" })).rejects.toThrow("لا يطابق");
    await expect(operationsFilesRouter.createCaller(context(nextId++)).open({ key: "public/operations/a.pdf" })).rejects.toThrow();
  });
});
