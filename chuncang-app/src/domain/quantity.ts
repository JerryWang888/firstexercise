export interface CaseBottleInput {
  cases: number;
  bottles: number;
}

export function bottlesFrom(input: CaseBottleInput, bottlesPerCase: number): number | null {
  if (!Number.isInteger(bottlesPerCase) || bottlesPerCase <= 0) return null;
  if (!Number.isInteger(input.cases) || input.cases < 0) return null;
  if (!Number.isInteger(input.bottles) || input.bottles < 0) return null;
  const total = input.cases * bottlesPerCase + input.bottles;
  return Number.isSafeInteger(total) ? total : null;
}

export function splitCaseBottles(totalBottles: number, bottlesPerCase: number): CaseBottleInput {
  if (!Number.isInteger(bottlesPerCase) || bottlesPerCase <= 0) return { cases: 0, bottles: totalBottles };
  return {
    cases: Math.floor(totalBottles / bottlesPerCase),
    bottles: totalBottles % bottlesPerCase
  };
}

export function formatQuantity(totalBottles: number, bottlesPerCase: number): string {
  const { cases, bottles } = splitCaseBottles(totalBottles, bottlesPerCase);
  if (cases > 0 && bottles > 0) return `${cases} 件 ${bottles} 瓶`;
  if (cases > 0) return `${cases} 件`;
  return `${bottles} 瓶`;
}
