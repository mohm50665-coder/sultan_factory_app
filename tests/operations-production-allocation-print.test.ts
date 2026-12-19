import { describe, expect, it } from "vitest";
import { productionExecutionValues } from "../shared/operations-order-timeline";

const quota = "حصة الماكينة المعتمدة (زوج)";
const difference = "فرق الإنتاج عن الحصة (زوج)";

describe("قيم الحصص المحفوظة للطباعة", () => {
  it("يقرأ مجموع النخبين ولا يعد المنتجات أو المصدر مرتين", () => {
    const data = {
      productionAllocationVersion: 1,
      plannedPairs: 13,
      firstPairs: 999,
      secondPairs: 999,
      products: [
        { firstPairs: 12, secondPairs: 0 },
        { firstPairs: 1, secondPairs: 0 },
      ],
    };
    const before = structuredClone(data);
    expect(productionExecutionValues(data)).toMatchObject({
      [quota]: 13,
      [difference]: 0,
    });
    expect(data).toEqual(before);
  });

  it.each([undefined, null, "13", 0, -1, 1.5])(
    "لا يصنع حصة موثقة من القيمة غير الصالحة %s",
    (plannedPairs) => {
      expect(productionExecutionValues({
        productionAllocationVersion: 1,
        plannedPairs,
        firstPairs: 13,
        secondPairs: 0,
      })).toMatchObject({ [quota]: null, [difference]: null });
    },
  );

  it("يبقي الحصة الصالحة ويترك الفرق مجهولًا عند صف منتج تالف", () => {
    expect(productionExecutionValues({
      productionAllocationVersion: 1,
      plannedPairs: 13,
      products: [null, { firstPairs: 13, secondPairs: 0 }],
    })).toMatchObject({ [quota]: 13, [difference]: null });
  });

  it("لا يعرض فرقًا من مجموع يتجاوز مجال الأعداد الصحيحة الآمنة", () => {
    expect(productionExecutionValues({
      productionAllocationVersion: 1,
      plannedPairs: 13,
      firstPairs: Number.MAX_SAFE_INTEGER,
      secondPairs: 1,
    })).toMatchObject({ [quota]: 13, [difference]: null });
  });
});
