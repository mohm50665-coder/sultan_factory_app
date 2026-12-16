import type { OpCommand, OpState } from "./operations-model";

// Original factory lists, preserved verbatim from app/production.tsx:29-34
// and app/custody-batch-entry.tsx:24-29. Not sample data or inferred production quantities.
export const LEGACY_MACHINE_NAMES = [
  "RB1", "RB2", "RB3", "RB4", "RB5", "RB6", "RB7", "RB8", "RB9", "NS1",
  "RS1", "RS2", "RS3", "RS4", "RS5", "RS6", "RS7", "RS8", "RS9", "RS10", "RS11", "LT1", "LT2",
] as const;
export const LEGACY_SHIFT_NAMES = ["صباحية", "مسائية", "ليلية"] as const;

/** Explicit one-time reference restoration; never invents schedules, employees or operations. */
export function directoryRestorationCommands(state: OpState): OpCommand[] {
  const commands: OpCommand[] = [];
  for (const [kind, names] of [["machine", LEGACY_MACHINE_NAMES], ["shift", LEGACY_SHIFT_NAMES]] as const) {
    for (const [index, name] of names.entries()) {
      // Fixed source indexes are stable ASCII IDs; Arabic belongs in data, not idempotency keys.
      const key = `directory-restore-v1:${kind}:${index + 1}`;
      // An imported reference can later be renamed by an administrator; respect that edit on rerun.
      if (state.events.some(event => event.key === key)) continue;
      if (state.records.some(record => record.kind === kind && record.data.name === name)) continue;
      commands.push({ key, action: `${kind}.save`, data: { name } });
    }
  }
  return commands;
}
