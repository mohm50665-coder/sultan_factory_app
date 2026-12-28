import React, { useCallback, useEffect, useRef, useState } from "react";
import { getApiBaseUrl } from "@/constants/oauth";
import { getLocalSessionId } from "@/lib/local-session";
import type { OpCommand, OpSnapshot } from "@/shared/operations-model";
import { readApiJson } from "@/lib/api-response";
import { validateProductionOrderDeletionResponse } from "@/shared/operations-order-cascade-response";
import { validateStageDeliveryResponse } from "@/shared/operations-stage-delivery-response";
import { isCommercialCommand, validateCommercialResponse, isMonthlyGoalCommand, validateMonthlyGoalResponse } from "@/shared/operations-commercial-response";
import { collectDisplayTexts, requestDisplayTexts, subscribeDisplay } from "@/lib/i18n/display-store";

export { readAttachmentUpload } from "./attachment-upload";
export type { PickedAttachment } from "./attachment-upload";

export async function operationsCall<T>(
  endpoint: string,
  input: unknown,
  query = false,
): Promise<T> {
  const session = await getLocalSessionId();
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    endpoint.endsWith("summary") ? 90000 : 30000,
  );
  try {
    const url =
      `${getApiBaseUrl()}/api/trpc/${endpoint}` +
      (query
        ? `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`
        : "");
    const response = await fetch(url, {
      method: query ? "GET" : "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(session ? { "x-session-id": session } : {}),
      },
      ...(query ? {} : { body: JSON.stringify({ json: input }) }),
      signal: controller.signal,
    });
    const result = await readApiJson(response);
    if (session !== await getLocalSessionId())
      throw new Error("تغير الحساب أثناء الطلب؛ لم تُعرض نتيجة الجلسة السابقة. افتح النموذج من الحساب الحالي مجددًا.");
    if (!response.ok || result.error) {
      const message =
        result.error?.json?.message ||
        result.error?.message ||
        "تعذر تنفيذ العملية";
      throw new Error(
        /mysql|sql|failed query|database_url|secret|Bearer /i.test(message)
          ? "تعذر تنفيذ العملية على الخادم. لم تُعرض بيانات اتصال أو أسرار."
          : message,
      );
    }
    const data = result.result?.data;
    if (!data || !("json" in data))
      throw new Error("استجابة غير مكتملة من الخادم");
    return data.json as T;
  } catch (error: any) {
    if (error?.name === "AbortError")
      throw new Error(
        "انتهت مهلة الاتصال. أعد المحاولة؛ يحتفظ النظام بمفتاح العملية لمنع تكرارها.",
      );
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
export function useOperations() {
  const [snapshot, setSnapshot] = useState<OpSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const active = useRef(true);
  const lock = useRef(false);
  const retryKeys = useRef(new Map<string, string>());
  useEffect(() => {
    if (!snapshot) return;
    const texts = collectDisplayTexts(snapshot);
    const prime = () => requestDisplayTexts(texts);
    prime();
    return subscribeDisplay(prime);
  }, [snapshot]);
  const reload = useCallback(async () => {
    try {
      const data = await operationsCall<OpSnapshot>(
        "operations.snapshot",
        {},
        true,
      );
      if (active.current) {
        setSnapshot(data);
        setError("");
      }
      return data;
    } catch (e: any) {
      if (active.current)
        setError(
          e.message ||
            "تعذر تحميل البيانات. لا تُفسر هذه الحالة على أنها أصفار.",
        );
      throw e;
    } finally {
      if (active.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    active.current = true;
    void reload().catch(() => {});
    return () => {
      active.current = false;
    };
  }, [reload]);
  const run = useCallback(
    async (command: OpCommand) => {
      if (lock.current) throw new Error("انتظر اكتمال العملية الحالية");
      const fingerprint = JSON.stringify({
        action: command.action,
        id: command.id,
        version: command.version,
        data: command.data,
      });
      const key = retryKeys.current.get(fingerprint) || command.key;
      retryKeys.current.set(fingerprint, key);
      lock.current = true;
      setBusy(true);
      setError("");
      setMessage("");
      try {
        const result = await operationsCall<any>("operations.command", {
          ...command,
          key,
        });
        if (isCommercialCommand(command.action)) {
          if (!snapshot) throw new Error("حدّث البيانات قبل تأكيد الإجراء التجاري");
          validateCommercialResponse(result, { ...command, key }, snapshot);
        }
        if (isMonthlyGoalCommand(command, snapshot ?? undefined)) {
          if (!snapshot) throw new Error("حدّث البيانات قبل تأكيد إجراء الهدف الشهري");
          validateMonthlyGoalResponse(result, { ...command, key }, snapshot);
        }
        if (command.action === "stage.deliver") {
          if (!snapshot || !result?.snapshot)
            throw new Error(
              "لم يكتمل تأكيد حفظ تسوية العهدة من الخادم. أعد المحاولة.",
            );
          validateStageDeliveryResponse(result, { ...command, key }, snapshot);
          // Preserve reference data without replacing the confirmed receipt with a later read.
          if (
            result.snapshot.productCatalog === undefined &&
            snapshot.productCatalog !== undefined
          )
            result.snapshot = {
              ...result.snapshot,
              productCatalog: snapshot.productCatalog,
            };
        }
        if (command.action === "order.deleteCascade") {
          if (!snapshot)
            throw new Error("حدّث البيانات قبل تأكيد حذف أمر الإنتاج");
          validateProductionOrderDeletionResponse(
            result,
            { ...command, key },
            snapshot,
          );
          // Deletion never changes the product directory. A retry can omit its legacy overlay;
          // keep the authorized directory without replacing the confirmed ledger with a later read.
          if (
            result.snapshot.productCatalog === undefined &&
            snapshot.productCatalog !== undefined
          )
            result.snapshot = {
              ...result.snapshot,
              productCatalog: snapshot.productCatalog,
            };
        }
        const confirmedProductionAction = [
          "order.approve",
          "order.reject",
          "yarn.submit",
          "yarn.warehouseReceive",
          "yarn.issue",
          "yarn.receive",
          "batch.startGroup",
          "batch.finishAndSend",
          "machine.syncApproved",
          "stage.deliver",
        ].includes(command.action);
        if (
          confirmedProductionAction &&
          (!result ||
            typeof result.idempotent !== "boolean" ||
            typeof result.record?.id !== "string" ||
            !result.record.id ||
            typeof result.record?.kind !== "string" ||
            !Number.isSafeInteger(result.state?.revision) ||
            !Array.isArray(result.state?.records) ||
            !Array.isArray(result.state?.events) ||
            !Array.isArray(result.state?.movements))
        ) {
          throw new Error(
            "استجابة حفظ غير مكتملة. أعد المحاولة؛ يحتفظ النظام بمفتاح العملية لمنع تكرارها.",
          );
        }
        if (result.snapshot) {
          if (
            command.action !== "stage.deliver" &&
            result.snapshot.productCatalog === undefined &&
            result.snapshot.permissions?.some((permission: string) =>
              ["orders", "production", "sales"].includes(permission),
            )
          ) {
            // Idempotent retries intentionally avoid legacy reads in the command transaction.
            // Refresh the complete authorized reference list rather than losing saved products.
            const complete = await reload();
            result.snapshot = complete;
          } else if (active.current) {
            setSnapshot(result.snapshot);
            setError("");
            setLoading(false);
          }
        } else {
          await reload();
        }
        retryKeys.current.delete(fingerprint);
        if (active.current)
          setMessage(
            result.idempotent
              ? command.action === "order.deleteCascade"
                ? "تم تنفيذه مسبقًا؛ لم يتكرر حذف أمر الإنتاج أو أي من عملياته."
                : "تم تنفيذه مسبقًا؛ لم تتكرر الحركة أو خصم العهدة."
              : "تم حفظ الإجراء وتحديث صندوق المسؤول بنجاح.",
          );
        return result;
      } catch (e: any) {
        setError(e.message || "تعذر الحفظ");
        throw e;
      } finally {
        lock.current = false;
        if (active.current) setBusy(false);
      }
    },
    [reload, snapshot],
  );
  return { snapshot, loading, busy, error, message, reload, run };
}
export function uploadOperationsFile(input: {
  name: string;
  mime: string;
  base64: string;
}) {
  return operationsCall<{
    key: string;
    name: string;
    mime: string;
    size: number;
  }>("operationsFiles.upload", input);
}
export async function openOperationsFile(key: string) {
  const response = await operationsCall<{ url: string }>(
    "operationsFiles.open",
    { key },
    true,
  );
  return response.url;
}
export function requestOperationsSummary(input: {
  from: string;
  to: string;
  prompt: string;
  filters?: { machineId?: string; shiftId?: string; machineStatus?: string };
}) {
  return operationsCall<{ text: string }>("operationsInsight.summary", input);
}
