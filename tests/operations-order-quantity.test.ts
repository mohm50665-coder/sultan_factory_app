import { describe, expect, it } from "vitest";
import {
  orderDozensText,
  parseOrderDozens,
  parseOrderPairs,
} from "../shared/operations-order-quantity";

describe("order-only synchronized dozens and total pairs", () => {
  it.each([
    [0, "0"],
    [1, "0.1"],
    [11, "0.11"],
    [12, "1"],
    [13, "1.1"],
    [22, "1.10"],
    [23, "1.11"],
    [24, "2"],
    [36, "3"],
    [121, "10.1"],
  ] as const)(
    "keeps %i pairs as %s dozen-and-pair notation",
    (pairs, dozens) => {
      expect(orderDozensText(pairs)).toBe(dozens);
      expect(parseOrderDozens(dozens)).toBe(pairs);
      expect(parseOrderPairs(String(pairs))).toBe(pairs);
    },
  );
  it("converts both directions exactly for every remainder without adding totals twice", () => {
    for (let pairs = 0; pairs <= 600; pairs++)
      expect(parseOrderDozens(orderDozensText(pairs))).toBe(pairs);
  });
  it.each([
    "1.12",
    "0.13",
    "1.111",
    "-1",
    "1.5.1",
    "1e2",
    "Infinity",
    "9007199254740991",
  ])("rejects invalid dozen-and-pair notation %s", (value) =>
    expect(() => parseOrderDozens(value)).toThrow(),
  );
  it.each(["-1", "1.1", "1e2", "12abc", "Infinity", "9007199254740992"])(
    "rejects fractional, negative or unsafe pair totals %s",
    (value) => expect(() => parseOrderPairs(value)).toThrow(),
  );
  it("accepts Arabic digits and keeps a trailing point while typing valid dozens", () => {
    expect(parseOrderDozens("١٫١")).toBe(13);
    expect(parseOrderDozens("١.١١")).toBe(23);
    expect(parseOrderPairs("١٣")).toBe(13);
    expect(parseOrderDozens("1.")).toBe(12);
    expect(parseOrderDozens("")).toBe(0);
    expect(parseOrderPairs("")).toBe(0);
  });
  it("does not display an invalid, fractional, or unsafe pair value as a valid dozen", () => {
    for (const value of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
      expect(orderDozensText(value)).toBe("");
  });
});
