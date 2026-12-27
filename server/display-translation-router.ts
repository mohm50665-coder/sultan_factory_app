import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "./_core/trpc";
import {
  displayTranslationInputSchema,
  translateDisplayTexts,
  type DisplayTranslator,
} from "./display-translation";

/**
 * Uses the existing signed local/OAuth context, never a caller-supplied account ID.
 * Context authentication resolves the current active account; the explicit check
 * below also fails closed for an inactive context/direct caller. No DB writes.
 * The parent app registers this router; only visible display strings may be sent.
 */
export function createDisplayTranslationRouter(translate: DisplayTranslator = translateDisplayTexts) {
  return router({
    translate: protectedProcedure.input(displayTranslationInputSchema).mutation(async ({ ctx, input }) => {
      if (!Number.isSafeInteger(ctx.user.id) || ctx.user.id < 1 || ctx.user.isActive !== 1) {
        throw new TRPCError({ code: "FORBIDDEN", message: "An active account is required for display translation." });
      }
      ctx.res.setHeader("Cache-Control", "private, no-store");
      return translate({ userId: ctx.user.id, target: input.target, texts: input.texts });
    }),
  });
}

export const displayTranslationRouter = createDisplayTranslationRouter();
