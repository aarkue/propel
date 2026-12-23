import type { CaseDurations } from "./case-duration";

const HIST_BINS = 60;
const ECDF_POINTS = 512;

/**
 * The {@link CaseDurations} of raw case durations (ms), computed as the engine's
 * `get_case_durations` does: nearest-rank percentiles, the median of the two middle values for an
 * even count, 60 log-spaced histogram bins from `max(min, 1)` to `max`, and an ECDF of at most 512
 * points (the last point of each distinct duration). `numEmptyCases` counts cases without a
 * duration, e.g., without timestamps.
 */
export function caseDurationsFrom(durationsMs: readonly number[], numEmptyCases = 0): CaseDurations {
  const d = durationsMs.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const n = d.length;
  if (n === 0) {
    return {
      num_cases: 0,
      num_empty_cases: numEmptyCases,
      min_ms: 0,
      max_ms: 0,
      mean_ms: 0,
      median_ms: 0,
      p90_ms: 0,
      p95_ms: 0,
      p99_ms: 0,
      hist_bin_edges_ms: [],
      hist_counts: [],
      ecdf_x_ms: [],
      ecdf_y: [],
    };
  }
  const min = d[0];
  const max = d[n - 1];
  const quantile = (q: number) => d[Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))];
  const mid = Math.floor(n / 2);
  const half = (a: number, b: number) =>
    Number.isInteger(a) && Number.isInteger(b) ? Math.trunc((a + b) / 2) : (a + b) / 2;
  const median = n % 2 === 0 ? half(d[mid - 1], d[mid]) : d[mid];

  const lo = Math.max(min, 1);
  const hi = Math.max(max, min + 1);
  const edges: number[] = [];
  if (hi <= lo) {
    edges.push(lo, lo + 1);
  } else {
    const [a, b] = [Math.log(lo), Math.log(hi)];
    for (let i = 0; i <= HIST_BINS; i++) edges.push(Math.exp(a + (i / HIST_BINS) * (b - a)));
  }
  const counts = new Array<number>(edges.length - 1).fill(0);
  for (const v of d) {
    const x = Math.max(0, v);
    let below = 0;
    while (below < edges.length && edges[below] < x) below++;
    const bin = below < edges.length && edges[below] === x ? below : below - 1;
    counts[Math.min(counts.length - 1, Math.max(0, bin))]++;
  }

  const points = Math.min(ECDF_POINTS, n);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < points; i++) {
    const idx = points === 1 ? 0 : Math.floor((i * (n - 1)) / (points - 1));
    const [x, y] = [d[idx], (idx + 1) / n];
    if (xs[xs.length - 1] !== x) {
      xs.push(x);
      ys.push(y);
    } else {
      ys[ys.length - 1] = y;
    }
  }

  return {
    num_cases: n,
    num_empty_cases: numEmptyCases,
    min_ms: min,
    max_ms: max,
    mean_ms: d.reduce((s, v) => s + v, 0) / n,
    median_ms: median,
    p90_ms: quantile(0.9),
    p95_ms: quantile(0.95),
    p99_ms: quantile(0.99),
    hist_bin_edges_ms: edges,
    hist_counts: counts,
    ecdf_x_ms: xs,
    ecdf_y: ys,
  };
}
