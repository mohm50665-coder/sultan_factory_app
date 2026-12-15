export async function readApiJson(response: Response): Promise<any> {
  const contentType = response.headers.get("content-type") || "";
  const unavailable = response.status === 404
    ? "تعذر الوصول إلى مسار الخدمة. حدّث صفحة التطبيق وحاول مجددًا."
    : [502, 503, 504].includes(response.status)
      ? "خادم التطبيق غير متاح مؤقتًا. تعذر تأكيد نتيجة الإجراء؛ قد يكون قد نُفذ."
      : "استجابة غير صالحة من خادم التطبيق. حدّث الصفحة وحاول مجددًا.";
  // Do not show raw HTML, gateway text, connection details or JSON parser errors to employees.
  if (!/\bapplication\/(?:[a-z0-9.-]+\+)?json\b/i.test(contentType)) throw new Error(unavailable);
  let data: any;
  try { data = await response.json(); } catch (error: any) {
    if (error?.name === "AbortError") throw error;
    throw new Error(unavailable);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(unavailable);
  if (!response.ok && !data.error) throw new Error(unavailable);
  return data;
}
