import { Prisma } from '../generated/prisma/client.js';

const D = (value: string | number | Prisma.Decimal) => new Prisma.Decimal(value);
const two = (value: Prisma.Decimal) => value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

export type AbsentPolicyName = 'ZERO' | 'EXCLUDE' | 'INCOMPLETE';
export interface CalcComponent { id: string; name: string; maxScore: string; weight: string }
export interface CalcScore { state: 'ENTERED' | 'ABSENT' | 'EXEMPT'; score: string | null }
export interface CalcBand { label: string; description: string | null; minScore: string; gradePoints: string | null; remark: string | null }

export interface BreakdownRow {
  componentId: string;
  name: string;
  maxScore: string;
  weight: string;
  /** NOT_ENTERED when there is no score at all. */
  state: 'ENTERED' | 'ABSENT' | 'EXEMPT' | 'NOT_ENTERED';
  score: string | null;
  /** How the component took part: counted as scored, counted as zero (absent policy), or left out. */
  treatment: 'SCORED' | 'ZERO' | 'LEFT_OUT' | 'MISSING';
  /** Percentage points this component adds to the total, after weights are re-scaled over what took part. */
  contribution: string | null;
}

export interface Calculation {
  complete: boolean;
  total: string | null;
  grade: { label: string; description: string | null; points: string | null; remark: string | null } | null;
  breakdown: BreakdownRow[];
  reasons: string[];
}

/** The band a total falls in: the highest one starting at or below it. Bands need not arrive sorted. */
export function gradeFor(total: string, bands: CalcBand[]) {
  const sorted = [...bands].sort((a, b) => D(a.minScore).comparedTo(b.minScore));
  let found: CalcBand | null = null;
  for (const band of sorted) if (D(band.minScore).lte(total)) found = band;
  return found;
}

/**
 * A subject result from component scores. Rules, in order:
 * - a component with no score is missing, and the result is incomplete (never zero);
 * - exempt components are left out and the remaining weights are re-scaled to total 100;
 * - absent follows the policy: counted as zero, left out, or treated as missing;
 * - total = sum(score / max × weight) ÷ sum(weight of what took part) × 100, rounded to two decimals;
 * - an incomplete result has no total and no grade.
 */
export function calculate(components: CalcComponent[], scores: Map<string, CalcScore>, policy: AbsentPolicyName, bands: CalcBand[]): Calculation {
  const reasons: string[] = [];
  const breakdown: BreakdownRow[] = [];
  let weightIn = D(0);
  let weighted = D(0);
  const contributions: { row: BreakdownRow; raw: Prisma.Decimal }[] = [];
  for (const c of components) {
    const s = scores.get(c.id);
    const base = { componentId: c.id, name: c.name, maxScore: c.maxScore, weight: c.weight, score: s?.score ?? null, contribution: null };
    if (!s) {
      reasons.push(`${c.name}: score not yet entered`);
      breakdown.push({ ...base, state: 'NOT_ENTERED', treatment: 'MISSING' });
    } else if (s.state === 'EXEMPT') {
      breakdown.push({ ...base, state: 'EXEMPT', treatment: 'LEFT_OUT' });
    } else if (s.state === 'ABSENT') {
      if (policy === 'INCOMPLETE') {
        reasons.push(`${c.name}: absent, and this examination does not count absence as a score`);
        breakdown.push({ ...base, state: 'ABSENT', treatment: 'MISSING' });
      } else if (policy === 'EXCLUDE') {
        breakdown.push({ ...base, state: 'ABSENT', treatment: 'LEFT_OUT' });
      } else {
        const row: BreakdownRow = { ...base, state: 'ABSENT', treatment: 'ZERO' };
        breakdown.push(row);
        weightIn = weightIn.plus(c.weight);
        contributions.push({ row, raw: D(0) });
      }
    } else {
      const row: BreakdownRow = { ...base, state: 'ENTERED', treatment: 'SCORED' };
      breakdown.push(row);
      const part = D(s.score ?? 0).div(c.maxScore).times(c.weight);
      weightIn = weightIn.plus(c.weight);
      weighted = weighted.plus(part);
      contributions.push({ row, raw: part });
    }
  }
  if (reasons.length === 0 && weightIn.isZero()) reasons.push('No component is left to score (all exempt or left out)');
  if (reasons.length > 0) return { complete: false, total: null, grade: null, breakdown, reasons };

  const total = two(weighted.div(weightIn).times(100));
  for (const { row, raw } of contributions) row.contribution = two(raw.div(weightIn).times(100)).toFixed(2);
  const band = gradeFor(total.toFixed(2), bands);
  if (!band) return { complete: false, total: null, grade: null, breakdown, reasons: ['The grading system has no band for this total'] };
  return { complete: true, total: total.toFixed(2), grade: { label: band.label, description: band.description, points: band.gradePoints, remark: band.remark }, breakdown, reasons: [] };
}

/** The mean of subject totals, to two decimals, when there is at least one. */
export function overallTotal(totals: string[]) {
  if (totals.length === 0) return null;
  return two(totals.reduce((sum, t) => sum.plus(t), D(0)).div(totals.length)).toFixed(2);
}

/** Problems with a set of bands: they must start at 0 and have distinct starts and labels. */
export function bandProblems(bands: { label: string; minScore: string }[]) {
  const problems: string[] = [];
  const mins = new Set<string>();
  const labels = new Set<string>();
  for (const b of bands) {
    const min = D(b.minScore).toFixed(2);
    if (D(b.minScore).gte(100)) problems.push(`${b.label}: a band must start below 100`);
    if (mins.has(min)) problems.push(`Two bands start at ${min}`);
    mins.add(min);
    const key = b.label.trim().toLowerCase();
    if (labels.has(key)) problems.push(`The label ${b.label} is used twice`);
    labels.add(key);
  }
  if (!mins.has('0.00')) problems.push('The lowest band must start at 0');
  return problems;
}
