import "dotenv/config";
import { sql } from "drizzle-orm";
import { getDb } from "../server/db";
import { ensureOperationsSchema } from "../server/operations-repository";

/** Additive provisioning only. Never deletes records or alters the legacy users schema. */
async function main() {
  const db = await getDb();
  if (!db) throw new Error("قاعدة بيانات المشروع غير متاحة");
  const countUsers = async () => {
    const [rows] = await db.execute(sql`SELECT COUNT(*) AS total FROM users`);
    return Number((rows as unknown as { total: number }[])[0].total);
  };
  const usersBefore = await countUsers();
  await ensureOperationsSchema();
  await db.execute(sql.raw("CREATE TABLE IF NOT EXISTS op_files (file_key VARCHAR(255) PRIMARY KEY, owner_id INT NOT NULL, name VARCHAR(255) NOT NULL, mime VARCHAR(60) NOT NULL, byte_count INT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX (owner_id))"));
  const usersAfter = await countUsers();
  if (usersBefore !== usersAfter) throw new Error("تغير عدد الحسابات أثناء التهيئة؛ راجع النشاط المتزامن قبل المتابعة");
  const [rows] = await db.execute(sql`SELECT (SELECT COUNT(*) FROM op_documents WHERE namespace='v2') AS documents, (SELECT COUNT(*) FROM op_events WHERE namespace='v2') AS events, (SELECT COUNT(*) FROM op_movements WHERE namespace='v2') AS movements`);
  console.log(JSON.stringify({ additiveSetup: true, accountsPreserved: true, accounts: usersAfter, operations: (rows as unknown as object[])[0] }));
}
main().then(() => process.exit(0)).catch(error => { console.error(error instanceof Error ? error.message : "فشلت تهيئة العمليات"); process.exit(1); });
