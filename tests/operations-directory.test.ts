import { describe, expect, it } from "vitest";
import { applyCommand, visibleState } from "../shared/operations-engine";
import { directoryRestorationCommands, LEGACY_MACHINE_NAMES, LEGACY_SHIFT_NAMES } from "../shared/operations-directory";
import { EMPTY_OP_STATE, type OpActor, type OpState } from "../shared/operations-model";
const admin: OpActor = { id: 1, name: "مدير اختبار", role: "admin", isActive: 1 };
function restore(state = EMPTY_OP_STATE()) {
  for (const command of directoryRestorationCommands(state)) state = applyCommand(state, command, admin, new Date("2026-12-16T05:00:00Z")).state;
  return state;
}
describe("preserved factory reference directory", () => {
  it("restores every original machine and original shift as actual valid records", () => {
    const state = restore();
    expect(state.records.filter(r => r.kind === "machine").map(r => r.data.name)).toEqual(LEGACY_MACHINE_NAMES);
    expect(state.records.filter(r => r.kind === "shift").map(r => r.data.name)).toEqual(LEGACY_SHIFT_NAMES);
    expect(state.records.every(r => /^op-\d+-\d+$/.test(r.id) && r.status === "active")).toBe(true);
  });
  it("creates no batches, balances, dates, schedules or artificial employees", () => {
    const state = restore();
    expect(state.movements).toEqual([]);
    expect(state.records.every(r => r.kind === "machine" || r.kind === "shift")).toBe(true);
    expect(state.records.every(r => Object.keys(r.data).join() === "name")).toBe(true);
    expect(state.events.every(e => e.actorId === admin.id && ["machine.save", "shift.save"].includes(e.action))).toBe(true);
  });
  it("is idempotent with stable identities and never overwrites a renamed imported reference", () => {
    let state = restore();
    expect(directoryRestorationCommands(state)).toEqual([]);
    const machine = state.records.find(r => r.kind === "machine")!;
    state = applyCommand(state, { key: "rename-test", action: "machine.save", id: machine.id, version: machine.version, data: { name: "RB1 — اسم معتمد" } }, admin, new Date()).state;
    expect(directoryRestorationCommands(state)).toEqual([]);
    expect(state.records.find(r => r.id === machine.id)?.data.name).toBe("RB1 — اسم معتمد");
  });
  it("preserves already existing native references and restores only missing names", () => {
    const existing = applyCommand(EMPTY_OP_STATE(), { key: "existing", action: "machine.save", data: { name: "RB1" } }, admin, new Date()).state;
    const before = JSON.stringify(existing.records[0]);
    const state = restore(existing);
    expect(JSON.stringify(state.records[0])).toBe(before);
    expect(state.records.filter(r => r.data.name === "RB1")).toHaveLength(1);
  });
  it("shows complete references to administrators and production accounts", () => {
    const state = restore();
    const production: OpActor = { id: 2, name: "مدير إنتاج", role: "manager", department: "production", isActive: 1 };
    expect(visibleState(state, production).records).toHaveLength(state.records.length);
    expect(visibleState(state, admin).records).toHaveLength(state.records.length);
  });
});
