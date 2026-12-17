import "dotenv/config";
import mysql from "mysql2/promise";
import { writeFileSync } from "node:fs";
import {
  runOperationsCommand,
  getOperationsSnapshot,
} from "../server/operations-repository";
import { hashPassword } from "../server/password-security";
import type { OpActor, OpRecord, OpData } from "../shared/operations-model";

async function main() {
  const uri = process.env.DATABASE_URL;
  if (
    process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1" ||
    !uri ||
    !["127.0.0.1", "localhost"].includes(new URL(uri).hostname)
  )
    throw new Error("Refusing factory writes");
  const connection = await mysql.createConnection(uri),
    password = await hashPassword("Sultan-Test-Only-2026!");
  const orderAttachment = { key: "private/operations/1/order-design.pdf", name: "تصميم اختبار.pdf", mime: "application/pdf" };
  // Metadata only in the isolated op_files table created by operations-test-seed; no storage upload or real file.
  await connection.query("INSERT INTO op_files (file_key,owner_id,name,mime,byte_count) VALUES (?,?,?,?,0)", [orderAttachment.key, 1, orderAttachment.name, orderAttachment.mime]);
  await connection.query(
    "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (2,'tracking-director','مدير اختبار التتبع','tracking-director','director@example.invalid',?,'manager','production',1)",
    [password],
  );
  const route = ["rosso", "qalb", "kawiya", "inspection", "packing", "storage"];
  for (const [i, department] of route.entries())
    await connection.query(
      "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (?,?,?,?,?,?,'user',?,1)",
      [
        10 + i,
        `tracking-${department}`,
        `اختبار ${department}`,
        `tracking-${department}`,
        `${department}@example.invalid`,
        password,
        department,
      ],
    );
  await connection.end();
  const admin: OpActor = {
    id: 1,
    name: "أدمن تجربة الواجهة",
    role: "admin",
    department: "production",
    isActive: 1,
  };
  const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
  let index = 0;
  const run = async (action: string, data: OpData = {}, record?: OpRecord) => {
    const current = record
      ? (await getOperationsSnapshot(admin)).records.find(
          (r) => r.id === record.id,
        )!
      : undefined;
    return (
      await runOperationsCommand(
        {
          key: `tracking-ui-${++index}`,
          action,
          data,
          ...(current ? { id: current.id, version: current.version } : {}),
        },
        admin,
      )
    ).record!;
  };
  const order = await run("order.submit", {
    name: "منتج اختبار التتبع",
    size: "M",
    color: "أبيض",
    pairs: 36,
    orderKind: "sample",
    type: "رياضي",
    source: "warehouse",
    customer: { name: "عميل اختبار", phone: "0500000000" },
    dueAt: "2026-12-22T11:30:00.000Z",
    signature,
    attachments: [orderAttachment],
  });
  const machine = await run("machine.save", { name: "RB1" }),
    shift = await run("shift.save", { name: "صباحية" });
  const stages: OpRecord[] = [],
    batches: OpRecord[] = [],
    labels: OpRecord[][] = [];
  for (const firstPairs of [24, 12]) {
    const batch = await run("batch.start", {
      orderId: order.id,
      machineId: machine.id,
      shiftId: shift.id,
      name: order.data.name,
      size: order.data.size,
      color: order.data.color,
      type: order.data.type,
      signature,
    });
    batches.push(batch);
    await run(
      "batch.finish",
      {
        firstPairs,
        secondPairs: 0,
        needles: 0,
        yarnUsedGrams: 0,
        wasteGrams: 0,
        components: [],
        signature,
      },
      batch,
    );
    await run("batch.send", { receiverId: 10, signature }, batch);
    let stage: OpRecord | undefined;
    for (const [i, name] of route.entries()) {
      stage = (await getOperationsSnapshot(admin)).records.find(
        (r) =>
          r.kind === "stage" &&
          r.data.batchId === batch.id &&
          r.data.stage === name,
      )!;
      await run("stage.receive", { signature }, stage);
      if (name !== "storage")
        await run(
          "stage.deliver",
          { firstPairs, secondPairs: 0, receiverId: 11 + i, signature },
          stage,
        );
    }
    stages.push(stage!);
    const created: OpRecord[] = [];
    for (let i = 0; i < firstPairs / 12; i++)
      created.push(
        await run(
          "label.create",
          { packPairs: 12, grade: "first", price: 20 },
          stage,
        ),
      );
    labels.push(created);
  }
  await run(
    "stock.transfer",
    { labelIds: [labels[0][0].id], labelsAttached: true, signature },
    stages[0],
  );
  const snapshot = await getOperationsSnapshot(admin),
    currentOrder = snapshot.records.find((r) => r.id === order.id)!;
  if (currentOrder.status !== "sent" || currentOrder.data.storedPairs !== 12)
    throw new Error("Partial fixture is invalid");
  writeFileSync(
    "/tmp/order-tracking-ui-fixture.json",
    JSON.stringify(
      {
        order: currentOrder,
        stages: stages.map((r) => r.id),
        batches: batches.map((r) => r.id),
        signature,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    "Isolated tracking UI fixture ready: 36 ordered / 12 stored / 24 remaining; no factory writes.",
  );
}
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
