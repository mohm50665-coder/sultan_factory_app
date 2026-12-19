import "dotenv/config";
import { sql } from "drizzle-orm";
import { getDb } from "../server/db";
import { hashPassword } from "../server/password-security";

async function main() {
  const uri = process.env.DATABASE_URL;
  if (process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1" || !uri || !["127.0.0.1", "localhost"].includes(new URL(uri).hostname))
    throw new Error("رفض تهيئة تجارية خارج قاعدة الاختبار المعزولة");
  const db = await getDb();
  if (!db) throw new Error("قاعدة الاختبار المعزولة غير متاحة");
  const password = await hashPassword("Sultan-Test-Only-2026!");
  await db.execute(sql`INSERT INTO users (openId,name,username,email,department,position,password,role,isActive,allowedSections) VALUES
    ('commercial-seller','مندوب المبيعات الاصطناعي','commercial-seller','commercial-seller@example.invalid','sales','مندوب',${password},'user',1,'["sales","orders","reports","kpis","returns"]'),
    ('commercial-marketing','مدير التسويق والمبيعات الاصطناعي','commercial-marketing','commercial-marketing@example.invalid','sales','مدير التسويق والمبيعات',${password},'manager',1,'["sales","orders","reports","kpis","planning","returns"]'),
    ('commercial-warehouse','مدير المستودع الاصطناعي','commercial-warehouse','commercial-warehouse@example.invalid','warehouse','مدير المستودعات',${password},'manager',1,'["sales","orders","reports","returns"]'),
    ('commercial-service','خدمة العملاء الاصطناعية','commercial-service','commercial-service@example.invalid','customer_service','خدمة العملاء',${password},'user',1,'["sales","orders"]'),
    ('commercial-production','مدير الإنتاج التجاري الاصطناعي','commercial-production','commercial-production@example.invalid','production','مدير الإنتاج',${password},'manager',1,'["production","orders","reports"]')`);
  await db.execute(sql`UPDATE users SET toolPermissions = '{"operations_configured":true,"production":true,"orders":true,"reports":true}'
    WHERE username = 'commercial-production' AND openId = 'commercial-production'`);
  console.log("خمسة حسابات تجارية اصطناعية في قاعدة معزولة؛ دون نسخ حسابات المصنع أو تعديلها");
}
main().then(() => process.exit(0)).catch(() => { console.error("فشلت تهيئة الحسابات التجارية المعزولة"); process.exit(1); });
