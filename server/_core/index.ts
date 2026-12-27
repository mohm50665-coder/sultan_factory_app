import "dotenv/config";
import express from "express";
import { createServer } from "http";
import path from "path";
import { fileURLToPath } from "url";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerStorageProxy } from "./storageProxy";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { custodyDelayHandler } from "../custody-scheduled";

async function startServer() {
  const app = express();
  const server = createServer(app);

  // Enable CORS for all routes - reflect the request origin to support credentials
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.header("Access-Control-Allow-Origin", origin);
    }
    res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.header(
      "Access-Control-Allow-Headers",
      "Origin, X-Requested-With, Content-Type, Accept, Authorization, x-session-id",
    );
    res.header("Access-Control-Allow-Credentials", "true");

    // Handle preflight requests
    if (req.method === "OPTIONS") {
      res.sendStatus(200);
      return;
    }
    next();
  });

  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));

  registerStorageProxy(app);
  registerOAuthRoutes(app);

  app.post("/api/scheduled/custodyDelays", (_req, res) => { res.status(410).json({ error: "Legacy operations archived" }); });
  app.use("/api/upload", (_req, res) => { res.status(410).json({ error: "Use authenticated private operations attachments" }); });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  // File upload endpoint
  app.post("/api/upload", async (req, res) => {
    try {
      const { storagePut } = await import("../storage");
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", async () => {
        try {
          const body = Buffer.concat(chunks);
          // Parse multipart form data manually or use raw body
          const contentType = req.headers["content-type"] || "";
          if (contentType.includes("multipart/form-data")) {
            // Extract boundary
            const boundary = contentType.split("boundary=")[1];
            if (!boundary) {
              res.status(400).json({ error: "No boundary found" });
              return;
            }
            // Find file content between boundaries
            const bodyStr = body.toString("binary");
            const parts = bodyStr.split(`--${boundary}`);
            for (const part of parts) {
              if (part.includes("filename=")) {
                const headerEnd = part.indexOf("\r\n\r\n");
                if (headerEnd === -1) continue;
                const headers = part.substring(0, headerEnd);
                const fileContent = part.substring(headerEnd + 4).replace(/\r\n$/, "");
                // Extract filename
                const filenameMatch = headers.match(/filename="([^"]+)"/);
                const filename = filenameMatch ? filenameMatch[1] : `file_${Date.now()}`;
                // Extract content type
                const ctMatch = headers.match(/Content-Type:\s*(.+?)\r\n/);
                const fileCt = ctMatch ? ctMatch[1].trim() : "application/octet-stream";
                // Upload to storage
                const fileBuffer = Buffer.from(fileContent, "binary");
                const result = await storagePut(`uploads/${filename}`, fileBuffer, fileCt);
                res.json({ url: result.url, key: result.key });
                return;
              }
            }
            res.status(400).json({ error: "No file found in upload" });
          } else {
            // Raw body upload
            const filename = `file_${Date.now()}`;
            const result = await storagePut(`uploads/${filename}`, body, contentType || "application/octet-stream");
            res.json({ url: result.url, key: result.key });
          }
        } catch (uploadErr: any) {
          console.error("Upload processing error:", uploadErr);
          res.status(500).json({ error: uploadErr.message || "Upload failed" });
        }
      });
    } catch (err: any) {
      console.error("Upload error:", err);
      res.status(500).json({ error: err.message || "Upload failed" });
    }
  });

  app.use("/api/trpc", (req, res, next) => {
    const active = new Set(["auth", "admin", "system", "operations", "operationsFiles", "operationsInsight", "displayTranslation"]);
    const endpoints = req.path.replace(/^\//, "").split(",");
    if (endpoints.some(endpoint => !active.has(endpoint.split(".")[0]))) {
      res.status(410).json({ error: { message: "العمليات السابقة مؤرشفة. استخدم الوحدات الجديدة للأهداف وإجراءات التنفيذ والمراقبة." } });
      return;
    }
    next();
  });

  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    }),
  );

  // Serve static web files - check multiple locations
  const fs = await import('fs');
  const candidates = [
    path.resolve(process.cwd(), "dist", "web"),
    path.resolve(process.cwd(), "web-dist"),
    path.resolve(new URL('.', import.meta.url).pathname, "web"),
    path.resolve(new URL('.', import.meta.url).pathname, '..', "web-dist"),
  ];
  const webDistPath = candidates.find(p => fs.existsSync(p)) || candidates[0];
  app.use(express.static(webDistPath));

  // For any non-API route, serve index.html (SPA fallback)
  app.get("*", (req, res) => {
    // Skip API routes
    if (req.path.startsWith("/api/")) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const indexPath = path.join(webDistPath, "index.html");
    res.sendFile(indexPath, (err) => {
      if (err) {
        res.status(404).send("Page not found");
      }
    });
  });

  // Passenger/Node.js hosting assigns a specific PORT. Never switch to a
  // different port: the reverse proxy will continue forwarding to PORT.
  const port = Number.parseInt(process.env.PORT || "3000", 10);
  if (!Number.isFinite(port) || port <= 0) {
    throw new Error(`Invalid PORT value: ${process.env.PORT}`);
  }

  server.listen(port, "0.0.0.0", () => {
    console.log(`[api] server listening on port ${port}`);
    console.log(`[web] serving static files from ${webDistPath}`);
  });
}

startServer().catch(console.error);
