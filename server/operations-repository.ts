import { sql, type SQL } from "drizzle-orm";
import { getDb } from "./db";
import { directoryRestorationCommands } from "../shared/operations-directory";
import {
  applyCommand,
  operationDepartment,
  OperationsError,
  permissionsFor,
  visibleState,
} from "../shared/operations-engine";
import {
  type OpActor,
  type OpCommand,
  type OpData,
  type OpEvent,
  type OpMovement,
  type OpRecord,
  type OpSnapshot,
  type OpState,
  STAGE_NAMES,
} from "../shared/operations-model";

export const OPERATIONS_NAMESPACE = "v2";
/** Structural interface also supports isolated Drizzle instances in tests. Never use an in-memory fallback. */
export interface OperationsDatabase {
  execute(query: SQL): Promise<any>;
  transaction<T>(
    fn: (tx: OperationsDatabase) => Promise<T>,
    config?: {
      isolationLevel?: "serializable" | "repeatable read" | "read committed";
      accessMode?: "read write" | "read only";
    },
  ): Promise<T>;
}
async function database(
  provided?: OperationsDatabase,
): Promise<OperationsDatabase> {
  const db = provided ?? (await getDb());
  if (!db) throw new Error("قاعدة بيانات العمليات غير متاحة");
  return db as OperationsDatabase;
}
function rows(result: any): any[] {
  if (!Array.isArray(result) || !Array.isArray(result[0]))
    throw new Error("استجابة قاعدة البيانات غير صالحة");
  return result[0];
}
function json<T>(value: unknown): T {
  if (typeof value === "string") return JSON.parse(value) as T;
  if (Buffer.isBuffer(value)) return JSON.parse(value.toString("utf8")) as T;
  if (value && typeof value === "object") return value as T;
  throw new Error("مستند عمليات تالف");
}

/** Explicit provisioning ONLY: not imported by startup and never automatically called by a read or command.
 * All DDL is additive and confined to op_*; the legacy namespace and users schema are untouched here.
 */
export async function ensureOperationsSchema(
  provided?: OperationsDatabase,
): Promise<void> {
  const db = await database(provided);
  const statements = [
    `CREATE TABLE IF NOT EXISTS op_meta (namespace VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY, revision BIGINT UNSIGNED NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS op_documents (namespace VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, kind VARCHAR(40) NOT NULL, reference VARCHAR(100) NOT NULL, owner_id INT NOT NULL, assignee_id INT NULL, version INT UNSIGNED NOT NULL, document JSON NOT NULL, PRIMARY KEY (namespace,id), UNIQUE KEY op_document_reference (namespace,reference), KEY op_document_kind_owner (namespace,kind,owner_id), KEY op_document_assignee (namespace,assignee_id))`,
    `CREATE TABLE IF NOT EXISTS op_events (namespace VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, idempotency_key VARCHAR(240) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, record_id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, action VARCHAR(60) NOT NULL, actor_id INT NOT NULL, event JSON NOT NULL, PRIMARY KEY (namespace,id), UNIQUE KEY op_event_idempotency (namespace,idempotency_key), KEY op_event_record (namespace,record_id))`,
    `CREATE TABLE IF NOT EXISTS op_movements (namespace VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, movement_key VARCHAR(240) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, record_id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, batch_id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NULL, barcode VARCHAR(100) NOT NULL, product_name VARCHAR(255) NOT NULL, product_size VARCHAR(100) NOT NULL, product_color VARCHAR(100) NOT NULL, grade VARCHAR(10) NOT NULL, pairs INT UNSIGNED NOT NULL, movement_type VARCHAR(20) NOT NULL, actor_id INT NOT NULL, occurred_at VARCHAR(40) NOT NULL, movement JSON NOT NULL, PRIMARY KEY (namespace,id), UNIQUE KEY op_movement_idempotency (namespace,movement_key), KEY op_movement_stock (namespace,barcode,grade), KEY op_movement_record (namespace,record_id))`,
  ];
  for (const statement of statements) await db.execute(sql.raw(statement));
  // Explicit setup only: upgrade already provisioned v2 without touching any legacy table or row.
  const columns = rows(
    await db.execute(
      sql`SELECT CHARACTER_MAXIMUM_LENGTH AS max_length FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='op_movements' AND COLUMN_NAME='movement_type'`,
    ),
  );
  if (columns.length !== 1) throw new Error("عمود نوع حركة العمليات غير موجود");
  if (Number(columns[0].max_length) < 20)
    await db.execute(
      sql.raw(
        "ALTER TABLE op_movements MODIFY COLUMN movement_type VARCHAR(20) NOT NULL",
      ),
    );
  await db.execute(
    sql`INSERT IGNORE INTO op_meta (namespace,revision) VALUES (${OPERATIONS_NAMESPACE},0)`,
  );
}
async function loadState(
  tx: OperationsDatabase,
  lock: boolean,
): Promise<OpState> {
  const meta = rows(
    await tx.execute(
      lock
        ? sql`SELECT revision FROM op_meta WHERE namespace=${OPERATIONS_NAMESPACE} FOR UPDATE`
        : sql`SELECT revision FROM op_meta WHERE namespace=${OPERATIONS_NAMESPACE}`,
    ),
  );
  if (meta.length !== 1)
    throw new Error(
      "مخطط العمليات غير مُهيأ؛ نفّذ ensureOperationsSchema في إجراء تهيئة مستقل",
    );
  const revision = Number(meta[0].revision);
  if (!Number.isSafeInteger(revision) || revision < 0)
    throw new Error("إصدار نطاق العمليات تالف");
  const documents = rows(
    await tx.execute(
      sql`SELECT document FROM op_documents WHERE namespace=${OPERATIONS_NAMESPACE} ORDER BY id`,
    ),
  );
  const events = rows(
    await tx.execute(
      sql`SELECT event FROM op_events WHERE namespace=${OPERATIONS_NAMESPACE} ORDER BY id`,
    ),
  );
  const movements = rows(
    await tx.execute(
      sql`SELECT movement FROM op_movements WHERE namespace=${OPERATIONS_NAMESPACE} ORDER BY id`,
    ),
  );
  const state: OpState = {
    revision,
    records: documents.map((row) => json<OpRecord>(row.document)),
    events: events.map((row) => json<OpEvent>(row.event)),
    movements: movements.map((row) => json<OpMovement>(row.movement)),
  };
  // Fail closed rather than manufacture zero balances from corrupt JSON or duplicate records.
  if (
    new Set(state.records.map((r) => r.id)).size !== state.records.length ||
    state.records.some(
      (r) =>
        !r.id ||
        !r.kind ||
        !Number.isSafeInteger(r.version) ||
        r.version < 1 ||
        !r.data,
    )
  )
    throw new Error("سجلات العمليات تالفة");
  if (
    state.movements.some(
      (m) =>
        !Number.isSafeInteger(m.pairs) ||
        m.pairs <= 0 ||
        !["in", "sale", "return", "correction_in", "correction_out"].includes(
          m.type,
        ) ||
        !["first", "second"].includes(m.grade),
    )
  )
    throw new Error("حركات المخزون تالفة");
  return state;
}
async function activeStaff(tx: OperationsDatabase): Promise<OpActor[]> {
  // Intentionally explicit columns: passwords, emails, openIds and tokens are never selected.
  return rows(
    await tx.execute(
      sql`SELECT id,name,role,department,position,isActive,allowedSections,toolPermissions FROM users WHERE isActive=1 ORDER BY id`,
    ),
  ).map((row) => ({
    id: Number(row.id),
    name: String(row.name),
    role: String(row.role),
    department: row.department,
    position: row.position,
    isActive: Number(row.isActive),
    allowedSections: row.allowedSections,
    toolPermissions: row.toolPermissions,
  }));
}
function authenticatedActor(staff: OpActor[], supplied: OpActor): OpActor {
  const actor = staff.find((a) => a.id === supplied.id);
  if (!actor)
    throw new OperationsError("FORBIDDEN", "الحساب غير موجود أو غير مفعّل");
  return actor; // Ignore client/context permission claims: authoritative current DB directory wins.
}
function snapshot(
  state: OpState,
  staff: OpActor[],
  actor: OpActor,
): OpSnapshot {
  return {
    ...visibleState(state, actor),
    staff: staff.map(({ id, name, department, role, position }) => ({
      id,
      name,
      department,
      role,
      position,
    })),
    permissions: permissionsFor(actor),
    serverTime: new Date().toISOString(),
  };
}
/** Consistent read transaction; missing schema, connectivity and SQL errors always propagate. */
export async function getOperationsSnapshot(
  actor: OpActor,
  provided?: OperationsDatabase,
): Promise<OpSnapshot> {
  const db = await database(provided);
  return db.transaction(
    async (tx) => {
      const state = await loadState(tx, false);
      const staff = await activeStaff(tx);
      return snapshot(state, staff, authenticatedActor(staff, actor));
    },
    { isolationLevel: "repeatable read" },
  ); // SELECT-only; TiDB rejects START TRANSACTION READ ONLY.
}
/** Explicit reference-only restoration. Never called on startup, snapshot or an ordinary command. */
export async function restoreOperationsDirectory(
  suppliedActor: OpActor,
  provided?: OperationsDatabase,
) {
  const db = await database(provided);
  return db.transaction(async tx => {
    const before = await loadState(tx, true);
    const staff = await activeStaff(tx);
    const actor = authenticatedActor(staff, suppliedActor);
    if (actor.role !== "admin") throw new OperationsError("FORBIDDEN", "استعادة الدليل للأدمن فقط");
    const commands = directoryRestorationCommands(before);
    let after = before;
    const at = new Date();
    for (const command of commands) after = applyCommand(after, command, actor, at).state;
    if (commands.length) await persist(tx, before, after);
    return {
      restoredMachines: commands.filter(command => command.action === "machine.save").length,
      restoredShifts: commands.filter(command => command.action === "shift.save").length,
      machines: after.records.filter(record => record.kind === "machine").length,
      shifts: after.records.filter(record => record.kind === "shift").length,
      activeEmployees: staff.length,
      operationalRecords: after.records.filter(record => !["machine", "shift"].includes(record.kind)).length,
      movements: after.movements.length,
      revision: after.revision,
    };
  }, { isolationLevel: "read committed", accessMode: "read write" });
}
function validateTargets(
  command: OpCommand,
  state: OpState,
  staff: OpActor[],
  actor: OpActor,
): void {
  const d = command.data,
    record = state.records.find((r) => r.id === command.id);
  const find = (id: unknown): OpActor => {
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)
      throw new OperationsError("BAD_REQUEST", "يجب اختيار موظف صالح");
    const target = staff.find((a) => a.id === id);
    if (!target)
      throw new OperationsError(
        "BAD_REQUEST",
        "الموظف المستهدف غير موجود أو غير مفعّل",
      );
    return target;
  };
  // Validate even irrelevant target fields so callers cannot silently store nonexistent personnel.
  if (d.receiverId !== undefined) {
    const target = find(d.receiverId);
    let expected: string | undefined;
    if (command.action === "batch.send") expected = "rosso";
    if (command.action === "stage.deliver" && record) {
      const route =
        record.data.type === "مانع انزلاق"
          ? [
              "rosso",
              "qalb",
              "antislip",
              "kawiya",
              "inspection",
              "packing",
              "storage",
            ]
          : ["rosso", "qalb", "kawiya", "inspection", "packing", "storage"];
      expected = route[route.indexOf(record.data.stage) + 1];
    }
    if (["order.send", "order.submit"].includes(command.action)) expected = "production";
    if (
      expected &&
      target.role !== "admin" &&
      operationDepartment(target) !== expected &&
      !(expected === "storage" && operationDepartment(target) === "warehouse")
    )
      throw new OperationsError(
        "BAD_REQUEST",
        "قسم المستلم لا يطابق المرحلة التالية",
      );
    if (
      ["order.send", "order.submit"].includes(command.action) &&
      target.role !== "admin" &&
      !["manager", "supervisor"].includes(target.role)
    )
      throw new OperationsError(
        "BAD_REQUEST",
        "أمر الإنتاج يرسل إلى مدير الإنتاج",
      );
  }
  if (command.action === "batch.send" || command.action === "stage.deliver")
    find(d.receiverId);
  if (command.action === "goal.save") {
    const id = d.assigneeId ?? record?.data.assigneeId;
    const target = find(id);
    if (
      actor.role !== "admin" &&
      operationDepartment(target) !== operationDepartment(actor)
    )
      throw new OperationsError(
        "FORBIDDEN",
        "لا يمكن تعيين هدف لمسؤول خارج قسمك",
      );
  }
  if (d.assigneeId !== undefined) find(d.assigneeId);
  if (["order.send", "order.submit"].includes(command.action) && d.assigneeId !== undefined) {
    const target = find(d.assigneeId);
    if (
      target.role !== "admin" &&
      !(
        operationDepartment(target) === "production" &&
        ["manager", "supervisor"].includes(target.role)
      )
    )
      throw new OperationsError(
        "BAD_REQUEST",
        "أمر الإنتاج يرسل إلى مدير الإنتاج",
      );
  }
  if (d.planId !== undefined && d.planId !== null && d.planId !== "") {
    const plan = state.records.find(
      (r) => r.id === d.planId && r.kind === "goal",
    );
    if (!plan)
      throw new OperationsError("BAD_REQUEST", "الخطة المرتبطة غير موجودة");
  }
  if (
    record?.kind === "stage" &&
    !Object.hasOwn(STAGE_NAMES, record.data.stage)
  )
    throw new OperationsError("BAD_REQUEST", "مرحلة غير صالحة");
}
async function validatePrivateFiles(
  tx: OperationsDatabase,
  command: OpCommand,
  state: OpState,
  actor: OpActor,
): Promise<void> {
  const inputs = [
    ...(Array.isArray(command.data.attachments)
      ? command.data.attachments
      : []),
    ...(command.data.image ? [command.data.image] : []),
    ...(Array.isArray(command.data.replacement?.attachments)
      ? command.data.replacement.attachments
      : []),
    ...(command.data.replacement?.image
      ? [command.data.replacement.image]
      : []),
  ];
  for (const input of inputs) {
    const key = typeof input === "string" ? input : input?.key;
    if (
      typeof key !== "string" ||
      !key.startsWith("private/operations/") ||
      key.includes("..") ||
      key.length > 255
    )
      throw new OperationsError(
        "BAD_REQUEST",
        "ارفع المرفق أو الصورة عبر خدمة الملفات الخاصة أولًا",
      );
    const files = rows(
      await tx.execute(
        sql`SELECT owner_id FROM op_files WHERE file_key=${key}`,
      ),
    );
    if (files.length !== 1)
      throw new OperationsError("BAD_REQUEST", "المرفق الخاص غير موجود");
    const authorized =
      Number(files[0].owner_id) === actor.id ||
      actor.role === "admin" ||
      visibleState(state, actor).records.some((r) =>
        JSON.stringify(r.data).includes(JSON.stringify(key)),
      );
    if (!authorized)
      throw new OperationsError(
        "FORBIDDEN",
        "لا تملك صلاحية ربط هذا المرفق الخاص",
      );
  }
}
async function persist(
  tx: OperationsDatabase,
  before: OpState,
  after: OpState,
): Promise<void> {
  const versions = new Map(before.records.map((r) => [r.id, r.version]));
  for (const r of after.records) {
    if (versions.get(r.id) === r.version) continue;
    const payload = JSON.stringify(r);
    await tx.execute(
      sql`INSERT INTO op_documents (namespace,id,kind,reference,owner_id,assignee_id,version,document) VALUES (${OPERATIONS_NAMESPACE},${r.id},${r.kind},${r.reference},${r.ownerId},${r.assigneeId},${r.version},${payload}) ON DUPLICATE KEY UPDATE kind=VALUES(kind),reference=VALUES(reference),owner_id=VALUES(owner_id),assignee_id=VALUES(assignee_id),version=VALUES(version),document=VALUES(document)`,
    );
  }
  const eventIds = new Set(before.events.map((e) => e.id));
  for (const e of after.events)
    if (!eventIds.has(e.id))
      await tx.execute(
        sql`INSERT INTO op_events (namespace,id,idempotency_key,record_id,action,actor_id,event) VALUES (${OPERATIONS_NAMESPACE},${e.id},${e.key},${e.recordId},${e.action},${e.actorId},${JSON.stringify(e)})`,
      );
  const movementIds = new Set(before.movements.map((m) => m.id));
  for (const m of after.movements)
    if (!movementIds.has(m.id))
      await tx.execute(
        sql`INSERT INTO op_movements (namespace,id,movement_key,record_id,batch_id,barcode,product_name,product_size,product_color,grade,pairs,movement_type,actor_id,occurred_at,movement) VALUES (${OPERATIONS_NAMESPACE},${m.id},${m.key},${m.recordId},${m.batchId},${m.barcode},${m.name},${m.size},${m.color},${m.grade},${m.pairs},${m.type},${m.actorId},${m.at},${JSON.stringify(m)})`,
      );
  await tx.execute(
    sql`UPDATE op_meta SET revision=${after.revision} WHERE namespace=${OPERATIONS_NAMESPACE}`,
  );
}
/** All writes share one v2 lock row. Loading the ledger AFTER the lock makes simultaneous stock deductions serial. */
export async function runOperationsCommand(
  command: OpCommand,
  suppliedActor: OpActor,
  provided?: OperationsDatabase,
): Promise<{
  state: OpState;
  record?: OpRecord;
  idempotent: boolean;
  snapshot: OpSnapshot;
}> {
  const db = await database(provided);
  return db.transaction(
    async (tx) => {
      const before = await loadState(tx, true);
      const staff = await activeStaff(tx),
        actor = authenticatedActor(staff, suppliedActor);
      let productionReceiverId: number | undefined;
      // Retries are checked by the reducer before versions/target validation. The global key is DB-unique.
      if (!before.events.some((e) => e.key === command.key)) {
        validateTargets(command, before, staff, actor);
        await validatePrivateFiles(tx, command, before, actor);
        if (command.action === "order.submit") {
          const isDirector = (a: OpActor) => a.role === "admin" ||
            (operationDepartment(a) === "production" && ["manager", "supervisor"].includes(a.role));
          const existing = before.records.find(r => r.id === command.id);
          const requested = command.data.assigneeId ?? command.data.receiverId;
          const target = requested !== undefined
            ? staff.find(a => a.id === requested && isDirector(a))
            : staff.find(a => a.id === existing?.assigneeId && isDirector(a)) ??
              staff.find(a => operationDepartment(a) === "production" && ["manager", "supervisor"].includes(a.role));
          if (!target) throw new OperationsError("BAD_REQUEST", "لا يوجد مدير إنتاج مفعّل؛ عيّن مستلمًا صالحًا");
          productionReceiverId = target.id;
        }
        if (
          command.action === "order.send" &&
          command.data.assigneeId === undefined &&
          command.data.receiverId === undefined
        ) {
          const target = staff.find(
            (a) =>
              operationDepartment(a) === "production" &&
              ["manager", "supervisor"].includes(a.role),
          );
          if (!target)
            throw new OperationsError(
              "BAD_REQUEST",
              "لا يوجد مدير إنتاج مفعّل؛ عيّن مستلمًا صالحًا",
            );
          // Keep _command exactly as submitted so retries remain globally idempotent. Assignment is
          // passed separately to the reducer as the existing record's server-authoritative inbox.
          const record = before.records.find((r) => r.id === command.id);
          if (record) record.assigneeId = target.id;
        }
      }
      const result = applyCommand(before, command, actor, new Date(), { productionReceiverId });
      if (!result.idempotent) await persist(tx, before, result.state);
      const safe = snapshot(result.state, staff, actor);
      // Never return an unfiltered authoritative state across the RPC boundary.
      return {
        state: {
          revision: safe.revision,
          records: safe.records,
          events: safe.events,
          movements: safe.movements,
        },
        record: result.record,
        idempotent: result.idempotent,
        snapshot: safe,
      };
    },
    { isolationLevel: "read committed", accessMode: "read write" },
  );
}
