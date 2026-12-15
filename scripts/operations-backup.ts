import "dotenv/config";
import { createConnection } from "mysql2/promise";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { storagePut } from "../server/storage";

const dir = "/home/ubuntu/private-backups/sultan";
function key() {
  const secret = process.env.JWT_SECRET || process.env.MANUS_JWT_SECRET;
  if (!secret) throw new Error("Signing secret unavailable; backup stopped safely");
  return createHash("sha256").update("sultan-private-backup-v1:").update(secret).digest();
}
async function connection(uri: string) {
  const url = new URL(uri);
  return createConnection({ uri, timezone: "Z", dateStrings: true, ...(url.hostname.endsWith("tidbcloud.com") ? { ssl: { rejectUnauthorized: true } } : {}) });
}
async function backup() {
  if (!process.env.DATABASE_URL) throw new Error("Database unavailable");
  const db = await connection(process.env.DATABASE_URL);
  const tables: { name: string; ddl: string; rows: any[] }[] = [];
  try {
    await db.query("START TRANSACTION WITH CONSISTENT SNAPSHOT");
    const [list] = await db.query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'");
    for (const item of list as any[]) {
      const name = String(Object.values(item)[0]);
      const escaped = "`" + name.replace(/`/g, "``") + "`";
      const [ddl] = await db.query(`SHOW CREATE TABLE ${escaped}`);
      const [rows] = await db.query(`SELECT * FROM ${escaped}`);
      tables.push({ name, ddl: String((ddl as any[])[0]["Create Table"]), rows: rows as any[] });
      if (tables.length % 20 === 0) console.log(`Backed up ${tables.length} tables (read-only)`);
    }
    await db.rollback();
  } finally { await db.end(); }
  const payload = Buffer.from(JSON.stringify({ format: 1, at: new Date().toISOString(), tables }));
  const sha256 = createHash("sha256").update(payload).digest("hex");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ciphertext = Buffer.concat([cipher.update(gzipSync(payload)), cipher.final()]);
  const envelope = Buffer.from(JSON.stringify({ format: 1, cipher: "aes-256-gcm", keySource: "project signing secret", iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), sha256, data: ciphertext.toString("base64") }));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = `${dir}/before-operations-${Date.now()}.enc`;
  await writeFile(file, envelope, { mode: 0o600 });
  const checked = decode(envelope);
  if (checked.tables.length !== tables.length) throw new Error("Backup verification failed");
  const stored = await storagePut(`private/backups/before-operations-${Date.now()}.enc`, envelope, "application/octet-stream");
  await writeFile(`${dir}/latest.json`, JSON.stringify({ file, storageKey: stored.key, sha256, tableCount: tables.length, rowCount: tables.reduce((sum, table) => sum + table.rows.length, 0), verified: true, keySource: "JWT_SECRET / MANUS_JWT_SECRET; retain original signing secret to restore this encrypted backup" }, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ backup: "encrypted, verified and saved in private storage", tables: tables.length, rows: tables.reduce((sum, table) => sum + table.rows.length, 0) }));
}
function decode(bytes: Buffer) {
  const envelope = JSON.parse(bytes.toString());
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(envelope.iv, "base64"));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  const plain = gunzipSync(Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]));
  if (createHash("sha256").update(plain).digest("hex") !== envelope.sha256) throw new Error("Backup checksum mismatch");
  return JSON.parse(plain.toString()) as { tables: { name: string; ddl: string; rows: any[] }[] };
}
async function verifyOrRestore(file: string, restore: boolean) {
  const data = decode(await readFile(file));
  if (!restore) { console.log(JSON.stringify({ verified: true, tables: data.tables.length })); return; }
  const uri = process.env.OPERATIONS_RESTORE_DATABASE_URL;
  if (!uri || uri === process.env.DATABASE_URL) throw new Error("Restore requires a separate empty target database; live database refused");
  const db = await connection(uri);
  try {
    const [existing] = await db.query("SHOW TABLES");
    if ((existing as any[]).length) throw new Error("Restore target is not empty; overwrite refused");
    await db.query("SET FOREIGN_KEY_CHECKS=0");
    for (const table of data.tables) {
      await db.query(table.ddl);
      const name = "`" + table.name.replace(/`/g, "``") + "`";
      for (const row of table.rows) {
        const columns = Object.keys(row);
        const values = columns.map(column => {
          const v = row[column];
          return v && typeof v === "object" && v.type === "Buffer" ? Buffer.from(v.data) : v && typeof v === "object" ? JSON.stringify(v) : v;
        });
        await db.query(`INSERT INTO ${name} (${columns.map(c => "`" + c.replace(/`/g, "``") + "`").join(",")}) VALUES (${columns.map(() => "?").join(",")})`, values);
      }
      const [counts] = await db.query(`SELECT COUNT(*) AS n FROM ${name}`);
      if (Number((counts as any[])[0].n) !== table.rows.length) throw new Error("Restored row count mismatch");
    }
    console.log(JSON.stringify({ restored: true, tables: data.tables.length }));
  } finally { await db.end(); }
}
const [mode, file] = process.argv.slice(2);
(mode === "verify" || mode === "restore-empty" ? verifyOrRestore(file, mode === "restore-empty") : backup()).catch(error => { console.error(error.message); process.exitCode = 1; });
