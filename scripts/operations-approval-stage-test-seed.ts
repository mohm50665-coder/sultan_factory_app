import "dotenv/config";
import { sql } from "drizzle-orm";
import { getDb } from "../server/db";
import { hashPassword } from "../server/password-security";

async function main() {
  const uri = process.env.DATABASE_URL;
  if (process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1" || !uri ||
      !["127.0.0.1", "localhost"].includes(new URL(uri).hostname))
    throw new Error("Refusing factory database");
  const db = await getDb();
  if (!db) throw new Error("No isolated database");
  const password = await hashPassword("Sultan-Test-Only-2026!");
  await db.execute(sql`INSERT INTO users (openId,name,username,email,department,position,password,role,isActive) VALUES
    ('orders-ui-marketing','مدير التسويق والمبيعات للاختبار','orders-ui-marketing','orders-ui-marketing@example.invalid','sales','مدير التسويق والمبيعات',${password},'manager',1),
    ('orders-ui-sales-worker','موظف مبيعات الاختبار','orders-ui-sales-worker','orders-ui-sales-worker@example.invalid','sales','مندوب',${password},'user',1),
    ('stages-ui-qalb','موظف القلب للاختبار','stages-ui-qalb','stages-ui-qalb@example.invalid','qalb','موظف القلب',${password},'user',1),
    ('stages-ui-inspection','موظف الفحص للاختبار','stages-ui-inspection','stages-ui-inspection@example.invalid','inspection','موظف الفحص',${password},'user',1),
    ('stages-ui-packing','موظف التغليف للاختبار','stages-ui-packing','stages-ui-packing@example.invalid','packing','موظف التغليف',${password},'user',1)`);
  console.log("Isolated marketing and stage accounts ready; no factory accounts copied");
}
main().then(() => process.exit(0)).catch(() => {
  console.error("Isolated approval/stages setup failed");
  process.exit(1);
});
