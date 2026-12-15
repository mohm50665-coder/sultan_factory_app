export const OPERATIONS_AUTH_ROUTES = ["login", "register", "forgot-password"] as const;
export const OPERATIONS_APP_ROUTES = ["(tabs)", "operations", "profile", "operations-users", "oauth"] as const;

/** Return a fixed in-app destination, or null for an allowed route. Legacy screens must never mount. */
export function operationsRedirect(segment: string | undefined, signedIn: boolean, role?: string): "/login" | "/(tabs)" | null {
  const current = segment || "(tabs)";
  const publicAuth = (OPERATIONS_AUTH_ROUTES as readonly string[]).includes(current);
  if (!signedIn) return publicAuth || current === "oauth" ? null : "/login";
  if (current === "register" && role === "admin") return null;
  if (publicAuth) return "/(tabs)";
  return (OPERATIONS_APP_ROUTES as readonly string[]).includes(current) ? null : "/(tabs)";
}
