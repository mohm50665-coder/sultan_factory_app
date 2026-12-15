import { describe, expect, it } from "vitest";
import { operationsRedirect } from "../shared/operations-navigation";
import { OP_MODULES } from "../shared/operations-model";

describe("new operations navigation", () => {
  it("has exactly the eight specified modules", () => {
    expect([...OP_MODULES]).toEqual(["planning", "orders", "production", "stages", "sales", "returns", "reports", "kpis"]);
  });
  it.each(["production", "sales", "warehouse", "maintenance", "sample-approval", "users-management", "custody-workbench", "comprehensive-admin-panel"])("archives legacy %s for signed-in users", segment => {
    expect(operationsRedirect(segment, true, "admin")).toBe("/(tabs)");
  });
  it.each(["(tabs)", "operations", "profile", "operations-users", "oauth"])("allows the current authenticated %s route", segment => {
    expect(operationsRedirect(segment, true, "user")).toBeNull();
  });
  it("allows unauthenticated password login/registration but not legacy anonymous sample operations", () => {
    expect(operationsRedirect("login", false)).toBeNull();
    expect(operationsRedirect("register", false)).toBeNull();
    expect(operationsRedirect("sample-approval", false)).toBe("/login");
    expect(operationsRedirect("operations", false)).toBe("/login");
  });
  it("allows the admin to add an employee but redirects logged-in staff away from registration", () => {
    expect(operationsRedirect("register", true, "admin")).toBeNull();
    expect(operationsRedirect("register", true, "user")).toBe("/(tabs)");
    expect(operationsRedirect("login", true, "admin")).toBe("/(tabs)");
  });
});
