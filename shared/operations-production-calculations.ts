export interface ProductionYarnUsage {
  pairWeightGrams: number | null;
  productWeightGrams: number | null;
  yarnUsedGrams: number | null;
  wastePercent: number | null;
}
const round6 = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

/** Gross consumption includes both good grades and actual waste, never order percentages or issued yarn. */
export function calculateProductionYarnUsage(
  first: number,
  second: number,
  components: { grams: number }[],
  waste: number,
): ProductionYarnUsage {
  const unknown: ProductionYarnUsage = {
    pairWeightGrams: null,
    productWeightGrams: null,
    yarnUsedGrams: null,
    wastePercent: null,
  };
  if (
    !Array.isArray(components) ||
    !components.length ||
    components.some(
      (component) =>
        !component ||
        typeof component.grams !== "number" ||
        !Number.isFinite(component.grams) ||
        component.grams < 0,
    )
  )
    return unknown;
  const sum = components.reduce(
    (total, component) => total + component.grams,
    0,
  );
  if (!Number.isFinite(sum) || sum <= 0) return unknown;
  const pairWeightGrams = round6(sum);
  if (
    !Number.isSafeInteger(first) ||
    first < 0 ||
    !Number.isSafeInteger(second) ||
    second < 0
  )
    return { ...unknown, pairWeightGrams };
  const productWeightGrams = round6((first + second) * pairWeightGrams);
  if (!Number.isFinite(productWeightGrams))
    return { ...unknown, pairWeightGrams };
  if (typeof waste !== "number" || !Number.isFinite(waste) || waste < 0)
    return { ...unknown, pairWeightGrams, productWeightGrams };
  const yarnUsedGrams = round6(productWeightGrams + waste);
  if (!Number.isFinite(yarnUsedGrams))
    return { ...unknown, pairWeightGrams, productWeightGrams };
  return {
    pairWeightGrams,
    productWeightGrams,
    yarnUsedGrams,
    wastePercent:
      yarnUsedGrams > 0 ? round6((waste / yarnUsedGrams) * 100) : null,
  };
}
