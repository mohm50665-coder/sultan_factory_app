import { describe, expect, it } from "vitest";
import { applyCommand } from "../shared/operations-engine";
import {
  validateStageDeliveryResponse,
  isCompletedStageCustody,
} from "../shared/operations-stage-delivery-response";
import type {
  OpActor,
  OpCommand,
  OpRecord,
  OpSnapshot,
} from "../shared/operations-model";

const actor: OpActor = { id: 1, name: "مسؤول", role: "admin", isActive: 1 };
const at = "2026-12-19T07:00:00.000Z",
  later = "2026-12-19T08:00:00.000Z";
const sig = "data:image/png;base64,c2ln";
const make = (id: string, kind: OpRecord["kind"], data: any): OpRecord => ({
  id,
  kind,
  data,
  reference: id,
  status: "received",
  version: 2,
  ownerId: 1,
  assigneeId: 1,
  createdAt: at,
  updatedAt: at,
});
function fixture(
  overrides: Record<string, any> = {},
  data: Record<string, any> = {},
) {
  const batch = make("batch-1", "batch", {
    name: "منتج",
    size: "40",
    color: "أبيض",
    type: "رياضي",
    barcode: "B-1",
  });
  const record = make("stage-1", "stage", {
    ...batch.data,
    batchId: batch.id,
    stage: "rosso",
    firstPairs: 24,
    secondPairs: 6,
    remainingFirstPairs: 24,
    remainingSecondPairs: 6,
    deliveredFirstPairs: 0,
    deliveredSecondPairs: 0,
    damagedPairs: 0,
    damagedFirstPairs: 0,
    damagedSecondPairs: 0,
    convertedPairs: 0,
    receivedAt: at,
    receiveSignature: sig,
    ...overrides,
  });
  const before: OpSnapshot = {
    revision: 3,
    serverTime: at,
    permissions: ["stages"],
    staff: [],
    records: [record, batch],
    events: [],
    movements: [],
  };
  const command: OpCommand = {
    action: "stage.deliver",
    key: "settlement-1",
    id: record.id,
    version: record.version,
    data: {
      firstPairs: 5,
      secondPairs: 1,
      damagedFirstPairs: 2,
      damagedSecondPairs: 1,
      damageReason: "  عيب العمل  ",
      convertPairs: 0,
      signature: sig,
      receiverId: 2,
      ...data,
    },
  };
  const applied = applyCommand(before, command, actor, new Date(later));
  const result: any = {
    ...applied,
    snapshot: { ...before, ...applied.state, serverTime: later },
  };
  return { before, command, result };
}
const check = ({ result, command, before }: ReturnType<typeof fixture>) =>
  validateStageDeliveryResponse(result, command, before, actor.id);

describe("confirmed stage delivery response", () => {
  it.each([
    [{}, {}],
    [{ stage: "inspection" }, { convertPairs: 3, secondPairs: 4 }],
    [{}, { firstPairs: 22, secondPairs: 5 }],
    [{}, { firstPairs: 0, secondPairs: 0 }],
    [{}, { damagedFirstPairs: 0, damagedSecondPairs: 0, damageReason: "" }],
    [{ stage: "rosso", convertedPairs: 7 }, {}],
    [
      {
        damagedPairs: 4,
        damagedFirstPairs: undefined,
        damagedSecondPairs: undefined,
      },
      {},
    ],
  ])(
    "accepts actual engine settlement with historical facts %j / %j",
    (old, data) => {
      const f = fixture(old, data),
        before = structuredClone(f.before);
      expect(check(f)).toMatchObject({
        record: f.result.record,
        receiverId: 2,
        repeated: false,
      });
      expect(f.before).toEqual(before);
    },
  );
  it("supports engine idempotent retries without another child or history entry", () => {
    const f = fixture();
    const replay = applyCommand(
      f.result.state,
      f.command,
      actor,
      new Date("2026-12-19T09:00:00Z"),
    );
    f.result = {
      ...replay,
      snapshot: { ...f.before, ...replay.state, serverTime: later },
    };
    expect(check(f).repeated).toBe(true);
    expect(
      f.result.state.records.filter(
        (row: OpRecord) => row.data.sourceId === "stage-1",
      ),
    ).toHaveLength(1);
    expect(
      f.result.state.events.filter((event: any) => event.key === f.command.key),
    ).toHaveLength(1);
  });
  it("uses authorized result.records for a child not included in known state while checking all supplied copies", () => {
    const f = fixture(),
      child = f.result.state.records.find((row: OpRecord) => row.data.sourceId);
    f.result.records = [child];
    f.result.state.records = f.result.state.records.filter(
      (row: OpRecord) => !row.data.sourceId,
    );
    f.result.snapshot.records = f.result.state.records;
    expect(() => check(f)).not.toThrow();
    f.result.records[0].assigneeId = 99;
    expect(() => check(f)).toThrow("لم يكتمل تأكيد");
  });
  it.each(["snapshot", "state"])(
    "can verify isolated StageCard with only %s as known facts",
    (part) => {
      const f = fixture();
      delete f.result[part === "state" ? "snapshot" : "state"];
      expect(() => check(f)).not.toThrow();
    },
  );
  it.each([
    [
      "missing record",
      (r: any) => {
        delete r.record;
      },
    ],
    [
      "missing facts",
      (r: any) => {
        delete r.state;
        delete r.snapshot;
      },
    ],
    [
      "missing idempotent",
      (r: any) => {
        delete r.idempotent;
      },
    ],
    [
      "wrong id",
      (r: any) => {
        r.record.id = "another";
      },
    ],
    [
      "wrong version",
      (r: any) => {
        r.record.version++;
      },
    ],
    [
      "wrong kind",
      (r: any) => {
        r.record.kind = "batch";
      },
    ],
    [
      "wrong state status",
      (r: any) => {
        r.state.records[0].status = "delivered";
      },
    ],
    [
      "wrong remaining first",
      (r: any) => {
        r.record.data.remainingFirstPairs++;
      },
    ],
    [
      "wrong remaining second",
      (r: any) => {
        r.record.data.remainingSecondPairs++;
      },
    ],
    [
      "wrong delivered first",
      (r: any) => {
        r.record.data.deliveredFirstPairs++;
      },
    ],
    [
      "wrong delivered second",
      (r: any) => {
        r.record.data.deliveredSecondPairs++;
      },
    ],
    [
      "wrong first damage",
      (r: any) => {
        r.record.data.damagedFirstPairs++;
      },
    ],
    [
      "wrong second damage",
      (r: any) => {
        r.record.data.damagedSecondPairs++;
      },
    ],
    [
      "wrong total damage",
      (r: any) => {
        r.record.data.damagedPairs++;
      },
    ],
    [
      "wrong conversion",
      (r: any) => {
        r.record.data.convertedPairs++;
      },
    ],
    [
      "wrong signature",
      (r: any) => {
        r.record.data.deliverySignature = "other";
      },
    ],
    [
      "wrong reason",
      (r: any) => {
        r.record.data.damageReason = "تاريخي";
      },
    ],
    [
      "invalid time",
      (r: any) => {
        r.record.data.deliveredAt = "invalid";
      },
    ],
    [
      "wrong revision",
      (r: any) => {
        r.snapshot.revision++;
      },
    ],
    [
      "wrong event",
      (r: any) => {
        r.state.events[0].signature = "other";
      },
    ],
    [
      "wrong actor",
      (r: any) => {
        r.state.events[0].actorId = 9;
      },
    ],
    [
      "wrong command payload",
      (r: any) => {
        r.state.events[0].snapshot._command.data.damageReason = "other";
      },
    ],
    [
      "wrong child stage",
      (r: any) => {
        r.state.records.find((row: OpRecord) => row.data.sourceId).data.stage =
          "inspection";
      },
    ],
    [
      "wrong child quantity",
      (r: any) => {
        r.state.records.find((row: OpRecord) => row.data.sourceId).data
          .firstPairs++;
      },
    ],
    [
      "wrong child source",
      (r: any) => {
        r.state.records.find(
          (row: OpRecord) => row.data.sourceId,
        ).data.sourceId = "other";
      },
    ],
    [
      "wrong child assignee",
      (r: any) => {
        r.state.records.find((row: OpRecord) => row.data.sourceId).assigneeId =
          99;
      },
    ],
    [
      "contradictory child receipt",
      (r: any) => {
        r.records = [
          structuredClone(
            r.state.records.find((row: OpRecord) => row.data.sourceId),
          ),
        ];
        r.records[0].assigneeId = 99;
      },
    ],
    [
      "duplicated child",
      (r: any) => {
        const child = structuredClone(
          r.state.records.find((row: OpRecord) => row.data.sourceId),
        );
        child.id = "duplicated";
        r.records = [child];
      },
    ],
  ] as const)("rejects %s before UI success", (_name, mutate) => {
    const f = fixture();
    mutate(f.result);
    expect(() => check(f)).toThrow("لم يكتمل تأكيد");
  });
  it("rejects synchronized but wrong receipt copies and does not mutate historical order totals/date", () => {
    const f = fixture(),
      order = make("order", "production_order", { pairs: 30, orderDate: at });
    f.before.records.push(order);
    for (const row of [
      f.result.record,
      f.result.state.records[0],
      f.result.snapshot.records[0],
    ])
      row.data.remainingFirstPairs = 0;
    expect(() => check(f)).toThrow();
    expect(order.data).toEqual({ pairs: 30, orderDate: at });
  });
  it("does not treat statuses alone, placeholders or unsafe SVG as completed custody", () => {
    const f = fixture({}, { firstPairs: 22, secondPairs: 5 });
    expect(isCompletedStageCustody(f.result.record)).toBe(true);
    for (const value of [
      "",
      "signed",
      "data:image/svg+xml;charset=utf-8,not-svg",
      "data:image/svg+xml;charset=utf-8," +
        encodeURIComponent('<svg onload="bad()"></svg>'),
    ]) {
      f.result.record.data.deliverySignature = value;
      expect(isCompletedStageCustody(f.result.record)).toBe(false);
    }
  });
});
