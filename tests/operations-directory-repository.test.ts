import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { sql, type SQL } from "drizzle-orm";
import { ensureOperationsSchema, getOperationsSnapshot, restoreOperationsDirectory, type OperationsDatabase } from "../server/operations-repository";
import type { OpActor } from "../shared/operations-model";
const isolated = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" && Boolean(process.env.DATABASE_URL);
const admin: OpActor = { id: 1, name: "مدير مستقل", role: "admin", isActive: 1 };
const production: OpActor = { id: 2, name: "إنتاج مستقل", role: "manager", department: "production", isActive: 1 };
describe.skipIf(!isolated)("reference restoration on isolated MySQL", () => {
  let pool: Pool, db: OperationsDatabase;
  beforeAll(async () => {
    if (!isolated) throw new Error("No shared database writes allowed");
    const uri = new URL(process.env.DATABASE_URL!);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname)) throw new Error("Reference tests require a local isolated database");
    const database = `reference_directory_${process.pid}_${Date.now()}`;
    const bootstrap = createPool(uri.toString());
    try { await bootstrap.query(`CREATE DATABASE ${database}`); }
    finally { await bootstrap.end(); }
    uri.pathname = `/${database}`;
    pool = createPool({ uri: uri.toString(), timezone: "Z" });
    const schema = readFileSync(new URL("../scripts/operations-test-schema.sql", import.meta.url), "utf8");
    for (const statement of schema.split(";").filter(s => s.trim())) await pool.query(statement);
    db = drizzle(pool) as unknown as OperationsDatabase;
    await db.execute(sql.raw("INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES (1,'reference-test-admin','مدير مستقل','reference-test-admin','admin@example.invalid','ISOLATED_ONLY_PASSWORD','admin',NULL,1),(2,'reference-test-production','إنتاج مستقل','reference-test-production','production@example.invalid','ISOLATED_ONLY_PASSWORD','manager','production',1),(3,'reference-test-disabled','موظف معطل','reference-test-disabled','disabled@example.invalid','ISOLATED_ONLY_PASSWORD','user','production',0)"));
    await db.execute(sql.raw("CREATE TABLE legacy_reference_sentinel (id INT PRIMARY KEY,payload JSON NOT NULL)"));
    await db.execute(sql.raw("INSERT INTO legacy_reference_sentinel VALUES(1,'{\"productionPairs\":99,\"machine\":\"RB1\"}')"));
    await ensureOperationsSchema(db);
  }, 60000);
  afterAll(async () => { await pool?.end(); });
  it("rolls back all references and events if persistence fails halfway", async () => {
    const dialect = new MySqlDialect();
    let inserted = 0;
    const failing: OperationsDatabase = {
      execute: query => db.execute(query),
      transaction: (fn, config) => db.transaction(tx => fn({
        execute: (query: SQL) => {
          if (dialect.sqlToQuery(query).sql.startsWith("INSERT INTO op_documents") && ++inserted === 3) throw new Error("isolated write failure");
          return tx.execute(query);
        },
        transaction: (callback, options) => tx.transaction(callback, options),
      }), config),
    };
    await expect(restoreOperationsDirectory(admin, failing)).rejects.toThrow("isolated write failure");
    const snapshot = await getOperationsSnapshot(admin, db);
    expect(snapshot.records).toEqual([]);
    expect(snapshot.events).toEqual([]);
    expect(snapshot.revision).toBe(0);
  });
  it("restores 23 machines and 3 shifts, preserving every account and no operational movements", async () => {
    const [usersBefore] = await pool.query("SELECT * FROM users ORDER BY id");
    const [legacyBefore] = await pool.query("SELECT * FROM legacy_reference_sentinel");
    expect(await restoreOperationsDirectory(admin, db)).toMatchObject({ restoredMachines: 23, restoredShifts: 3, machines: 23, shifts: 3, activeEmployees: 2, operationalRecords: 0, movements: 0 });
    const snapshot = await getOperationsSnapshot(production, db);
    expect(snapshot.records).toHaveLength(26);
    expect(snapshot.staff.map(r => r.id)).toEqual([1, 2]);
    expect(snapshot.records.every(r => ["machine", "shift"].includes(r.kind))).toBe(true);
    expect(snapshot.movements).toEqual([]);
    const [usersAfter] = await pool.query("SELECT * FROM users ORDER BY id");
    const [legacyAfter] = await pool.query("SELECT * FROM legacy_reference_sentinel");
    expect(usersAfter).toEqual(usersBefore);
    expect(legacyAfter).toEqual(legacyBefore);
  });
  it("does not duplicate or alter records, events or revisions on rerun", async () => {
    const before = await getOperationsSnapshot(admin, db);
    expect(await restoreOperationsDirectory(admin, db)).toMatchObject({ restoredMachines: 0, restoredShifts: 0 });
    const after = await getOperationsSnapshot(admin, db);
    expect(after.records).toEqual(before.records);
    expect(after.events).toEqual(before.events);
    expect(after.revision).toBe(before.revision);
  });
  it("does not permit restoration by a production account", async () => {
    await expect(restoreOperationsDirectory(production, db)).rejects.toThrow("للأدمن فقط");
  });
});
