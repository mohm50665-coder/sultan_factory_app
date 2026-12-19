import { build } from "esbuild";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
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
let downloadProvider;
let downloadEnvironment = {};
try {
  if (process.env.MANUS_WEBDEV_TEST_DOWNLOAD_ISOLATED === "1") {
    const token = randomUUID();
    const downloads = new Map();
    downloadProvider = createServer(async (request, response) => {
      response.setHeader("Cache-Control", "no-store");
      try {
        const url = new URL(request.url, "http://localhost");
        if (request.method !== "GET") throw new Error("GET only");
        if (url.pathname === "/v1/storage/presign/get") {
          if (request.headers.authorization !== `Bearer ${token}`) {
            response.writeHead(401).end();
            return;
          }
          const key = url.searchParams.get("path");
          if (!key?.startsWith("private/operations/") || key.includes("..") || /[\\\s?#]/.test(key)) throw new Error("Invalid test file");
          const file = path.resolve(storageRoot, key);
          if (!file.startsWith(storageRoot + path.sep)) throw new Error("Invalid test path");
          await readFile(file);
          const id = randomUUID();
          downloads.set(id, { file, expires: Date.now() + 300000 });
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ url: `http://127.0.0.1:${downloadProvider.address().port}/isolated-file/${id}` }));
          return;
        }
        const entry = downloads.get(url.pathname.replace(/^\/isolated-file\//, ""));
        if (!url.pathname.startsWith("/isolated-file/") || !entry || entry.expires < Date.now()) throw new Error("Unknown test download");
        response.setHeader("Content-Type", { ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".pdf": "application/pdf" }[path.extname(entry.file)] ?? "application/octet-stream");
        response.end(await readFile(entry.file));
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise(resolve => downloadProvider.listen(0, "127.0.0.1", resolve));
    downloadEnvironment = { MANUS_API_URL: `http://127.0.0.1:${downloadProvider.address().port}/`, MANUS_API_KEY: token };
    console.log("[isolated-storage] private download provider ready on loopback; production file authorization unchanged");
  }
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
    env: { ...process.env, ...downloadEnvironment },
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
  downloadProvider?.closeAllConnections();
  downloadProvider?.close();
  await rm(temporary, { recursive: true, force: true });
}
