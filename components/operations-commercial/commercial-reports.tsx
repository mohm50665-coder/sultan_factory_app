import React, { useMemo, useState } from "react";
import { ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpCommand, OpSnapshot } from "../../shared/operations-model";
import {
  buildCommercialReports,
  commercialBusinessDate,
  commercialMonthRange,
  renderCommercialReportHtml,
  type CommercialSection,
  type CommercialReport,
} from "../../shared/operations-commercial-reports";
import {
  Button,
  Card,
  Empty,
  Field,
  Notice,
  Row,
  Select,
  palette,
  printHtml,
} from "../operations-ui";

export interface CommercialReportsPanelProps {
  snapshot: OpSnapshot;
  run: (command: OpCommand) => Promise<any>;
  busy: boolean;
}
const display = (v: string | number | null | undefined) =>
  v == null
    ? "غير محسوب / غير مسجل"
    : typeof v === "number"
      ? v.toLocaleString("ar-SA", { maximumFractionDigits: 2 })
      : v || "—";
function monthOptions(current: string, snapshot: OpSnapshot) {
  const months = new Set<string>([current]);
  const d = new Date(`${current}-01T00:00:00Z`);
  for (let i = 0; i < 24; i++) {
    months.add(d.toISOString().slice(0, 7));
    d.setUTCMonth(d.getUTCMonth() - 1);
  }
  // Include all saved historical months, without an arbitrary result cap.
  for (const r of snapshot.records) {
    for (const v of [
      r.data.invoiceDate,
      r.data.receiptDate,
      r.data.savedAt,
      r.data.startDate,
      r.data.endDate,
    ]) {
      const date = commercialBusinessDate(v);
      if (date && date.slice(0, 7) <= current) months.add(date.slice(0, 7));
    }
  }
  return [...months]
    .sort()
    .reverse()
    .map((value) => ({
      value,
      label: value === current ? `${value} — الشهر الحالي` : value,
    }));
}
function ReportSection({
  section,
  report,
  busy,
}: {
  section: CommercialSection;
  report: CommercialReport;
  busy: boolean;
}) {
  const { width } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  return (
    <Card title={`${section.title} — ${section.rows.length}`}>
      <Row>
        <Button
          title={`طباعة ${section.title}`}
          icon="print"
          secondary
          disabled={busy}
          onPress={() =>
            printHtml(renderCommercialReportHtml(report, section.id))
          }
        />
        {section.rows.length ? (
          <Button
            title={expanded ? "طي الصفوف" : "عرض جميع الصفوف والمصادر"}
            secondary
            onPress={() => setExpanded((v) => !v)}
          />
        ) : null}
      </Row>
      <Text style={styles.muted}>
        من {report.from} إلى {report.to} • رصيد حتى {report.asOf} • شهر الأهداف{" "}
        {report.month} — الرياض
      </Text>
      {Object.keys(section.totals).length ? (
        <Text style={styles.total}>
          {Object.entries(section.totals)
            .map(([k, v]) => `${k}: ${display(v)}`)
            .join(" | ")}
        </Text>
      ) : null}
      {!section.rows.length ? (
        <Empty text="لا مصادر مخولة ضمن الفترة؛ لا دليل على مستندات خارج الصلاحيات." />
      ) : expanded ? (
        width < 800 ? (
          <View style={styles.stack}>
            {section.rows.map((r) => (
              <View key={r.id} style={styles.item}>
                {section.columns.map((c) => (
                  <Text key={c} style={styles.text}>
                    {c}: {display(r.values[c])}
                  </Text>
                ))}
                <Text style={styles.sources}>
                  مراجع المصدر:{" "}
                  {r.sources
                    .map(
                      (s) =>
                        `${s.reference} • ${s.date}${s.eventId ? ` • حدث ${s.eventId}` : ""}${s.movementId ? ` • حركة ${s.movementId}` : ""} • إصدار ${s.version ?? "غير مسجل"} • ${s.actorName ?? s.actorId ?? "مسؤول غير مسجل"} • ${s.signature ? "توقيع موثق" : "توقيع غير مسجل"}`,
                    )
                    .join(" ؛ ")}
                </Text>
              </View>
            ))}
          </View>
        ) : (
          <ScrollView horizontal>
            <View>
              <View style={styles.tableRow}>
                {[...section.columns, "مراجع المصدر"].map((c) => (
                  <Text key={c} style={[styles.cell, styles.header]}>
                    {c}
                  </Text>
                ))}
              </View>
              {section.rows.map((r) => (
                <View key={r.id} style={styles.tableRow}>
                  {section.columns.map((c) => (
                    <Text key={c} style={styles.cell}>
                      {display(r.values[c])}
                    </Text>
                  ))}
                  <Text style={styles.cell}>
                    {r.sources
                      .map(
                        (s) =>
                          `${s.reference} | ${s.date} | سجل ${s.recordId}${s.eventId ? ` | حدث ${s.eventId}` : ""}${s.movementId ? ` | حركة ${s.movementId}` : ""} | إصدار ${s.version ?? "غير مسجل"} | ${s.actorName ?? s.actorId ?? "غير مسجل"} | ${s.signature ? "توقيع موثق" : "توقيع غير مسجل"}`,
                      )
                      .join("\n")}
                  </Text>
                </View>
              ))}
            </View>
          </ScrollView>
        )
      ) : (
        <Text style={styles.muted}>
          الصفوف مطوية للاختصار. الطباعة تشمل جميع الصفوف والمراجع حتى لو كانت
          مطوية.
        </Text>
      )}
    </Card>
  );
}

/** Read-only reporting: run is retained for the shared panel interface, never invoked. */
export function CommercialReportsPanel({
  snapshot,
  busy,
}: CommercialReportsPanelProps) {
  const today =
    commercialBusinessDate(snapshot.serverTime) ??
    commercialBusinessDate(new Date().toISOString())!;
  const currentMonth = today.slice(0, 7);
  const [dates, setDates] = useState(() => ({
    from: `${currentMonth}-01`,
    to: today,
    asOf: today,
  }));
  const [month, setMonth] = useState(currentMonth);
  const [sectionId, setSectionId] = useState("");
  const authorized = snapshot.permissions.some((p) =>
    ["sales", "reports", "kpis"].includes(p),
  );
  const computed = useMemo(() => {
    try {
      return {
        report: buildCommercialReports(snapshot, dates.from, dates.to, {
          asOf: dates.asOf,
          month,
          now: new Date(snapshot.serverTime),
        }),
        error: "",
      };
    } catch (e) {
      return {
        report: null,
        error: e instanceof Error ? e.message : "تعذر بناء التقرير.",
      };
    }
  }, [snapshot, dates, month]);
  if (!authorized)
    return (
      <Notice
        tone="error"
        text="لا تملك صلاحية التقارير التجارية في هذه الجلسة."
      />
    );
  const report = computed.report;
  const selectMonth = (value: string) => {
    setMonth(value);
    const range = commercialMonthRange(value);
    const end = range.to < today ? range.to : today;
    setDates({ from: range.from, to: end, asOf: end });
  };
  return (
    <View style={styles.stack}>
      <Card title="التقارير التجارية — المستند الفعلي ومصدره">
        <Select
          label="الشهر الحالي أو شهر سابق — تقدم الأهداف"
          value={month}
          onChange={selectMonth}
          options={monthOptions(currentMonth, snapshot)}
        />
        <Row>
          <Field
            label="النشاط من — الرياض"
            type="date"
            value={dates.from}
            onChange={(from) => setDates((d) => ({ ...d, from }))}
          />
          <Field
            label="النشاط إلى — الرياض"
            type="date"
            value={dates.to}
            onChange={(to) => setDates((d) => ({ ...d, to }))}
          />
          <Field
            label="الديون والتسوية حتى تاريخ — الرياض"
            type="date"
            value={dates.asOf}
            onChange={(asOf) => setDates((d) => ({ ...d, asOf }))}
          />
        </Row>
        <Notice text="اختيار الشهر يغير فترة النشاط والرصيد وتقدم الهدف دون مسح التاريخ أو المستهدف. تغيير من/إلى يخص النشاط؛ الرصيد تراكمي حتى تاريخه، والهدف في الشهر المختار حتى تاريخ الرصيد. جميع الأرقام من اللقطة المخولة فقط." />
        {report ? (
          <Button
            title="طباعة جميع التقارير التجارية"
            icon="print"
            disabled={busy}
            onPress={() => printHtml(renderCommercialReportHtml(report))}
          />
        ) : null}
      </Card>
      {computed.error ? <Notice tone="error" text={computed.error} /> : null}
      {report ? (
        <>
          <Card
            title={
              month === currentMonth
                ? "تقدم الشهر الحالي والنتائج الفعلية"
                : `نتائج شهر ${month} المحفوظة`
            }
          >
            <Text style={styles.text}>
              من {report.from} إلى {report.to} • تاريخ الرصيد {report.asOf} •
              شهر الأهداف {report.month}
            </Text>
            <Row>
              {[
                ["صافي المبيعات الفعلية", report.totals.netSalesAmount],
                ["التحصيل الفعلي", report.totals.collectionAmount],
                ["رصيد الآجل المعلوم", report.totals.creditDebt],
                ["غير مخصص وزيادات", report.totals.unallocatedReceipts],
              ].map(([label, value]) => (
                <View key={String(label)} style={styles.metric}>
                  <Text style={styles.muted}>{label}</Text>
                  <Text style={styles.total}>
                    {display(value as number)} ريال
                  </Text>
                </View>
              ))}
            </Row>
            {report.monthlyGoals.map((g) => (
              <View key={g.goalId} style={styles.item}>
                <Text style={styles.text}>
                  الهدف{" "}
                  {snapshot.records.find((r) => r.id === g.goalId)?.reference} •
                  المسؤول{" "}
                  {snapshot.staff.find((s) => s.id === g.actorId)?.name ??
                    g.actorId ??
                    "غير معين"}{" "}
                  • {g.from} إلى {g.to}
                </Text>
                <Text style={styles.total}>
                  المتحقق {display(g.achieved)} من {display(g.target)} ريال •{" "}
                  {display(g.percent)}
                  {g.percent !== null ? "%" : ""}
                </Text>
                {g.notes.map((n) => (
                  <Text key={n} style={styles.muted}>
                    {n}
                  </Text>
                ))}
              </View>
            ))}
            {!report.monthlyGoals.length ? (
              <Empty text="لا هدف تجاري معين متاح في الشهر المختار؛ لا هدف أو نسبة مفترضة." />
            ) : null}
          </Card>
          <Select
            label="عرض تقرير تجاري"
            value={sectionId}
            onChange={setSectionId}
            options={[
              { label: "كل التقارير التجارية", value: "" },
              ...report.sections.map((s) => ({ label: s.title, value: s.id })),
            ]}
          />
          {report.sections
            .filter((s) => !sectionId || s.id === sectionId)
            .map((s) => (
              <ReportSection
                key={`${s.id}:${dates.from}:${dates.to}:${dates.asOf}:${month}`}
                section={s}
                report={report}
                busy={busy}
              />
            ))}
          <Card title="نطاق الأرقام والمصادر">
            {report.notes.map((n) => (
              <Text key={n} style={styles.muted}>
                {n}
              </Text>
            ))}
          </Card>
        </>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({
  stack: { gap: 10, width: "100%" },
  text: {
    fontSize: 13,
    lineHeight: 22,
    color: palette.text,
    textAlign: "right",
    writingDirection: "rtl",
  },
  muted: {
    fontSize: 12,
    lineHeight: 20,
    color: palette.muted,
    textAlign: "right",
    writingDirection: "rtl",
  },
  sources: {
    fontSize: 11,
    lineHeight: 19,
    color: palette.primary,
    textAlign: "right",
    writingDirection: "rtl",
  },
  total: {
    fontSize: 14,
    lineHeight: 22,
    fontWeight: "700",
    color: palette.primary,
    textAlign: "right",
  },
  item: {
    borderWidth: 1,
    borderColor: palette.border,
    padding: 10,
    gap: 5,
    borderRadius: 8,
  },
  metric: {
    minWidth: 145,
    flexGrow: 1,
    padding: 10,
    borderRadius: 8,
    backgroundColor: palette.background,
  },
  tableRow: {
    flexDirection: "row",
    direction: "rtl",
    borderBottomWidth: 1,
    borderColor: palette.border,
  },
  cell: {
    width: 160,
    padding: 8,
    fontSize: 12,
    lineHeight: 20,
    textAlign: "right",
    color: palette.text,
    borderLeftWidth: 1,
    borderColor: palette.border,
  },
  header: { fontWeight: "700", backgroundColor: palette.background },
});
