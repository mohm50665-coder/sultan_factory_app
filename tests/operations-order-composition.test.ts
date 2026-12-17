import { describe, expect, it } from "vitest";
import {
  ORDER_YARN_TYPES,
  orderCompositionTotal,
  orderTechnicalSpecifications,
  validateOrderComposition,
} from "../shared/operations-order-composition";

const chosen = [
  { name: "قطن ممشط", percentage: 80 },
  { name: "نايلون", percentage: 15 },
  { name: "اسباندكس 70/40", percentage: 5 },
];

describe("production order yarn composition", () => {
  it("keeps the exact requested list with independent spandex grades", () => {
    expect(ORDER_YARN_TYPES).toEqual([
      "قطن ممشط",
      "بامبو",
      "نايلون",
      "اسبان",
      "اسباندكس 70/40",
      "اسباندكس 70/20",
      "مطاط 110",
    ]);
  });
  it.each(ORDER_YARN_TYPES)(
    "accepts a single chosen yarn at 100%%: %s",
    (name) => {
      expect(validateOrderComposition([{ name, percentage: 100 }])).toEqual([
        { name, percentage: 100 },
      ]);
    },
  );
  it("preserves explicit proportions and derives readable technical specifications", () => {
    expect(validateOrderComposition(chosen)).toEqual(chosen);
    expect(orderCompositionTotal(chosen)).toBe(100);
    expect(orderTechnicalSpecifications(chosen)).toBe(
      "قطن ممشط 80% + نايلون 15% + اسباندكس 70/40 5%",
    );
  });
  it("uses exact decimal arithmetic without rejecting a valid hundredth remainder", () => {
    expect(
      validateOrderComposition([
        { name: "قطن ممشط", percentage: "33.33" },
        { name: "بامبو", percentage: 33.33 },
        { name: "نايلون", percentage: "33.34" },
      ]),
    ).toHaveLength(3);
  });
  it("normalizes Arabic and Persian digits and decimal marks", () => {
    expect(
      validateOrderComposition([
        { name: "قطن ممشط", percentage: "٨٠٫٥" },
        { name: "نايلون", percentage: "۱۹٫۵" },
      ]),
    ).toEqual([
      { name: "قطن ممشط", percentage: 80.5 },
      { name: "نايلون", percentage: 19.5 },
    ]);
  });
  it.each([
    undefined,
    null,
    {},
    [],
    [{ name: "غير معروف", percentage: 100 }],
    [{ name: "", percentage: 100 }],
    [
      { name: "قطن ممشط", percentage: 50 },
      { name: "قطن ممشط", percentage: 50 },
    ],
  ])("rejects missing, unknown or duplicate composition: %j", (value) => {
    expect(() => validateOrderComposition(value)).toThrow();
  });
  it.each([
    "",
    null,
    undefined,
    -1,
    0,
    101,
    NaN,
    Infinity,
    "50%",
    "1e2",
    "99.999",
    {},
    [],
  ])("rejects invalid individual percentage: %j", (percentage) => {
    expect(() =>
      validateOrderComposition([{ name: "قطن ممشط", percentage }]),
    ).toThrow();
  });
  it.each([99, 99.99, 100.01])(
    "does not round total %s into a valid 100%%",
    (total) => {
      const rows =
        total > 100
          ? [
              { name: "قطن ممشط", percentage: 100 },
              { name: "نايلون", percentage: 0.01 },
            ]
          : [{ name: "قطن ممشط", percentage: total }];
      expect(() => validateOrderComposition(rows)).toThrow("100%");
    },
  );
  it("shows draft totals without inventing valid values or legacy specifications", () => {
    expect(orderCompositionTotal([{ name: "", percentage: "" }])).toBe(0);
    expect(
      orderCompositionTotal([{ name: "قطن ممشط", percentage: "abc" }]),
    ).toBeNull();
    expect(orderTechnicalSpecifications(undefined)).toBe("");
    expect(orderTechnicalSpecifications([{ name: "", percentage: 100 }])).toBe(
      "",
    );
  });
});
