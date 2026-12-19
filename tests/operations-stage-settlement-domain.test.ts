import { describe, expect, it } from "vitest";
import { applyCommand, OperationsError } from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpCommand,
  type OpData,
  type OpRecord,
  type OpState,
} from "../shared/operations-model";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = { id: 1, name: "أدمن اختبار", role: "admin", isActive: 1 };
const director: OpActor = {
  id: 2, name: "مدير الإنتاج", role: "manager", department: "production", isActive: 1,
};
const reviewer: OpActor = { id: 4, name: "مراجع تسويق", role: "manager", department: "sales", isActive: 1 };
const route = ["rosso", "qalb", "antislip", "kawiya", "inspection", "packing", "storage"];
const deliveryStages = route.filter((name) => name !== "storage");
const nonInspectionStages = deliveryStages.filter((name) => name !== "inspection");
const staff = route.map((department, index): OpActor => ({
  id: 10 + index, name: department, department, role: "user", isActive: 1,
}));
const at = new Date("2026-12-19T10:00:00.000Z");
const options = { staff: [admin, director, reviewer, ...staff], productionReceiverId: director.id };
const worker = (name: string) => staff.find((person) => person.department === name)!;

/** Every stage is reached by real commands; no fabricated received-stage fixture. */
function fixture(target = "rosso", type = "مانع انزلاق") {
  const activeRoute = type === "مانع انزلاق" ? route : route.filter((name) => name !== "antislip");
  let state = EMPTY_OP_STATE();
  let sequence = 0;
  const current = (record: OpRecord) => state.records.find((row) => row.id === record.id)!;
  const command = (action: string, data: OpData, record?: OpRecord): OpCommand => ({
    key: `settlement-${++sequence}`, action, data,
    ...(record ? { id: record.id, version: current(record).version } : {}),
  });
  const execute = (cmd: OpCommand, actor = admin) => {
    const before = structuredClone(state);
    const submitted = structuredClone(cmd);
    const result = applyCommand(state, cmd, actor, at, options);
    expect(state).toEqual(before);
    expect(cmd).toEqual(submitted);
    state = result.state;
    return result;
  };
  const run = (action: string, data: OpData, record?: OpRecord, actor = admin) =>
    execute(command(action, data, record), actor).record!;
  const order = run("order.submit", {
    name: "جورب تسليم", size: "M", color: "أبيض", pairs: 28, type,
    source: "warehouse", customer: { name: "عميل", phone: "0500000000" },
    yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
    dueAt: "2026-12-22T10:00:00.000Z", signature,
    attachments: [{ key: "private/operations/1/design.pdf", name: "تصميم.pdf", mime: "application/pdf" }],
  });
  run("order.approve", { signature }, order, reviewer);
  run("order.receive", { signature }, order, director);
  const machine = run("machine.save", { name: "ماكينة تسليم" });
  const shift = run("shift.save", { name: "صباحية" });
  const batch = run("batch.start", { machineId: machine.id, shiftId: shift.id, orderId: order.id, signature });
  run("batch.finish", {
    firstPairs: 20, secondPairs: 8, needles: 0, yarnUsedGrams: 0,
    wasteGrams: 0, components: [], signature,
  }, batch);
  run("batch.send", { receiverId: worker("rosso").id, signature }, batch);
  let stage = state.records.find((row) => row.kind === "stage" && row.data.batchId === batch.id)!;
  while (stage.data.stage !== target) {
    const person = worker(stage.data.stage);
    run("stage.receive", { signature }, stage, person);
    run("stage.deliver", {
      firstPairs: 20, secondPairs: 8,
      receiverId: worker(activeRoute[activeRoute.indexOf(stage.data.stage) + 1]).id, signature,
    }, stage, person);
    stage = state.records.find((row) => row.kind === "stage" && row.data.sourceId === stage.id)!;
  }
  run("stage.receive", { signature }, stage, worker(target));
  const delivery = (data: OpData = {}) => command("stage.deliver", {
    firstPairs: 1, secondPairs: 0,
    receiverId: worker(activeRoute[activeRoute.indexOf(target) + 1] ?? "storage").id,
    signature, ...data,
  }, stage);
  return {
    stage, batch, current, command, execute, run, delivery,
    get state() { return state; },
  };
}

function rejected(f: ReturnType<typeof fixture>, cmd: OpCommand, message: RegExp, actor = worker(f.stage.data.stage)) {
  const before = structuredClone(f.state);
  const payload = structuredClone(cmd);
  expect(() => applyCommand(f.state, cmd, actor, at, options)).toThrow(message);
  expect(f.state).toEqual(before);
  expect(cmd).toEqual(payload);
}
function conserved(stage: OpRecord) {
  const d = stage.data;
  expect(d.deliveredFirstPairs + d.deliveredSecondPairs + d.damagedPairs +
    d.remainingFirstPairs + d.remainingSecondPairs).toBe(d.firstPairs + d.secondPairs);
  expect(d.remainingFirstPairs).toBeGreaterThanOrEqual(0);
  expect(d.remainingSecondPairs).toBeGreaterThanOrEqual(0);
}

describe("stage settlement: inspection-only conversion and explicit damage reasons", () => {
  it.each(nonInspectionStages)("rejects positive conversion in %s without any mutation", (name) => {
    const f = fixture(name);
    rejected(f, f.delivery({ convertPairs: 1 }), /الفحص فقط/);
  });

  it.each(nonInspectionStages.flatMap((name) => [
    { name, conversion: "omitted" }, { name, conversion: "zero" },
  ]))("accepts $conversion conversion outside inspection in $name", ({ name, conversion }) => {
    const f = fixture(name);
    const result = f.execute(f.delivery(conversion === "zero" ? { convertPairs: 0 } : {}), worker(name));
    expect(result.record!.data).toMatchObject({
      remainingFirstPairs: 19, remainingSecondPairs: 8, convertedPairs: 0,
    });
    expect(result.state.records.find((row) => row.data.sourceId === f.stage.id)!.data)
      .toMatchObject({ firstPairs: 1, secondPairs: 0 });
    conserved(result.record!);
  });

  it.each(deliveryStages)("requires a fresh reason for damage in %s", (name) => {
    const f = fixture(name);
    for (const damage of [
      { damagedFirstPairs: 1 }, { damagedSecondPairs: 1 },
      { damagedFirstPairs: 1, damagedSecondPairs: 1 },
    ]) {
      for (const damageReason of [undefined, "", " \t\n "])
        rejected(f, f.delivery({ ...damage, damageReason }), /سبب التالف مطلوب/);
    }
  });

  it.each(deliveryStages)("records trimmed reason, both grade totals and event payload in %s", (name) => {
    const f = fixture(name);
    const cmd = f.delivery({
      damagedFirstPairs: 2, damagedSecondPairs: 1, damageReason: "  قطع في النسيج\n ",
    });
    const result = f.execute(cmd, worker(name));
    expect(result.record!.data).toMatchObject({
      damageReason: "قطع في النسيج", damagedFirstPairs: 2, damagedSecondPairs: 1,
      damagedPairs: 3, remainingFirstPairs: 17, remainingSecondPairs: 7,
    });
    const event = result.state.events.find((event) => event.key === cmd.key)!;
    expect(event.snapshot.damageReason).toBe("قطع في النسيج");
    expect(event.snapshot._command.data.damageReason).toBe(cmd.data.damageReason);
    expect(event.snapshot._command.data).toMatchObject({ damagedFirstPairs: 2, damagedSecondPairs: 1 });
    const next = result.state.records.find((row) => row.data.sourceId === f.stage.id)!;
    expect(next.data.damageReason).toBeUndefined();
    expect(next.data).toMatchObject({ damagedFirstPairs: 0, damagedSecondPairs: 0, damagedPairs: 0 });
    conserved(result.record!);
  });

  it.each([
    null, 12, true, {}, [], "x".repeat(2001), " x".repeat(1000) + " ",
    "سبب\u0000غير صالح", "سبب\u001fغير صالح", "سبب\u007fغير صالح", "<script>سبب</script>",
  ])("rejects malformed or overlong damage reason %j, even without damage", (damageReason) => {
    const f = fixture();
    for (const damagedFirstPairs of [0, 1])
      rejected(f, f.delivery({ damagedFirstPairs, damageReason }), /سبب التالف.*نصًا صالحًا/);
  });

  it("accepts the exact 2000-character text limit", () => {
    const f = fixture();
    const result = f.execute(f.delivery({ damagedFirstPairs: 1, damageReason: "س".repeat(2000) }), worker("rosso"));
    expect(result.record!.data.damageReason).toHaveLength(2000);
  });

  it("settles mixed delivery/conversion/damage at inspection without double counting", () => {
    const f = fixture("inspection");
    const result = f.execute(f.delivery({
      firstPairs: 6, secondPairs: 5, damagedFirstPairs: 2, damagedSecondPairs: 1,
      convertPairs: 4, damageReason: "  عيب فحص  ",
    }), worker("inspection"));
    expect(result.record!.data).toMatchObject({
      remainingFirstPairs: 8, remainingSecondPairs: 6, deliveredFirstPairs: 6,
      deliveredSecondPairs: 5, damagedPairs: 3, damagedFirstPairs: 2,
      damagedSecondPairs: 1, convertedPairs: 4, damageReason: "عيب فحص",
    });
    const next = result.state.records.find((row) => row.data.sourceId === f.stage.id)!;
    expect(next.data).toMatchObject({ stage: "packing", firstPairs: 6, secondPairs: 5 });
    conserved(result.record!);
  });

  it("allows conversion-only inspection and keeps converted pairs for a later handover", () => {
    const f = fixture("inspection");
    const before = f.state.records.length;
    const converted = f.execute(f.delivery({ firstPairs: 0, secondPairs: 0, convertPairs: 3 }), worker("inspection"));
    expect(converted.state.records).toHaveLength(before);
    expect(converted.record!.data).toMatchObject({ remainingFirstPairs: 17, remainingSecondPairs: 11, damagedPairs: 0 });
    conserved(converted.record!);
    const final = f.execute(f.delivery({ firstPairs: 17, secondPairs: 11 }), worker("inspection"));
    expect(final.record!.status).toBe("delivered");
    expect(final.record!.data).toMatchObject({ remainingFirstPairs: 0, remainingSecondPairs: 0, convertedPairs: 3 });
    conserved(final.record!);
  });

  it.each([
    { firstPairs: 15, damagedFirstPairs: 2, convertPairs: 4 },
    { firstPairs: 1, secondPairs: 11, damagedSecondPairs: 2, convertPairs: 4 },
  ])("rejects mixed overspend %j and leaves the complete state unchanged", (data) => {
    const f = fixture("inspection");
    rejected(f, f.delivery({ ...data, damageReason: "عيب فحص" }), /الكميات تتجاوز المتبقي/);
  });

  it.each(["firstPairs", "secondPairs", "damagedFirstPairs", "damagedSecondPairs", "convertPairs"])(
    "preserves integer/nonnegative validation for %s", (field) => {
      const f = fixture("inspection");
      for (const value of [-1, 0.5, "1", Number.NaN, Number.POSITIVE_INFINITY])
        rejected(f, f.delivery({ [field]: value, damageReason: "عيب فحص" }), /يجب أن تكون رقمًا/);
    },
  );

  it("rejects empty settlement and storage delivery without mutations", () => {
    const f = fixture();
    rejected(f, f.delivery({ firstPairs: 0, secondPairs: 0 }), /لا توجد كمية/);
    const storage = fixture("storage");
    rejected(storage, storage.delivery({ damagedFirstPairs: 1, damageReason: "عيب" }), /التخزين يستخدم الملصقات/);
  });

  it("requires the assigned, active, authorized worker and a valid signature/version", () => {
    const f = fixture("inspection");
    const cmd = f.delivery({ convertPairs: 1, damagedFirstPairs: 1, damageReason: "عيب" });
    for (const actor of [
      worker("rosso"), { ...worker("inspection"), id: 777 },
      { ...worker("inspection"), isActive: 0 },
      { ...worker("inspection"), toolPermissions: { operations_configured: true, stages: false } },
    ]) rejected(f, cmd, /صلاحية|غير مفعّل|غير مخوّلة/, actor);
    rejected(f, { ...cmd, data: { ...cmd.data, signature: "" } }, /التوقيع/);
    rejected(f, { ...cmd, version: cmd.version! - 1 }, /تم تعديل السجل/);
  });

  it.each(["rosso", "inspection"])("retries %s damage exactly once and preserves balance/history", (name) => {
    const f = fixture(name);
    const cmd = f.delivery({
      damagedFirstPairs: 1, damagedSecondPairs: 1, damageReason: "  قطع موثق  ",
      ...(name === "inspection" ? { convertPairs: 2 } : {}),
    });
    const result = f.execute(cmd, worker(name));
    const persisted = JSON.parse(JSON.stringify(result.state)) as OpState;
    const retry = applyCommand(persisted, cmd, worker(name), new Date(at.getTime() + 60000), options);
    expect(retry.idempotent).toBe(true);
    expect(retry.state).toEqual(persisted);
    expect(retry.record).toEqual(result.record);
    conserved(retry.record!);
    rejected(f, { ...cmd, data: { ...cmd.data, damageReason: "سبب مختلف" } }, /مفتاح الإجراء مستخدم/);
    rejected(f, { ...cmd, key: "new-key-stale-version" }, /تم تعديل السجل/);
  });

  it("does not reuse a previous reason for later damage and clears it for no-damage delivery", () => {
    const f = fixture();
    const first = f.delivery({ damagedFirstPairs: 1, damageReason: "  السبب الأول  " });
    f.execute(first, worker("rosso"));
    const firstEvent = structuredClone(f.state.events.find((event) => event.key === first.key)!);
    rejected(f, f.delivery({ damagedSecondPairs: 1 }), /سبب التالف مطلوب/);
    rejected(f, f.delivery({ damagedSecondPairs: 1, damageReason: "  " }), /سبب التالف مطلوب/);
    const second = f.delivery();
    const result = f.execute(second, worker("rosso"));
    expect(result.record!.data.damageReason).toBe("");
    expect(result.record!.data).toMatchObject({ damagedFirstPairs: 1, damagedSecondPairs: 0, damagedPairs: 1 });
    expect(result.state.events.find((event) => event.key === first.key)).toEqual(firstEvent);
    const secondEvent = result.state.events.find((event) => event.key === second.key)!;
    expect(secondEvent.snapshot.damageReason).toBe("");
    expect(secondEvent.snapshot._command.data.damageReason).toBeUndefined();
    conserved(result.record!);
  });

  it("keeps distinct reasons and accumulates grades over partial settlements", () => {
    const f = fixture();
    const first = f.delivery({ damagedFirstPairs: 1, damageReason: "السبب الأول" });
    f.execute(first, worker("rosso"));
    const second = f.delivery({ damagedSecondPairs: 2, damageReason: "السبب الثاني" });
    const result = f.execute(second, worker("rosso"));
    expect(result.record!.data).toMatchObject({ damagedFirstPairs: 1, damagedSecondPairs: 2, damagedPairs: 3, damageReason: "السبب الثاني" });
    expect(result.state.events.find((event) => event.key === first.key)!.snapshot.damageReason).toBe("السبب الأول");
    expect(result.state.events.find((event) => event.key === second.key)!.snapshot.damageReason).toBe("السبب الثاني");
    conserved(result.record!);
  });

  it("supports a damage-only settlement without creating a zero-pair downstream stage", () => {
    const f = fixture();
    const before = f.state.records.length;
    const result = f.execute(f.delivery({
      firstPairs: 0, secondPairs: 0, damagedFirstPairs: 20,
      damagedSecondPairs: 8, damageReason: "تالف كامل مثبت",
    }), worker("rosso"));
    expect(result.record!.status).toBe("delivered");
    expect(result.state.records).toHaveLength(before);
    expect(result.record!.data).toMatchObject({ damagedFirstPairs: 20, damagedSecondPairs: 8, damagedPairs: 28 });
    conserved(result.record!);
  });

  it.each([0, 2])("does not invent a historical grade split when old aggregate damage is %i", (previousDamage) => {
    const f = fixture();
    // Emulate the actual pre-upgrade serialized contract, not a migration.
    const legacy = f.current(f.stage);
    delete legacy.data.damagedFirstPairs;
    delete legacy.data.damagedSecondPairs;
    legacy.data.damagedPairs = previousDamage;
    legacy.data.remainingFirstPairs -= previousDamage;
    const historicalEvents = structuredClone(f.state.events);
    const result = f.execute(f.delivery({ damagedFirstPairs: 1, damagedSecondPairs: 1, damageReason: "تالف جديد" }), worker("rosso"));
    expect(result.record!.data.damagedPairs).toBe(previousDamage + 2);
    expect(result.record!.data.damagedFirstPairs).toBe(previousDamage === 0 ? 1 : null);
    expect(result.record!.data.damagedSecondPairs).toBe(previousDamage === 0 ? 1 : null);
    expect(result.state.events.slice(0, historicalEvents.length)).toEqual(historicalEvents);
    const event = result.state.events.slice(historicalEvents.length).find((event) => event.recordId === f.stage.id);
    expect(event!.snapshot._command.data).toMatchObject({ damagedFirstPairs: 1, damagedSecondPairs: 1, damageReason: "تالف جديد" });
    conserved(result.record!);
    if (previousDamage > 0) {
      const later = f.execute(f.delivery(), worker("rosso"));
      expect(later.record!.data).toMatchObject({ damagedFirstPairs: null, damagedSecondPairs: null });
    }
  });

  it("preserves ordinary-route inspection conversion as well as the antislip route", () => {
    const f = fixture("inspection", "رياضي");
    const result = f.execute(f.delivery({ firstPairs: 18, secondPairs: 10, convertPairs: 2 }), worker("inspection"));
    expect(result.record!.status).toBe("delivered");
    conserved(result.record!);
  });

  it("uses OperationsError for a missing reason, not a runtime type error", () => {
    const f = fixture();
    const cmd = f.delivery({ damagedFirstPairs: 1 });
    expect(() => applyCommand(f.state, cmd, worker("rosso"), at, options)).toThrow(OperationsError);
  });
});
