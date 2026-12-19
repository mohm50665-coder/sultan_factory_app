import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import { createPool, type Pool } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import {
  ensureOperationsSchema,
  getOperationsSnapshot,
  runOperationsCommand,
  type OperationsDatabase,
} from "../server/operations-repository";
import { COMMERCIAL_DOCUMENT_TYPES } from "../shared/operations-commercial-domain";
import type {
  OpActor,
  OpRecord,
  OpData,
  OpCommand,
} from "../shared/operations-model";
import { validateCommercialResponse } from "../shared/operations-commercial-response";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const actors: OpActor[] = [
  { id: 1, name: "مدير معزول", role: "admin", isActive: 1 },
  {
    id: 2,
    name: "مندوب معزول",
    role: "user",
    department: "sales",
    isActive: 1,
  },
  {
    id: 3,
    name: "مدير تسويق معزول",
    role: "manager",
    department: "sales",
    isActive: 1,
  },
  {
    id: 4,
    name: "مستودع معزول",
    role: "user",
    department: "warehouse",
    isActive: 1,
  },
  {
    id: 5,
    name: "خدمة عملاء معزولة",
    role: "user",
    department: "customer_service",
    isActive: 1,
  },
  { id: 6, name: "مندوب آخر", role: "user", department: "sales", isActive: 1 },
  {
    id: 7,
    name: "مدير إنتاج",
    role: "manager",
    department: "production",
    isActive: 1,
  },
];
const [admin, seller, manager, warehouse, service, other] = actors;
const file = {
  key: "private/operations/2/invoice.pdf",
  name: "invoice.pdf",
  mime: "application/pdf",
  size: 100,
};
const image = {
  key: "private/operations/2/receipt.png",
  name: "receipt.png",
  mime: "image/png",
  size: 80,
};
const serviceFile = {
  key: "private/operations/5/customer.pdf",
  name: "customer.pdf",
  mime: "application/pdf",
  size: 100,
};
const hidden = {
  key: "private/operations/6/hidden.pdf",
  name: "hidden.pdf",
  mime: "application/pdf",
  size: 100,
};
const fakeImage = {
  key: "private/operations/2/fake.png",
  name: "fake.png",
  mime: "application/pdf",
  size: 100,
};
const line = {
  name: "منتج معزول",
  size: "M",
  color: "أبيض",
  colorNumber: "01",
  grade: "first",
  pairs: 24,
};
const isolated =
  process.env.MANUS_WEBDEV_TEST_ACTIVE === "1" && !!process.env.DATABASE_URL;

describe.skipIf(!isolated)(
  "commercial v2 locked SQL repository integration",
  () => {
    let pool: Pool,
      db: OperationsDatabase,
      n = 0,
      sourceServer: Server,
      base = "";
    const sourceBytes = Buffer.from(
      "%PDF-1.7\nsynthetic isolated customers source only\n%%EOF",
    );
    const fingerprint = createHash("sha256").update(sourceBytes).digest("hex");
    const sourceFile = {
      key: "private/operations/4/source.pdf",
      name: "source.pdf",
      mime: "application/pdf",
      size: sourceBytes.length,
    };
    const source = (mode = "customers", key = sourceFile.key) => ({
      type: "file",
      fileKey: key,
      contentHash: fingerprint,
      sourceKey: `${mode}-file:${fingerprint}`,
    });
    const snapshot = (actor = admin) => getOperationsSnapshot(actor, db);
    const run = async (
      action: string,
      data: OpData,
      record?: OpRecord,
      actor = seller,
    ) => {
      const before = await snapshot(actor),
        current = record
          ? (await snapshot()).records.find((r) => r.id === record.id)!
          : undefined;
      const command: OpCommand = {
        key: `commercial-sql-${++n}`,
        action,
        data,
        ...(current ? { id: current.id, version: current.version } : {}),
      };
      const result = await runOperationsCommand(command, actor, db);
      if (action !== "record.correct" && !action.startsWith("record."))
        validateCommercialResponse(result, command, before, actor.id);
      return result;
    };
    const customerData = () => ({
      name: "عميل موثق",
      responsible: "مسؤول",
      phone: "0500000000",
      commercialRegistration: "CR-1",
      taxNumber: "VAT-1",
      nationalAddress: "الرياض",
      shopLicense: "SHOP-1",
      documents: Object.fromEntries(
        COMMERCIAL_DOCUMENT_TYPES.map((type) => [type, [serviceFile]]),
      ),
      signature,
    });
    const customer = async () =>
      (await run("customer.save", customerData(), undefined, service)).record!;
    const stock = async (pairs = 24) =>
      (
        await run(
          "stock.receive",
          {
            lines: [{ ...line, pairs }],
            reviewed: true,
            confirm: true,
            signature,
          },
          undefined,
          warehouse,
        )
      ).record!;
    const sale = async (c?: OpRecord) =>
      (
        await run("sales.save", {
          customerId: (c ?? (await customer())).id,
          lines: [line],
          signature,
        })
      ).record!;
    const forward = async (sale: OpRecord) => {
      await run("sales.send", { signature }, sale);
      await run("sales.approve", { signature }, sale, manager);
      return (await run("sales.sendWarehouse", { signature }, sale)).record!;
    };
    const invoice = async (sale: OpRecord, count = 12, number = "INV-1") =>
      (
        await run("invoice.save", {
          customerId: sale.data.customerId,
          saleId: sale.id,
          invoiceNumber: number,
          invoiceDate: new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Riyadh",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).format(new Date()),
          pairs: count,
          amount: 120,
          paymentMethod: "credit",
          dueDate: "2027-01-31",
          attachments: [file],
          signature,
        })
      ).record!;

    beforeAll(async () => {
      if (!isolated)
        throw new Error("Refusing writes outside manus-webdev-test");
      const uri = new URL(process.env.DATABASE_URL!);
      if (!["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname))
        throw new Error("Refusing production DB");
      const name = `commercial_v2_${process.pid}_${Date.now()}`;
      const root = createPool(uri.toString());
      try {
        await root.query(`CREATE DATABASE ${name}`);
      } finally {
        await root.end();
      }
      uri.pathname = `/${name}`;
      pool = createPool({
        uri: uri.toString(),
        connectionLimit: 10,
        timezone: "Z",
      });
      for (const sql of readFileSync(
        new URL("../scripts/operations-test-schema.sql", import.meta.url),
        "utf8",
      )
        .split(";")
        .filter((s) => s.trim()))
        await pool.query(sql);
      for (const actor of actors)
        await pool.query(
          "INSERT INTO users(id,openId,name,username,email,password,role,department,isActive) VALUES(?,?,?,?,?,?,?,?,1)",
          [
            actor.id,
            `commercial-${actor.id}`,
            actor.name,
            `commercial-${actor.id}`,
            `c-${actor.id}@example.invalid`,
            "ISOLATED_ONLY",
            actor.role,
            actor.department ?? null,
          ],
        );
      await pool.query(
        "CREATE TABLE IF NOT EXISTS customers (id INT PRIMARY KEY, customerCode VARCHAR(40), name VARCHAR(255), contactName VARCHAR(255), contactPhone VARCHAR(30), commercialRegister VARCHAR(100), taxNumber VARCHAR(100), nationalAddress TEXT, municipalLicense VARCHAR(100), email VARCHAR(320), attachments JSON, sourceAccountCode VARCHAR(100), sourceSellerName VARCHAR(255), isActive INT, createdBy INT, createdAt TIMESTAMP, updatedAt TIMESTAMP)",
      );
      await pool.query(
        "INSERT INTO customers(id,customerCode,name,commercialRegister,nationalAddress,city,district,street,email,ownerName,ownerPhone,contactName,contactPhone,attachments,sourceAccountCode,sourceSellerName,isActive,createdBy,updatedBy) VALUES (9,'OLD-9','عميل قديم','OLD-CR','عنوان قديم','مدينة','حي','شارع','legacy@example.invalid','مالك','0500998','مسؤول قديم','0500999',JSON_ARRAY(),'ACC-9','بائع قديم',1,1,1)",
      );
      await pool.query(
        "INSERT INTO products(barcode,name,size,color,isActive,createdBy) VALUES ('OLD-PRODUCT','صنف قديم','M','أزرق',1,1)",
      );
      db = drizzle(pool) as unknown as OperationsDatabase;
      await ensureOperationsSchema(db);
      await pool.query(
        "CREATE TABLE op_files(file_key VARCHAR(255) PRIMARY KEY,owner_id INT NOT NULL,name VARCHAR(255),mime VARCHAR(60),byte_count INT)",
      );
      sourceServer = createServer((request, response) => {
        if (request.url?.startsWith("/v1/storage/presign/get")) {
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ url: `${base}/file` }));
        } else if (request.url === "/file") {
          response.setHeader("content-length", sourceBytes.length);
          response.end(sourceBytes);
        } else {
          response.statusCode = 404;
          response.end();
        }
      });
      await new Promise<void>((resolve) =>
        sourceServer.listen(0, "127.0.0.1", resolve),
      );
      base = `http://127.0.0.1:${(sourceServer.address() as any).port}`;
      process.env.MANUS_API_URL = base;
      process.env.MANUS_API_KEY = "isolated-test-only";
      process.env.MANUS_WEBDEV_TEST_DOWNLOAD_ISOLATED = "1";
    }, 60_000);
    beforeEach(async () => {
      n = 0;
      for (const table of [
        "op_events",
        "op_movements",
        "op_documents",
        "op_files",
      ])
        await pool.query(`DELETE FROM ${table}`);
      await pool.query("UPDATE op_meta SET revision=0");
      await pool.query("UPDATE users SET isActive=1");
      for (const [f, owner] of [
        [file, 2],
        [image, 2],
        [serviceFile, 5],
        [hidden, 6],
        [fakeImage, 2],
        [sourceFile, 4],
      ] as const)
        await pool.query("INSERT INTO op_files VALUES(?,?,?,?,?)", [
          f.key,
          owner,
          f.name,
          f.mime,
          f.size,
        ]);
    });
    afterAll(async () => {
      await pool?.end();
      await new Promise<void>((resolve) =>
        sourceServer ? sourceServer.close(() => resolve()) : resolve(),
      );
    });

    it("reads legacy directories without mutating either table and excludes incomplete import customers", async () => {
      const before = await pool.query("SELECT * FROM customers"),
        products = await pool.query("SELECT * FROM products");
      const s = await snapshot(seller);
      expect(
        s.customerCatalog?.find((r) => r.id === "legacy-customer-9")?.data,
      ).toMatchObject({
        name: "عميل قديم",
        sourceAccountCode: "ACC-9",
        directorySource: "legacy",
        readOnly: true,
      });
      expect(s.customerCatalog?.[0].data.taxNumber).toBeUndefined();
      expect(s.accountingCustomersStatus).toBe("not_connected");
      expect(s.productCatalog?.some((r) => r.id === "legacy-product-1")).toBe(
        true,
      );
      await run("sales.save", {
        customerId: "legacy-customer-9",
        lines: [line],
        signature,
      });
      expect((await pool.query("SELECT * FROM customers"))[0]).toEqual(
        before[0],
      );
      expect((await pool.query("SELECT * FROM products"))[0]).toEqual(
        products[0],
      );
    });
    it("uses current DB actor claims, private ownership and actual MIME, rejecting dummy files and spoofed customer/approver", async () => {
      await expect(
        runOperationsCommand(
          { key: "spoof-role", action: "customer.save", data: customerData() },
          { ...seller, role: "admin" },
          db,
        ),
      ).rejects.toThrow(/صلاحية/);
      const c = await customer();
      await expect(
        run("sales.save", {
          customerId: c.id,
          customer: { name: "مزور" },
          lines: [line],
          signature,
        }),
      ).rejects.toThrow(/حقول/);
      const s = await sale(c);
      const externalInvoice = {
        customerId: c.id,
        invoiceNumber: "FAKE",
        invoiceDate: "2026-12-19",
        pairs: 1,
        amount: 1,
        paymentMethod: "cash",
        signature,
      };
      await expect(
        run("invoice.save", {
          ...externalInvoice,
          attachments: [
            {
              key: "private/operations/2/nonexistent.pdf",
              mime: "application/pdf",
            },
          ],
        }),
      ).rejects.toThrow(/غير موجود/);
      await expect(
        run("invoice.save", { ...externalInvoice, attachments: [hidden] }),
      ).rejects.toThrow(/صلاحية/);
      await run("sales.send", { signature }, s);
      await expect(
        run("sales.approve", { signature, approvedBy: manager.id }, s, manager),
      ).rejects.toThrow(/حقول/);
      await expect(
        runOperationsCommand(
          {
            key: "spoof-approval",
            action: "sales.approve",
            id: s.id,
            version: 2,
            data: { signature },
          },
          { ...warehouse, role: "manager", department: "sales" },
          db,
        ),
      ).rejects.toThrow(/صلاحية/);
      const collect = {
        customerId: c.id,
        amount: 1,
        method: "cash",
        receiptNumber: "RECEIPT",
        receiptDate: "2026-12-19",
        receiptAttachments: [{ ...fakeImage, mime: "image/png" }],
        signature,
      };
      await expect(run("collection.save", collect)).rejects.toThrow(/صورة/);
      await pool.query("UPDATE users SET isActive=0 WHERE id=2");
      await expect(
        runOperationsCommand(
          { key: "inactive", action: "invoice.save", data: externalInvoice },
          seller,
          db,
        ),
      ).rejects.toThrow(/مفعّل/);
    });
    it("commits dispatch without invoice then two seller invoices with nonoverlapping allocations and collections evidence", async () => {
      const entry = await stock(),
        s = await sale();
      await forward(s);
      const dispatchResult = await run(
        "sales.deliver",
        { mode: "full", lines: [{ index: 0, pairs: 24 }], signature },
        s,
        warehouse,
      );
      expect(dispatchResult.record?.kind).toBe("sales_order");
      expect(
        dispatchResult.snapshot.records.filter((r) => r.kind === "invoice"),
      ).toHaveLength(0);
      const before = (await snapshot()).movements,
        first = await invoice(s),
        second = await invoice(s, 12, "INV-2");
      expect((await snapshot()).movements).toEqual(before);
      const a = first.data.lines[0].allocations[0],
        b = second.data.lines[0].allocations[0];
      expect(a.offsetPairs).toBe(0);
      expect(b.offsetPairs).toBe(12);
      expect(a.movementId).toBe(b.movementId);
      await expect(invoice(s, 1, "INV-3")).rejects.toThrow(/تتجاوز/);
      const collected = await run("collection.save", {
        customerId: s.data.customerId,
        invoiceId: first.id,
        amount: 100,
        method: "transfer",
        receiptNumber: "R-1",
        receiptDate: "2026-12-19",
        receiptAttachments: [image],
        transferAttachments: [file],
        signature,
      });
      expect(collected.record?.data.attachments).toHaveLength(2);
      await expect(
        run("collection.save", {
          customerId: s.data.customerId,
          invoiceId: first.id,
          amount: 21,
          method: "cash",
          receiptNumber: "R-2",
          receiptDate: "2026-12-19",
          receiptAttachments: [image],
          signature,
        }),
      ).rejects.toThrow(/رصيد/);
      await expect(
        run(
          "record.delete",
          { reason: "محاولة حذف أثر", signature },
          entry,
          admin,
        ),
      ).rejects.toThrow(/أثر|منفذ/);
    });
    it("serializes competing dispatch and exact-key retries without stock oversell or duplicate rows", async () => {
      await stock();
      const c = await customer(),
        a = await sale(c),
        b = await sale(c);
      const fa = await forward(a),
        fb = await forward(b);
      const make = (sale: OpRecord, key: string): OpCommand => ({
        key,
        action: "sales.deliver",
        id: sale.id,
        version: sale.version,
        data: { mode: "full", lines: [{ index: 0, pairs: 24 }], signature },
      });
      const ca = make(fa, "race-a"),
        cb = make(fb, "race-b");
      const result = await Promise.allSettled([
        runOperationsCommand(ca, warehouse, db),
        runOperationsCommand(cb, warehouse, db),
      ]);
      expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(result.filter((r) => r.status === "rejected")).toHaveLength(1);
      const winner = result[0].status === "fulfilled" ? ca : cb;
      const retried = await runOperationsCommand(winner, warehouse, db);
      expect(retried.idempotent).toBe(true);
      const s = await snapshot();
      expect(s.records.filter((r) => r.kind === "sales_dispatch")).toHaveLength(
        1,
      );
      expect(s.movements.filter((m) => m.type === "sale")).toHaveLength(1);
      await expect(
        runOperationsCommand(
          { ...winner, key: "stale", data: winner.data },
          warehouse,
          db,
        ),
      ).rejects.toThrow(/حدّث/);
    });
    it("validates monthly assigned goal existence, actor, type and period within SQL transaction", async () => {
      const c = await customer();
      const date = new Date(),
        day = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Riyadh",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(date),
        month = day.slice(0, 7),
        endDate = new Date(
          Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0),
        )
          .toISOString()
          .slice(0, 10);
      const goal = (
        await run(
          "goal.save",
          {
            goalType: "sales",
            name: line.name,
            size: line.size,
            color: line.color,
            target: 1000,
            assigneeId: seller.id,
            startDate: `${month}-01`,
            endDate,
            signature,
          },
          undefined,
          admin,
        )
      ).record!;
      expect(
        (
          await run("sales.save", {
            customerId: c.id,
            lines: [line],
            signature,
          })
        ).record!.data.planId,
      ).toBe(goal.id);
      const wrong = (
        await run(
          "goal.save",
          {
            goalType: "collection",
            name: line.name,
            size: line.size,
            color: line.color,
            target: 100,
            assigneeId: other.id,
            startDate: `${month}-01`,
            endDate,
            signature,
          },
          undefined,
          admin,
        )
      ).record!;
      await expect(
        run("sales.save", {
          customerId: c.id,
          lines: [line],
          planId: wrong.id,
          signature,
        }),
      ).rejects.toThrow(/الهدف/);
    });
    it("verifies source bytes not client hashes and deduplicates re-uploaded files by actual fingerprint plus semantic rows", async () => {
      const data = {
        rows: [{ name: "عميل من ملف", phone: "0501234" }],
        source: source(),
        reviewed: true,
        confirm: true,
        signature,
      };
      await expect(
        run(
          "customer.importBatch",
          {
            ...data,
            source: {
              ...source(),
              contentHash: "b".repeat(64),
              sourceKey: `customers-file:${"b".repeat(64)}`,
            },
          },
          undefined,
          warehouse,
        ),
      ).rejects.toThrow(/بصمة/);
      const first = await run(
        "customer.importBatch",
        data,
        undefined,
        warehouse,
      );
      expect(first.record?.status).toBe("needs_review");
      expect(
        (await snapshot(seller)).customerCatalog?.some(
          (r) => r.id === first.record!.id,
        ),
      ).toBe(false);
      const key2 = "private/operations/4/reupload.pdf";
      await pool.query("INSERT INTO op_files VALUES(?,?,?,?,?)", [
        key2,
        4,
        "reupload.pdf",
        "application/pdf",
        sourceBytes.length,
      ]);
      await expect(
        run(
          "customer.importBatch",
          { ...data, source: source("customers", key2) },
          undefined,
          warehouse,
        ),
      ).rejects.toThrow(/مسبقًا|مستورد/);
      expect(
        (await snapshot()).records.filter(
          (r) => r.kind === "customer" && r.status === "needs_review",
        ),
      ).toHaveLength(1);
      await expect(
        run("sales.save", {
          customerId: first.record!.id,
          lines: [line],
          signature,
        }),
      ).rejects.toThrow(/العميل/);
      await expect(
        run(
          "customer.save",
          { name: "ناقص", signature },
          first.record,
          warehouse,
        ),
      ).rejects.toThrow();
      expect(
        (
          await run(
            "customer.save",
            {
              ...customerData(),
              documents: Object.fromEntries(
                COMMERCIAL_DOCUMENT_TYPES.map((type) => [type, [sourceFile]]),
              ),
            },
            first.record,
            warehouse,
          )
        ).record?.status,
      ).toBe("active");
    });
    it("zero receipt rows produce catalog entries without fake movements and repeat source confirmation does not add stock", async () => {
      const data = {
        lines: [{ ...line, pairs: 0 }],
        source: source("stock"),
        reviewed: true,
        confirm: true,
        signature,
      };
      const result = await run("stock.receive", data, undefined, warehouse);
      expect(result.snapshot.movements).toHaveLength(0);
      expect(
        result.snapshot.productCatalog?.some(
          (r) => r.data.barcode === result.record!.data.lines[0].barcode,
        ),
      ).toBe(true);
      await expect(
        run("stock.receive", data, undefined, warehouse),
      ).rejects.toThrow(/مسبقًا/);
      expect((await snapshot()).movements).toHaveLength(0);
    });
  },
);
