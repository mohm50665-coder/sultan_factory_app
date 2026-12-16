import "dotenv/config";
import { sql } from "drizzle-orm";
import { getDb } from "../server/db";
import { getOperationsSnapshot, restoreOperationsDirectory } from "../server/operations-repository";
import { directoryRestorationCommands } from "../shared/operations-directory";
import type { OpActor } from "../shared/operations-model";

async function main() {
  const db = await getDb();
  if (!db) throw new Error("قاعدة بيانات المشروع غير متاحة");
  const [rows] = await db.execute(sql`SELECT id,name,role,department,position,isActive FROM users WHERE role='admin' AND isActive=1 ORDER BY id LIMIT 1`);
  const row = (rows as unknown as OpActor[])[0];
  if (!row) throw new Error("لا يوجد حساب إداري فعلي مفعّل لاستعادة المراجع");
  const actor: OpActor = { ...row, id: Number(row.id), isActive: Number(row.isActive) };
  if (!process.argv.includes("--apply")) {
    const state = await getOperationsSnapshot(actor);
    const commands = directoryRestorationCommands(state);
    console.log(JSON.stringify({ dryRun: true, machineNames: commands.filter(c => c.action === "machine.save").map(c => c.data.name), shiftNames: commands.filter(c => c.action === "shift.save").map(c => c.data.name), activeEmployees: state.staff.length, accountWrites: 0 }));
    return;
  }
  console.log(JSON.stringify({ restored: true, ...await restoreOperationsDirectory(actor), accountWrites: 0, legacyWrites: 0 }));
}
main().then(() => process.exit(0)).catch(() => { console.error("تعذرت استعادة الدليل؛ لم تُعرض أسرار أو بيانات اتصال. راجع الاختبارات وسجل التنفيذ الخاص."); process.exit(1); });
