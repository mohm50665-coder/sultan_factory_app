import { describe, expect, it, vi } from "vitest";
import { resolveWebApiBaseUrl } from "../shared/api-origin";
import { readApiJson } from "../lib/api-response";

describe("Web API origin", () => {
  it.each([
    ["8328-test.sg1.manus.computer", "", "3000-test.sg1.manus.computer"],
    ["8081-test.sg1.manus.computer", "", "3000-test.sg1.manus.computer"],
    ["3000-test.sg1.manus.computer", "", "3000-test.sg1.manus.computer"],
    ["36815-test.sg1.manus.computer", "", "36815-test.sg1.manus.computer"],
    ["sultanapp-paotprzy.manus.space", "", "sultanapp-paotprzy.manus.space"],
    ["www.almaghrbi.com", "", "www.almaghrbi.com"],
    ["localhost", "8081", "localhost:3000"],
    ["127.0.0.1", "8328", "127.0.0.1:3000"],
    ["127.0.0.1", "36815", "127.0.0.1:36815"],
    ["8328-example.com", "", "8328-example.com"],
    ["8328-test.manus.computer.evil.test", "", "8328-test.manus.computer.evil.test"],
  ])("resolves %s:%s without crossing deployments", (hostname, port, expected) => {
    expect(resolveWebApiBaseUrl({ protocol: "https:", hostname, port })).toBe(`https://${expected}`);
  });
});

describe("safe API response parsing", () => {
  it("preserves real structured login errors", async () => {
    const data = { error: { json: { message: "اسم المستخدم أو كلمة المرور غير صحيحة" } } };
    expect(await readApiJson(new Response(JSON.stringify(data), { status: 401, headers: { "content-type": "application/json" } }))).toEqual(data);
  });
  it.each([404, 502, 503, 504])("rejects gateway status %s without echoing text, HTML or parser errors", async status => {
    const promise = readApiJson(new Response("Not found secret-internal-host", { status, headers: { "content-type": "text/plain" } }));
    await expect(promise).rejects.toThrow(/الخدمة|خادم التطبيق/);
    await promise.catch(error => expect(error.message).not.toMatch(/Not found|secret|Unexpected token/));
  });
  it("rejects malformed JSON with a safe message", async () => {
    await expect(readApiJson(new Response("Not found", { headers: { "content-type": "application/json" } }))).rejects.toThrow("استجابة غير صالحة");
  });
  it("never treats non-RPC JSON HTTP failures as success", async () => {
    await expect(readApiJson(new Response('{"message":"private gateway details"}', { status: 500, headers: { "content-type": "application/json" } }))).rejects.toThrow("استجابة غير صالحة");
  });
  it.each(["null", "true", "[]"])("rejects incomplete JSON %s safely", async body => {
    await expect(readApiJson(new Response(body, { headers: { "content-type": "application/json" } }))).rejects.toThrow("استجابة غير صالحة");
  });
  it("preserves body-read aborts for the caller's timeout handling", async () => {
    const response = new Response("{}", { headers: { "content-type": "application/json" } });
    vi.spyOn(response, "json").mockRejectedValueOnce(new DOMException("Aborted", "AbortError"));
    await expect(readApiJson(response)).rejects.toMatchObject({ name: "AbortError" });
  });
  it("accepts a successful RPC envelope and JSON charset", async () => {
    const data = { result: { data: { json: { ok: true } } } };
    expect(await readApiJson(new Response(JSON.stringify(data), { headers: { "content-type": "application/json; charset=utf-8" } }))).toEqual(data);
  });
});
