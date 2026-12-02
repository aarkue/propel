import { describe, expect, it } from "vitest";
import {
  inMemoryVariantTiming,
  matchVariant,
  pickTimeUnit,
  type StepTimeStats,
} from "./variant-time-profile-data";
import {
  binCounts,
  binMeans,
  caseUnitMs,
  convolve,
  convolveUnits,
  type Grid,
  histogramBins,
  histogramGrid,
  histogramTopMs,
  ranks,
  spearman,
  SINGLES_BELOW,
  singles,
  stepDistributions,
  sumQuantile,
  timeResolutionMs,
  unitCounts,
} from "./variant-time-profile-distributions";
import {
  COLOR_ELAPSED,
  chevronAxis,
  curveBandwidth,
  independenceLines,
  distributionTraces,
  globalMax,
  MAX_WIDTH,
  MIN_WIDTH_SCALE,
  isDegenerate,
  isjBandwidth,
  kde,
  kdeBandwidth,
  regroup,
  silvermanBandwidth,
  maskSparse,
  type DistributionShape,
} from "./variant-time-profile-traces";

// Same cases as the engine's tests in variant_timing.rs.
describe("step distributions", () => {
  const plain = (bins: number, top: number): Grid => ({ bins, top, step: 0 });

  it("bins over [0, top], the top edge in the last bin, and counts values above apart", () => {
    expect(binCounts([0, 10, 39, 40, 41], plain(4, 40))).toEqual([[1, 1, 0, 2], 1]);
  });

  it("places a pair at the sum of its bins' mean values", () => {
    const binned = (values: number[], bins: number) => binMeans(values, plain(bins, 4))[0];
    // A predecessor at 0 leaves the durations as they are, also in a bin's last stretch.
    expect(convolve(binned([0, 0, 0, 0], 4), binned([0.2, 1.9, 1.95, 3.99], 4), 4, plain(4, 4))).toEqual([
      1, 2, 0, 1,
    ]);
    // Whole numbers, one per bin: sums are exact. 1 + 2 = 3, 1 + 3 = 4 (the top, last bin).
    expect(convolve(binned([1, 1], 8), binned([2, 3], 8), 2, plain(8, 4))).toEqual([0, 0, 0, 0, 0, 0, 1, 1]);
    // Mass beyond the bins is dropped.
    expect(convolve(binned([3], 3), binned([3], 3), 1, plain(3, 4))).toEqual([0, 0, 0]);
  });

  it("fits the bins to whole resolution steps", () => {
    const DAY = 86_400_000;
    const HOUR = 3_600_000;
    const step = (ms: number): StepTimeStats => ({
      min_ms: 0,
      p10_ms: 0,
      p25_ms: 0,
      median_ms: 0,
      p75_ms: 0,
      p90_ms: ms,
      max_ms: ms,
      mean_ms: 0,
    });
    // Rice gives 1000 cases 20 bins over 50 · 1.08 = 54 days, 2.7 days each: rounded to 3.
    const steps = [step(50 * DAY)];
    const grid = histogramGrid(steps, 1000, DAY);
    expect(grid.top / grid.bins).toBe(3 * DAY);
    expect(grid.top).toBeGreaterThanOrEqual(histogramTopMs(steps));
    expect(grid.top).toBeLessThan(histogramTopMs(steps) + 3 * DAY);
    // Every bin holds three days, whatever daylight saving does to them.
    const days = Array.from({ length: grid.bins * 3 }, (_, d) => d * DAY + (d % 2 === 0 ? HOUR : -HOUR));
    expect(binCounts(days, grid)).toEqual([new Array(grid.bins).fill(3), 0]);
    // Below the resolution, a bin is one day: fewer bins than Rice.
    expect(histogramGrid([step(5 * DAY)], 1000, DAY)).toEqual({ bins: 6, top: 6 * DAY, step: DAY });
    // Not rounded: as before.
    expect(histogramGrid(steps, 1000, 1)).toEqual({ bins: 20, top: histogramTopMs(steps), step: 0 });
    // At most 60 bins.
    expect(histogramGrid([step(200 * DAY)], 1_000_000, DAY).bins).toBeLessThanOrEqual(60);
  });

  it("gives the actual times as the reference after a start at 0", () => {
    const curves = Array.from({ length: 60 }, (_, k) => [0, ((k * k) % 37) * 86_400_000]);
    const steps = [0, 1].map((s): StepTimeStats => {
      const v = curves.map((c) => c[s]).sort((a, b) => a - b);
      const q = (p: number) => v[Math.round((v.length - 1) * p)];
      return {
        min_ms: v[0],
        p10_ms: q(0.1),
        p25_ms: q(0.25),
        median_ms: q(0.5),
        p75_ms: q(0.75),
        p90_ms: q(0.9),
        max_ms: v[v.length - 1],
        mean_ms: v.reduce((a, b) => a + b, 0) / v.length,
      };
    });
    const d = stepDistributions(curves, steps).distributions[1];
    expect(d.gap?.reference).toEqual(d.elapsed);
    expect(d.gap?.reference_above).toBe(d.elapsed_above);
  });

  it("finds exact quantiles of the sum over all pairs", () => {
    expect(sumQuantile([0, 10], [0, 1], 0.5)).toBeCloseTo(1, 2);
    expect(sumQuantile([0, 10], [0, 1], 0.75)).toBeCloseTo(10, 2);
  });

  it("ranks ties at their average and correlates ranks", () => {
    expect(ranks([5, 1, 5])).toEqual([2.5, 1, 2.5]);
    expect(spearman([1, 2, 3, 4], [10, 20, 400, 401])).toBe(1);
    expect(spearman([1, 2, 3, 4], [4, 3, 2, 1])).toBe(-1);
    expect(spearman([1, 2, 3, 4], [1, 1, 1, 1])).toBeNull();
  });

  it("finds the unit the times are rounded to", () => {
    const DAY = 86_400_000;
    const HOUR = 3_600_000;
    // Whole days, some shifted by an hour of daylight saving time.
    const days = Array.from({ length: 200 }, (_, k) => k * DAY + (k % 7 === 0 ? HOUR : 0));
    expect(timeResolutionMs(days)).toBe(DAY);
    expect(timeResolutionMs(Array.from({ length: 200 }, (_, k) => k * HOUR))).toBe(HOUR);
    expect(timeResolutionMs(Array.from({ length: 200 }, (_, k) => k * 1234.567))).toBe(1);
    expect(timeResolutionMs([0, 0])).toBe(1);
  });

  it("follows the Rice rule for the bin count", () => {
    expect([1, 1000, 1_000_000].map(histogramBins)).toEqual([10, 20, 60]);
  });

  const MIN = 60_000;
  /** 100 cases: the predecessor at k minutes, then a step taking `duration(k)` minutes. */
  const gapOf = (duration: (k: number) => number) => {
    const curves = Array.from({ length: 100 }, (_, k) => [0, k * MIN, (k + duration(k)) * MIN]);
    const steps = [0, 1, 2].map((s): StepTimeStats => {
      const v = curves.map((c) => c[s]).sort((a, b) => a - b);
      const q = (p: number) => v[Math.round((v.length - 1) * p)];
      return {
        min_ms: v[0],
        p10_ms: q(0.1),
        p25_ms: q(0.25),
        median_ms: q(0.5),
        p75_ms: q(0.75),
        p90_ms: q(0.9),
        max_ms: v[v.length - 1],
        mean_ms: v.reduce((a, b) => a + b, 0) / v.length,
      };
    });
    const d = stepDistributions(curves, steps);
    expect(d.distributions[0].gap).toBeNull();
    const gap = d.distributions[2].gap;
    if (!gap) throw new Error("no gap at step 3");
    const expected = gap.reference.reduce((a, b) => a + b, 0) + gap.reference_above;
    expect(expected).toBeCloseTo(100, 6);
    return gap;
  };

  it("shows dependence on the time before against the independent reference", () => {
    const growing = gapOf((k) => k);
    expect(growing.spearman).toBe(1);
    expect(growing.iqr_ratio).toBeGreaterThan(1.2);
    const catchingUp = gapOf((k) => 99 - k);
    expect(catchingUp.spearman).toBe(-1);
    expect(catchingUp.iqr_ratio).toBeLessThan(0.2);
    const fixed = gapOf(() => 30);
    expect(fixed.spearman).toBeNull();
    expect(fixed.iqr_ratio).toBeCloseTo(1, 1);
  });
});

describe("distribution traces", () => {
  const tracesOf = (showReference: boolean, stepColors?: string[]) => {
    const MIN = 60_000;
    const curves = Array.from({ length: 50 }, (_, k) => [0, (5 + (k % 7)) * MIN, (20 + (k % 11)) * MIN]);
    const steps = [0, 1, 2].map((s): StepTimeStats => {
      const v = curves.map((c) => c[s]).sort((a, b) => a - b);
      const q = (p: number) => v[Math.round((v.length - 1) * p)];
      return {
        min_ms: v[0],
        p10_ms: q(0.1),
        p25_ms: q(0.25),
        median_ms: q(0.5),
        p75_ms: q(0.75),
        p90_ms: q(0.9),
        max_ms: v[v.length - 1],
        mean_ms: v.reduce((a, b) => a + b, 0) / v.length,
      };
    });
    const d = stepDistributions(curves, steps);
    return distributionTraces({
      steps,
      distributions: d.distributions,
      topMs: d.histogram_top_ms,
      y: (ms) => ms,
      shape: "bars",
      showElapsed: true,
      showGap: true,
      showReference,
      anchor: "zero",
      fmt: String,
      stepColors,
    });
  };

  it("draws each transition in its target activity's color and the elapsed time lightened", () => {
    const traces = tracesOf(false, ["1, 1, 1", "200, 0, 0", "0, 0, 200"]) as {
      name?: string;
      fillcolor?: string;
      showlegend?: boolean;
    }[];
    const gaps = traces.filter((t) => t.name === "Transition time");
    expect(gaps.map((t) => t.fillcolor)).toEqual(["rgba(200, 0, 0, 0.3)", "rgba(0, 0, 200, 0.3)"]);
    // One legend entry for all of them.
    expect(gaps.filter((t) => t.showlegend).length).toBe(1);
    expect(traces.find((t) => t.name === "Since case start")?.fillcolor).toBe(`rgba(${COLOR_ELAPSED}, 0.3)`);
  });

  it("labels the steps with chevrons centered on their axes", () => {
    const chips = [
      { fill: "rgb(255, 220, 220)", ink: "rgb(120, 0, 0)" },
      { fill: "rgb(220, 255, 220)", ink: "rgb(0, 120, 0)" },
    ];
    const { shapes, annotations } = chevronAxis(
      ["Create Fine", "Send Fine for the second time"],
      chips,
      200,
    ) as {
      shapes: { xanchor: number; fillcolor: string; path: string }[];
      annotations: { x: number; text: string; font: { color: string } }[];
    };
    expect(shapes.map((s) => s.xanchor)).toEqual([0, 1]);
    // The chip's colors as given.
    expect(shapes[0].fillcolor).toBe("rgb(255, 220, 220)");
    expect(annotations[0].font.color).toBe("rgb(120, 0, 0)");
    // 94 px either side of the axis, the arrow tip on the right.
    expect(shapes[0].path.startsWith("M -94,")).toBe(true);
    expect(annotations[0].text).toBe("1. Create Fine");
    // Too long for 188 px: truncated.
    expect(annotations[1].text.endsWith("…")).toBe(true);
    expect(annotations[1].text.length).toBeLessThan("2. Send Fine for the second time".length);
    // Very narrow: just the number.
    expect(chevronAxis(["Create Fine"], [chips[0]], 30).annotations).toMatchObject([{ text: "1" }]);
  });

  it("draws the time since case start left of a step and the transition right of its predecessor", () => {
    const traces = tracesOf(false);
    const xs = (name: string) =>
      ((traces.find((t) => t.name === name) as { x: (number | null)[] }).x ?? []).filter((x) => x !== null);
    // Left of axes 1 and 2, nothing at the first step.
    expect(xs("Since case start").every((x) => [1, 2].some((a) => x <= a && x >= a - MAX_WIDTH))).toBe(true);
    expect(xs("Since case start").some((x) => x < 0.5)).toBe(false);
    // Right of axes 0 and 1, nothing after the last step.
    expect(xs("Transition time").every((x) => [0, 1].some((a) => x >= a && x <= a + MAX_WIDTH))).toBe(true);
    expect(xs("Transition time").some((x) => x > 1.5)).toBe(false);
  });

  it("treats a series with all mass in one bin as degenerate and leaves it out of the scale", () => {
    expect(isDegenerate([0, 5, 0])).toBe(true);
    expect(isDegenerate([1, 5, 0])).toBe(false);
    const first = [100, 0, 0];
    const later = [2, 6, 1];
    expect(globalMax([first, later].map((raw) => ({ raw, values: raw })))).toBe(6);
  });

  it("empties bins below the minimum in raw and fine counts alike", () => {
    expect(maskSparse([0, 3, 7], [0, 0, 1, 2, 3, 4], 5)).toEqual({
      raw: [0, 0, 7],
      fine: [0, 0, 0, 0, 3, 4],
    });
    // Hosts without fine counts pass the display counts.
    const raw = [2, 9];
    expect(maskSparse(raw, raw, 5)).toEqual({ raw: [0, 9], fine: [0, 9] });
    expect(maskSparse(raw, raw, 0).raw).toBe(raw);
    // The values of bins with fewer than SINGLES_BELOW cases, ascending, above the top left out.
    const grid: Grid = { bins: 2, top: 100, step: 0 };
    const values = [...Array.from({ length: SINGLES_BELOW }, (_, d) => d % 40), 70, 55, 500];
    expect(singles(values, binCounts(values, grid)[0], grid)).toEqual([55, 70]);
  });

  it("draws the cases of a variant with one case one by one, in every shape", () => {
    const DAY = 86_400_000;
    const curves = [[0, 12 * DAY, 500 * DAY]];
    const steps = [0, 1, 2].map(
      (s): StepTimeStats => ({
        min_ms: curves[0][s],
        p10_ms: curves[0][s],
        p25_ms: curves[0][s],
        median_ms: curves[0][s],
        p75_ms: curves[0][s],
        p90_ms: curves[0][s],
        max_ms: curves[0][s],
        mean_ms: curves[0][s],
      }),
    );
    const d = stepDistributions(curves, steps);
    expect(d.distributions[1].elapsed_singles).toEqual([12 * DAY]);
    type Drawn = {
      name?: string;
      legendgroup?: string;
      line?: { width?: number };
      x: (number | null)[];
      y: unknown[];
      z?: unknown[][];
    }[];
    const draw = (shape: DistributionShape, minBinCases: number) =>
      distributionTraces({
        steps,
        distributions: d.distributions,
        topMs: d.histogram_top_ms,
        y: (ms) => ms,
        shape,
        showElapsed: true,
        showGap: false,
        showReference: false,
        anchor: "zero",
        fmt: String,
        resolutionMs: d.time_resolution_ms,
        minBinCases,
      }) as Drawn;
    // A minimum of 1 keeps every bin: no strokes, the case is part of the bars.
    const kept = draw("bars", 1);
    expect(kept.some((t) => t.legendgroup === "elapsed" && t.line?.width === 2)).toBe(false);
    expect(
      kept
        .find((t) => t.name === "Since case start" && t.line)
        ?.x.some((x) => x !== null && !Number.isInteger(x)),
    ).toBe(true);
    // The minimum per bin does not change the scale.
    const high = draw("bars", 20).find((t) => t.legendgroup === "elapsed" && t.line?.width === 2);
    expect(high?.x[1]).toBeCloseTo(1 - MAX_WIDTH / MIN_WIDTH_SCALE, 9);
    // The default is that minimum of 1. Moved to 5, the case is drawn one by one at each step.
    expect(d.min_bin_cases).toBe(1);
    for (const shape of ["bars", "curve", "strip"] as const) {
      const traces = draw(shape, 5);
      // No distribution: outlines stay on the axis, strip cells are empty.
      const outline = traces.find((t) => t.name === "Since case start" && t.line);
      if (shape !== "strip") expect(outline?.x.every((x) => x === null || Number.isInteger(x))).toBe(true);
      for (const t of traces.filter((t) => t.z)) expect(t.z?.flat().every((v) => v === null)).toBe(true);
      // One stroke per case, a tenth of the full width, at its day.
      const strokes = traces.find((t) => t.legendgroup === "elapsed" && t.line?.width === 2);
      expect(strokes?.y).toEqual([12 * DAY, 12 * DAY, null, 500 * DAY, 500 * DAY, null]);
      expect(strokes?.x[1]).toBeCloseTo(1 - MAX_WIDTH / MIN_WIDTH_SCALE, 9);
    }
  });

  it("picks the resolution as the unit, a coarser one past a thousand units", () => {
    const DAY = 86_400_000;
    const HOUR = 3_600_000;
    expect(caseUnitMs(540 * DAY, DAY)).toBe(DAY);
    expect(caseUnitMs(540 * DAY, HOUR)).toBe(DAY);
    expect(caseUnitMs(30 * DAY, HOUR)).toBe(HOUR);
    expect(caseUnitMs(10 * HOUR, 1)).toBe(60_000);
    expect(caseUnitMs(500, 1)).toBe(1);
    // 23 h (a daylight saving day) is a day; 100 days lie above the top.
    expect(unitCounts([0, (23 * DAY) / 24, DAY, 12 * DAY, 12 * DAY, 100 * DAY], DAY, 50 * DAY)).toEqual({
      at_ms: [0, DAY, 12 * DAY],
      counts: [1, 2, 2],
    });
  });

  it("draws every case at its unit in the cases shape, one unit tall", () => {
    const DAY = 86_400_000;
    const curves = [
      ...Array.from({ length: 14 }, () => [0, 12 * DAY, 500 * DAY]),
      ...Array.from({ length: 5 }, () => [0, 30 * DAY, 500 * DAY]),
    ];
    const steps = [0, 1, 2].map(
      (s): StepTimeStats => ({
        min_ms: curves[0][s],
        p10_ms: curves[0][s],
        p25_ms: curves[0][s],
        median_ms: curves[0][s],
        p75_ms: curves[0][s],
        p90_ms: Math.max(curves[0][s], curves[18][s]),
        max_ms: Math.max(curves[0][s], curves[18][s]),
        mean_ms: curves[0][s],
      }),
    );
    const d = stepDistributions(curves, steps);
    expect(d.case_unit_ms).toBe(DAY);
    const traces = distributionTraces({
      steps,
      distributions: d.distributions,
      topMs: d.histogram_top_ms,
      y: (ms) => ms,
      shape: "cases",
      showElapsed: true,
      showGap: false,
      showReference: false,
      anchor: "zero",
      fmt: String,
      resolutionMs: d.time_resolution_ms,
      minBinCases: d.min_bin_cases,
      caseUnitMs: d.case_unit_ms,
    }) as { name?: string; line?: { width?: number }; x: (number | null)[]; y: (number | null)[] }[];
    // No single strokes: every case is in the outline.
    expect(traces.some((t) => t.line?.width === 2)).toBe(false);
    const outline = traces.find((t) => t.name === "Since case start" && t.line);
    // Step 1: from 0 along the axis to 11.5 d, a bar of 14 cases to 12.5 d, back to the axis, a
    // bar of 5 cases from 29.5 d to 30.5 d. Step 2 has every case in one unit (500 d), so it is
    // drawn at its own peak and the 14 cases make the full width.
    const at = (k: number) => [outline?.x[k], outline?.y[k]];
    const w = (n: number) => 1 - (MAX_WIDTH * n) / 14;
    expect(at(0)).toEqual([1, 0]);
    expect(at(1)).toEqual([1, 0]);
    expect(at(2)).toEqual([1, 11.5 * DAY]);
    expect(outline?.x[3]).toBeCloseTo(w(14), 9);
    expect(outline?.y.slice(3, 5)).toEqual([11.5 * DAY, 12.5 * DAY]);
    expect(outline?.x[7]).toBeCloseTo(w(5), 9);
    expect(outline?.y.slice(7, 9)).toEqual([29.5 * DAY, 30.5 * DAY]);
  });

  it("explains the comparison with the independent reference in words", () => {
    const base = {
      p25: 8,
      p75: 20,
      numCases: 100,
      predecessor: "2. Create Fine",
      dashed: true,
      fmt: (ms: number) => `${ms} d`,
    };
    expect(independenceLines({ ...base, iqrRatio: 1.5, spearman: 0.42 })).toEqual([
      "vs. independent (dashed):",
      "&nbsp;&nbsp;spread 12 d instead of 8 d (150%): wider: late cases fall further behind",
      "&nbsp;&nbsp;rank correlation 0.42, moderate:",
      "&nbsp;&nbsp;&nbsp;&nbsp;the later a case reaches 2. Create Fine, the longer it takes to get here",
    ]);
    const [header, spread, , meaning] = independenceLines({
      ...base,
      numCases: 12,
      dashed: false,
      iqrRatio: 0.5,
      spearman: -0.6,
    });
    expect(header).toBe("vs. independent, few cases:");
    expect(spread).toContain("instead of 24 d (50%): narrower: late cases catch up");
    expect(meaning).toContain("the faster it takes");
    expect(independenceLines({ ...base, iqrRatio: 1.05, spearman: 0.05 })[1]).toContain(
      "about as if independent",
    );
    expect(independenceLines({ ...base, iqrRatio: 1.05, spearman: 0.05 })[3]).toContain("does not tell");
    expect(independenceLines({ ...base, iqrRatio: null, spearman: null })).toEqual([]);
    // From sampled cases: their own spread, not the quartiles of all cases.
    expect(independenceLines({ ...base, iqr: 4, iqrRatio: 0.5, spearman: null })[1]).toContain(
      "spread 4 d instead of 8 d (50%)",
    );
  });

  it("convolves the unit counts into the reference per unit", () => {
    const DAY = 86_400_000;
    const a = unitCounts([DAY, DAY, 3 * DAY, 3 * DAY], DAY, 50 * DAY);
    const b = unitCounts([0, 2 * DAY, 2 * DAY, 49 * DAY], DAY, 50 * DAY);
    expect(convolveUnits(a, b, 4, DAY, 50 * DAY)).toEqual({
      at_ms: [DAY, 3 * DAY, 5 * DAY, 50 * DAY],
      expected: [0.5, 1.5, 1, 0.5],
    });
  });

  it("draws the reference and the overlaid case per unit in the cases shape", () => {
    const DAY = 86_400_000;
    const curves = [
      ...Array.from({ length: 14 }, () => [0, 12 * DAY, 20 * DAY]),
      ...Array.from({ length: 6 }, () => [0, 30 * DAY, 40 * DAY]),
    ];
    const steps = [0, 1, 2].map(
      (s): StepTimeStats => ({
        min_ms: curves[0][s],
        p10_ms: curves[0][s],
        p25_ms: curves[0][s],
        median_ms: curves[0][s],
        p75_ms: curves[0][s],
        p90_ms: curves[19][s],
        max_ms: curves[19][s],
        mean_ms: curves[0][s],
      }),
    );
    const d = stepDistributions(curves, steps);
    // Step 2: 12 d + 8 d or 10 d, 30 d + 8 d or 10 d.
    expect(d.distributions[2].gap?.reference_units).toEqual({
      at_ms: [20 * DAY, 22 * DAY, 38 * DAY, 40 * DAY],
      expected: [(14 * 14) / 20, (14 * 6) / 20, (6 * 14) / 20, (6 * 6) / 20],
    });
    const traces = distributionTraces({
      steps,
      distributions: d.distributions,
      topMs: d.histogram_top_ms,
      y: (ms) => ms,
      shape: "cases",
      showElapsed: true,
      showGap: true,
      showReference: true,
      anchor: "zero",
      fmt: String,
      resolutionMs: d.time_resolution_ms,
      caseUnitMs: d.case_unit_ms,
      overlay: curves[19],
    }) as { name?: string; mode?: string; fillcolor?: string; x: (number | null)[]; y: (number | null)[] }[];
    // The triangles stay beside the bars.
    expect(traces.some((t) => t.mode === "markers" && t.x.length === 4)).toBe(true);
    // The reference outline starts at step 1, whose predecessor is at 0: its first bar is the
    // actual 12 d, one day tall.
    const reference = traces.find((t) => t.name === "Independent reference");
    expect(reference?.y.slice(3, 5)).toEqual([11.5 * DAY, 12.5 * DAY]);
    // The overlaid case: the bars of its units, 30 d at step 1, 40 d at step 2, 10 d into step 2.
    const overlay = traces.find((t) => t.fillcolor === "rgba(239, 95, 0, 0.3)");
    const ys = overlay?.y.filter((v) => v !== null);
    expect(ys).toContain(29.5 * DAY);
    expect(ys).toContain(39.5 * DAY);
    expect(ys).toContain(9.5 * DAY);
    // Six points per bar: step 1 left of its axis, the transition into step 2 right of step 1's.
    expect(overlay?.x[1]).toBeLessThan(1);
    expect(overlay?.x[19]).toBeGreaterThan(1);
  });

  it("counts strokes into the width scale, so none is cut off", () => {
    const DAY = 86_400_000;
    // 19 cases, every bin below a minimum of 20: strokes of 14 and 5 cases, and of 19 at the end.
    const curves = [
      ...Array.from({ length: 14 }, () => [0, 12 * DAY, 500 * DAY]),
      ...Array.from({ length: 5 }, () => [0, 30 * DAY, 500 * DAY]),
    ];
    const steps = [0, 1, 2].map(
      (s): StepTimeStats => ({
        min_ms: curves[0][s],
        p10_ms: curves[0][s],
        p25_ms: curves[0][s],
        median_ms: curves[0][s],
        p75_ms: curves[0][s],
        p90_ms: Math.max(curves[0][s], curves[18][s]),
        max_ms: Math.max(curves[0][s], curves[18][s]),
        mean_ms: curves[0][s],
      }),
    );
    const d = stepDistributions(curves, steps);
    const traces = distributionTraces({
      steps,
      distributions: d.distributions,
      topMs: d.histogram_top_ms,
      y: (ms) => ms,
      shape: "bars",
      showElapsed: true,
      showGap: false,
      showReference: false,
      anchor: "zero",
      fmt: String,
      resolutionMs: d.time_resolution_ms,
      minBinCases: 20,
    }) as { legendgroup?: string; line?: { width?: number }; x: (number | null)[]; y: unknown[] }[];
    const strokes = traces.find((t) => t.legendgroup === "elapsed" && t.line?.width === 2);
    expect(strokes?.y).toEqual([
      12 * DAY,
      12 * DAY,
      null,
      30 * DAY,
      30 * DAY,
      null,
      500 * DAY,
      500 * DAY,
      null,
    ]);
    // The longest stroke (19 cases) makes the full width; the others are in proportion.
    expect(strokes?.x[1]).toBeCloseTo(1 - (MAX_WIDTH * 14) / 19, 9);
    expect(strokes?.x[4]).toBeCloseTo(1 - (MAX_WIDTH * 5) / 19, 9);
    expect(strokes?.x[7]).toBeCloseTo(2 - MAX_WIDTH, 9);
  });

  const bins = (at: number, count: number) => Array.from({ length: 20 }, (_, b) => (b === at ? count : 0));
  // Samples are at the bin midpoints, in cases per bin width: their sum is the mass.
  const mass = (values: number[]) => values.reduce((a, b) => a + b, 0);

  it("estimates a density with one mode and the cases' mass for a single bin", () => {
    const d = kde(bins(4, 10), 1, 1);
    const peak = d.indexOf(Math.max(...d));
    expect(peak).toBe(4);
    for (let k = peak + 1; k < d.length; k++) expect(d[k]).toBeLessThanOrEqual(d[k - 1]);
    for (let k = 1; k <= peak; k++) expect(d[k]).toBeGreaterThanOrEqual(d[k - 1]);
    expect(mass(d)).toBeCloseTo(10, 1);
  });

  it("reflects the kernel at 0, so no mass is lost below it", () => {
    const d = kde(bins(0, 10), 1, 1);
    expect(d[0]).toBe(Math.max(...d));
    expect(mass(d)).toBeCloseTo(10, 1);
  });

  it("reports density per unit, not per bin", () => {
    const perBin = kde(bins(4, 10), 1, 1);
    const perEight = kde(bins(4, 10), 1, 8);
    expect(perEight[4]).toBeCloseTo(8 * perBin[4], 10);
  });

  // Two narrow peaks (sd 6 bins) far apart, and one of them alone.
  const blob = (at: number) =>
    Array.from({ length: 480 }, (_, j) => Math.round(100 * Math.exp(-(((j - at) / 6) ** 2) / 2)));
  const twoPeaks = blob(100).map((c, j) => c + blob(300)[j]);

  it("keeps separate peaks apart where Silverman's rule smooths them over", () => {
    const isj = isjBandwidth(twoPeaks, 1)!;
    expect(isj).toBeLessThan(3);
    expect(silvermanBandwidth(twoPeaks, 1)).toBeGreaterThan(5 * isj);
    // A single peak gets the same bandwidth: it depends on the peaks' shape, not their distance.
    expect(isjBandwidth(blob(200), 1)).toBeCloseTo(isj, 6);
  });

  it("keeps the bandwidth at least one bin wide", () => {
    expect(kdeBandwidth(bins(4, 1000), 2)).toBe(2);
    expect(kdeBandwidth(twoPeaks, 0.1)).toBeGreaterThan(0.1);
  });

  it("keeps curves at least half a bar wide, but follows ISJ above that", () => {
    const isj = kdeBandwidth(twoPeaks, 1);
    expect(curveBandwidth(twoPeaks, 1, 8)).toBe(4);
    expect(curveBandwidth(twoPeaks, 1, 2)).toBe(isj);
  });

  it("regroups counts onto the lattice of the time resolution", () => {
    // Bins of 0.25: midpoints 0.125, 0.375, 0.625, 0.875, 1.125 → nearest whole 0, 0, 1, 1, 1.
    expect(regroup([1, 2, 3, 4, 5], 0.25, 1)).toEqual([3, 12]);
  });

  it("does not resolve times rounded to whole days below a day", () => {
    // Whole days on bins of a quarter day: every fourth bin, falling off over the days.
    const days = Array.from({ length: 400 }, (_, j) =>
      j % 4 === 0 ? Math.round(1000 * Math.exp(-j / 4 / 12)) : 0,
    );
    expect(kdeBandwidth(days, 0.25)).toBeLessThan(1);
    expect(kdeBandwidth(days, 0.25, 1)).toBeGreaterThanOrEqual(1);
  });

  it("keeps a series the minimum reduced to one bin on the global scale", () => {
    const stats = (max: number): StepTimeStats => ({
      min_ms: 0,
      p10_ms: 0,
      p25_ms: 0,
      median_ms: 0,
      p75_ms: 0,
      p90_ms: max,
      max_ms: max,
      mean_ms: 0,
    });
    const empty = new Array(10).fill(0);
    const at = (pairs: [number, number][]) => {
      const out = [...empty];
      for (const [b, c] of pairs) out[b] = c;
      return out;
    };
    const traces = distributionTraces({
      steps: [stats(0), stats(80), stats(90)],
      distributions: [
        { elapsed: at([[0, 40]]), elapsed_above: 0, gap: null },
        // Six cases in bin 1, single ones in bins 3, 5 and 7; the reference expects 7 in bin 3.
        {
          elapsed: at([
            [1, 6],
            [3, 1],
            [5, 1],
            [7, 1],
          ]),
          elapsed_above: 0,
          elapsed_singles: [15, 15, 15, 15, 15, 15, 35, 55, 75],
          gap: {
            histogram: [...empty],
            above: 0,
            p25_ms: 0,
            median_ms: 0,
            p75_ms: 0,
            reference: at([[3, 7]]),
            reference_above: 0,
          },
        },
        // Twenty cases each in bins 6 and 8.
        {
          elapsed: at([
            [6, 20],
            [8, 20],
          ]),
          elapsed_above: 0,
          gap: null,
        },
      ],
      topMs: 100,
      y: (ms) => ms,
      shape: "bars",
      showElapsed: true,
      showGap: false,
      showReference: true,
      anchor: "zero",
      fmt: String,
      minBinCases: 5,
    }) as { name?: string; x: (number | null)[]; text?: string[] }[];
    // Six cases against the twenty of step 3, not the full width of their own.
    const outline = traces.find((t) => t.name === "Since case start");
    const step2 = (outline?.x ?? []).filter((x): x is number => x !== null && x > 0.5 && x < 1);
    expect(Math.min(...step2)).toBeCloseTo(1 - (MAX_WIDTH * 6) / 20, 9);
    // The bin below the minimum says where its cases are.
    const hovers = traces.flatMap((t) => t.text ?? []);
    expect(hovers.find((h) => h.startsWith("30 - 40 since case start"))).toBe(
      "30 - 40 since case start: 1 case, drawn one by one<br>independent: 7.0 expected",
    );
  });

  it("returns the same masked arrays for the same counts and minimum", () => {
    const raw = [2, 9];
    const fine = [1, 1, 4, 5];
    expect(maskSparse(raw, fine, 5)).toBe(maskSparse(raw, fine, 5));
    expect(maskSparse(raw, fine, 5)).not.toBe(maskSparse(raw, fine, 3));
  });

  it("draws the first step when events out of time order put it after the case start", () => {
    const DAY = 86_400_000;
    // Every third case logs its first event two days after the second.
    const curves = Array.from({ length: 30 }, (_, k) =>
      k % 3 === 0 ? [2 * DAY, 0, 5 * DAY] : [0, 3 * DAY, 5 * DAY],
    );
    const steps = [0, 1, 2].map((s): StepTimeStats => {
      const v = curves.map((c) => c[s]).sort((a, b) => a - b);
      return {
        min_ms: v[0],
        p10_ms: v[2],
        p25_ms: v[7],
        median_ms: v[14],
        p75_ms: v[22],
        p90_ms: v[26],
        max_ms: v[29],
        mean_ms: v.reduce((a, b) => a + b, 0) / v.length,
      };
    });
    const d = stepDistributions(curves, steps);
    expect(d.distributions[1].gap?.out_of_order).toBe(10);
    expect(d.distributions[2].gap?.out_of_order).toBe(0);
    const traces = distributionTraces({
      steps,
      distributions: d.distributions,
      topMs: d.histogram_top_ms,
      y: (ms) => ms,
      shape: "bars",
      showElapsed: true,
      showGap: false,
      showReference: false,
      anchor: "zero",
      fmt: String,
      resolutionMs: d.time_resolution_ms,
      minBinCases: 1,
    }) as { name?: string; x: (number | null)[] }[];
    const xs = (traces.find((t) => t.name === "Since case start")?.x ?? []).filter((x) => x !== null);
    expect(xs.some((x) => x < 0)).toBe(true);
  });

  it("keeps the first step's cases at 0 from setting the scale of the others", () => {
    const stats = (max: number): StepTimeStats => ({
      min_ms: 0,
      p10_ms: 0,
      p25_ms: 0,
      median_ms: 0,
      p75_ms: 0,
      p90_ms: max,
      max_ms: max,
      mean_ms: 0,
    });
    const at = (pairs: [number, number][]) => {
      const out = new Array(10).fill(0);
      for (const [b, c] of pairs) out[b] = c;
      return out;
    };
    const traces = distributionTraces({
      // Two cases log their first event 35 after another one.
      steps: [stats(35), stats(60)],
      distributions: [
        { elapsed: at([[0, 1000]]), elapsed_above: 0, elapsed_singles: [35, 35], gap: null },
        {
          elapsed: at([
            [5, 40],
            [6, 20],
          ]),
          elapsed_above: 0,
          gap: null,
        },
      ],
      topMs: 100,
      y: (ms) => ms,
      shape: "bars",
      showElapsed: true,
      showGap: false,
      showReference: false,
      anchor: "zero",
      fmt: String,
      minBinCases: 5,
    }) as { name?: string; x: (number | null)[] }[];
    const xs = (traces.find((t) => t.name === "Since case start")?.x ?? []).filter((x) => x !== null);
    // The second step's 40 cases make the full width, not a twenty-fifth of it.
    expect(Math.min(...xs.filter((x) => x > 0.5))).toBeCloseTo(1 - MAX_WIDTH, 9);
    // The first step's bin at 0 is cut off there.
    expect(Math.min(...xs)).toBeCloseTo(-MAX_WIDTH, 9);
  });
});

describe("in-memory loaders", () => {
  const DAY = 86_400_000;
  const cases = [1, 2, 3, 4].map((d) => ({ case_id: `c${d}`, elapsed_ms: [0, d * DAY] }));
  const steps = [0, 1].map(
    (s): StepTimeStats => ({
      min_ms: s * DAY,
      p10_ms: s * DAY,
      p25_ms: s * DAY,
      median_ms: s * 2.5 * DAY,
      p75_ms: s * 3 * DAY,
      p90_ms: s * 4 * DAY,
      max_ms: s * 4 * DAY,
      mean_ms: s * 2.5 * DAY,
    }),
  );
  const loaders = inMemoryVariantTiming([{ activities: ["a", "b"], num_cases: 4, steps, cases }]);
  const request = (case_limit: number, focus_case: string | null = null) =>
    loaders.loadProfile({
      activities: ["a", "b"],
      variant_sort: "Frequency",
      case_query: "",
      case_sort: "LogOrder",
      case_offset: 0,
      case_limit,
      focus_case,
    });

  it("sends the distributions with the plot's request only, as the engine", async () => {
    expect((await request(0))?.distributions).toHaveLength(2);
    for (const page of [await request(10), await request(1, "c2")]) {
      expect(page?.distributions).toEqual([]);
      expect(page?.histogram_top_ms).toBe((await request(0))?.histogram_top_ms);
      expect(page?.cases.length).toBeGreaterThan(0);
    }
  });

  it("sends no distributions for a variant without cases, so the chart shows the bands", async () => {
    const statsOnly = inMemoryVariantTiming([{ activities: ["a", "b"], num_cases: 4, steps, cases: [] }]);
    const profile = await statsOnly.loadProfile({
      activities: ["a", "b"],
      variant_sort: "Frequency",
      case_query: "",
      case_sort: "LogOrder",
      case_offset: 0,
      case_limit: 0,
      focus_case: null,
    });
    expect(profile?.distributions).toEqual([]);
    expect(profile?.case_unit_ms).toBeUndefined();
    expect(profile?.steps).toBe(steps);
  });

  it("takes the transition's quartiles by nearest rank, as the engine", async () => {
    const gap = (await request(0))?.distributions?.[1].gap;
    expect([gap?.p25_ms, gap?.median_ms, gap?.p75_ms]).toEqual([DAY, 2.5 * DAY, 3 * DAY]);
    // The spread the IQR ratio divides, from the same cases.
    expect(gap?.actual_iqr_ms).toBe(2 * DAY);
  });
});

describe("pickTimeUnit", () => {
  it("uses the largest unit the maximum spans at least twice", () => {
    expect(pickTimeUnit(3 * 86_400_000).label).toBe("days");
    expect(pickTimeUnit(86_400_000).label).toBe("hours");
    expect(pickTimeUnit(90_000).label).toBe("seconds");
    expect(pickTimeUnit(500).label).toBe("ms");
  });
});

describe("matchVariant", () => {
  const v6 = ["Create Fine", "Send Fine", "Insert Fine Notification", "Payment", "Add penalty", "Payment"];
  const v4 = ["Create Fine", "Send Fine", "Insert Fine Notification", "Add penalty", "Payment"];

  it("matches tokens in activity order, several tokens per activity", () => {
    expect(matchVariant(v6, "create send paym add penalty pay")?.matched).toEqual([0, 1, 3, 4, 5]);
  });

  it("rejects variants with the activities in a different order", () => {
    expect(matchVariant(v4, "create send paym add penalty pay")).toBeNull();
    expect(matchVariant(["Payment", "Create Fine"], "create pay")).toBeNull();
  });

  it("prefers variants the query covers more completely", () => {
    const short = matchVariant(["Create Fine", "Payment"], "create pay")!;
    const long = matchVariant(v6, "create pay")!;
    expect(short.score).toBeGreaterThan(long.score);
  });

  it("prefers word-start hits over mid-word hits", () => {
    const start = matchVariant(["Send Fine"], "fine")!;
    const mid = matchVariant(["Refined"], "fine")!;
    expect(start.score).toBeGreaterThan(mid.score);
  });
});

describe("inMemoryVariantTiming", () => {
  const step = (ms: number) => ({
    min_ms: ms,
    p10_ms: ms,
    p25_ms: ms,
    median_ms: ms,
    p75_ms: ms,
    p90_ms: ms,
    max_ms: ms,
    mean_ms: ms,
  });
  const { loadVariants, loadProfile } = inMemoryVariantTiming([
    {
      activities: ["a", "b"],
      num_cases: 3,
      steps: [step(0), step(30)],
      cases: [
        { case_id: "c1", elapsed_ms: [0, 10] },
        { case_id: "c2", elapsed_ms: [0, 50] },
        { case_id: "c10", elapsed_ms: [0, 30] },
      ],
    },
    { activities: ["a"], num_cases: 1, steps: [step(0)], cases: [{ case_id: "c3", elapsed_ms: [0] }] },
  ]);
  const req = {
    activities: ["a", "b"],
    variant_sort: "Frequency" as const,
    case_query: "",
    case_sort: "SlowestFirst" as const,
    case_offset: 0,
    case_limit: 10,
    focus_case: null,
  };

  it("pages variants in the requested sort", async () => {
    const p = await loadVariants({ query: "", sort: "ShortestFirst", offset: 0, limit: 1 });
    expect(p.total).toBe(2);
    expect(p.rows[0].activities).toEqual(["a"]);
  });

  it("finds a case by exact id with its position in the case order", async () => {
    const p = await loadProfile({ ...req, focus_case: "c1" });
    expect(p?.cases.map((c) => c.case_id)).toEqual(["c1"]);
    expect(p?.focus_index).toBe(2);
  });

  it("reports the variant's position in the requested variant sort", async () => {
    expect((await loadProfile(req))?.sort_position).toBe(0);
    expect((await loadProfile({ ...req, variant_sort: "ShortestFirst" }))?.sort_position).toBe(1);
  });
});
