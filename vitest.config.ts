import { configDefaults, defineConfig } from "vitest/config";

// These source-contract suites require legacy dashboard icons/screens explicitly cancelled by
// requirements.md (15 Dec 2026). Keep their files/history as archive; test the replacement with
// operations-navigation, operations-engine/repository/reports/auth/support and the unaffected suites.
const archivedDashboardContracts = [
  "administrative-icon-visibility", "custody-dashboard", "financial-affairs-contract",
  "marketing-manager-suggestions", "official-representative-performance", "permission-boundaries",
  "remaining-quantities-and-dashboard-dnd", "representative-workflow-contract",
  "sales-management-dashboard", "sales-management-separation",
];
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, ...archivedDashboardContracts.map(name => `tests/${name}.test.ts`)] },
});
