import { build } from "esbuild";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// Test-only entry point. The application routes, authentication, upload validation,
// private-file ownership and operations transactions remain the real implementation.
const database = process.env.DATABASE_URL;
const port = Number(process.env.PORT);
if (
  process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1" ||
  process.env.MANUS_WEBDEV_TEST_STORAGE_ISOLATED !== "1" ||
  !database ||
  !["localhost", "127.0.0.1"].includes(new URL(database).hostname) ||
  !Number.isInteger(port) ||
  port <= 0 ||
  [3000, 8081].includes(port)
) {
  throw new Error(
    "خادم اختبار الملفات يرفض التشغيل خارج قاعدة ومنفذ وبيئة اختبار معزولة",
  );
}
const parent = path.resolve(".webdev/validation");
await mkdir(parent, { recursive: true });
const temporary = await mkdtemp(path.join(parent, "isolated-file-api-"));
const storageRoot = path.join(temporary, "files");
const outfile = path.join(temporary, "api.mjs");
let child;
try {
  const result = await build({
    entryPoints: ["server/_core/index.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    outfile,
    write: false,
    plugins: [
      {
        name: "isolate-external-storage-only",
        setup(builder) {
          builder.onResolve({ filter: /(^|\/)storage$/ }, (args) => {
            const resolved = path.resolve(args.resolveDir, `${args.path}.ts`);
            if (resolved === path.resolve("server/storage.ts"))
              return {
                path: "external-storage-double",
                namespace: "isolated-storage",
              };
          });
          builder.onLoad(
            { filter: /.*/, namespace: "isolated-storage" },
            () => ({
              loader: "js",
              contents: `
            import { mkdir, writeFile } from "node:fs/promises";
            import path from "node:path";
            const root = ${JSON.stringify(storageRoot)};
            export async function storagePut(key, bytes, mime) {
              if (process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1" || process.env.MANUS_WEBDEV_TEST_STORAGE_ISOLATED !== "1") throw new Error("Test storage must be isolated");
              if (typeof key !== "string" || !key.startsWith("private/operations/") || key.includes("..")) throw new Error("Private operations test key required");
              const file = path.join(root, key);
              await mkdir(path.dirname(file), { recursive: true });
              await writeFile(file, bytes);
              console.log("[isolated-storage] stored synthetic private file: " + Buffer.byteLength(bytes) + " bytes; " + mime);
              return { key, url: "/manus-storage/" + key };
            }
            export async function storageGet(key) { return { key, url: "/manus-storage/" + key }; }
            export async function storageGetSignedUrl() { throw new Error("External signed download is not exercised by this isolated upload test"); }
          `,
            }),
          );
        },
      },
    ],
  });
  await writeFile(outfile, result.outputFiles[0].contents);
  child = spawn(process.execPath, [outfile], {
    stdio: "inherit",
    env: process.env,
  });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => child?.kill(signal));
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 0));
  });
  process.exitCode = code;
} finally {
  child?.kill("SIGTERM");
  await rm(temporary, { recursive: true, force: true });
}
