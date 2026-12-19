import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, router } from "./_core/trpc";
import {
  getOperationsSnapshot,
  runOperationsCommand,
} from "./operations-repository";
import { OperationsError } from "../shared/operations-engine";
import type { OpCommand } from "../shared/operations-model";
import { isRecordLifecycleAction } from "../shared/operations-admin-lifecycle";
import { normalizeOrderCascadeFinancialAdjustments } from "../shared/operations-order-cascade";
import { operationsSignatureError } from "../shared/operations-order-approval";

const costNumber = z.number().finite().min(0).max(2_147_483_647);
/** Totals, product identity and actor/time metadata are never accepted from the cost editor. */
const productCostDataSchema = z.object({
  components: z.array(z.object({
    name: z.string().trim().min(1).max(100),
    grams: costNumber,
    unitPricePerKg: costNumber.nullable(),
  }).strict()).max(11),
  manufacturingCostPerPair: costNumber.nullable(),
  signature: z.string().max(500_000).superRefine((value, ctx) => {
    const error = operationsSignatureError(value);
    if (error) ctx.addIssue({ code: "custom", message: error });
  }),
  productId: z.string().regex(/^legacy-product-\d+$/).optional(),
  productVersion: z.number().int().positive().max(2_147_483_647).optional(),
}).strict();

export const operationsCommandSchema = z
  .object({
    key: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
    action: z.enum([
      "order.save",
      "order.submit",
      "order.send",
      "order.approve",
      "order.reject",
      "order.receive",
      "order.deleteCascade",
      "order.return",
      "order.file",
      "product.save",
      "product.cost",
      "product.delete",
      "yarn.submit",
      "yarn.warehouseReceive",
      "yarn.save",
      "yarn.send",
      "yarn.issue",
      "yarn.receive",
      "machine.save",
      "machine.syncApproved",
      "shift.save",
      "batch.start",
      "batch.startGroup",
      "batch.finish",
      "batch.finishAndSend",
      "batch.send",
      "stage.receive",
      "stage.deliver",
      "label.create",
      "label.print",
      "stock.transfer",
      "customer.save",
      "customer.importBatch",
      "stock.receive",
      "invoice.save",
      "sales.sendWarehouse",
      "sales.file",
      "sales.save",
      "sales.send",
      "sales.approve",
      "sales.reject",
      "sales.deliver",
      "sales.toProduction",
      "collection.save",
      "return.save",
      "return.send",
      "return.receive",
      "return.reject",
      "goal.save",
      "goal.signManager",
      "goal.approve",
      "goal.return",
      "goal.dispute",
      "goal.resolve",
      "goal.receive",
      "record.correct",
      "record.delete",
      "record.disable",
      "record.restore",
    ]),
    id: z
      .string()
      .regex(/^op-\d+-\d+$/)
      .optional(),
    version: z.number().int().positive().max(2_147_483_647).optional(),
    data: z.record(z.string(), z.unknown()),
  })
  .strict()
  .superRefine((command, ctx) => {
    if (command.action === "product.cost") {
      const parsed = productCostDataSchema.safeParse(command.data);
      if (!parsed.success) for (const issue of parsed.error.issues)
        ctx.addIssue({ code: "custom", path: ["data", ...issue.path], message: issue.message });
      if (command.id ? command.data.productId !== undefined || command.data.productVersion !== undefined
        : !command.data.productId || command.data.productVersion === undefined)
        ctx.addIssue({ code: "custom", path: ["id"], message: "معرّف المنتج الحقيقي وإصداره مطلوبان، أو مرجع المنتج القديم وإصداره داخل البيانات فقط" });
    }
    if (
      [
        "batch.start",
        "batch.startGroup",
        "batch.finish",
        "batch.finishAndSend",
      ].includes(command.action) &&
      command.data.productionEntryVersion !== undefined &&
      command.data.productionEntryVersion !== 3
    )
      ctx.addIssue({
        code: "custom",
        path: ["data", "productionEntryVersion"],
        message: "إصدار نموذج التنفيذ غير صالح",
      });
    if (
      ["batch.finish", "batch.finishAndSend"].includes(command.action) &&
      command.data.needlesUsed !== undefined &&
      (typeof command.data.needlesUsed !== "number" ||
        !Number.isSafeInteger(command.data.needlesUsed) ||
        command.data.needlesUsed < 0 ||
        command.data.needlesUsed > 2_147_483_647)
    )
      ctx.addIssue({
        code: "custom",
        path: ["data", "needlesUsed"],
        message: "عدد الإبر المستخدمة يجب أن يكون صحيحًا وغير سالب",
      });
    if (
      isRecordLifecycleAction(command.action) ||
      command.action === "order.deleteCascade"
    ) {
      if (!command.id || command.version === undefined)
        ctx.addIssue({
          code: "custom",
          path: ["id"],
          message: "معرّف السجل وإصداره مطلوبان للإجراء الإداري",
        });
      const { reason, signature } = command.data;
      if (typeof reason !== "string" || !reason.trim() || reason.length > 4000)
        ctx.addIssue({
          code: "custom",
          path: ["data", "reason"],
          message: "سبب الإجراء مطلوب ولا يتجاوز 4000 حرف",
        });
      if (
        typeof signature !== "string" ||
        !signature.trim() ||
        signature.length > 500_000
      )
        ctx.addIssue({
          code: "custom",
          path: ["data", "signature"],
          message: "التوقيع مطلوب وغير صالح",
        });
    }
    if (command.action === "order.deleteCascade") {
      if (
        Object.keys(command.data).some(
          (key) =>
            ![
              "reason",
              "signature",
              "confirmCascade",
              "expectedRevision",
              "financialAdjustments",
            ].includes(key),
        )
      )
        ctx.addIssue({
          code: "custom",
          path: ["data"],
          message:
            "حمولة حذف الأمر تقبل السبب والتوقيع والتأكيد وإصدار المراجعة والتخصيصات المالية فقط",
        });
      try {
        normalizeOrderCascadeFinancialAdjustments(
          command.data.financialAdjustments,
        );
      } catch (error) {
        ctx.addIssue({
          code: "custom",
          path: ["data", "financialAdjustments"],
          message:
            error instanceof Error
              ? error.message
              : "التخصيصات المالية غير صالحة",
        });
      }
      if (command.data.confirmCascade !== true)
        ctx.addIssue({
          code: "custom",
          path: ["data", "confirmCascade"],
          message: "التأكيد الصريح لحذف جميع توابع الأمر مطلوب",
        });
      if (
        typeof command.data.expectedRevision !== "number" ||
        !Number.isSafeInteger(command.data.expectedRevision) ||
        command.data.expectedRevision < 0
      )
        ctx.addIssue({
          code: "custom",
          path: ["data", "expectedRevision"],
          message: "إصدار مراجعة نطاق العمليات مطلوب",
        });
      if (
        typeof command.data.reason === "string" &&
        /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(
          command.data.reason,
        )
      )
        ctx.addIssue({
          code: "custom",
          path: ["data", "reason"],
          message: "سبب الحذف يحتوي محتوى غير آمن",
        });
    }
    if (command.id && command.version === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["version"],
        message: "إصدار السجل مطلوب",
      });
    if (!command.id && command.version !== undefined)
      ctx.addIssue({
        code: "custom",
        path: ["version"],
        message: "الإصدار يحتاج معرّف سجل",
      });
    let size = Infinity;
    try {
      size = JSON.stringify(command.data).length;
    } catch {
      /* reject cyclic/non-serializable input */
    }
    if (size > 3_000_000)
      ctx.addIssue({
        code: "custom",
        path: ["data"],
        message: "حجم البيانات كبير؛ ارفع المرفقات كملفات خاصة",
      });
  });
async function guarded<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof OperationsError)
      throw new TRPCError({ code: error.code, message: error.message });
    if (error instanceof TRPCError) throw error;
    // Do not leak SQL, credentials, connection strings or stack details to the client.
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "تعذر إتمام العملية أو تحميل البيانات. لم تُعرض أرصدة افتراضية؛ حاول مجددًا أو راجع الإدارة.",
    });
  }
}
/** Parent owns the independently authorized summary and private opFiles procedures. */
export const operationsRouter = router({
  snapshot: protectedProcedure.query(({ ctx }) =>
    guarded(() => getOperationsSnapshot(ctx.user)),
  ),
  command: protectedProcedure
    .input(operationsCommandSchema)
    .mutation(({ ctx, input }) =>
      guarded(() => runOperationsCommand(input as OpCommand, ctx.user)),
    ),
});
