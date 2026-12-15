export interface WebApiLocation {
  protocol: string;
  hostname: string;
  port: string;
}

/** Expo/managed Preview serve the interface only; API has its own declared endpoint. */
export function resolveWebApiBaseUrl({ protocol, hostname, port }: WebApiLocation): string {
  if (hostname.endsWith(".manus.computer") && /^(8081|8328)-/.test(hostname)) {
    return `${protocol}//${hostname.replace(/^(8081|8328)-/, "3000-")}${port ? `:${port}` : ""}`;
  }
  if (["localhost", "127.0.0.1", "[::1]"].includes(hostname) && ["8081", "8328"].includes(port)) {
    return `${protocol}//${hostname}:3000`;
  }
  // Deployed app and isolated servers serve Web + API together. Never use a stale Preview URL there.
  return `${protocol}//${hostname}${port ? `:${port}` : ""}`;
}
