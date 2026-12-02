// Plotly traces for the step distributions of the variant timing plot. Each step has a vertical
// axis at x = step index. The time since case start at a step stands left of its axis (not at the
// first step, where it is 0), the transition time to the next step right of it: the space between
// two axes shows how one step leads to the next. See docs/proposals/variant-timing-histograms.md.
import type { PlotParams } from "react-plotly.js";
import type { StepDistribution, StepTimeStats, UnitCounts, UnitExpected } from "./variant-time-profile-data";
import { binOf, type Grid } from "./variant-time-profile-distributions";

type Trace = PlotParams["data"][number];

/** `cases`: every case at its time unit (`caseUnitMs`), no bins: bars one unit tall. */
export type DistributionShape = "bars" | "curve" | "strip" | "cases";
/** Where the transition time to the next step starts: at the step's own median elapsed time (its
 *  predecessor's, seen from the next step), or 0. */
export type GapAnchor = "predecessor" | "zero";

// Radix indigo-9, the median line's color, lightened for the time since case start; teal-9 for
// transitions when no activity colors are given; gray for the reference.
export const COLOR_ELAPSED = "62, 99, 221";
export const COLOR_GAP = "18, 165, 148";
export const COLOR_REFERENCE = "128, 128, 128";

/** Width of the widest bar, in steps. Both sides together stay under the step spacing of 1. */
export const MAX_WIDTH = 0.42;
const STRIP = { elapsed: [-0.17, -0.05], reference: [-0.27, -0.19], gap: [0.05, 0.17] } as const;

export interface DistributionTraceOptions {
  steps: StepTimeStats[];
  distributions: StepDistribution[];
  /** The histograms' range `[0, topMs]`, also the y-range. */
  topMs: number;
  /** ms to y-axis units. */
  y: (ms: number) => number;
  shape: DistributionShape;
  showElapsed: boolean;
  showGap: boolean;
  showReference: boolean;
  anchor: GapAnchor;
  fmt: (ms: number) => string;
  /** The overlaid case's elapsed time per step, marked on both kinds of distribution. */
  overlay?: number[] | null;
  /** The unit the times are rounded to; curves are at least this wide. */
  resolutionMs?: number;
  /** Step names, for the transition hovers. */
  activities?: string[];
  /** Per step, its activity's color as an `r, g, b` triple: the transition into that step is drawn
   *  in it. Without it, transitions are teal. */
  stepColors?: string[];
  /** Fewest cases (expected, for the reference) a bin needs to be drawn as part of a
   *  distribution, in every shape; sparser bins' cases are drawn one by one. 0: no minimum. */
  minBinCases?: number;
  /** The unit of the distributions' `*units` counts, for the `cases` shape. */
  caseUnitMs?: number;
}

/** Fill and outline opacity per kind. The time since case start is the median color, lightened;
 *  transitions are in their activity's color. */
const FILL_ALPHA = { elapsed: 0.3, gap: 0.3, reference: 0 } as const;
const LINE_ALPHA = { elapsed: 0.7, gap: 0.9, reference: 0.95 } as const;

/** One histogram to draw, starting at `baseMs`, on one side of the axis at x = `axis`. */
interface Series {
  kind: "elapsed" | "gap" | "reference";
  /** The step whose distribution this is: for a transition, the step it leads to. */
  step: number;
  /** Where it is drawn: `step` for the time since case start, `step - 1` for a transition. */
  axis: number;
  /** The counts per display bin as drawn: those below the minimum emptied. */
  raw: number[];
  /** The counts per display bin before the minimum, for the hovers. */
  all?: number[];
  /** The same counts in finer bins, for curves. */
  fine: number[];
  /** What is drawn: `raw` for bars and strips; for curves the kernel density estimate at the
   *  centers of the `fine` bins, in cases per display bin width. */
  values: number[];
  baseMs: number;
  /** `r, g, b` to draw it in. */
  color: string;
  /** The values of its sparse bins, drawn one by one; none for the reference. */
  singles?: number[];
  /** Its cases per unit, for the view without bins; none for the reference. */
  units?: UnitCounts;
  /** The reference's expected cases per unit, for the view without bins. */
  referenceUnits?: UnitExpected;
  /** What is drawn instead of the display bins, in the view without bins. */
  bars?: Bar[];
}

/** Weighted quantile of the bin midpoints `(b + 0.5) * binMs`. */
function binnedQuantile(counts: number[], n: number, binMs: number, q: number): number {
  let cum = 0;
  for (let b = 0; b < counts.length; b++) {
    cum += counts[b];
    if (cum >= q * n) return (b + 0.5) * binMs;
  }
  return (counts.length - 0.5) * binMs;
}

/** Silverman's rule of thumb on binned values. Assumes a roughly normal shape, so it oversmooths
 *  skewed and multimodal distributions; only the fallback of {@link kdeBandwidth}. */
export function silvermanBandwidth(counts: number[], binMs: number): number {
  const n = counts.reduce((a, b) => a + b, 0);
  if (n <= 0) return 0;
  let mean = 0;
  counts.forEach((c, b) => {
    mean += c * (b + 0.5) * binMs;
  });
  mean /= n;
  let variance = 0;
  counts.forEach((c, b) => {
    variance += c * ((b + 0.5) * binMs - mean) ** 2;
  });
  const sd = Math.sqrt(variance / n);
  const iqr = binnedQuantile(counts, n, binMs, 0.75) - binnedQuantile(counts, n, binMs, 0.25);
  const spread = iqr > 0 ? Math.min(sd, iqr / 1.34) : sd;
  return 0.9 * spread * n ** -0.2;
}

/**
 * Improved Sheather-Jones bandwidth (Botev, Grotowski & Kroese 2010, "Kernel density estimation
 * via diffusion") for counts on an equal grid from 0: a plug-in estimate that does not assume a
 * normal shape, so peaks, skew and several modes survive. Null when the fixed point has no root
 * (too few or too concentrated values). Follows the reference implementation's `fixed_point`.
 */
export function isjBandwidth(counts: number[], binMs: number): number | null {
  const N = counts.length;
  const n = counts.reduce((a, b) => a + b, 0);
  if (N < 2 || n < 2) return null;
  // DCT-II of the relative frequencies; the data range is scaled to [0, 1]. The cosines repeat
  // with period 4N in k * (2j + 1).
  const cos = Array.from({ length: 4 * N }, (_, m) => Math.cos((Math.PI * m) / (2 * N)));
  const nonzero = counts.flatMap((c, j) => (c ? [j] : []));
  const a2: number[] = [];
  const iSq: number[] = [];
  for (let k = 1; k < N; k++) {
    let sum = 0;
    for (const j of nonzero) sum += counts[j] * cos[(k * (2 * j + 1)) % (4 * N)];
    a2.push(((2 * sum) / n) ** 2);
    iSq.push(k * k);
  }
  const PI2 = Math.PI * Math.PI;
  const functional = (s: number, t: number) => {
    let sum = 0;
    for (let k = 0; k < iSq.length; k++) sum += iSq[k] ** s * a2[k] * Math.exp(-iSq[k] * PI2 * t);
    return 0.5 * Math.PI ** (2 * s) * sum;
  };
  const fixedPoint = (t: number) => {
    const ell = 7;
    let f = functional(ell, t);
    for (let s = ell - 1; s >= 2; s--) {
      let odd = 1;
      for (let i = 3; i < 2 * s; i += 2) odd *= i;
      const k0 = odd / Math.sqrt(2 * Math.PI);
      const c = (1 + 0.5 ** (s + 0.5)) / 3;
      const time = ((2 * c * k0) / (n * f)) ** (2 / (3 + 2 * s));
      f = functional(s, time);
    }
    return t - (2 * n * Math.sqrt(Math.PI) * f) ** -0.4;
  };
  // The root lies in (0, tol]; widen tol until the sign changes there.
  const m = Math.min(1050, Math.max(50, n));
  let tol = 1e-11 + (0.01 * (m - 50)) / 1000;
  let hiValue = fixedPoint(tol);
  while (!(hiValue > 0) && tol < 1) {
    tol *= 2;
    hiValue = fixedPoint(tol);
  }
  if (!(hiValue > 0)) return null;
  let lo = 0;
  let hi = tol;
  for (let i = 0; i < 100 && hi - lo > 1e-15; i++) {
    const mid = (lo + hi) / 2;
    const v = fixedPoint(mid);
    if (!Number.isFinite(v)) return null;
    if (v > 0) hi = mid;
    else lo = mid;
  }
  return hi > 0 ? Math.sqrt(hi) * N * binMs : null;
}

/** Counts regrouped into bins of `widthMs` centered on its multiples, each count at its bin's
 *  midpoint. For times rounded to `widthMs`, every lattice point gets one bin. */
export function regroup(counts: number[], binMs: number, widthMs: number): number[] {
  const out = new Array<number>(Math.round((counts.length * binMs) / widthMs) + 1).fill(0);
  counts.forEach((c, j) => {
    if (c) out[Math.min(out.length - 1, Math.round(((j + 0.5) * binMs) / widthMs))] += c;
  });
  return out;
}

/** Per counts array, so toggling the view does not repeat the root finding. */
const bandwidths = new WeakMap<number[], { binMs: number; resolutionMs: number; ms: number }>();

/**
 * Bandwidth of {@link kde}: {@link isjBandwidth}, else Silverman's rule; at least one bin width,
 * below which the estimate would show the binning rather than the data. For times rounded to
 * `resolutionMs` (whole days, say) coarser than the bins, the selection runs on one bin per lattice
 * point and the bandwidth is at least the resolution: otherwise every lattice point looks like a
 * peak of its own and the curve turns into a comb. Without a resolution (0) the values are taken as
 * they are: the estimate does not assume a unit, so callers pass the 1 ms of unrounded times.
 */
export function kdeBandwidth(counts: number[], binMs: number, resolutionMs = 0): number {
  const cached = bandwidths.get(counts);
  if (cached && cached.binMs === binMs && cached.resolutionMs === resolutionMs) return cached.ms;
  const select = (c: number[], width: number) =>
    Math.max(width, isjBandwidth(c, width) ?? silvermanBandwidth(c, width));
  const ms =
    resolutionMs > binMs ? select(regroup(counts, binMs, resolutionMs), resolutionMs) : select(counts, binMs);
  bandwidths.set(counts, { binMs, resolutionMs, ms });
  return ms;
}

/** Least curve bandwidth, in display bins (the bars' width). */
export const MIN_CURVE_BANDWIDTH_BINS = 0.5;

/**
 * Bandwidth of the plot's curves: {@link kdeBandwidth} on the fine counts, but at least
 * {@link MIN_CURVE_BANDWIDTH_BINS} of a bar, so a curve shows about as much detail as the bars
 * beside it. ISJ estimates the density's true shape, and with many cases it resolves wiggles the
 * bars average away: on Road Traffic Fine's "Create Fine, Send Fine" (20,385 cases, days, bars of
 * 3 days) it picks under a day, and the curve's wiggles (72 local extrema) are sampling noise of
 * ~140 cases a day. Half a bar gives 28, against the bars' 24.
 */
export function curveBandwidth(fine: number[], fineMs: number, barMs: number, resolutionMs = 0): number {
  return Math.max(MIN_CURVE_BANDWIDTH_BINS * barMs, kdeBandwidth(fine, fineMs, resolutionMs));
}

/**
 * Gaussian kernel density estimate of binned values (each bin's count at its midpoint) at the bin
 * midpoints, in cases per `unitMs`. Durations are never negative, so the kernel is reflected at 0
 * and no mass leaks below it. Mass above the binned range is unknown here and left out.
 */
export function kde(
  counts: number[],
  binMs: number,
  unitMs: number,
  bandwidthMs = kdeBandwidth(counts, binMs),
): number[] {
  const N = counts.length;
  const sigma = bandwidthMs / binMs;
  // Kernel by distance in bins; a mirrored midpoint is i + j + 1 bins away.
  const reach = Math.min(2 * N, Math.ceil(5 * sigma));
  const norm = unitMs / (bandwidthMs * Math.sqrt(2 * Math.PI));
  const kernel = Array.from({ length: reach + 1 }, (_, d) => Math.exp(-0.5 * (d / sigma) ** 2) * norm);
  const out = new Array<number>(N).fill(0);
  counts.forEach((c, j) => {
    if (!c) return;
    for (let i = Math.max(0, j - reach); i <= Math.min(N - 1, j + reach); i++)
      out[i] += c * kernel[Math.abs(i - j)];
    for (let i = 0; i + j + 1 <= reach && i < N; i++) out[i] += c * kernel[i + j + 1];
  });
  return out;
}

/** All of the series' mass in one bin, like a first step where every case is at 0. A series with
 *  none (every bin below the minimum) is not: its strokes share the global scale. Nor is one with
 *  single cases beside its one bin: the distribution keeps them apart (see `distributionTraces`). */
export function isDegenerate(values: number[]): boolean {
  return values.filter((v) => v > 0).length === 1;
}

/** Largest drawn value over the series, leaving out the degenerate ones (drawn at full width
 *  instead), so a first step with every case at 0 does not flatten the rest. */
export function globalMax<S extends { raw: number[]; values: number[] }>(
  series: S[],
  degenerate: (s: S) => boolean = (s) => isDegenerate(s.raw),
): number {
  let max = 0;
  for (const s of series) if (!degenerate(s)) max = Math.max(max, ...s.values);
  return max > 0 ? max : 1;
}

/** Cases per bin that make a bar or curve its full width, at least: one case in a variant with
 *  few cases is then a tenth of the width, not all of it. */
export const MIN_WIDTH_SCALE = 10;

/** {@link maskSparse}'s results per counts array and minimum. */
const masked = new WeakMap<
  number[],
  Map<number, { fine: number[]; out: { raw: number[]; fine: number[] } }>
>();

/**
 * The counts of a distribution with every bin below `minCases` emptied: those bins are not drawn
 * as part of it (their cases are drawn one by one instead). `fine` (a whole number of fine bins
 * per bin, or the display counts themselves) loses the same bins, so curves leave them out too.
 * The reference goes by its expected cases. Memoized per counts array and minimum, so a redraw
 * gets the same arrays back and the curves' bandwidths (cached per array) are not searched again.
 */
export function maskSparse(
  raw: number[],
  fine: number[],
  minCases: number,
): { raw: number[]; fine: number[] } {
  if (minCases <= 0) return { raw, fine };
  const cached = masked.get(raw)?.get(minCases);
  if (cached?.fine === fine) return cached.out;
  const kept = raw.map((c) => (c < minCases ? 0 : c));
  const per = fine.length / raw.length;
  const out =
    fine === raw || per === 1
      ? { raw: kept, fine: kept }
      : !Number.isInteger(per)
        ? { raw: kept, fine }
        : { raw: kept, fine: fine.map((c, k) => (kept[Math.floor(k / per)] > 0 ? c : 0)) };
  const byMin = masked.get(raw) ?? new Map();
  masked.set(raw, byMin.set(minCases, { fine, out }));
  return out;
}

const rgba = (rgb: string, alpha: number) => `rgba(${rgb}, ${alpha})`;
const SIDE = { elapsed: -1, reference: -1, gap: 1 } as const;
const NAME = {
  elapsed: "Since case start",
  gap: "Transition time",
  reference: "Independent reference",
} as const;
const COLOR = { elapsed: COLOR_ELAPSED, gap: COLOR_GAP, reference: COLOR_REFERENCE } as const;

/** Every case is at 0 at the first step, the case start. Not so when a later event happened
 *  before it (events out of time order): then its time since case start is a distribution too. */
export function firstStepAtZero(steps: StepTimeStats[]): boolean {
  return !((steps[0]?.max_ms ?? 0) > 0);
}

export function distributionTraces(o: DistributionTraceOptions): Trace[] {
  const bins = o.distributions[0]?.elapsed.length ?? 0;
  if (bins === 0) return [];
  const h = o.topMs / bins;
  const all: Omit<Series, "values">[] = [];
  const firstAtZero = firstStepAtZero(o.steps);
  o.distributions.forEach((d, step) => {
    // The first step: no transition into it, and usually every case at 0 (nothing to show since
    // case start); not so with events out of time order.
    if (step === 0 && firstAtZero) return;
    // Hosts without fine histograms get curves over the display bins.
    const at = { step, axis: step, baseMs: 0 };
    if (o.showElapsed)
      all.push({
        kind: "elapsed",
        ...at,
        raw: d.elapsed,
        fine: d.elapsed_fine ?? d.elapsed,
        color: COLOR_ELAPSED,
        singles: d.elapsed_singles,
        units: d.elapsed_units,
      });
    if (o.showElapsed && o.showReference && d.gap)
      all.push({
        kind: "reference",
        ...at,
        raw: d.gap.reference,
        fine: d.gap.reference_fine ?? d.gap.reference,
        color: COLOR_REFERENCE,
        referenceUnits: d.gap.reference_units,
      });
    if (o.showGap && d.gap) {
      const baseMs = o.anchor === "predecessor" ? (o.steps[step - 1]?.median_ms ?? 0) : 0;
      all.push({
        kind: "gap",
        step,
        axis: step - 1,
        baseMs,
        raw: d.gap.histogram,
        fine: d.gap.histogram_fine ?? d.gap.histogram,
        color: gapColor(o, step),
        singles: d.gap.singles,
        units: d.gap.units,
      });
    }
  });
  // Bins below the minimum leave every shape alike; their cases are drawn one by one. The host
  // lists the values of every bin up to the largest minimum, so keep those below the chosen one.
  const res = o.resolutionMs ?? 1;
  // Every case at its unit: no bins, so no minimum and no single strokes.
  const unit = o.caseUnitMs ?? res;
  const cases = o.shape === "cases";
  const minCases = cases ? 0 : (o.minBinCases ?? 0);
  const grid: Grid = { bins, top: o.topMs, step: res > 1 ? res : 0 };
  const shaped: Series[] = all.map((unmasked) => {
    if (cases) {
      // Counted per unit throughout: a series is degenerate when one unit holds all its cases.
      const bars = unitBars(unmasked, unit, o.topMs);
      const values = bars.map((b) => b.v);
      return { ...unmasked, singles: undefined, bars, raw: values, values };
    }
    const s = {
      ...unmasked,
      ...maskSparse(unmasked.raw, unmasked.fine, minCases),
      all: unmasked.raw,
      singles: unmasked.singles?.filter((v) => {
        const b = binOf(v, grid);
        return b >= 0 && unmasked.raw[b] < minCases;
      }),
    };
    return {
      ...s,
      values:
        o.shape === "curve"
          ? kde(s.fine, o.topMs / s.fine.length, h, curveBandwidth(s.fine, o.topMs / s.fine.length, h, res))
          : s.raw,
    };
  });
  // The most cases of a stroke per series, so no stroke is cut off at the full width.
  const strokeMax = new Map(
    shaped.map((s) => [s, Math.max(0, ...strokesOf(s, res, o.topMs).map(([, n]) => n))]),
  );
  // All of a series' cases in the one bin it draws. One the minimum reduced to a single bin, with
  // its other cases drawn one by one beside it, is a distribution like any other and keeps the
  // global scale; on its own peak, it would be drawn many times wider than the same bin elsewhere.
  const degenerate = (s: Series) => isDegenerate(s.raw) && !strokeMax.get(s);
  // The first step's time since case start, drawn only when events are out of time order, has
  // nearly every case at 0: that bin would make every other step narrow. It is drawn on the shared
  // scale without setting it, so its bin at 0 is cut off at the full width.
  const setsScale = (s: Series) => !degenerate(s) && !(s.kind === "elapsed" && s.step === 0);
  // At least MIN_WIDTH_SCALE cases make the full width, so few cases stay narrow; and at least the
  // longest stroke. The minimum per bin does not enter directly, so the slider resizes only when a
  // stroke would otherwise stick out.
  const max = Math.max(
    MIN_WIDTH_SCALE,
    globalMax(shaped, (s) => !setsScale(s)),
    ...shaped.filter(setsScale).map((s) => strokeMax.get(s) ?? 0),
  );
  // A degenerate series fills the full width at its own peak, in every shape, if that peak is
  // above the minimum.
  const peakOf = new Map(shaped.map((s) => [s, Math.max(MIN_WIDTH_SCALE, ...s.values)]));
  const width = (s: Series, v: number) => (degenerate(s) ? v / (peakOf.get(s) || 1) : Math.min(1, v / max));
  // Visible bins of a series: [start, end] in ms, clipped to the range.
  const binsOf = (s: Series) =>
    s.bars ??
    s.raw
      .map((v, b) => ({
        v,
        b,
        lo: b * h,
        hi: (b + 1) * h,
        start: s.baseMs + b * h,
        end: Math.min(o.topMs, s.baseMs + (b + 1) * h),
      }))
      .filter((x) => x.start < o.topMs);

  const traces: Trace[] = [];
  const kinds = (["gap", "elapsed", "reference"] as const).filter((k) => shaped.some((s) => s.kind === k));
  for (const kind of kinds) {
    const series = shaped.filter((s) => s.kind === kind);
    if (o.shape === "strip") traces.push(...stripTraces(kind, series, binsOf, width, o.y));
    else {
      // One trace per color, so each transition can carry its activity's color.
      const colors = [...new Set(series.map((s) => s.color))];
      colors.forEach((color, i) => {
        const group = series.filter((s) => s.color === color);
        traces.push(outlineTrace(kind, color, i === 0, group, binsOf, width, o));
      });
    }
  }
  traces.push(
    ...singlesTraces(shaped, width, o),
    ...anchorTrace(o),
    // The triangles too: a unit's bar can be small.
    ...(cases ? unitOverlayTrace(shaped, width, unit, o) : []),
    ...overlayTrace(o),
    ...(cases ? unitHoverTraces(shaped, width, unit, o) : binHoverTraces(shaped, binsOf, o)),
  );
  return traces;
}

type Bar = { v: number; b: number; lo: number; hi: number; start: number; end: number };

/**
 * The bars of the view without bins, one unit tall each, centered on its multiple of the unit
 * and clipped to `[0, top]`, with empty bars between them (so an outline returns to the axis).
 * The reference is convolved from the unit counts: its expected cases per unit (none from hosts
 * without them).
 */
function unitBars(s: Omit<Series, "values">, unit: number, topMs: number): Bar[] {
  const out: Bar[] = [];
  const push = (v: number, lo: number, hi: number) => {
    const start = s.baseMs + lo;
    const end = Math.min(topMs, s.baseMs + hi);
    if (start >= topMs || end <= start) return;
    const last = out[out.length - 1]?.end ?? s.baseMs;
    if (start > last) out.push({ v: 0, b: -1, lo: last - s.baseMs, hi: lo, start: last, end: start });
    out.push({ v, b: -1, lo, hi, start, end });
  };
  const { at_ms, n } =
    s.kind === "reference"
      ? { at_ms: s.referenceUnits?.at_ms ?? [], n: s.referenceUnits?.expected ?? [] }
      : { at_ms: s.units?.at_ms ?? [], n: s.units?.counts ?? [] };
  at_ms.forEach((ms, i) => {
    push(n[i] ?? 0, Math.max(0, ms - unit / 2), ms + unit / 2);
  });
  return out;
}

/** The cases in the unit of `ms` of a series, 0 when none. */
function casesAt(s: Series, ms: number, unit: number): number {
  const at = Math.round(Math.max(0, ms) / unit) * unit;
  const i = s.units?.at_ms.indexOf(at) ?? -1;
  return i >= 0 ? (s.units?.counts[i] ?? 0) : 0;
}

/** Radix orange-10, the overlaid case's color. */
const COLOR_OVERLAY = "239, 95, 0";

/** The overlaid case in the view without bins: the bar of its unit, in its color, on both kinds
 *  of distribution (left of a step at its time since case start, right of its predecessor at its
 *  transition time). */
function unitOverlayTrace(
  shaped: Series[],
  width: WidthOf,
  unit: number,
  o: DistributionTraceOptions,
): Trace[] {
  const e = o.overlay;
  if (!e) return [];
  const x: (number | null)[] = [];
  const y: (number | null)[] = [];
  const bar = (s: Series | undefined, ms: number) => {
    if (!s) return;
    const at = Math.round(Math.max(0, ms) / unit) * unit;
    const start = s.baseMs + Math.max(0, at - unit / 2);
    const end = Math.min(o.topMs, s.baseMs + at + unit / 2);
    if (start >= o.topMs) return;
    const edge = s.axis + SIDE[s.kind] * MAX_WIDTH * width(s, casesAt(s, ms, unit));
    x.push(s.axis, edge, edge, s.axis, s.axis, null);
    y.push(o.y(start), o.y(start), o.y(end), o.y(end), o.y(start), null);
  };
  e.forEach((ms, step) => {
    // Only where a series is drawn: the first step's time since case start usually is not.
    bar(
      shaped.find((s) => s.kind === "elapsed" && s.step === step),
      ms,
    );
    if (step > 0)
      bar(
        shaped.find((s) => s.kind === "gap" && s.step === step),
        Math.max(0, ms - e[step - 1]),
      );
  });
  return [
    {
      type: "scatter",
      mode: "lines",
      x,
      y,
      fill: "toself",
      // Lightened like the distributions' fills and outlines.
      fillcolor: rgba(COLOR_OVERLAY, FILL_ALPHA.gap),
      line: { color: rgba(COLOR_OVERLAY, LINE_ALPHA.gap), width: 1 },
      hoverinfo: "skip",
      showlegend: false,
    },
  ];
}

/** Invisible markers at the end of each unit's bar, carrying its time and count. */
function unitHoverTraces(
  shaped: Series[],
  width: WidthOf,
  unit: number,
  o: DistributionTraceOptions,
): Trace[] {
  const x: number[] = [];
  const y: number[] = [];
  const text: string[] = [];
  const res = o.resolutionMs ?? 1;
  for (const s of shaped) {
    if (s.kind === "reference" || !s.units) continue;
    const label = s.kind === "elapsed" ? "since case start" : `to ${o.activities?.[s.step] ?? "next step"}`;
    // The reference's expected cases beside the actual ones, at the same units.
    const ref = shaped.find(
      (r) => r.kind === "reference" && r.step === s.step && s.kind === "elapsed",
    )?.referenceUnits;
    const expectedAt = new Map(ref?.at_ms.map((ms, i) => [ms, ref.expected[i]]) ?? []);
    s.units.at_ms.forEach((ms, i) => {
      const n = s.units?.counts[i] ?? 0;
      const mid = s.baseMs + ms;
      if (mid > o.topMs) return;
      // A unit coarser than the resolution holds a range of times.
      const time = unit > res ? `${o.fmt(Math.max(0, ms - unit / 2))} - ${o.fmt(ms + unit / 2)}` : o.fmt(ms);
      const expected = expectedAt.get(ms);
      x.push(s.axis + SIDE[s.kind] * MAX_WIDTH * width(s, n));
      y.push(o.y(mid));
      text.push(
        `${time} ${label}: ${n.toLocaleString("en")} ${n === 1 ? "case" : "cases"}` +
          (expected !== undefined ? `<br>independent: ${expected.toFixed(1)} expected` : ""),
      );
    });
  }
  return [
    {
      type: "scatter",
      mode: "markers",
      x,
      y,
      text,
      marker: { size: 10, opacity: 0 },
      hovertemplate: "%{text}<extra></extra>",
      showlegend: false,
    },
  ];
}

/** The strokes of a series' single cases within the range: each time (rounded to the resolution)
 *  with its number of cases. */
function strokesOf(s: Pick<Series, "singles" | "baseMs">, res: number, topMs: number): [number, number][] {
  const counts = new Map<number, number>();
  for (const v of s.singles ?? []) {
    const at = res > 1 ? Math.round(v / res) * res : v;
    if (s.baseMs + at <= topMs) counts.set(at, (counts.get(at) ?? 0) + 1);
  }
  return [...counts];
}

/**
 * The cases of sparse bins, one by one: a short stroke beside the axis at each time, as long as
 * the cases at that time would make a bar (times rounded to the resolution count together). One
 * trace per kind and color, and invisible markers at the strokes' ends for their hover.
 */
function singlesTraces(shaped: Series[], width: WidthOf, o: DistributionTraceOptions): Trace[] {
  const res = o.resolutionMs ?? 1;
  const strokes = new Map<
    string,
    { kind: Series["kind"]; color: string; x: (number | null)[]; y: (number | null)[] }
  >();
  const hx: number[] = [];
  const hy: number[] = [];
  const text: string[] = [];
  for (const s of shaped) {
    const counts = strokesOf(s, res, o.topMs);
    if (counts.length === 0) continue;
    const key = `${s.kind}:${s.color}`;
    const group = strokes.get(key) ?? { kind: s.kind, color: s.color, x: [], y: [] };
    strokes.set(key, group);
    const label = s.kind === "elapsed" ? "since case start" : `to ${o.activities?.[s.step] ?? "next step"}`;
    for (const [ms, n] of counts) {
      const y = s.baseMs + ms;
      const end = s.axis + SIDE[s.kind] * MAX_WIDTH * width(s, n);
      group.x.push(s.axis, end, null);
      group.y.push(o.y(y), o.y(y), null);
      hx.push(end);
      hy.push(o.y(y));
      text.push(`${o.fmt(ms)} ${label}: ${n.toLocaleString("en")} ${n === 1 ? "case" : "cases"}`);
    }
  }
  const traces: Trace[] = [...strokes.values()].map((g) => ({
    type: "scatter",
    mode: "lines",
    x: g.x,
    y: g.y,
    line: { color: rgba(g.color, 0.95), width: 2 },
    legendgroup: g.kind,
    showlegend: false,
    hoverinfo: "skip",
  }));
  if (hx.length > 0)
    traces.push({
      type: "scatter",
      mode: "markers",
      x: hx,
      y: hy,
      text,
      marker: { size: 10, opacity: 0 },
      hovertemplate: "%{text}<extra></extra>",
      showlegend: false,
    });
  return traces;
}

/** Per bin: its value, index, the times it spans from the series' base (`lo`, `hi`), and where it
 *  is drawn (`start`, `end`, clipped to the range). */
type BinsOf = (s: Series) => Bar[];
type WidthOf = (s: Series, v: number) => number;

/** The color of the transition into `step`: its activity's, else teal. */
function gapColor(o: DistributionTraceOptions, step: number): string {
  return o.stepColors?.[step] ?? COLOR_GAP;
}

/** One trace per kind and color: each step's distribution as a polygon on its axis, separated by
 *  nulls. Bars are stepped; curves connect the kernel density samples with straight segments, so
 *  the line never overshoots the estimate. The reference is an outline only. Only the first trace
 *  of a kind shows in the legend. */
function outlineTrace(
  kind: Series["kind"],
  color: string,
  showlegend: boolean,
  series: Series[],
  binsOf: BinsOf,
  width: WidthOf,
  o: DistributionTraceOptions,
): Trace {
  const x: (number | null)[] = [];
  const y: (number | null)[] = [];
  const side = SIDE[kind] * MAX_WIDTH;
  for (const s of series) {
    let endMs: number;
    if (o.shape === "curve") {
      // Samples at the fine bin midpoints, within the range.
      const fineMs = o.topMs / s.fine.length;
      const visible = s.values
        .map((v, k) => ({ v, ms: s.baseMs + (k + 0.5) * fineMs }))
        .filter((p) => p.ms <= o.topMs);
      if (visible.length === 0) continue;
      x.push(s.axis);
      y.push(o.y(s.baseMs));
      for (const p of visible) {
        x.push(s.axis + side * width(s, p.v));
        y.push(o.y(p.ms));
      }
      endMs = visible[visible.length - 1].ms;
    } else {
      const visible = binsOf(s);
      if (visible.length === 0) continue;
      x.push(s.axis);
      y.push(o.y(s.baseMs));
      for (const bin of visible) {
        const at = s.axis + side * width(s, bin.v);
        x.push(at, at);
        y.push(o.y(bin.start), o.y(bin.end));
      }
      endMs = visible[visible.length - 1].end;
    }
    x.push(s.axis, null);
    y.push(o.y(endMs), null);
  }
  const reference = kind === "reference";
  return {
    type: "scatter",
    mode: "lines",
    x,
    y,
    name: NAME[kind],
    legendgroup: kind,
    showlegend,
    fill: reference ? "none" : "toself",
    fillcolor: rgba(color, FILL_ALPHA[kind]),
    line: {
      color: rgba(color, LINE_ALPHA[kind]),
      width: reference ? 1.5 : 0.75,
      dash: reference ? "dash" : "solid",
    },
    hoverinfo: "skip",
  };
}

/** Density strips beside the axis: one single-column heatmap per step, intensity by count. */
function stripTraces(
  kind: Series["kind"],
  series: Series[],
  binsOf: BinsOf,
  width: WidthOf,
  y: (ms: number) => number,
): Trace[] {
  const [x0, x1] = STRIP[kind];
  const traces: Trace[] = series.flatMap((s): Trace[] => {
    const visible = binsOf(s);
    if (visible.length === 0) return [];
    return [
      {
        type: "heatmap",
        x: [s.axis + x0, s.axis + x1],
        y: [...visible.map((b) => y(b.start)), y(visible[visible.length - 1].end)],
        z: visible.map((b) => [b.v > 0 ? width(s, b.v) : null]),
        zmin: 0,
        zmax: 1,
        colorscale: [
          [0, rgba(s.color, 0.06)],
          [1, rgba(s.color, kind === "elapsed" ? 0.7 : 0.9)],
        ] as [number, string][],
        showscale: false,
        hoverinfo: "skip",
        legendgroup: kind,
      },
    ];
  });
  // Heatmaps have no legend entry; a marker-only stand-in gives them one.
  traces.push({
    type: "scatter",
    mode: "markers",
    x: [null],
    y: [null],
    name: NAME[kind],
    legendgroup: kind,
    marker: {
      symbol: "square",
      size: 10,
      color: rgba(series[0]?.color ?? COLOR[kind], kind === "elapsed" ? 0.55 : 0.7),
    },
    hoverinfo: "skip",
  });
  return traces;
}

/** Dotted marks where each transition time starts, when anchored at its step's median, each in
 *  its transition's color. */
function anchorTrace(o: DistributionTraceOptions): Trace[] {
  if (!o.showGap || o.anchor !== "predecessor") return [];
  return o.distributions.flatMap((d, step): Trace[] => {
    const base = o.steps[step - 1]?.median_ms;
    if (!d.gap || base === undefined || base >= o.topMs) return [];
    return [
      {
        type: "scatter",
        mode: "lines",
        x: [step - 1, step - 1 + MAX_WIDTH],
        y: [o.y(base), o.y(base)],
        line: { color: rgba(gapColor(o, step), 0.9), width: 1, dash: "dot" },
        hoverinfo: "skip",
        showlegend: false,
      },
    ];
  });
}

/** Below this many cases the comparison with the independent reference is flagged as unsteady. */
const FEW_CASES = 20;
const INDENT = "&nbsp;&nbsp;";

/**
 * The hover lines comparing a step's time since case start with the independent reference, each
 * number with what it means: the interquartile spread in time against the reference's (derived
 * from `iqrRatio`), and the rank correlation between the time before and the transition in, with
 * its strength and direction in a sentence. Each measure is read on its own: the correlation is
 * about order, the ratio about width, so they can disagree (a few late outliers). Empty without
 * either measure.
 */
export function independenceLines(c: {
  spearman?: number | null;
  iqrRatio?: number | null;
  /** Quartiles of the time since case start at this step. */
  p25: number;
  p75: number;
  /** The interquartile range `iqrRatio` divides, where it is not `p75 - p25` (sampled cases). */
  iqr?: number;
  /** The cases both measures come from. */
  numCases: number;
  /** The predecessor's activity. */
  predecessor: string;
  /** The reference is drawn (dashed). */
  dashed: boolean;
  fmt: (ms: number) => string;
}): string[] {
  const lines: string[] = [];
  const ratio = c.iqrRatio;
  if (ratio != null && ratio > 0) {
    const spread = c.iqr ?? c.p75 - c.p25;
    const verdict =
      ratio < 0.9
        ? "narrower: late cases catch up"
        : ratio > 1.1
          ? "wider: late cases fall further behind"
          : "about as if independent";
    lines.push(
      `${INDENT}spread ${c.fmt(spread)} instead of ${c.fmt(spread / ratio)} (${Math.round(ratio * 100)}%): ${verdict}`,
    );
  }
  const r = c.spearman;
  if (r != null) {
    const a = Math.abs(r);
    const strength = a < 0.1 ? "none" : a < 0.3 ? "weak" : a < 0.5 ? "moderate" : "strong";
    const meaning =
      strength === "none"
        ? `how late a case reaches ${c.predecessor} does not tell how long it takes to get here`
        : `the later a case reaches ${c.predecessor}, the ${r > 0 ? "longer" : "faster"} it takes to get here`;
    lines.push(`${INDENT}rank correlation ${r.toFixed(2)}, ${strength}:`, `${INDENT}${INDENT}${meaning}`);
  }
  if (lines.length === 0) return [];
  const header = `vs. independent${c.dashed ? " (dashed)" : ""}${c.numCases < FEW_CASES ? ", few cases" : ""}:`;
  return [header, ...lines];
}

/** Chevron pill height and its distance below the plot area, in px. */
export const CHEVRON_HEIGHT = 22;
const CHEVRON_GAP = 6;
/** Notch depth, as in the activity chips. */
const CHEVRON_NOTCH = 6;

/**
 * The x-axis labels as the variant's chevrons, the activity chips of the variant picker: one pill
 * per step below the plot, centered on its axis, in the chip's fill and text colors, labeled
 * "n. activity", truncated to fit. Shapes and annotations, so they follow zoom and size and are
 * part of an image export. Sizes are in px, anchored at each step and the plot's bottom.
 */
export function chevronAxis(
  activities: string[],
  /** Per step, the chip's fill and text color (any color Plotly takes). */
  chips: { fill: string; ink: string }[],
  /** Width of one step spacing in px. */
  stepPx: number,
): { shapes: object[]; annotations: object[] } {
  const half = Math.max(8, Math.min(0.47 * stepPx, 110));
  const top = -CHEVRON_GAP;
  const bottom = top - CHEVRON_HEIGHT;
  const mid = (top + bottom) / 2;
  const n = CHEVRON_NOTCH;
  // About 6.3 px per character at 11 px.
  const chars = Math.floor((2 * half - 2 * n - 6) / 6.3);
  const shapes = activities.map((_, i) => ({
    type: "path",
    xref: "x",
    xsizemode: "pixel",
    xanchor: i,
    yref: "paper",
    ysizemode: "pixel",
    yanchor: 0,
    path: `M ${-half},${top} L ${half - n},${top} L ${half},${mid} L ${half - n},${bottom} L ${-half},${bottom} L ${-half + n},${mid} Z`,
    fillcolor: chips[i].fill,
    line: { width: 0 },
    layer: "above",
  }));
  const annotations = activities.map((a, i) => {
    const full = `${i + 1}. ${a}`;
    const text = chars >= full.length ? full : chars >= 4 ? `${full.slice(0, chars - 1)}…` : `${i + 1}`;
    return {
      x: i,
      xref: "x",
      y: 0,
      yref: "paper",
      yshift: mid,
      yanchor: "middle",
      showarrow: false,
      text,
      hovertext: full,
      font: { size: 11, color: chips[i].ink },
    };
  });
  return { shapes, annotations };
}

/** Distance of the overlay triangles' centers from the axis, in steps. */
const OVERLAY_OFFSET = 0.035;

/** Triangles beside the axes pointing at the overlaid case's times: left of a step at its time
 *  since case start, right of its predecessor at its transition time (offset by the anchor). */
function overlayTrace(o: DistributionTraceOptions): Trace[] {
  const e = o.overlay;
  if (!e) return [];
  const x: number[] = [];
  const y: number[] = [];
  const symbol: string[] = [];
  const firstAtZero = firstStepAtZero(o.steps);
  e.forEach((ms, step) => {
    if (o.showElapsed && ms <= o.topMs && (step > 0 || !firstAtZero)) {
      x.push(step - OVERLAY_OFFSET);
      y.push(o.y(ms));
      symbol.push("triangle-right");
    }
    if (o.showGap && step > 0) {
      const base = o.anchor === "predecessor" ? (o.steps[step - 1]?.median_ms ?? 0) : 0;
      const at = base + Math.max(0, ms - e[step - 1]);
      if (at <= o.topMs) {
        x.push(step - 1 + OVERLAY_OFFSET);
        y.push(o.y(at));
        symbol.push("triangle-left");
      }
    }
  });
  return [
    {
      type: "scatter",
      mode: "markers",
      x,
      y,
      marker: { symbol, size: 11, color: "#EF5F00", line: { color: "white", width: 1 } },
      hoverinfo: "skip",
      showlegend: false,
    },
  ];
}

/** Invisible markers in the middle of each non-empty bin, carrying its range and count. The time
 *  since case start and its reference share one marker per bin. */
function binHoverTraces(shaped: Series[], binsOf: BinsOf, o: DistributionTraceOptions): Trace[] {
  const x: number[] = [];
  const y: number[] = [];
  const text: string[] = [];
  const cases = (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "case" : "cases"}`;
  const offsetOf = { gap: 0.5 * MAX_WIDTH, elapsed: -0.5 * MAX_WIDTH, reference: 0 };
  for (const s of shaped) {
    if (s.kind === "reference") continue;
    // Sparse bins are emptied in `s.raw`: their cases have their own hovers.
    const min = o.minBinCases ?? 0;
    const reference = o.distributions[s.step].gap?.reference;
    for (const bin of binsOf(s)) {
      const count = s.raw[bin.b] ?? 0;
      const ref = reference?.[bin.b];
      const expected =
        s.kind === "elapsed" && o.showReference && ref !== undefined && ref >= min ? ref : undefined;
      if (count === 0 && !expected) continue;
      // Rounded times: the multiples of the resolution from `lo` up to below the bin's end.
      const lo = bin.lo;
      const res = o.resolutionMs ?? 1;
      const hi = res > 1 ? bin.hi - res : bin.hi;
      const range = hi > lo ? `${o.fmt(lo)} - ${o.fmt(hi)}` : o.fmt(lo);
      const label = s.kind === "elapsed" ? "since case start" : `to ${o.activities?.[s.step] ?? "next step"}`;
      // A bin below the minimum is empty as drawn; its cases are the strokes beside the axis.
      const inBin = s.all?.[bin.b] ?? count;
      const what = count === 0 && inBin > 0 ? `${cases(inBin)}, drawn one by one` : cases(count);
      x.push(s.axis + offsetOf[s.kind]);
      y.push(o.y((bin.start + bin.end) / 2));
      text.push(
        `${range} ${label}: ${what}` +
          (expected !== undefined ? `<br>independent: ${expected.toFixed(1)} expected` : ""),
      );
    }
  }
  return [
    {
      type: "scatter",
      mode: "markers",
      x,
      y,
      text,
      marker: { size: 14, opacity: 0 },
      hovertemplate: "%{text}<extra></extra>",
      showlegend: false,
    },
  ];
}
