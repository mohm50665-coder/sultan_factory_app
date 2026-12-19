import type { OpRecord } from "./operations-model";

/** Reference names only: never synthesize ids or operational records from this list. */
export const APPROVED_MACHINE_NAMES: readonly string[] = Object.freeze([
  ...Array.from({ length: 11 }, (_, index) => `RS${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `RB${index + 1}`),
  ...Array.from({ length: 6 }, (_, index) => `NS${index + 1}`),
  ...Array.from({ length: 2 }, (_, index) => `LT${index + 1}`),
]);

const approvedRank = new Map(
  APPROVED_MACHINE_NAMES.map((name, index) => [name, index]),
);

/** Approved families first in numeric order, then unchanged custom names, stable on ties. */
export function sortMachines(records: OpRecord[]): OpRecord[] {
  return records
    .map((record, index) => ({ record, index }))
    .sort((left, right) => {
      const a = String(left.record.data.name ?? "");
      const b = String(right.record.data.name ?? "");
      const rankA = approvedRank.get(a) ?? Number.MAX_SAFE_INTEGER;
      const rankB = approvedRank.get(b) ?? Number.MAX_SAFE_INTEGER;
      return (
        rankA - rankB ||
        a.localeCompare(b, "ar", { numeric: true, sensitivity: "base" }) ||
        left.index - right.index
      );
    })
    .map(({ record }) => record);
}
