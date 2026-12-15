import "dotenv/config";
import mysql from "mysql2/promise";
import { ensureOperationsSchema } from "../server/operations-repository";
import { hashPassword } from "../server/password-security";
import { getDb } from "../server/db";
import { sql } from "drizzle-orm";

async function main() {
  const uri = process.env.DATABASE_URL;
  if (process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1" || !uri || !["127.0.0.1", "localhost"].includes(new URL(uri).hostname)) throw new Error("التهيئة التجريبية ترفض قاعدة المصنع");
  const connection = await mysql.createConnection(uri);
  await connection.query("INSERT INTO users (openId,name,username,email,department,password,role,isActive) VALUES (?,?,?,?,?,?,?,?)", ["operations-ui-test", "أدمن تجربة الواجهة", "operations-ui-test", "operations-ui-test@example.invalid", "production", await hashPassword("Sultan-Test-Only-2026!"), "admin", 1]);
  await connection.end();
  await ensureOperationsSchema();
  const db = await getDb();
  if (!db) throw new Error("فشلت تهيئة قاعدة الاختبار");
  await db.execute(sql.raw("CREATE TABLE IF NOT EXISTS op_files (file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255) NOT NULL, mime VARCHAR(60) NOT NULL, byte_count INT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX (owner_id))"));
  console.log("واجهة الاختبار جاهزة؛ لا بيانات للمصنع ولا حسابات حقيقية في هذه البيئة");
}
main().then(() => process.exit(0)).catch(() => { console.error("فشلت تهيئة الواجهة المعزولة"); process.exit(1); });
