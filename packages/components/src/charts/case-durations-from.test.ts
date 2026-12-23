import { describe, expect, test } from "vitest";
import { caseDurationsFrom } from "./case-durations-from";

describe("caseDurationsFrom", () => {
  test("stats, histogram and ECDF as the engine computes them", () => {
    const c = caseDurationsFrom([40, 10, 30, 20], 2);
    expect(c).toMatchObject({
      num_cases: 4,
      num_empty_cases: 2,
      min_ms: 10,
      max_ms: 40,
      mean_ms: 25,
      median_ms: 25,
      p90_ms: 40,
      p95_ms: 40,
      p99_ms: 40,
      ecdf_x_ms: [10, 20, 30, 40],
      ecdf_y: [0.25, 0.5, 0.75, 1],
    });
    expect(c.hist_bin_edges_ms).toHaveLength(61);
    expect(c.hist_bin_edges_ms[0]).toBeCloseTo(10);
    expect(c.hist_bin_edges_ms[60]).toBeCloseTo(40);
    expect(c.hist_counts.reduce((s, n) => s + n, 0)).toBe(4);
    expect(c.hist_counts[0]).toBe(1);
    expect(c.hist_counts[59]).toBe(1);
  });

  test("an even count takes the truncated mean of the middle pair; ties keep the last ECDF step", () => {
    expect(caseDurationsFrom([1, 2]).median_ms).toBe(1);
    const c = caseDurationsFrom([5, 5, 5]);
    expect([c.ecdf_x_ms, c.ecdf_y]).toEqual([[5], [1]]);
    expect(c.hist_bin_edges_ms[0]).toBeCloseTo(5);
    expect(c.hist_bin_edges_ms[60]).toBeCloseTo(6);
    expect(c.hist_counts[0]).toBe(3);
  });

  test("no durations: zeros and empty series", () => {
    expect(caseDurationsFrom([], 3)).toMatchObject({ num_cases: 0, num_empty_cases: 3, hist_counts: [] });
  });

  test("the ECDF is capped at 512 points", () => {
    const c = caseDurationsFrom(Array.from({ length: 2000 }, (_, i) => i));
    expect(c.ecdf_x_ms).toHaveLength(512);
    expect(c.ecdf_y[511]).toBe(1);
    expect(c.p90_ms).toBe(1799);
  });
});
