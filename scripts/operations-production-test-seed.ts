import "dotenv/config";
import { sql } from "drizzle-orm";
import { getDb } from "../server/db";
import { hashPassword } from "../server/password-security";

async function main() {
  const uri = process.env.DATABASE_URL;
  if (
    process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1" ||
    !uri ||
    !["127.0.0.1", "localhost"].includes(new URL(uri).hostname)
  )
    throw new Error("Refusing factory database");
  const db = await getDb();
  if (!db) throw new Error("No isolated database");
  const password = await hashPassword("Sultan-Test-Only-2026!");
  await db.execute(sql`INSERT INTO users (openId,name,username,email,department,position,password,role,isActive) VALUES
    ('production-ui-rosso','موظف روسو الاختبار','production-ui-rosso','production-ui-rosso@example.invalid','rosso','موظف روسو',${password},'user',1)`);
  console.log("Isolated Rosso receiver ready; no factory accounts copied");
}
main()
  .then(() => process.exit(0))
  .catch(() => {
    console.error("Isolated production account setup failed");
    process.exit(1);
  });
