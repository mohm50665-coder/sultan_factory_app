import { isGoalV2, monthlyGoalWriter } from "../shared/operations-goals";
import { calculateGoalProgress, type ReportSource } from "../shared/operations-reports";
import {
  canUseCommercialImport,
  readAuthorizedCommercialImportFile,
} from "./operations-commercial-file-source";
import { commercialCustomerCatalog } from "../shared/operations-commercial-domain";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "./db";
import { directoryRestorationCommands } from "../shared/operations-directory";
import { validateOrderComposition } from "../shared/operations-order-composition";
import { operationalBlockers } from "../shared/operations-admin-lifecycle";
import { isRetiredProductionOrderCommand } from "../shared/operations-order-cascade";
import {
  isSalesApprovalManager,
  productionOrderRequiresApproval,
} from "../shared/operations-order-approval";
import {
  imageReference,
  orderMediaForRecord,
  type OrderMediaFile,
} from "../shared/operations-order-media";
import {
  applyCommand,
  operationDepartment,
  OperationsError,
  permissionsFor,
  visibleState,
  isSafeOperationsInlineRaster,
  validateOperationsProductImage,
  resolveExecutionImageForFinish,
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

export interface LegacyOperationProduct {
  id: number | string;
  barcode: string;
  name: string;
  size: string | null;
  color: string | null;
  weightGrams: number | string | null;
  yarnDetails: unknown;
  imageUrl: string | null;
  attachments: unknown;
  isActive: number | string;
  createdBy: number | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

/** Only documented gram fields or explicit {name,grams} rows are interpreted. */
function legacyGramProfile(details: unknown): OpData {
  const object =
    details && typeof details === "object" && !Array.isArray(details)
      ? (details as OpData)
      : {};
  const grams = (value: unknown): number | null => {
    if (
      (typeof value !== "number" && typeof value !== "string") ||
      String(value).trim() === ""
    )
      return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 && number <= 2_147_483_647
      ? number
      : null;
  };
  const labels: Record<string, string> = {
    yarnRubber: "مطاط",
    yarnSpandex: "إسباندكس",
    yarnNylon: "نايلون",
    yarnCotton: "قطن",
    yarnBamboo: "بامبو",
    yarnSpan: "إسبان",
  };
  const inputs: OpData[] = Array.isArray(details)
    ? details
    : Array.isArray(object.components)
      ? object.components
      : Object.entries(labels)
          .filter(([key]) => object[key] != null)
          .map(([key, name]) => ({ name, grams: object[key] }));
  const components: { name: string; grams: number; unitPricePerKg: null }[] =
    [];
  const names = new Set<string>();
  let needsReview = false;
  for (const input of inputs) {
    const weight = grams(input?.grams);
    if (
      typeof input?.name !== "string" ||
      !input.name.trim() ||
      input.name.length > 100 ||
      weight === null ||
      names.has(input.name.trim())
    ) {
      needsReview = true;
      continue;
    }
    names.add(input.name.trim());
    components.push({
      name: input.name.trim(),
      grams: weight,
      unitPricePerKg: null,
    });
  }
  const pairWeightGrams = components.reduce(
    (sum, component) => sum + component.grams,
    0,
  );
  const declared = grams(object.yarnWeightPerPair);
  if (
    object.yarnWeightPerPair != null &&
    (declared === null || Math.abs((declared ?? 0) - pairWeightGrams) > 0.005)
  )
    needsReview = true;
  const result: OpData = {
    technicalProfile: components.length
      ? {
          components,
          pairWeightGrams,
          manufacturingCostPerPair: null,
          yarnCostPerPair: null,
          totalCostPerPair: null,
          currency: "SAR",
        }
      : null,
    ...(declared !== null ? { legacyDeclaredPairWeightGrams: declared } : {}),
    ...(needsReview ? { legacyTechnicalProfileNeedsReview: true } : {}),
  };
  // Copy only explicitly saved, valid percentages. Never derive a composition from gram weights.
  const composition = object.yarnComposition ?? object.yarns;
  if (composition !== undefined) {
    try {
      result.yarnComposition = validateOrderComposition(composition);
    } catch {
      /* Preserve raw history, but do not promote an invalid composition into active basics. */
    }
  }
  return result;
}

/** A virtual reference only: never inserted into op_documents or the legacy table. */
export function mapLegacyOperationProduct(
  row: LegacyOperationProduct,
): OpRecord {
  const id = Number(row.id);
  if (
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    typeof row.barcode !== "string" ||
    typeof row.name !== "string"
  )
    throw new Error("هوية منتج الدليل القديم تالفة");
  const timestamp = (value: Date | string) => {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()))
      throw new Error("تاريخ منتج الدليل القديم تالف");
    return date.toISOString();
  };
  const weightGrams = row.weightGrams === null ? null : Number(row.weightGrams);
  if (
    weightGrams !== null &&
    (!Number.isFinite(weightGrams) || weightGrams < 0)
  )
    throw new Error("وزن منتج الدليل القديم تالف");
  // Preserve saved details verbatim. Legacy yarnRubber/yarnCotton/etc are grams, NOT ratios.
  // No product type, composition percentage, or price is inferred from these values.
  const yarnDetails =
    row.yarnDetails == null ? null : json<unknown>(row.yarnDetails);
  const attachments =
    row.attachments == null ? [] : json<unknown>(row.attachments);
  return {
    id: `legacy-product-${id}`,
    kind: "product",
    reference: row.barcode,
    status: "active",
    version: 1,
    ownerId: row.createdBy == null ? 0 : Number(row.createdBy),
    assigneeId: null,
    createdAt: timestamp(row.createdAt),
    updatedAt: timestamp(row.updatedAt),
    data: {
      legacyProductId: id,
      legacyBarcode: row.barcode,
      name: row.name,
      size: row.size,
      color: row.color,
      weightGrams,
      yarnDetails,
      imageUrl: row.imageUrl,
      attachments,
      ...legacyGramProfile(yarnDetails),
    },
  };
}

/** Current v2 references always win, including tombstones: deletion must not resurrect legacy rows. */
export function operationProductCatalog(
  legacyRows: LegacyOperationProduct[],
  records: OpRecord[],
): OpRecord[] {
  const current = records.filter((record) => record.kind === "product");
  const replaced = new Set(
    current
      .map((record) => Number(record.data.legacyProductId))
      .filter((id) => Number.isSafeInteger(id) && id > 0),
  );
  return [
    ...legacyRows
      .filter(
        (row) => Number(row.isActive) === 1 && !replaced.has(Number(row.id)),
      )
      .map(mapLegacyOperationProduct),
    ...current.filter(
      (record) =>
        record.status === "active" &&
        operationalBlockers(records, record).length === 0,
    ),
  ];
}

export function canReadOperationProductCatalog(actor: OpActor): boolean {
  const permissions = permissionsFor(actor);
  return (
    actor.isActive !== 0 &&
    (permissions.some(
      (permission) =>
        permission === "orders" ||
        permission === "production" ||
        permission === "planning" ||
        permission === "sales",
    ) ||
      (permissions.includes("reports") &&
        [
          "upper_management",
          "board_representative",
          "board_chair",
          "executive_management",
        ].includes(operationDepartment(actor))))
  );
}

async function loadProductCatalog(
  tx: OperationsDatabase,
  state: OpState,
): Promise<OpRecord[]> {
  // Identity catalog, not stock: include ALL active products, even never produced / zero stock.
  // Do not swallow missing-table, permission, corrupt-JSON, or connectivity errors.
  const products = rows(
    await tx.execute(
      sql`SELECT id,barcode,name,size,color,weightGrams,yarnDetails,imageUrl,attachments,isActive,createdBy,createdAt,updatedAt FROM products WHERE isActive=1 ORDER BY id`,
    ),
  );
  return operationProductCatalog(products, state.records);
}

export interface LegacyOperationCustomer {
  id: number | string;
  customerCode: string;
  name: string;
  contactName?: string | null;
  contactPhone?: string | null;
  commercialRegister?: string | null;
  taxNumber?: string | null;
  nationalAddress?: string | null;
  municipalLicense?: string | null;
  email?: string | null;
  attachments?: unknown;
  sourceAccountCode?: string | null;
  sourceSellerName?: string | null;
  isActive: number | string;
  createdBy?: number | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}
/** Reference-only mapping. Missing legacy fields remain missing; never claim an accounting connection. */
export function mapLegacyOperationCustomer(
  row: LegacyOperationCustomer,
): OpRecord {
  const id = Number(row.id);
  if (
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    typeof row.name !== "string" ||
    !row.name.trim()
  )
    throw new Error("هوية عميل الدليل القديم تالفة");
  const timestamp = (value: Date | string) => {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()))
      throw new Error("تاريخ عميل الدليل القديم تالف");
    return date.toISOString();
  };
  const data: OpData = {
    legacyCustomerId: id,
    name: row.name,
    customerCode: row.customerCode,
    directorySource: "legacy",
    sourceLabel: "عميل محفوظ في الدليل القديم",
    readOnly: true,
  };
  for (const [target, source] of [
    ["responsible", "contactName"],
    ["phone", "contactPhone"],
    ["commercialRegistration", "commercialRegister"],
    ["taxNumber", "taxNumber"],
    ["nationalAddress", "nationalAddress"],
    ["shopLicense", "municipalLicense"],
    ["email", "email"],
    ["sourceAccountCode", "sourceAccountCode"],
    ["sourceSellerName", "sourceSellerName"],
  ] as const)
    if (typeof row[source] === "string" && row[source])
      data[target] = row[source];
  // Old attachment objects are read-only history, not proof of new required private document groups.
  if (row.attachments != null)
    data.legacyAttachments = json<unknown>(row.attachments);
  return {
    id: `legacy-customer-${id}`,
    kind: "customer",
    reference: row.customerCode || `LEGACY-CUSTOMER-${id}`,
    status: "active",
    version: 1,
    ownerId: Number(row.createdBy) || 0,
    assigneeId: null,
    createdAt: timestamp(row.createdAt),
    updatedAt: timestamp(row.updatedAt),
    data,
  };
}
export function canReadOperationCustomerCatalog(actor: OpActor): boolean {
  return (
    actor.isActive !== 0 &&
    (actor.role === "admin" ||
      permissionsFor(actor).includes("sales") ||
      (permissionsFor(actor).includes("reports") &&
        [
          "upper_management",
          "board_representative",
          "board_chair",
          "executive_management",
        ].includes(operationDepartment(actor))))
  );
}
async function loadCustomerCatalog(
  tx: OperationsDatabase,
  state: OpState,
): Promise<OpRecord[]> {
  // Historical isolated schemas may intentionally omit this unrelated legacy directory.
  // A metadata check distinguishes that case from corrupt rows/permissions/connectivity errors.
  const tables = rows(
    await tx.execute(
      sql`SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='customers'`,
    ),
  );
  const legacy = tables.length
    ? rows(
        await tx.execute(
          sql`SELECT id,customerCode,name,contactName,contactPhone,commercialRegister,taxNumber,nationalAddress,municipalLicense,email,attachments,sourceAccountCode,sourceSellerName,isActive,createdBy,createdAt,updatedAt FROM customers WHERE isActive=1 ORDER BY id`,
        ),
      ).map(mapLegacyOperationCustomer)
    : [];
  return commercialCustomerCatalog(state.records, legacy);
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
      sql`SELECT id,name,role,department,position,phone,isActive,allowedSections,toolPermissions FROM users WHERE isActive=1 ORDER BY id`,
    ),
  ).map((row) => ({
    id: Number(row.id),
    name: String(row.name),
    role: String(row.role),
    department: row.department,
    position: row.position,
    phone: row.phone,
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
  productCatalog?: OpRecord[],
  customerCatalog?: OpRecord[],
): OpSnapshot {
  const visible = visibleState(state, actor);
  const permissions = permissionsFor(actor);
  const readPlanning = visible.records.some(isGoalV2);
  if (readPlanning && !permissions.includes("planning")) permissions.push("planning");
  const serverTime = new Date().toISOString();
  const visibleRecordIds = new Set(visible.records.map(row => row.id));
  const visibleEventIds = new Set(visible.events.map(row => row.id));
  const visibleMovementIds = new Set(visible.movements.map(row => row.id));
  const scopeSources = <T extends { sources: ReportSource[]; sourceIds: string[] }>(value: T): T => {
    const sources = value.sources.filter(item => visibleRecordIds.has(item.recordId) &&
      (!item.eventId || visibleEventIds.has(item.eventId)) && (!item.movementId || visibleMovementIds.has(item.movementId)));
    return { ...value, sources, sourceIds: [...new Set(sources.map(item => item.recordId))] };
  };
  const goalProgressById = Object.fromEntries(visible.records.filter(isGoalV2).map(goal => {
    const progress = calculateGoalProgress(goal, state, new Date(serverTime));
    return [goal.id, { version: goal.version, contentVersion: goal.data.contentVersion,
      startAt: goal.data.startAt, endAt: goal.data.endAt, asOf: serverTime,
      progress: { ...scopeSources(progress), metrics: progress.metrics?.map(scopeSources), items: progress.items?.map(scopeSources) },
    }];
  }));
  return {
    ...visible,
    staff: staff.map(({ id, name, department, role, position, phone, isActive }) => ({
      id,
      name,
      department,
      role,
      position,
      phone,
      isActive,
    })),
    orderApprovalManagers: staff
      .filter(isSalesApprovalManager)
      .map((person) => ({ ...person })),
    permissions,
    goalWorkflowAccess: { readPlanning, canPrepare: monthlyGoalWriter(actor) },
    goalProgressById,
    serverTime,
    accountingCustomersStatus: "not_connected",
    ...(customerCatalog !== undefined && canReadOperationCustomerCatalog(actor)
      ? { customerCatalog }
      : {}),
    ...(productCatalog !== undefined && canReadOperationProductCatalog(actor)
      ? { productCatalog }
      : {}),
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
      const authenticated = authenticatedActor(staff, actor);
      const productCatalog = canReadOperationProductCatalog(authenticated)
        ? await loadProductCatalog(tx, state)
        : undefined;
      const customerCatalog = canReadOperationCustomerCatalog(authenticated)
        ? await loadCustomerCatalog(tx, state)
        : undefined;
      return snapshot(
        state,
        staff,
        authenticated,
        productCatalog,
        customerCatalog,
      );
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
  return db.transaction(
    async (tx) => {
      const before = await loadState(tx, true);
      const staff = await activeStaff(tx);
      const actor = authenticatedActor(staff, suppliedActor);
      if (actor.role !== "admin")
        throw new OperationsError("FORBIDDEN", "استعادة الدليل للأدمن فقط");
      const commands = directoryRestorationCommands(before);
      let after = before;
      const at = new Date();
      for (const command of commands)
        after = applyCommand(after, command, actor, at).state;
      if (commands.length) await persist(tx, before, after);
      return {
        restoredMachines: commands.filter(
          (command) => command.action === "machine.save",
        ).length,
        restoredShifts: commands.filter(
          (command) => command.action === "shift.save",
        ).length,
        machines: after.records.filter((record) => record.kind === "machine")
          .length,
        shifts: after.records.filter((record) => record.kind === "shift")
          .length,
        activeEmployees: staff.length,
        operationalRecords: after.records.filter(
          (record) => !["machine", "shift"].includes(record.kind),
        ).length,
        movements: after.movements.length,
        revision: after.revision,
      };
    },
    { isolationLevel: "read committed", accessMode: "read write" },
  );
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
  if (["order.approve", "order.reject"].includes(command.action)) {
    const target = staff.find(
      (person) => person.id === record?.data.approvalManagerId,
    );
    if (
      !record ||
      record.kind !== "production_order" ||
      !productionOrderRequiresApproval(record) ||
      record.status !== "pending_approval" ||
      record.assigneeId !== actor.id ||
      target?.id !== actor.id ||
      !isSalesApprovalManager(actor) ||
      !isSalesApprovalManager(target)
    )
      throw new OperationsError(
        "FORBIDDEN",
        "الاعتماد أو الرفض لمدير التسويق والمبيعات النشط المعيّن والمخوّل فقط",
      );
  }
  if (
    ["order.save", "order.submit", "order.send", "sales.toProduction"].includes(
      command.action,
    )
  ) {
    if (
      d.approvalManagerId !== undefined &&
      !isSalesApprovalManager(find(d.approvalManagerId))
    )
      throw new OperationsError(
        "BAD_REQUEST",
        "مدير الاعتماد يجب أن يكون مدير تسويق ومبيعات نشطًا ومخوّلًا",
      );
    if (
      d.productionAssigneeId !== undefined &&
      d.productionAssigneeId !== null
    ) {
      const target = find(d.productionAssigneeId);
      if (
        !permissionsFor(target).includes("orders") ||
        !(
          target.role === "admin" ||
          (operationDepartment(target) === "production" &&
            ["manager", "supervisor"].includes(target.role))
        )
      )
        throw new OperationsError(
          "BAD_REQUEST",
          "مستلم الإنتاج المقصود ليس مدير إنتاج مفعّلًا ومخوّلًا",
        );
    }
  }
  if (command.action === "order.receive" || command.action === "order.return") {
    if (!record || record.kind !== "production_order")
      throw new OperationsError("NOT_FOUND", "أمر الإنتاج غير موجود");
    const target = find(record.assigneeId);
    const director = (person: OpActor) =>
      person.role === "admin" ||
      (operationDepartment(person) === "production" &&
        ["manager", "supervisor"].includes(person.role));
    if (!director(target) || !permissionsFor(target).includes("orders"))
      throw new OperationsError(
        "BAD_REQUEST",
        "مستلم أمر الإنتاج ليس مدير إنتاج مفعّلًا ومخوّلًا",
      );
    if (
      actor.id !== target.id ||
      !director(actor) ||
      !permissionsFor(actor).includes("orders")
    )
      throw new OperationsError(
        "FORBIDDEN",
        "استلام أو إعادة أمر الإنتاج للمستلم المعيّن والمخوّل فقط",
      );
  }
  // Validate even irrelevant target fields so callers cannot silently store nonexistent personnel.
  if (d.receiverId !== undefined) {
    const target = find(d.receiverId);
    let expected: string | undefined;
    if (["batch.send", "batch.finishAndSend"].includes(command.action))
      expected = "rosso";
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
    if (["order.send", "order.submit"].includes(command.action))
      expected = "production";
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
  if (
    ["batch.send", "batch.finishAndSend", "stage.deliver"].includes(
      command.action,
    )
  )
    find(d.receiverId);
  if (command.action === "goal.save" && d.goalWorkflowVersion !== 2 && !isGoalV2(record)) {
    const id = d.assigneeId ?? record?.data.assigneeId;
    const target = find(id);
    const productionPlan = (d.goalType ?? record?.data.goalType) === "production";
    if (productionPlan && (d.productId ?? record?.data.productId)) {
      if (!(target.role === "admin" || operationDepartment(target) === "production") || !permissionsFor(target).includes("production"))
        throw new OperationsError("BAD_REQUEST", "اختر مسؤول إنتاج مفعّلًا ومخوّلًا أو أدمن لخطة الإنتاج");
    }
    if (
      actor.role !== "admin" &&
      !productionPlan &&
      operationDepartment(target) !== operationDepartment(actor)
    )
      throw new OperationsError(
        "FORBIDDEN",
        "لا يمكن تعيين هدف لمسؤول خارج قسمك",
      );
  }
  if (d.assigneeId !== undefined) find(d.assigneeId);
  if (
    ["order.send", "order.submit"].includes(command.action) &&
    d.assigneeId !== undefined
  ) {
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
  if (["order.send", "order.submit"].includes(command.action)) {
    for (const id of [d.receiverId, d.assigneeId].filter(
      (id) => id !== undefined,
    )) {
      if (!permissionsFor(find(id)).includes("orders"))
        throw new OperationsError(
          "BAD_REQUEST",
          "مستلم أمر الإنتاج غير مخوّل لوحدة الأوامر",
        );
    }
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
): Promise<ReadonlyMap<string, OrderMediaFile>> {
  const metadata = new Map<string, OrderMediaFile>();
  const inheritedImages: unknown[] = [];
  const inheritedDocuments: unknown[] = [];
  const orderAttachments: unknown[] = [];
  const commercialFiles: unknown[] = [];
  const receiptFiles: unknown[] = [];
  const sourceFiles: unknown[] = [];
  const commercialAction =
    [
      "invoice.save",
      "collection.save",
      "customer.save",
      "customer.importBatch",
      "stock.receive",
    ].includes(command.action) ||
    (["record.correct", "sales.deliver"].includes(command.action) &&
      existingCommercial(command, state)) ||
    (command.action === "sales.save" &&
      (!command.id || existingCommercial(command, state)));
  function existingCommercial(command: OpCommand, state: OpState) {
    return state.records.some(
      (row) =>
        row.id === command.id && row.data.commercialWorkflowVersion === 2,
    );
  }
  const collectCommercial = (data: OpData) => {
    if (Array.isArray(data.attachments))
      commercialFiles.push(...data.attachments);
    if (data.documents && typeof data.documents === "object")
      for (const group of Object.values(data.documents))
        if (Array.isArray(group)) commercialFiles.push(...group);
    if (Array.isArray(data.receiptAttachments)) {
      commercialFiles.push(...data.receiptAttachments);
      receiptFiles.push(...data.receiptAttachments);
    }
    if (Array.isArray(data.transferAttachments))
      commercialFiles.push(...data.transferAttachments);
    if (data.sourceFile) sourceFiles.push(data.sourceFile);
    if (data.source && typeof data.source === "object" && data.source.fileKey)
      sourceFiles.push(data.source.fileKey);
    if (Array.isArray(data.customers))
      for (const row of data.customers)
        if (row && typeof row === "object") collectCommercial(row);
    if (Array.isArray(data.rows))
      for (const row of data.rows)
        if (row && typeof row === "object") collectCommercial(row);
  };
  if (commercialAction) {
    const original = state.records.find((row) => row.id === command.id);
    if (
      original?.kind === "customer" &&
      ["customer.save", "record.correct"].includes(command.action)
    )
      collectCommercial(original.data);
    collectCommercial(command.data);
    if (
      command.data.replacement &&
      typeof command.data.replacement === "object"
    )
      collectCommercial(command.data.replacement);
  }
  const existing = state.records.find((row) => row.id === command.id);
  const useOrder = (order: OpRecord) => {
    if (Object.hasOwn(order.data, "orderMediaSnapshot")) {
      const snapshot = order.data.orderMediaSnapshot;
      if (snapshot?.image) inheritedImages.push(snapshot.image);
      if (snapshot?.document) inheritedDocuments.push(snapshot.document);
    } else if (Array.isArray(order.data.attachments)) {
      orderAttachments.push(...order.data.attachments);
    }
  };
  if (
    ["order.save", "order.submit", "order.send", "order.approve"].includes(
      command.action,
    )
  ) {
    const attachments = ["order.send", "order.approve"].includes(command.action)
      ? existing?.data.attachments
      : (command.data.attachments ?? existing?.data.attachments);
    if (Array.isArray(attachments)) orderAttachments.push(...attachments);
  }
  if (command.action === "sales.toProduction") {
    const attachments = command.data.attachments ?? existing?.data.attachments;
    if (Array.isArray(attachments)) orderAttachments.push(...attachments);
  }
  const orderIds =
    command.action === "batch.start"
      ? [command.data.orderId]
      : command.action === "batch.startGroup" &&
          Array.isArray(command.data.products)
        ? command.data.products.map((product: OpData) => product?.orderId)
        : [];
  for (const id of orderIds) {
    const order = state.records.find(
      (row) => row.kind === "production_order" && row.id === id,
    );
    if (order) useOrder(order);
  }
  if (
    existing &&
    [
      "batch.finish",
      "batch.finishAndSend",
      "batch.send",
      "stage.deliver",
    ].includes(command.action)
  ) {
    const snapshot = orderMediaForRecord(state.records, existing);
    if (snapshot?.image) inheritedImages.push(snapshot.image);
    if (snapshot?.document) inheritedDocuments.push(snapshot.document);
  }
  const images = [
    ...inheritedImages,
    ...orderAttachments.filter(
      (file: any) =>
        !!imageReference(file) ||
        ["image/png", "image/jpeg", "image/webp"].includes(file?.mime) ||
        /\.(?:png|jpe?g|webp)$/i.test(
          typeof file === "string" ? file : (file?.key ?? ""),
        ),
    ),
    ...(command.data.image ? [command.data.image] : []),
    ...(command.data.replacement?.image
      ? [command.data.replacement.image]
      : []),
    ...(command.action === "batch.startGroup" &&
    Array.isArray(command.data.products)
      ? command.data.products.flatMap((product: any) =>
          product?.image ? [product.image] : [],
        )
      : []),
  ];
  if (["batch.finish", "batch.finishAndSend"].includes(command.action)) {
    const batch = state.records.find(
      (row) => row.id === command.id && row.kind === "batch",
    );
    if (
      command.data.productionEntryVersion === 3 ||
      batch?.data.productionEntryVersion === 3
    ) {
      if (!batch)
        throw new OperationsError("NOT_FOUND", "دفعة الإنتاج غير موجودة");
      const { image } = resolveExecutionImageForFinish(
        state.records,
        batch,
        command.data.image,
        actor,
      );
      if (!images.includes(image)) images.push(image);
    }
  }
  const inputs = [
    ...commercialFiles,
    ...sourceFiles,
    ...orderAttachments,
    ...inheritedDocuments,
    ...(Array.isArray(command.data.attachments)
      ? command.data.attachments
      : []),
    ...(Array.isArray(command.data.replacement?.attachments)
      ? command.data.replacement.attachments
      : []),
    ...images,
  ];
  for (const input of inputs) {
    const image = images.includes(input);
    if (image) {
      validateOperationsProductImage(input);
      if (isSafeOperationsInlineRaster(input)) continue;
    }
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
        sql`SELECT owner_id,name,mime,byte_count FROM op_files WHERE file_key=${key}`,
      ),
    );
    if (files.length !== 1)
      throw new OperationsError("BAD_REQUEST", "المرفق الخاص غير موجود");
    if (
      image &&
      !["image/png", "image/jpeg", "image/webp"].includes(files[0].mime)
    )
      throw new OperationsError(
        "BAD_REQUEST",
        "صورة المنتج يجب أن تكون صورة raster خاصة فعلية، لا PDF أو ملفًا غير صورة",
      );
    if (
      commercialFiles.includes(input) &&
      (!Number.isSafeInteger(Number(files[0].byte_count)) ||
        Number(files[0].byte_count) <= 0 ||
        !["image/png", "image/jpeg", "image/webp", "application/pdf"].includes(
          files[0].mime,
        ))
    )
      throw new OperationsError(
        "BAD_REQUEST",
        "المستند التجاري يجب أن يكون PDF أو صورة خاصة فعلية غير فارغة",
      );
    if (
      receiptFiles.includes(input) &&
      !["image/png", "image/jpeg", "image/webp"].includes(files[0].mime)
    )
      throw new OperationsError(
        "BAD_REQUEST",
        "سند القبض يجب أن يكون صورة خاصة فعلية",
      );
    if (
      sourceFiles.includes(input) &&
      (Number(files[0].byte_count) <= 0 ||
        ![
          "application/pdf",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "application/vnd.ms-excel",
          "application/octet-stream",
        ].includes(files[0].mime))
    )
      throw new OperationsError(
        "BAD_REQUEST",
        "ملف مصدر الاستيراد يجب أن يكون Excel أو PDF خاصًا فعليًا",
      );
    if (
      orderAttachments.includes(input) &&
      !["image/png", "image/jpeg", "image/webp", "application/pdf"].includes(
        files[0].mime,
      )
    )
      throw new OperationsError(
        "BAD_REQUEST",
        "مرفق الأمر يجب أن يكون صورة raster أو PDF فعليًا",
      );
    if (
      (inheritedDocuments.includes(input) ||
        (orderAttachments.includes(input) &&
          (input?.mime === "application/pdf" || /\.pdf$/i.test(key)))) &&
      files[0].mime !== "application/pdf"
    )
      throw new OperationsError(
        "BAD_REQUEST",
        "وثيقة الأمر يجب أن تكون PDF خاصًا فعليًا",
      );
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
    metadata.set(key, {
      key,
      name: files[0].name,
      mime: files[0].mime,
      size: Number(files[0].byte_count),
    });
  }
  return metadata;
}
async function persist(
  tx: OperationsDatabase,
  before: OpState,
  after: OpState,
): Promise<void> {
  // Reducers produce the authoritative ledger diff. These deletions share the
  // op_meta lock and transaction with witness/updated shared records and events.
  const retainedEvents = new Set(after.events.map((e) => e.id));
  for (const event of before.events)
    if (!retainedEvents.has(event.id))
      await tx.execute(
        sql`DELETE FROM op_events WHERE namespace=${OPERATIONS_NAMESPACE} AND id=${event.id}`,
      );
  const retainedMovements = new Set(after.movements.map((m) => m.id));
  for (const movement of before.movements)
    if (!retainedMovements.has(movement.id))
      await tx.execute(
        sql`DELETE FROM op_movements WHERE namespace=${OPERATIONS_NAMESPACE} AND id=${movement.id}`,
      );
  const retainedRecords = new Set(after.records.map((r) => r.id));
  for (const record of before.records)
    if (!retainedRecords.has(record.id))
      await tx.execute(
        sql`DELETE FROM op_documents WHERE namespace=${OPERATIONS_NAMESPACE} AND id=${record.id}`,
      );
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
  records?: OpRecord[];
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
      let approvalManagerId: number | undefined;
      let productCatalog: OpRecord[] | undefined;
      let customerCatalog: OpRecord[] | undefined;
      let commercialImportSource:
        | { fileKey: string; fingerprint: string }
        | undefined;
      let orderMediaFiles: ReadonlyMap<string, OrderMediaFile> | undefined;
      // Retries are checked by the reducer before versions/target validation. The global key is DB-unique.
      if (
        !before.events.some((e) => e.key === command.key) &&
        !isRetiredProductionOrderCommand(before, command.key)
      ) {
        if (
          ["stock.receive", "customer.importBatch"].includes(command.action) &&
          !canUseCommercialImport(
            actor,
            command.action === "stock.receive" ? "stock" : "customers",
          )
        )
          throw new OperationsError(
            "FORBIDDEN",
            "استيراد وإدخال المخزون أو العملاء للحساب النشط المخوّل فقط",
          );
        validateTargets(command, before, staff, actor);
        orderMediaFiles = await validatePrivateFiles(
          tx,
          command,
          before,
          actor,
        );
        if (
          ["stock.receive", "customer.importBatch"].includes(command.action) &&
          command.data.source &&
          typeof command.data.source === "object"
        ) {
          const source = await readAuthorizedCommercialImportFile(
            command.data.source.fileKey,
            actor,
            tx,
            before,
          );
          commercialImportSource = {
            fileKey: source.key,
            fingerprint: source.fingerprint,
          };
        }
        if (
          [
            "sales.save",
            "stock.receive",
            "order.save",
            "order.submit",
            "order.receive",
            "goal.save",
            "sales.toProduction",
            "product.save",
            "product.cost",
            "product.delete",
          ].includes(command.action) &&
          (canReadOperationProductCatalog(actor) || command.action === "goal.save")
        )
          productCatalog = await loadProductCatalog(tx, before);
        if (
          canReadOperationCustomerCatalog(actor) &&
          [
            "sales.save",
            "invoice.save",
            "collection.save",
            "customer.save",
            "customer.importBatch",
            "record.correct",
          ].includes(command.action)
        )
          customerCatalog = await loadCustomerCatalog(tx, before);
        const existing = before.records.find((r) => r.id === command.id);
        const approvalSubmission =
          [
            "order.save",
            "order.submit",
            "order.send",
            "sales.toProduction",
          ].includes(command.action) &&
          (command.action === "sales.toProduction" ||
            !existing ||
            productionOrderRequiresApproval(existing));
        if (approvalSubmission) {
          const candidates = staff.filter(isSalesApprovalManager);
          const explicit = command.data.approvalManagerId;
          const assigned = candidates.find(
            (person) => person.id === existing?.data.approvalManagerId,
          );
          const target =
            explicit !== undefined
              ? candidates.find((person) => person.id === explicit)
              : (assigned ??
                (candidates.length === 1 ? candidates[0] : undefined));
          if (!target)
            throw new OperationsError(
              "BAD_REQUEST",
              candidates.length > 1
                ? "يوجد أكثر من مدير تسويق ومبيعات مؤهل؛ اختر مدير الاعتماد"
                : "لا يوجد مدير تسويق ومبيعات مفعّل ومخوّل؛ اختر مدير اعتماد صالحًا",
            );
          approvalManagerId = target.id;
        }
        if (
          approvalSubmission ||
          ["order.submit", "order.send", "order.approve"].includes(
            command.action,
          )
        ) {
          const isDirector = (a: OpActor) =>
            a.isActive === 1 &&
            permissionsFor(a).includes("orders") &&
            (a.role === "admin" ||
              (operationDepartment(a) === "production" &&
                ["manager", "supervisor"].includes(a.role)));
          const requested =
            command.data.productionAssigneeId ??
            command.data.assigneeId ??
            command.data.receiverId ??
            (existing?.kind === "production_order"
              ? productionOrderRequiresApproval(existing)
                ? (existing.data.productionAssigneeId ?? undefined)
                : (existing.assigneeId ?? undefined)
              : undefined);
          const target =
            requested !== undefined
              ? staff.find((a) => a.id === requested && isDirector(a))
              : staff.find(
                  (a) =>
                    operationDepartment(a) === "production" &&
                    ["manager", "supervisor"].includes(a.role) &&
                    isDirector(a),
                );
          if (!target && (!approvalSubmission || requested !== undefined))
            throw new OperationsError(
              "BAD_REQUEST",
              "لا يوجد مدير إنتاج مفعّل؛ عيّن مستلمًا صالحًا",
            );
          // Preserve an existing recipient unless the caller explicitly requests a change.
          // Keep the submitted command and the loaded before-state immutable for retry/persistence checks.
          productionReceiverId = target?.id;
        }
      }
      const result = applyCommand(before, command, actor, new Date(), {
        productionReceiverId,
        approvalManagerId,
        productCatalog,
        staff,
        orderMediaFiles,
        customerCatalog,
        commercialImportSource,
      });
      if (!result.idempotent) await persist(tx, before, result.state);
      if (
        productCatalog === undefined &&
        !result.idempotent &&
        canReadOperationProductCatalog(actor)
      )
        productCatalog = await loadProductCatalog(tx, result.state);
      if (
        canReadOperationCustomerCatalog(actor) &&
        customerCatalog === undefined
      )
        customerCatalog = await loadCustomerCatalog(tx, result.state);
      // Re-overlay new v2 changes without a second legacy read, and never read legacy on a retry.
      const safe = snapshot(
        result.state,
        staff,
        actor,
        productCatalog === undefined
          ? undefined
          : [
              ...productCatalog.filter(
                (record) =>
                  record.id.startsWith("legacy-product-") &&
                  !result.state.records.some(
                    (current) =>
                      current.kind === "product" &&
                      Number(current.data.legacyProductId) ===
                        Number(record.data.legacyProductId),
                  ),
              ),
              ...result.state.records.filter(
                (record) =>
                  record.kind === "product" &&
                  record.status === "active" &&
                  operationalBlockers(result.state.records, record).length ===
                    0,
              ),
            ],
        customerCatalog === undefined
          ? undefined
          : commercialCustomerCatalog(
              result.state.records,
              customerCatalog.filter((row) =>
                row.id.startsWith("legacy-customer-"),
              ),
            ),
      );
      // Never return an unfiltered authoritative state across the RPC boundary.
      return {
        state: {
          revision: safe.revision,
          records: safe.records,
          events: safe.events,
          movements: safe.movements,
        },
        record: result.record,
        ...(result.records
          ? {
              records: result.records.flatMap((record) => {
                const visible = safe.records.find(
                  (row) => row.id === record.id,
                );
                return visible ? [visible] : [];
              }),
            }
          : {}),
        idempotent: result.idempotent,
        snapshot: safe,
      };
    },
    { isolationLevel: "read committed", accessMode: "read write" },
  );
}
