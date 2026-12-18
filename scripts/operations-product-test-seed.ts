import "dotenv/config";
import { sql } from "drizzle-orm";
import { getDb } from "../server/db";

async function main() {
  const uri = process.env.DATABASE_URL;
  if (process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1" || !uri || !["127.0.0.1", "localhost"].includes(new URL(uri).hostname))
    throw new Error("Refusing factory database");
  const db = await getDb();
  if (!db) throw new Error("No isolated database");
  await db.execute(sql`INSERT INTO products (id,barcode,name,size,color,weightGrams,yarnDetails,isActive) VALUES
    (101,'SAMPLE-ISOLATED','عينة اختبار المسار','M','أبيض',10,${JSON.stringify([{ name: "قطن ممشط", grams: 8 }, { name: "نايلون", grams: 1.5 }, { name: "اسباندكس 70/40", grams: 0.5 }])},1),
    (102,'SP1-M-ISOLATED','SP1','M','أسود',0,NULL,1),
    (103,'SP1-S-ISOLATED','SP1','S','أسود',0,NULL,1)`);
  console.log("Isolated legacy catalog prepared; no stock rows or factory writes");
}
main().then(() => process.exit(0)).catch(() => { console.error("Isolated product setup failed"); process.exit(1); });
