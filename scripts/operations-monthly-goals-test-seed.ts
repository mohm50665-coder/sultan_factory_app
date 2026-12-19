import "dotenv/config";
import { sql } from "drizzle-orm";
import { getDb } from "../server/db";
import { hashPassword } from "../server/password-security";

async function main() {
  const uri = process.env.DATABASE_URL;
  if (process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1" || !uri || !["127.0.0.1", "localhost"].includes(new URL(uri).hostname))
    throw new Error("رفض تهيئة الأهداف الشهرية خارج قاعدة الاختبار المعزولة");
  const db = await getDb();
  if (!db) throw new Error("قاعدة الاختبار المعزولة غير متاحة");
  const password = await hashPassword("Sultan-Test-Only-2026!");
  await db.execute(sql`INSERT INTO users (openId,name,username,email,phone,department,position,password,role,isActive,allowedSections,toolPermissions)
    VALUES ('monthly-general-manager','المدير العام الاصطناعي','monthly-general-manager','monthly-general-manager@example.invalid','0500000090','management','المدير العام',${password},'manager',1,'["planning","reports"]','{"operations_configured":true,"planning":true,"reports":true}')`);
  await db.execute(sql`UPDATE users SET phone = '0500000011' WHERE username = 'commercial-production' AND openId = 'commercial-production'`);
  await db.execute(sql`UPDATE users SET phone = '0500000012' WHERE username = 'commercial-seller' AND openId = 'commercial-seller'`);
  await db.execute(sql`UPDATE users SET phone = '0500000013' WHERE username = 'commercial-marketing' AND openId = 'commercial-marketing'`);
  console.log("مدير عام واتصال اصطناعيون للأهداف؛ لا حساب مصنع أو بيانات حية");
}
main().then(() => process.exit(0)).catch(() => { console.error("فشلت تهيئة الأهداف الشهرية المعزولة"); process.exit(1); });
