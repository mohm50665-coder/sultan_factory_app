import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as commercialResponse from "../shared/operations-commercial-response";
import type { OpCommand, OpRecord } from "../shared/operations-model";
import type { useCommands } from "../components/operations-commercial/common";

const require = createRequire(import.meta.url);
const record = { id: "sale-1", version: 3 } as OpRecord;
const otherRecord = { ...record, id: "sale-2" };
const source = readFileSync(
  new URL("../components/operations-commercial/common.tsx", import.meta.url),
  "utf8",
);
const code = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
    esModuleInterop: true,
  },
}).outputText;

/** Real hook and execute/catch paths; only React state and external dependencies are mocked. */
function harness(run: (command: OpCommand) => Promise<any>) {
  const states: any[] = [];
  let cursor = 0;
  const deps: Record<string, any> = {
    react: {
      useState: (initial: any) => {
        const index = cursor++;
        if (!(index in states)) states[index] = initial;
        return [states[index], (value: any) => (states[index] = value)];
      },
      useRef: (initial: any) => {
        const index = cursor++;
        if (!(index in states)) states[index] = { current: initial };
        return states[index];
      },
      useEffect: () => {},
    },
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": { StyleSheet: { create: (value: any) => value } },
    "@/lib/auth-context": {},
    "@/lib/local-session": { getLocalSessionId: async () => "session-test" },
    "@/lib/operations-client": {},
    "@/shared/operations-model": {},
    "@/shared/operations-engine": {},
    "@/shared/operations-reports": {},
    "@/shared/operations-commercial-response": commercialResponse,
    "../operations-ui": {},
  };
  const exports: { useCommands?: typeof useCommands } = {};
  runInNewContext(code, {
    exports,
    Error,
    require: (name: string) => {
      if (name in deps) return deps[name];
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });
  return (busy = false) => {
    cursor = 0;
    return exports.useCommands!(run, busy);
  };
}

describe("commercial command feedback scope", () => {
  it("catches an API rejection only for its action and record without completing the form", async () => {
    const run = vi.fn(async (_command: OpCommand) => {
      throw new Error("رفض الخادم هذا الطلب");
    });
    const done = vi.fn();
    const render = harness(run);
    await expect(
      render().execute("sales.send", { signature: "kept" }, record, done),
    ).resolves.toBeUndefined();
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0][0]).toMatchObject({
      action: "sales.send",
      id: record.id,
      version: record.version,
      data: { signature: "kept" },
    });
    const commands = render();
    expect(commands.errorFor(["sales.send"], record)).toBe(
      "رفض الخادم هذا الطلب",
    );
    expect(commands.errorFor(["sales.approve", "sales.send"], record)).toBe(
      commands.error,
    );
    expect(commands.errorFor(["sales.approve"], record)).toBe("");
    expect(commands.errorFor(["sales.send"], otherRecord)).toBe("");
    expect(commands.errorFor(["sales.send"])).toBe("");
    expect(commands.disabled).toBe(false);
    expect(done).not.toHaveBeenCalled();
  });

  it("matches a new-record failure only with an undefined record id", async () => {
    const render = harness(async () => {
      throw new Error("تعذر الإنشاء");
    });
    await render().execute("sales.save", {});
    expect(render().errorFor(["sales.save"])).toBe("تعذر الإنشاء");
    expect(render().errorFor(["sales.save"], record)).toBe("");
    expect(render().errorFor(["collection.save"])).toBe("");
  });

  it("does not leak a shortage failure into another line of the same order", async () => {
    const render = harness(async () => {
      throw new Error("رفض البند");
    });
    await render().execute("sales.toProduction", { index: 0 }, record);
    expect(render().errorFor(["sales.toProduction"], record, 0)).toBe(
      "رفض البند",
    );
    expect(render().errorFor(["sales.toProduction"], record, 1)).toBe("");
    expect(render().errorFor(["sales.toProduction"], record)).toBe("");
    expect(render().errorFor(["sales.toProduction"], otherRecord, 0)).toBe("");
  });

  it("clears feedback as a new attempt starts, guards duplicate execution, and still runs done on success", async () => {
    let complete!: (result: any) => void;
    const pending = new Promise((resolve) => (complete = resolve));
    const run = vi.fn(async (_command: OpCommand): Promise<any> => {
      if (run.mock.calls.length === 1) throw new Error("خطأ سابق");
      return pending;
    });
    const render = harness(run);
    await render().execute("sales.send", {}, record);
    expect(render().errorFor(["sales.send"], record)).toBe("خطأ سابق");
    const done = vi.fn();
    const retry = render().execute("sales.send", {}, otherRecord, done);
    expect(render().error).toBe("");
    expect(render().errorFor(["sales.send"], record)).toBe("");
    expect(render().disabled).toBe(true);
    await render().execute("sales.reject", {}, record);
    expect(run).toHaveBeenCalledTimes(2);
    const result = { record: { ...otherRecord, kind: "sales_order", reference: "SO-2", version: 4, status: "sent", data: {} }, idempotent: false };
    complete(result);
    await retry;
    expect(done).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledWith(result);
    expect(render().error).toBe("");
    expect(render().disabled).toBe(false);
  });

  it("preserves the external busy guard without calling the API or done", async () => {
    const run = vi.fn(async () => ({ record }));
    const done = vi.fn();
    const render = harness(run);
    await render(true).execute("sales.send", {}, record, done);
    expect(run).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(render(true).disabled).toBe(true);
    expect(render().error).toBe("");
  });

  it.each([null, false, {}, { record }, { record, idempotent: false }])(
    "keeps the existing unconfirmed-result handling for %s",
    async (result) => {
      const render = harness(async () => result);
      const done = vi.fn();
      await expect(
        render().execute("return.send", {}, record, done),
      ).resolves.toBeUndefined();
      expect(render().errorFor(["return.send"], record)).toContain(
        "تعذر تأكيد الإجراء",
      );
      expect(render().errorFor(["sales.send"], record)).toBe("");
      expect(done).not.toHaveBeenCalled();
      expect(render().disabled).toBe(false);
    },
  );

  it("keeps non-Error rejections caught with the existing fallback notice", async () => {
    const render = harness(async () => Promise.reject("API rejected"));
    await expect(
      render().execute("return.reject", {}, record),
    ).resolves.toBeUndefined();
    expect(render().errorFor(["return.reject"], record)).toBe(
      "تعذر تنفيذ الإجراء. حاول مرة أخرى.",
    );
    expect(render().disabled).toBe(false);
  });
});
