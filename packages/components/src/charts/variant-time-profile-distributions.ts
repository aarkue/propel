// Step distributions of the variant timing plot, as computed by the engine's `variant_timing.rs`,
// for the in-memory loaders. See docs/proposals/variant-timing-histograms.md.
import type {
  GapDistribution,
  StepDistribution,
  StepTimeStats,
  UnitCounts,
  UnitExpected,
} from "./variant-time-profile-data";

/** Upper end of the step histograms and the plot's y-range: the largest 90th percentile or mean
 *  over all steps, plus 8% headroom. Mirrors `histogram_top_ms` in the engine. */
export function histogramTopMs(steps: StepTimeStats[]): number {
  return Math.max(1, ...steps.map((s) => Math.max(s.p90_ms, s.mean_ms))) * 1.08;
}

/** Bins per histogram for `n` cases: the Rice rule, clamped to 10..60. Mirrors `histogram_bins`. */
export function histogramBins(n: number): number {
  return Math.min(60, Math.max(10, Math.ceil(2 * Math.cbrt(n))));
}

/** Units timestamps are commonly rounded to, largest first. */
const RESOLUTIONS_MS = [86_400_000, 3_600_000, 60_000, 1_000];

/** The largest of {@link RESOLUTIONS_MS} that nearly all (98%) non-zero `values` are non-zero
 *  multiples of, give or take a twentieth of it (so whole days survive a daylight saving shift).
 *  1 when none fits. Mirrors `time_resolution_ms` in the engine. */
export function timeResolutionMs(values: Iterable<number>): number {
  let total = 0;
  const onLattice = RESOLUTIONS_MS.map(() => 0);
  for (const v of values) {
    if (v <= 0) continue;
    total++;
    RESOLUTIONS_MS.forEach((unit, i) => {
      const x = v / unit;
      if (Math.round(x) >= 1 && Math.abs(x - Math.round(x)) <= 0.05) onLattice[i]++;
    });
  }
  const at = onLattice.findIndex((hits) => total > 0 && hits >= 0.98 * total);
  return at < 0 ? 1 : RESOLUTIONS_MS[at];
}

/** Fine bins per display bin, for the reference convolution and the kernel density curves. */
const FINE = 8;

/** Equal bins over `[0, top]`. For times rounded to `step` (0: not rounded), values are snapped to
 *  its multiples and each bin spans a whole number of steps, so every bin holds as many possible
 *  values and none sits on an edge. Mirrors `Grid` in the engine. */
export interface Grid {
  bins: number;
  top: number;
  step: number;
}

/** The bin of `v` in `grid`, `top` in the last; -1 above `top`. */
export function binOf(v: number, grid: Grid): number {
  const x = Math.max(0, v);
  const last = grid.bins - 1;
  if (grid.step > 0) {
    // Whole numbers, so bin edges on multiples of `step` are exact.
    const j = Math.round(x / grid.step);
    const steps = Math.round(grid.top / grid.step);
    return j > steps ? -1 : Math.min(last, Math.floor((j * grid.bins) / steps));
  }
  return x > grid.top ? -1 : Math.min(last, Math.floor((x / grid.top) * grid.bins));
}

/** {@link FINE} bins per bin of `grid`. */
const fineGrid = (grid: Grid): Grid => ({ ...grid, bins: grid.bins * FINE });

/** The step histograms' grid for `n` cases with times rounded to `resolutionMs`: up to
 *  {@link histogramTopMs} in {@link histogramBins} bins, the bin width then rounded to a whole
 *  number of resolution steps (at most 60 bins), and the top raised to a whole number of bins.
 *  Mirrors `histogram_grid` in the engine. */
export function histogramGrid(steps: StepTimeStats[], n: number, resolutionMs: number): Grid {
  const top = histogramTopMs(steps);
  const bins = histogramBins(n);
  if (resolutionMs <= 1) return { bins, top, step: 0 };
  const binsOf = (perBin: number) => Math.max(1, Math.ceil(top / (perBin * resolutionMs)));
  let perBin = Math.max(1, Math.round(top / bins / resolutionMs));
  while (binsOf(perBin) > 60) perBin++;
  const count = binsOf(perBin);
  return { bins: count, top: count * perBin * resolutionMs, step: resolutionMs };
}

/** Default of the fewest cases a bin needs to be drawn as part of a distribution: every bin, no
 *  single cases. Mirrors `MIN_BIN_CASES`. */
export const MIN_BIN_CASES = 1;
/** The single values are listed for bins with fewer cases than this, the largest minimum a viewer
 *  can choose. Mirrors `SINGLES_BELOW`. */
export const SINGLES_BELOW = 20;

/** The values (from 0) in bins with fewer than {@link SINGLES_BELOW} of them (`counts` per bin),
 *  ascending; values above the top left out. Mirrors `singles` in the engine. */
export function singles(values: number[], counts: number[], grid: Grid): number[] {
  return values
    .filter((v) => {
      const b = binOf(v, grid);
      return b >= 0 && counts[b] < SINGLES_BELOW;
    })
    .map((v) => Math.max(0, v))
    .sort((a, b) => a - b);
}

/** Most units over `[0, top]` in the view without bins; a coarser unit beyond. */
const MAX_UNITS = 1000;

/** Units for the view without bins, smallest first: each a multiple of every resolution below it. */
const UNIT_LADDER_MS = [
  1, 2, 5, 10, 20, 50, 100, 200, 500, 1e3, 2e3, 5e3, 10e3, 15e3, 30e3, 60e3, 120e3, 300e3, 600e3, 900e3,
  1_800e3, 3_600e3, 7_200e3, 10_800e3, 21_600e3, 43_200e3, 86_400e3, 172_800e3, 604_800e3, 1_209_600e3,
  2_592_000e3, 5_184_000e3, 7_776_000e3,
];

/** The unit of the view without bins: the time resolution, or the smallest unit of the ladder at
 *  least that coarse that splits `[0, top]` into at most {@link MAX_UNITS}. Mirrors `case_unit_ms`. */
export function caseUnitMs(top: number, resolutionMs: number): number {
  const least = Math.max(1, resolutionMs);
  if (top / least <= MAX_UNITS) return least;
  const wanted = top / MAX_UNITS;
  const last = UNIT_LADDER_MS[UNIT_LADDER_MS.length - 1];
  return UNIT_LADDER_MS.find((u) => u >= wanted && u >= least) ?? Math.ceil(wanted / last) * last;
}

/** Cases per unit: each value snapped to the nearest multiple of `unit`, those up to `top`,
 *  ascending. Mirrors `unit_counts`. */
export function unitCounts(values: number[], unit: number, top: number): UnitCounts {
  const byUnit = new Map<number, number>();
  for (const v of values) {
    const k = Math.round(Math.max(0, v) / unit);
    if (k * unit <= top) byUnit.set(k, (byUnit.get(k) ?? 0) + 1);
  }
  const ks = [...byUnit.keys()].sort((a, b) => a - b);
  return { at_ms: ks.map((k) => k * unit), counts: ks.map((k) => byUnit.get(k) ?? 0) };
}

/** The distribution of `a + b` for independent `a` and `b` (`n` cases each, counted per unit) in
 *  expected cases per unit: a pair of units counts at the sum of their multiples. Units above
 *  `top` are dropped. Mirrors `convolve_units`. */
export function convolveUnits(
  a: UnitCounts,
  b: UnitCounts,
  n: number,
  unit: number,
  top: number,
): UnitExpected {
  // One slot per multiple of the unit up to `top`: `caseUnitMs` keeps that about a thousand.
  const byUnit = new Array<number>(Math.floor(top / unit) + 2).fill(0);
  if (n > 0)
    a.at_ms.forEach((ma, i) => {
      // `b` is ascending, so the sums only grow along it.
      for (let j = 0; j < b.at_ms.length; j++) {
        const k = Math.round(ma / unit) + Math.round(b.at_ms[j] / unit);
        if (k * unit > top || k >= byUnit.length) break;
        byUnit[k] += (a.counts[i] * b.counts[j]) / n;
      }
    });
  // Every listed unit holds a case, so a pair adds a positive amount.
  const ks = byUnit.flatMap((v, k) => (v > 0 ? [k] : []));
  return { at_ms: ks.map((k) => k * unit), expected: ks.map((k) => byUnit[k]) };
}

/** Values in equal bins: how many per bin, and their mean there (0 in empty bins). */
export interface Binned {
  counts: number[];
  means: number[];
}

/** {@link binCounts} with each bin's mean value. */
export function binMeans(values: Iterable<number>, grid: Grid): [Binned, number] {
  const counts = new Array<number>(grid.bins).fill(0);
  const means = new Array<number>(grid.bins).fill(0);
  let above = 0;
  for (const v of values) {
    const b = binOf(v, grid);
    if (b < 0) above++;
    else {
      counts[b]++;
      means[b] += Math.max(0, v);
    }
  }
  counts.forEach((c, b) => {
    if (c > 0) means[b] /= c;
  });
  return [{ counts, means }, above];
}

/** Counts of `values` in the grid's bins, and how many lie above its top. */
export function binCounts(values: Iterable<number>, grid: Grid): [number[], number] {
  const [binned, above] = binMeans(values, grid);
  return [binned.counts, above];
}

/** Distribution of `a + b` for independent `a` and `b` (`n` cases each, binned on `grid`) as
 *  expected counts in the same bins. A pair of bins counts at the sum of their mean values, in the
 *  bin that sum falls in: exact when one side is a single value (a predecessor at 0) or every bin
 *  holds one value (whole days). Mass beyond `top` is dropped. Mirrors `convolve` in the engine. */
export function convolve(a: Binned, b: Binned, n: number, grid: Grid): number[] {
  const out = new Array<number>(grid.bins).fill(0);
  if (n === 0) return out;
  a.counts.forEach((ca, i) => {
    if (ca === 0) return;
    b.counts.forEach((cb, j) => {
      if (cb === 0) return;
      const bin = binOf(a.means[i] + b.means[j], grid);
      if (bin >= 0) out[bin] += (ca * cb) / n;
    });
  });
  return out;
}

/** The `q`-quantile of `a + b` over all pairs (both sorted ascending, non-empty), by bisection. */
export function sumQuantile(a: number[], b: number[], q: number): number {
  const target = q * a.length * b.length;
  const countLe = (t: number) => {
    let j = b.length;
    let total = 0;
    for (const x of a) {
      while (j > 0 && b[j - 1] > t - x) j--;
      total += j;
    }
    return total;
  };
  let lo = a[0] + b[0];
  let hi = a[a.length - 1] + b[b.length - 1];
  const tolerance = (hi - lo) * 1e-4;
  while (hi - lo > tolerance && hi - lo > 0) {
    const mid = (lo + hi) / 2;
    if (countLe(mid) >= target) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** Ranks from 1, ties sharing their average rank. */
export function ranks(values: number[]): number[] {
  const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  const out = new Array<number>(values.length).fill(0);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && values[order[j + 1]] === values[order[i]]) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k]] = rank;
    i = j + 1;
  }
  return out;
}

/** Spearman rank correlation. Null with fewer than 3 values or when either side is constant. */
export function spearman(x: number[], y: number[]): number | null {
  const n = x.length;
  if (n < 3 || y.length !== n) return null;
  const rx = ranks(x);
  const ry = ranks(y);
  const mean = (n + 1) / 2;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let k = 0; k < n; k++) {
    const dx = rx[k] - mean;
    const dy = ry[k] - mean;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

/** Nearest-rank quantile of sorted, non-empty values, as the engine's `summarize` (rust4pm's
 *  `quantile_sorted`) computes the quartiles. */
function quantile(sorted: number[], q: number): number {
  const rank = Math.ceil(Math.min(1, Math.max(0, q)) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

/** Median of sorted, non-empty values: the middle one, or the mean of the middle two, as
 *  `summarize` computes it. */
function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

const ascending = (a: number, b: number) => a - b;

/** The histograms of every step over the cases' elapsed times (`curves[c][s]`, ms since start).
 *  The range and the scale come from `steps`, the rest from the cases, as in the engine, where both
 *  describe the same cases; given a sample of them, the comparison with the independent reference
 *  still stays within the sample. */
export function stepDistributions(
  curves: number[][],
  steps: StepTimeStats[],
): {
  histogram_top_ms: number;
  histogram_bins: number;
  histogram_fine_bins: number;
  time_resolution_ms: number;
  min_bin_cases: number;
  singles_below: number;
  case_unit_ms: number;
  distributions: StepDistribution[];
} {
  const n = curves.length;
  const resolution = timeResolutionMs(curves.flat());
  const grid = histogramGrid(steps, n, resolution);
  const fine = fineGrid(grid);
  const unit = caseUnitMs(grid.top, resolution);
  const distributions = steps.map((_, s): StepDistribution => {
    const at = curves.map((e) => e[s]);
    const [elapsed, elapsed_above] = binCounts(at, grid);
    const [elapsed_fine] = binCounts(at, fine);
    const elapsed_singles = singles(at, elapsed, grid);
    const elapsed_units = unitCounts(at, unit, grid.top);
    if (s === 0 || n === 0)
      return { elapsed, elapsed_above, elapsed_fine, elapsed_singles, elapsed_units, gap: null };
    const before = curves.map((e) => e[s - 1]);
    const durations = curves.map((e) => Math.max(0, e[s] - e[s - 1]));
    const [histogram, above] = binCounts(durations, grid);
    const durationUnits = unitCounts(durations, unit, grid.top);
    const sortedBefore = [...before].sort(ascending);
    const sortedDurations = [...durations].sort(ascending);
    const [fineBefore] = binMeans(before, fine);
    const [fineDurations] = binMeans(durations, fine);
    const referenceFine = convolve(fineBefore, fineDurations, n, fine);
    const reference = Array.from({ length: grid.bins }, (_, b) =>
      referenceFine.slice(b * FINE, (b + 1) * FINE).reduce((x, y) => x + y, 0),
    );
    const referenceIqr =
      sumQuantile(sortedBefore, sortedDurations, 0.75) - sumQuantile(sortedBefore, sortedDurations, 0.25);
    // The actual spread of the same cases, quartiles as the engine's step statistics take them.
    const sortedAt = [...at].sort(ascending);
    const actualIqr = quantile(sortedAt, 0.75) - quantile(sortedAt, 0.25);
    const gap: GapDistribution = {
      histogram,
      above,
      histogram_fine: fineDurations.counts,
      singles: singles(durations, histogram, grid),
      units: durationUnits,
      reference_units: convolveUnits(unitCounts(before, unit, grid.top), durationUnits, n, unit, grid.top),
      p25_ms: quantile(sortedDurations, 0.25),
      median_ms: median(sortedDurations),
      p75_ms: quantile(sortedDurations, 0.75),
      reference,
      reference_above: Math.max(0, n - reference.reduce((x, y) => x + y, 0)),
      reference_fine: referenceFine,
      spearman: spearman(before, durations),
      iqr_ratio: referenceIqr > 0 ? actualIqr / referenceIqr : null,
      actual_iqr_ms: actualIqr,
      out_of_order: curves.filter((e) => e[s] < e[s - 1]).length,
    };
    return { elapsed, elapsed_above, elapsed_fine, elapsed_singles, elapsed_units, gap };
  });
  return {
    histogram_top_ms: grid.top,
    histogram_bins: grid.bins,
    histogram_fine_bins: fine.bins,
    time_resolution_ms: resolution,
    min_bin_cases: MIN_BIN_CASES,
    singles_below: SINGLES_BELOW,
    case_unit_ms: unit,
    distributions,
  };
}
