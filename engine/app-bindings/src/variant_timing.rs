//! Variant timing for Schwanen-Küsters plots: paged variant summaries and the per-step elapsed time
//! since case start.
use std::cmp::Ordering;
use std::sync::{Arc, Mutex, OnceLock};

use process_mining::analysis::durations::summarize;
use process_mining::bindings::register_binding;
use process_mining::core::event_data::case_centric::{Trace, XESEditableAttribute};
use process_mining::EventLog;
use rustc_hash::FxHashMap;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::xes_event::{event_activity, event_time_ms, NO_ACTIVITY};

/// Distribution of the elapsed time since case start at one step of a variant, in ms.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct StepTimeStats {
    pub min_ms: f64,
    pub p10_ms: f64,
    pub p25_ms: f64,
    pub median_ms: f64,
    pub p75_ms: f64,
    pub p90_ms: f64,
    pub max_ms: f64,
    pub mean_ms: f64,
}

/// Histograms at one step of a variant. All share the profile's `histogram_bins` equal bins over
/// `[0, histogram_top_ms]`. See `docs/proposals/variant-timing-histograms.md`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct StepDistribution {
    /// Cases per bin of the time since case start.
    pub elapsed: Vec<u32>,
    /// Cases above `histogram_top_ms`.
    pub elapsed_above: u32,
    /// `elapsed` in `histogram_fine_bins` bins, for the kernel density curve.
    pub elapsed_fine: Vec<u32>,
    /// The values in bins of `elapsed` with fewer than `singles_below` cases, ascending: those in
    /// bins below the chosen minimum are drawn one by one instead of as part of a distribution.
    pub elapsed_singles: Vec<f64>,
    /// Cases per unit of `case_unit_ms` of the time since case start, for the view without bins.
    pub elapsed_units: UnitCounts,
    /// Time since the predecessor. None at the first step.
    pub gap: Option<GapDistribution>,
}

/// The time between a step and its direct predecessor, and how it relates to the time before.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct GapDistribution {
    /// Cases per bin of the time since the predecessor.
    pub histogram: Vec<u32>,
    /// Cases with a time since the predecessor above `histogram_top_ms`.
    pub above: u32,
    /// `histogram` in `histogram_fine_bins` bins.
    pub histogram_fine: Vec<u32>,
    /// The durations in bins of `histogram` with fewer than `singles_below` cases, ascending.
    pub singles: Vec<f64>,
    /// Cases per unit of `case_unit_ms` of the time since the predecessor.
    pub units: UnitCounts,
    pub p25_ms: f64,
    pub median_ms: f64,
    pub p75_ms: f64,
    /// Expected cases per bin of the time since case start if this step's duration were
    /// independent of the time until the predecessor: the predecessor's elapsed-time distribution
    /// convolved with the duration distribution.
    pub reference: Vec<f64>,
    /// Expected cases of `reference` above `histogram_top_ms`.
    pub reference_above: f64,
    /// `reference` in `histogram_fine_bins` bins.
    pub reference_fine: Vec<f64>,
    /// The reference per unit of `case_unit_ms`, convolved from the unit counts of the
    /// predecessor's elapsed time and of `units`, for the view without bins.
    pub reference_units: UnitExpected,
    /// Spearman rank correlation between the elapsed time at the predecessor and this step's
    /// duration. None with fewer than 3 cases or no variation.
    pub spearman: Option<f64>,
    /// Interquartile range of the actual elapsed time over that of the independent sum (exact, not
    /// limited to the histogram range). None when the reference's quartiles coincide.
    pub iqr_ratio: Option<f64>,
    /// Cases that reach this step before its predecessor (events not in time order). Their time
    /// since the predecessor counts as 0, so the reference, `spearman` and `iqr_ratio` place them
    /// later than they are.
    pub out_of_order: u32,
}

/// Upper end of the step histograms: the largest 90th percentile or mean over all steps, plus 8%
/// headroom. The plot's y-range, so the histograms line up with it. Mirrors `histogramTopMs` in the
/// components' `variant-time-profile-data.ts`.
fn histogram_top_ms(steps: &[StepTimeStats]) -> f64 {
    steps
        .iter()
        .map(|s| s.p90_ms.max(s.mean_ms))
        .fold(1.0, f64::max)
        * 1.08
}

/// Bins per histogram for `n` cases: the Rice rule, clamped to 10..=60. Mirrors `histogramBins`.
fn histogram_bins(n: usize) -> usize {
    ((2.0 * (n as f64).cbrt()).ceil() as usize).clamp(10, 60)
}

/// Units timestamps are commonly rounded to, largest first.
const RESOLUTIONS_MS: [f64; 4] = [86_400_000.0, 3_600_000.0, 60_000.0, 1_000.0];

/// The largest of [`RESOLUTIONS_MS`] that nearly all (98%) non-zero `values` are non-zero multiples of,
/// give or take a twentieth of it, so whole days survive a daylight saving shift of an hour. 1 ms
/// when none fits. Times on such a lattice make a kernel density estimate comb-shaped unless its
/// bandwidth is at least this wide. Mirrors `timeResolutionMs`.
fn time_resolution_ms(values: impl IntoIterator<Item = f64>) -> f64 {
    let mut total = 0usize;
    let mut on_lattice = [0usize; RESOLUTIONS_MS.len()];
    for v in values {
        if v <= 0.0 {
            continue;
        }
        total += 1;
        for (hits, unit) in on_lattice.iter_mut().zip(RESOLUTIONS_MS) {
            // A value far below the unit is no multiple of it, though near 0 times it.
            let x = v / unit;
            if x.round() >= 1.0 && (x - x.round()).abs() <= 0.05 {
                *hits += 1;
            }
        }
    }
    RESOLUTIONS_MS
        .iter()
        .zip(on_lattice)
        .find(|&(_, hits)| total > 0 && hits as f64 >= 0.98 * total as f64)
        .map_or(1.0, |(&unit, _)| unit)
}

/// Fine bins per display bin, for the reference convolution and the kernel density curves.
const FINE: usize = 8;

/// Equal bins over `[0, top]`. For times rounded to `step` (0: not rounded), values are snapped to
/// its multiples and each bin spans a whole number of steps, so every bin holds as many possible
/// values and none sits on an edge: bins of 1.5 days would hold one or two days by turns.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Grid {
    bins: usize,
    top: f64,
    step: f64,
}

impl Grid {
    /// The bin of `v`, `top` in the last; None above `top`.
    fn bin(&self, v: f64) -> Option<usize> {
        let v = v.max(0.0);
        let last = self.bins - 1;
        if self.step > 0.0 {
            // Whole numbers, so bin edges on multiples of `step` are exact.
            let j = (v / self.step).round();
            let steps = (self.top / self.step).round();
            return (j <= steps)
                .then(|| ((j * self.bins as f64 / steps).floor() as usize).min(last));
        }
        (v <= self.top).then(|| ((v / self.top * self.bins as f64) as usize).min(last))
    }

    /// [`FINE`] bins per bin.
    fn fine(&self) -> Grid {
        Grid {
            bins: self.bins * FINE,
            ..*self
        }
    }
}

/// The step histograms' grid for `n` cases with times rounded to `resolution_ms`: up to
/// [`histogram_top_ms`] in [`histogram_bins`] bins, the bin width then rounded to a whole number
/// of resolution steps (at most 60 bins), and the top raised to a whole number of bins.
fn histogram_grid(steps: &[StepTimeStats], n: usize, resolution_ms: f64) -> Grid {
    let top = histogram_top_ms(steps);
    let bins = histogram_bins(n);
    if resolution_ms <= 1.0 {
        return Grid {
            bins,
            top,
            step: 0.0,
        };
    }
    let bins_of = |per_bin: f64| (top / (per_bin * resolution_ms)).ceil().max(1.0);
    let mut per_bin = (top / bins as f64 / resolution_ms).round().max(1.0);
    while bins_of(per_bin) > 60.0 {
        per_bin += 1.0;
    }
    let bins = bins_of(per_bin);
    Grid {
        bins: bins as usize,
        top: bins * per_bin * resolution_ms,
        step: resolution_ms,
    }
}

/// Counts of `values` in the grid's bins, and how many lie above its top.
fn bin_counts(values: impl IntoIterator<Item = f64>, grid: &Grid) -> (Vec<u32>, u32) {
    let (binned, above) = bin_means(values, grid);
    (binned.counts, above)
}

/// Default of the fewest cases a bin needs to be drawn as part of a distribution: every bin, so no
/// case is drawn on its own. The viewer can choose a higher minimum, up to [`SINGLES_BELOW`]; the
/// cases of a bin with fewer are then drawn one by one. The same holds for the reference's expected
/// cases (it has no single cases to draw).
const MIN_BIN_CASES: u32 = 1;
/// The single values are listed for bins with fewer cases than this, the largest minimum a viewer
/// can choose without asking again.
const SINGLES_BELOW: u32 = 20;

/// The values (from 0) in bins with fewer than [`SINGLES_BELOW`] of them, ascending. Values above
/// the top are left out.
fn singles(values: impl IntoIterator<Item = f64> + Clone, counts: &[u32], grid: &Grid) -> Vec<f64> {
    let mut out: Vec<f64> = values
        .into_iter()
        .filter(|&v| grid.bin(v).is_some_and(|b| counts[b] < SINGLES_BELOW))
        .map(|v| v.max(0.0))
        .collect();
    out.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
    out
}

/// Cases per time unit, for drawing every case without bins: each value is snapped to the nearest
/// multiple of the unit. Only the multiples holding cases, ascending.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, JsonSchema)]
pub struct UnitCounts {
    /// The multiples of the unit, in ms, at most `histogram_top_ms`.
    pub at_ms: Vec<f64>,
    /// Cases at each of `at_ms`.
    pub counts: Vec<u32>,
}

/// Expected cases per time unit: the independence reference of the view without bins.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, JsonSchema)]
pub struct UnitExpected {
    /// The multiples of the unit, in ms, at most `histogram_top_ms`.
    pub at_ms: Vec<f64>,
    /// Expected cases at each of `at_ms`.
    pub expected: Vec<f64>,
}

/// The distribution of `a + b` for independent `a` and `b` (`n` cases each, counted per unit) in
/// expected cases per unit: a pair of units counts at the sum of their multiples. Exact for times
/// on the unit's lattice. Units above `top` are dropped. Mirrors `convolveUnits`.
fn convolve_units(a: &UnitCounts, b: &UnitCounts, n: f64, unit: f64, top: f64) -> UnitExpected {
    // One slot per multiple of the unit up to `top`: [`case_unit_ms`] keeps that about a thousand.
    let k = |ms: f64| (ms / unit).round() as usize;
    let mut by_unit = vec![0.0; (top / unit).floor() as usize + 2];
    if n > 0.0 {
        for (&ma, &ca) in a.at_ms.iter().zip(&a.counts) {
            // `b` is ascending, so the sums only grow along it.
            for (&mb, &cb) in b.at_ms.iter().zip(&b.counts) {
                let sum = k(ma) + k(mb);
                if sum as f64 * unit > top || sum >= by_unit.len() {
                    break;
                }
                by_unit[sum] += ca as f64 * cb as f64 / n;
            }
        }
    }
    // Every listed unit holds a case, so a pair adds a positive amount.
    let at: Vec<usize> = (0..by_unit.len()).filter(|&k| by_unit[k] > 0.0).collect();
    UnitExpected {
        at_ms: at.iter().map(|&k| k as f64 * unit).collect(),
        expected: at.iter().map(|&k| by_unit[k]).collect(),
    }
}

/// Most units over `[0, top]` in the view without bins; a coarser unit beyond. About the plot's
/// height in px, so a unit stays visible.
const MAX_UNITS: f64 = 1000.0;

/// Units for the view without bins, smallest first: each a multiple of every resolution below it.
const UNIT_LADDER_MS: [f64; 33] = [
    1.0,
    2.0,
    5.0,
    10.0,
    20.0,
    50.0,
    100.0,
    200.0,
    500.0, // ms
    1e3,
    2e3,
    5e3,
    10e3,
    15e3,
    30e3, // s
    60e3,
    120e3,
    300e3,
    600e3,
    900e3,
    1_800e3, // min
    3_600e3,
    7_200e3,
    10_800e3,
    21_600e3,
    43_200e3, // h
    86_400e3,
    172_800e3,
    604_800e3,
    1_209_600e3,
    2_592_000e3,
    5_184_000e3,
    7_776_000e3, // d
];

/// The unit of the view without bins: the time resolution, or the smallest unit of
/// [`UNIT_LADDER_MS`] at least that coarse that splits `[0, top]` into at most [`MAX_UNITS`].
/// Mirrors `caseUnitMs`.
fn case_unit_ms(top: f64, resolution_ms: f64) -> f64 {
    let least = resolution_ms.max(1.0);
    if top / least <= MAX_UNITS {
        return least;
    }
    let wanted = top / MAX_UNITS;
    UNIT_LADDER_MS
        .iter()
        .copied()
        .find(|&u| u >= wanted && u >= least)
        .unwrap_or_else(|| {
            let last = UNIT_LADDER_MS[UNIT_LADDER_MS.len() - 1];
            (wanted / last).ceil() * last
        })
}

/// [`UnitCounts`] of `values` over `[0, top]`.
fn unit_counts(values: impl IntoIterator<Item = f64>, unit: f64, top: f64) -> UnitCounts {
    let mut by_unit = std::collections::BTreeMap::<u64, u32>::new();
    for v in values {
        let k = (v.max(0.0) / unit).round();
        if k * unit <= top {
            *by_unit.entry(k as u64).or_default() += 1;
        }
    }
    UnitCounts {
        at_ms: by_unit.keys().map(|&k| k as f64 * unit).collect(),
        counts: by_unit.into_values().collect(),
    }
}

/// Values in equal bins: how many per bin, and their mean there (0 in empty bins).
struct Binned {
    counts: Vec<u32>,
    means: Vec<f64>,
}

/// [`bin_counts`] with each bin's mean value.
fn bin_means(values: impl IntoIterator<Item = f64>, grid: &Grid) -> (Binned, u32) {
    let mut counts = vec![0u32; grid.bins];
    let mut means = vec![0.0; grid.bins];
    let mut above = 0;
    for v in values {
        match grid.bin(v) {
            Some(b) => {
                counts[b] += 1;
                means[b] += v.max(0.0);
            }
            None => above += 1,
        }
    }
    for (m, &c) in means.iter_mut().zip(&counts) {
        if c > 0 {
            *m /= c as f64;
        }
    }
    (Binned { counts, means }, above)
}

/// Distribution of `a + b` for independent `a` and `b` (`n` cases each, binned on `grid`) as
/// expected counts in the same bins. A pair of bins counts at the sum of their mean values, in
/// the bin that sum falls in: exact when one side is a single value (a predecessor at 0) or every
/// bin holds one value (times rounded to whole days), and otherwise off by at most a bin per pair
/// with no drift. Bin midpoints instead would shift every sum by a bin and split it across two.
/// Mass beyond `top` is dropped: with non-negative values it only lands beyond the bins.
fn convolve(a: &Binned, b: &Binned, n: f64, grid: &Grid) -> Vec<f64> {
    let mut out = vec![0.0; grid.bins];
    if n == 0.0 {
        return out;
    }
    for (&ca, &ma) in a.counts.iter().zip(&a.means) {
        if ca == 0 {
            continue;
        }
        for (&cb, &mb) in b.counts.iter().zip(&b.means) {
            if cb == 0 {
                continue;
            }
            if let Some(bin) = grid.bin(ma + mb) {
                out[bin] += ca as f64 * cb as f64 / n;
            }
        }
    }
    out
}

/// The `q`-quantile of `a + b` over all pairs of `a` and `b` (both sorted ascending, non-empty):
/// the exact distribution of the sum for independent draws, found by bisection to 1e-4 of the range.
fn sum_quantile(a: &[f64], b: &[f64], q: f64) -> f64 {
    let target = q * a.len() as f64 * b.len() as f64;
    // Pairs with a sum at most `t`. `t - a` falls as `a` rises, so `j` only moves down.
    let count_le = |t: f64| {
        let mut j = b.len();
        let mut total = 0usize;
        for &x in a {
            while j > 0 && b[j - 1] > t - x {
                j -= 1;
            }
            total += j;
        }
        total as f64
    };
    let (mut lo, mut hi) = (a[0] + b[0], a[a.len() - 1] + b[b.len() - 1]);
    let tolerance = (hi - lo) * 1e-4;
    while hi - lo > tolerance && hi - lo > 0.0 {
        let mid = (lo + hi) / 2.0;
        if count_le(mid) >= target {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    hi
}

/// Ranks from 1, ties sharing their average rank.
fn ranks(values: &[f64]) -> Vec<f64> {
    let mut order: Vec<usize> = (0..values.len()).collect();
    order.sort_by(|&a, &b| values[a].partial_cmp(&values[b]).unwrap_or(Ordering::Equal));
    let mut out = vec![0.0; values.len()];
    let mut i = 0;
    while i < order.len() {
        let mut j = i;
        while j + 1 < order.len() && values[order[j + 1]] == values[order[i]] {
            j += 1;
        }
        let rank = (i + j) as f64 / 2.0 + 1.0;
        for &k in &order[i..=j] {
            out[k] = rank;
        }
        i = j + 1;
    }
    out
}

/// Spearman rank correlation. None with fewer than 3 values or when either side is constant.
fn spearman(x: &[f64], y: &[f64]) -> Option<f64> {
    let n = x.len();
    if n < 3 || y.len() != n {
        return None;
    }
    let (rx, ry) = (ranks(x), ranks(y));
    let mean = (n as f64 + 1.0) / 2.0;
    let (mut sxy, mut sxx, mut syy) = (0.0, 0.0, 0.0);
    for k in 0..n {
        let (dx, dy) = (rx[k] - mean, ry[k] - mean);
        sxy += dx * dy;
        sxx += dx * dx;
        syy += dy * dy;
    }
    (sxx > 0.0 && syy > 0.0).then(|| sxy / (sxx * syy).sqrt())
}

/// Histograms of step `s` over the cases' elapsed times (`curves[c][s]`, ms since case start), and
/// cases per `unit` ([`case_unit_ms`]).
fn step_distribution(
    curves: &[&[f64]],
    s: usize,
    stats: &StepTimeStats,
    grid: &Grid,
    unit: f64,
) -> StepDistribution {
    let fine_grid = grid.fine();
    let (elapsed, elapsed_above) = bin_counts(curves.iter().map(|e| e[s]), grid);
    let (elapsed_fine, _) = bin_counts(curves.iter().map(|e| e[s]), &fine_grid);
    let elapsed_singles = singles(curves.iter().map(|e| e[s]), &elapsed, grid);
    let elapsed_units = unit_counts(curves.iter().map(|e| e[s]), unit, grid.top);
    let gap = (s > 0).then(|| {
        let n = curves.len() as f64;
        let before: Vec<f64> = curves.iter().map(|e| e[s - 1]).collect();
        let durations: Vec<f64> = curves.iter().map(|e| (e[s] - e[s - 1]).max(0.0)).collect();
        let (histogram, above) = bin_counts(durations.iter().copied(), grid);
        let gap_singles = singles(durations.iter().copied(), &histogram, grid);
        let duration_units = unit_counts(durations.iter().copied(), unit, grid.top);
        let summary = summarize(&mut durations.clone()).expect("non-empty step times");
        let (fine_before, _) = bin_means(before.iter().copied(), &fine_grid);
        let (fine_durations, _) = bin_means(durations.iter().copied(), &fine_grid);
        let fine = convolve(&fine_before, &fine_durations, n, &fine_grid);
        let reference: Vec<f64> = fine.chunks(FINE).map(|c| c.iter().sum()).collect();
        let reference_above = (n - reference.iter().sum::<f64>()).max(0.0);
        let cmp = |x: &f64, y: &f64| x.partial_cmp(y).unwrap_or(Ordering::Equal);
        let mut sorted_before = before.clone();
        sorted_before.sort_unstable_by(cmp);
        let mut sorted_durations = durations.clone();
        sorted_durations.sort_unstable_by(cmp);
        let reference_iqr = sum_quantile(&sorted_before, &sorted_durations, 0.75)
            - sum_quantile(&sorted_before, &sorted_durations, 0.25);
        let iqr_ratio =
            (reference_iqr > 0.0).then(|| (stats.p75_ms - stats.p25_ms) / reference_iqr);
        GapDistribution {
            histogram,
            above,
            histogram_fine: fine_durations.counts,
            singles: gap_singles,
            reference_units: convolve_units(
                &unit_counts(before.iter().copied(), unit, grid.top),
                &duration_units,
                n,
                unit,
                grid.top,
            ),
            units: duration_units,
            p25_ms: summary.p25,
            median_ms: summary.median,
            p75_ms: summary.p75,
            reference,
            reference_above,
            reference_fine: fine,
            spearman: spearman(&before, &durations),
            iqr_ratio,
            out_of_order: curves.iter().filter(|e| e[s] < e[s - 1]).count() as u32,
        }
    });
    StepDistribution {
        elapsed,
        elapsed_above,
        elapsed_fine,
        elapsed_singles,
        elapsed_units,
        gap,
    }
}

/// One case with its elapsed time since case start per step, in ms.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct CaseTimeCurve {
    pub case_id: String,
    pub elapsed_ms: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct VariantSummary {
    /// 0-based frequency rank.
    pub rank: usize,
    pub activities: Vec<String>,
    pub num_cases: usize,
    /// Median time from case start to the last step.
    pub median_total_ms: f64,
    /// Activity indices the query matched.
    pub matched: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct VariantTimingPage {
    /// Variants matching the query.
    pub total: usize,
    /// Variants among the timed cases.
    pub num_variants: usize,
    pub num_timed_cases: usize,
    /// Cases with an untimed event, left out of all results.
    pub num_untimed_cases: usize,
    pub rows: Vec<VariantSummary>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub enum VariantSort {
    Frequency,
    SlowestFirst,
    FastestFirst,
    LongestFirst,
    ShortestFirst,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub enum CaseSort {
    LogOrder,
    FastestFirst,
    SlowestFirst,
}

/// Timing of one variant over all its cases, plus one page of those cases.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct VariantTimeProfile {
    pub rank: usize,
    /// Position in `variant_sort` order.
    pub sort_position: usize,
    pub activities: Vec<String>,
    pub num_cases: usize,
    /// One entry per step, aligned with `activities`.
    pub steps: Vec<StepTimeStats>,
    /// Upper end of the range the step histograms cover, from 0.
    pub histogram_top_ms: f64,
    /// Bins of every histogram in `distributions`.
    pub histogram_bins: usize,
    /// Bins of the `*_fine` histograms: `histogram_bins` times a fixed factor.
    pub histogram_fine_bins: usize,
    /// The unit the variant's times are rounded to (a day, an hour, ...; 1 ms when not rounded).
    /// The kernel density curves are at least this wide.
    pub time_resolution_ms: f64,
    /// Default of the fewest cases (for the reference: expected cases) a bin needs to be drawn as
    /// part of a distribution; the cases of sparser bins are drawn one by one.
    pub min_bin_cases: u32,
    /// The `*singles` lists hold the values of bins with fewer cases than this: the largest
    /// minimum a viewer can choose.
    pub singles_below: u32,
    /// The unit of the `*units` counts: the time resolution, coarser where `[0, histogram_top_ms]`
    /// would hold more than about a thousand of them.
    pub case_unit_ms: f64,
    /// One entry per step, aligned with `activities`. Only for a request without cases
    /// (`case_limit` 0, no `focus_case`); empty for case pages, which do not need them again.
    pub distributions: Vec<StepDistribution>,
    /// Cases matching the case query.
    pub cases_total: usize,
    pub cases: Vec<CaseTimeCurve>,
    /// Position of `focus_case` in `case_sort` order.
    pub focus_index: Option<usize>,
}

/// Per-variant data the profile binding reuses across case pages.
struct VariantDetail {
    steps: Vec<StepTimeStats>,
    histogram_top_ms: f64,
    histogram_bins: usize,
    time_resolution_ms: f64,
    distributions: Vec<StepDistribution>,
    /// (case id, elapsed ms per step) in log order.
    curves: Vec<(String, Vec<f64>)>,
    /// Curve indices, fastest first.
    fastest: Vec<u32>,
}

const CACHED_DETAILS: usize = 8;

struct Variant {
    seq: Vec<u32>,
    /// Trace indices in log order.
    cases: Vec<usize>,
    /// Median time from case start to the last event.
    median_total_ms: f64,
}

/// The log's timed cases grouped by activity sequence, most frequent first.
struct Grouped {
    names: Vec<String>,
    names_lower: Vec<String>,
    variants: Vec<Variant>,
    num_timed_cases: usize,
    num_untimed_cases: usize,
    /// Per non-frequency sort: ranks in that order and each rank's position.
    orders: [OnceLock<(Vec<u32>, Vec<u32>)>; 4],
    /// The most recently used variants' details, each computed once outside the lock.
    details: Mutex<Vec<(usize, DetailSlot)>>,
}

type DetailSlot = Arc<OnceLock<Arc<VariantDetail>>>;

impl Grouped {
    /// None for [`VariantSort::Frequency`], which is rank order.
    fn order(&self, sort: VariantSort) -> Option<&(Vec<u32>, Vec<u32>)> {
        let slot = match sort {
            VariantSort::Frequency => return None,
            VariantSort::SlowestFirst => 0,
            VariantSort::FastestFirst => 1,
            VariantSort::LongestFirst => 2,
            VariantSort::ShortestFirst => 3,
        };
        Some(self.orders[slot].get_or_init(|| {
            let v = &self.variants;
            let mut order: Vec<u32> = (0..v.len() as u32).collect();
            let by_median = |a: &u32, b: &u32| {
                v[*a as usize]
                    .median_total_ms
                    .partial_cmp(&v[*b as usize].median_total_ms)
                    .unwrap_or(Ordering::Equal)
            };
            let by_len = |a: &u32, b: &u32| v[*a as usize].seq.len().cmp(&v[*b as usize].seq.len());
            // Stable sorts keep rank order among ties.
            match sort {
                VariantSort::SlowestFirst => order.sort_by(|a, b| by_median(b, a)),
                VariantSort::FastestFirst => order.sort_by(by_median),
                VariantSort::LongestFirst => order.sort_by(|a, b| by_len(b, a)),
                _ => order.sort_by(by_len),
            }
            let mut pos = vec![0u32; order.len()];
            for (p, &r) in order.iter().enumerate() {
                pos[r as usize] = p as u32;
            }
            (order, pos)
        }))
    }
}

fn elapsed_of(trace: &Trace) -> Option<Vec<i64>> {
    let times: Option<Vec<i64>> = trace.events.iter().map(event_time_ms).collect();
    let times = times.filter(|t| !t.is_empty())?;
    // The earliest event, also when the events are not sorted by time.
    let start = *times.iter().min()?;
    Some(times.into_iter().map(|t| t - start).collect())
}

fn group(log: &EventLog) -> Grouped {
    let mut ids: FxHashMap<&str, u32> = FxHashMap::default();
    let mut names: Vec<&str> = Vec::new();
    let mut by_seq: FxHashMap<Vec<u32>, usize> = FxHashMap::default();
    // (sequence, trace indices, case totals)
    let mut acc: Vec<(Vec<u32>, Vec<usize>, Vec<f64>)> = Vec::new();
    let mut num_untimed_cases = 0;
    for (case_index, trace) in log.traces.iter().enumerate() {
        let Some(elapsed) = elapsed_of(trace) else {
            num_untimed_cases += 1;
            continue;
        };
        let seq: Vec<u32> = trace
            .events
            .iter()
            .map(|e| {
                let name = event_activity(e).unwrap_or(NO_ACTIVITY);
                *ids.entry(name).or_insert_with(|| {
                    names.push(name);
                    (names.len() - 1) as u32
                })
            })
            .collect();
        let total = *elapsed.iter().max().unwrap_or(&0) as f64;
        let idx = *by_seq.entry(seq).or_insert_with_key(|seq| {
            acc.push((seq.clone(), Vec::new(), Vec::new()));
            acc.len() - 1
        });
        acc[idx].1.push(case_index);
        acc[idx].2.push(total);
    }
    let mut variants: Vec<Variant> = acc
        .into_iter()
        .map(|(seq, cases, totals)| Variant {
            seq,
            cases,
            median_total_ms: median(&totals),
        })
        .collect();
    let num_timed_cases = variants.iter().map(|v| v.cases.len()).sum();
    // Ties break on interned ids. Comparing names is slow when most variants occur once.
    variants.sort_unstable_by(|a, b| {
        b.cases
            .len()
            .cmp(&a.cases.len())
            .then_with(|| a.seq.cmp(&b.seq))
    });
    Grouped {
        names_lower: names.iter().map(|n| n.to_lowercase()).collect(),
        names: names.into_iter().map(str::to_string).collect(),
        variants,
        num_timed_cases,
        num_untimed_cases,
        orders: Default::default(),
        details: Mutex::new(Vec::new()),
    }
}

/// Address plus a cheap fingerprint, so a later log at a reused address is not taken for this one.
/// Registry logs are never mutated in place (transforms produce new logs).
#[derive(Clone, PartialEq, Eq)]
struct LogKey {
    addr: usize,
    num_traces: usize,
    num_events: usize,
    ends: Option<(usize, usize, Option<i64>, Option<i64>)>,
}

impl LogKey {
    fn of(log: &EventLog) -> Self {
        let ends = log.traces.first().zip(log.traces.last()).map(|(f, l)| {
            (
                f.events.len(),
                l.events.len(),
                f.events.first().and_then(event_time_ms),
                l.events.last().and_then(event_time_ms),
            )
        });
        LogKey {
            addr: log as *const EventLog as usize,
            num_traces: log.traces.len(),
            num_events: log.traces.iter().map(|t| t.events.len()).sum(),
            ends,
        }
    }
}

/// Each cached grouping costs about one `usize` per case.
const CACHED_LOGS: usize = 4;
#[allow(clippy::type_complexity)]
static CACHE: Mutex<Vec<(LogKey, Arc<Grouped>)>> = Mutex::new(Vec::new());

/// [`group`], memoized per log.
fn grouped(log: &EventLog) -> Arc<Grouped> {
    let key = LogKey::of(log);
    {
        let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(i) = cache.iter().position(|(k, _)| *k == key) {
            let hit = cache.remove(i);
            let g = hit.1.clone();
            cache.push(hit);
            return g;
        }
    }
    // Scan unlocked so calls for other logs do not wait.
    let g = Arc::new(group(log));
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if !cache.iter().any(|(k, _)| *k == key) {
        if cache.len() >= CACHED_LOGS {
            cache.remove(0);
        }
        cache.push((key, g.clone()));
    }
    g
}

impl Grouped {
    /// Step statistics and case curves of the variant at `rank`, memoized. The lock is held only
    /// to find the variant's slot: requests for other variants do not wait for the computation,
    /// and concurrent ones for this variant wait for it instead of repeating it.
    fn detail(&self, log: &EventLog, rank: usize) -> Arc<VariantDetail> {
        let slot = {
            let mut cache = self.details.lock().unwrap_or_else(|e| e.into_inner());
            match cache.iter().position(|(r, _)| *r == rank) {
                Some(i) => {
                    let hit = cache.remove(i);
                    let slot = hit.1.clone();
                    cache.push(hit);
                    slot
                }
                None => {
                    if cache.len() >= CACHED_DETAILS {
                        cache.remove(0);
                    }
                    let slot = DetailSlot::default();
                    cache.push((rank, slot.clone()));
                    slot
                }
            }
        };
        slot.get_or_init(|| Arc::new(self.compute_detail(log, rank)))
            .clone()
    }

    fn compute_detail(&self, log: &EventLog, rank: usize) -> VariantDetail {
        let v = &self.variants[rank];
        let curves: Vec<(String, Vec<f64>)> = v
            .cases
            .iter()
            .filter_map(|&ci| {
                let trace = &log.traces[ci];
                let e = elapsed_of(trace)?;
                let id = trace
                    .attributes
                    .get_by_key("concept:name")
                    .and_then(|a| a.value.try_as_string())
                    .cloned()
                    .unwrap_or_else(|| format!("case {}", ci + 1));
                Some((id, e.into_iter().map(|x| x as f64).collect()))
            })
            .collect();
        let steps: Vec<StepTimeStats> = (0..v.seq.len())
            .map(|s| {
                let mut values: Vec<f64> = curves.iter().map(|(_, e)| e[s]).collect();
                step_time_stats(&mut values)
            })
            .collect();
        let time_resolution_ms =
            time_resolution_ms(curves.iter().flat_map(|(_, e)| e.iter().copied()));
        let grid = histogram_grid(&steps, curves.len(), time_resolution_ms);
        let (histogram_top_ms, histogram_bins) = (grid.top, grid.bins);
        let elapsed: Vec<&[f64]> = curves.iter().map(|(_, e)| e.as_slice()).collect();
        let distributions = steps
            .iter()
            .enumerate()
            .map(|(s, stats)| {
                step_distribution(
                    &elapsed,
                    s,
                    stats,
                    &grid,
                    case_unit_ms(grid.top, time_resolution_ms),
                )
            })
            .collect();
        let total = |i: u32| curves[i as usize].1.last().copied().unwrap_or(0.0);
        let mut fastest: Vec<u32> = (0..curves.len() as u32).collect();
        fastest.sort_by(|a, b| total(*a).partial_cmp(&total(*b)).unwrap_or(Ordering::Equal));
        VariantDetail {
            steps,
            histogram_top_ms,
            histogram_bins,
            time_resolution_ms,
            distributions,
            curves,
            fastest,
        }
    }
}

fn tokens(query: &str) -> Vec<String> {
    query.split_whitespace().map(str::to_lowercase).collect()
}

/// `#<n>`: the 1-based rank the query asks for, if it is one.
fn rank_query(query: &str) -> Option<usize> {
    query.trim().strip_prefix('#')?.parse().ok()
}

/// Ordered fuzzy match, with the algorithm and scores of `matchVariant` in the components'
/// `variant-time-profile-data.ts` (documented there).
pub fn match_variant<S: AsRef<str>>(
    activities_lower: &[S],
    tokens: &[String],
) -> Option<(f64, Vec<usize>)> {
    match_by(
        activities_lower.len(),
        |i| activities_lower[i].as_ref(),
        tokens,
    )
}

fn match_by<'a>(
    len: usize,
    name: impl Fn(usize) -> &'a str,
    tokens: &[String],
) -> Option<(f64, Vec<usize>)> {
    if tokens.is_empty() {
        return Some((0.0, Vec::new()));
    }
    let mut matched: Vec<usize> = Vec::new();
    let (mut ai, mut offset, mut word_starts) = (0usize, 0usize, 0usize);
    for token in tokens {
        let mut found = false;
        while ai < len {
            let n = name(ai);
            if let Some(rel) = n[offset..].find(token.as_str()) {
                let at = offset + rel;
                if matched.last() != Some(&ai) {
                    matched.push(ai);
                }
                if !n[..at]
                    .chars()
                    .next_back()
                    .is_some_and(char::is_alphanumeric)
                {
                    word_starts += 1;
                }
                offset = at + token.len();
                found = true;
                break;
            }
            ai += 1;
            offset = 0;
        }
        if !found {
            return None;
        }
    }
    let span = matched[matched.len() - 1] - matched[0] + 1;
    let skipped = span - matched.len();
    let coverage = matched.len() as f64 / len as f64;
    let score =
        2.0 * coverage + 0.5 * (word_starts as f64 / tokens.len() as f64) - 0.05 * skipped as f64;
    Some((score, matched))
}

/// A token's occurrences in one activity name: (byte offset, end, at a word start).
type Occurrences = Vec<(usize, usize, bool)>;

/// Token occurrences per distinct activity name, found once per query. Matches like [`match_by`].
struct TokenIndex {
    /// `[token][name id]`
    occurrences: Vec<Vec<Occurrences>>,
}

impl TokenIndex {
    fn new(names_lower: &[String], tokens: &[String]) -> Self {
        let occurrences = tokens
            .iter()
            .map(|tok| {
                names_lower
                    .iter()
                    .map(|n| {
                        overlapping_matches(n, tok)
                            .into_iter()
                            .map(|at| {
                                let word_start = !n[..at]
                                    .chars()
                                    .next_back()
                                    .is_some_and(char::is_alphanumeric);
                                (at, at + tok.len(), word_start)
                            })
                            .collect()
                    })
                    .collect()
            })
            .collect();
        TokenIndex { occurrences }
    }

    fn match_seq(&self, seq: &[u32]) -> Option<(f64, Vec<usize>)> {
        let num_tokens = self.occurrences.len();
        let mut matched: Vec<usize> = Vec::new();
        let (mut ai, mut offset, mut word_starts) = (0usize, 0usize, 0usize);
        for occ in &self.occurrences {
            let mut found = false;
            while ai < seq.len() {
                if let Some(&(_, end, word_start)) = occ[seq[ai] as usize]
                    .iter()
                    .find(|(at, _, _)| *at >= offset)
                {
                    if matched.last() != Some(&ai) {
                        matched.push(ai);
                    }
                    word_starts += usize::from(word_start);
                    offset = end;
                    found = true;
                    break;
                }
                ai += 1;
                offset = 0;
            }
            if !found {
                return None;
            }
        }
        if num_tokens == 0 {
            return Some((0.0, Vec::new()));
        }
        let span = matched[matched.len() - 1] - matched[0] + 1;
        let skipped = span - matched.len();
        let coverage = matched.len() as f64 / seq.len() as f64;
        let score =
            2.0 * coverage + 0.5 * (word_starts as f64 / num_tokens as f64) - 0.05 * skipped as f64;
        Some((score, matched))
    }
}

/// Byte offsets of all occurrences, overlapping ones included (`match_indices` skips those).
fn overlapping_matches(s: &str, tok: &str) -> Vec<usize> {
    let mut out = Vec::new();
    let mut start = 0;
    while let Some(rel) = s[start..].find(tok) {
        let at = start + rel;
        out.push(at);
        start = at + s[at..].chars().next().map_or(1, char::len_utf8);
        if start > s.len() {
            break;
        }
    }
    out
}

fn median(values: &[f64]) -> f64 {
    let mut v = values.to_vec();
    let n = v.len();
    if n == 0 {
        return 0.0;
    }
    let cmp = |a: &f64, b: &f64| a.partial_cmp(b).unwrap_or(Ordering::Equal);
    let (_, hi, _) = v.select_nth_unstable_by(n / 2, cmp);
    let hi = *hi;
    if n % 2 == 1 {
        return hi;
    }
    let lo = v[..n / 2].iter().copied().fold(f64::NEG_INFINITY, f64::max);
    (lo + hi) / 2.0
}

/// `values` is non-empty: every variant has at least one case.
fn step_time_stats(values: &mut [f64]) -> StepTimeStats {
    let s = summarize(values).expect("non-empty step times");
    StepTimeStats {
        min_ms: s.min,
        p10_ms: s.p10,
        p25_ms: s.p25,
        median_ms: s.median,
        p75_ms: s.p75,
        p90_ms: s.p90,
        max_ms: s.max,
        mean_ms: s.mean,
    }
}

/// One page of variants. A `query` keeps the variants whose activities match it in order (best
/// first), or the variant `#<n>`.
#[register_binding]
pub fn get_variant_timing_page(
    event_log: &EventLog,
    query: String,
    sort: VariantSort,
    offset: usize,
    limit: usize,
) -> VariantTimingPage {
    let g = grouped(event_log);
    let order = g.order(sort);
    // (rank, matched activity indices) for the page, and how many variants qualify.
    let (total, page): (usize, Vec<(usize, Vec<usize>)>) = if let Some(r) = rank_query(&query) {
        let hit = (r >= 1 && r <= g.variants.len()).then(|| (r - 1, Vec::new()));
        (
            hit.iter().len(),
            hit.into_iter().skip(offset).take(limit).collect(),
        )
    } else if query.trim().is_empty() {
        let ranks = (offset..g.variants.len().min(offset.saturating_add(limit)))
            .map(|p| order.map_or(p, |(o, _)| o[p] as usize));
        (g.variants.len(), ranks.map(|r| (r, Vec::new())).collect())
    } else {
        let index = TokenIndex::new(&g.names_lower, &tokens(&query));
        // Matched positions are only computed for the returned page.
        let mut hits: Vec<(usize, f64)> = g
            .variants
            .iter()
            .enumerate()
            .filter_map(|(rank, v)| index.match_seq(&v.seq).map(|(score, _)| (rank, score)))
            .collect();
        let pos = |rank: usize| order.map_or(rank, |(_, p)| p[rank] as usize);
        hits.sort_unstable_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(Ordering::Equal)
                .then_with(|| pos(a.0).cmp(&pos(b.0)))
        });
        let page = hits
            .iter()
            .skip(offset)
            .take(limit)
            .map(|&(r, _)| {
                (
                    r,
                    index
                        .match_seq(&g.variants[r].seq)
                        .map(|(_, m)| m)
                        .unwrap_or_default(),
                )
            })
            .collect();
        (hits.len(), page)
    };

    let rows = page
        .into_iter()
        .map(|(rank, matched)| {
            let v = &g.variants[rank];
            VariantSummary {
                rank,
                activities: v.seq.iter().map(|&i| g.names[i as usize].clone()).collect(),
                num_cases: v.cases.len(),
                median_total_ms: v.median_total_ms,
                matched,
            }
        })
        .collect();
    VariantTimingPage {
        total,
        num_variants: g.variants.len(),
        num_timed_cases: g.num_timed_cases,
        num_untimed_cases: g.num_untimed_cases,
        rows,
    }
}

/// Per-step timing of the variant with these `activities`, and one page of its cases in
/// `case_sort` order, filtered by `case_query`. With `focus_case` the page is just that case and
/// `focus_index` gives its position. The step distributions come only with a request for no cases
/// (`case_limit` 0, no `focus_case`). None if no case has that variant.
#[allow(clippy::too_many_arguments)]
#[register_binding]
pub fn get_variant_time_profile(
    event_log: &EventLog,
    activities: Vec<String>,
    variant_sort: VariantSort,
    case_query: String,
    case_sort: CaseSort,
    case_offset: usize,
    case_limit: usize,
    focus_case: Option<String>,
) -> Option<VariantTimeProfile> {
    let g = grouped(event_log);
    let ids: FxHashMap<&str, u32> = g
        .names
        .iter()
        .enumerate()
        .map(|(i, n)| (n.as_str(), i as u32))
        .collect();
    let seq: Vec<u32> = activities
        .iter()
        .map(|a| ids.get(a.as_str()).copied())
        .collect::<Option<_>>()?;
    let rank = g.variants.iter().position(|v| v.seq == seq)?;
    let sort_position = g
        .order(variant_sort)
        .map_or(rank, |(_, pos)| pos[rank] as usize);
    let d = g.detail(event_log, rank);
    // The distributions are for the plot, loaded once per variant; case pages leave them out.
    let with_distributions = case_limit == 0 && focus_case.is_none();

    let ordered: Box<dyn Iterator<Item = usize> + '_> = match case_sort {
        CaseSort::LogOrder => Box::new(0..d.curves.len()),
        CaseSort::FastestFirst => Box::new(d.fastest.iter().map(|&i| i as usize)),
        CaseSort::SlowestFirst => Box::new(d.fastest.iter().rev().map(|&i| i as usize)),
    };
    let curve = |i: usize| CaseTimeCurve {
        case_id: d.curves[i].0.clone(),
        elapsed_ms: d.curves[i].1.clone(),
    };
    let (cases_total, cases, focus_index) = if let Some(focus) = focus_case {
        match ordered.enumerate().find(|(_, i)| d.curves[*i].0 == focus) {
            Some((pos, i)) => (1, vec![curve(i)], Some(pos)),
            None => (0, Vec::new(), None),
        }
    } else {
        let toks = tokens(&case_query);
        let listed: Vec<usize> = ordered
            .filter(|&i| {
                let id = d.curves[i].0.to_lowercase();
                toks.iter().all(|t| id.contains(t.as_str()))
            })
            .collect();
        let page = listed
            .iter()
            .skip(case_offset)
            .take(case_limit)
            .map(|&i| curve(i))
            .collect();
        (listed.len(), page, None)
    };

    Some(VariantTimeProfile {
        rank,
        sort_position,
        activities,
        num_cases: g.variants[rank].cases.len(),
        steps: d.steps.clone(),
        histogram_top_ms: d.histogram_top_ms,
        histogram_bins: d.histogram_bins,
        histogram_fine_bins: d.histogram_bins * FINE,
        time_resolution_ms: d.time_resolution_ms,
        min_bin_cases: MIN_BIN_CASES,
        singles_below: SINGLES_BELOW,
        case_unit_ms: case_unit_ms(d.histogram_top_ms, d.time_resolution_ms),
        distributions: if with_distributions {
            d.distributions.clone()
        } else {
            Vec::new()
        },
        cases_total,
        cases,
        focus_index,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use process_mining::core::chrono::DateTime;
    use process_mining::core::event_data::case_centric::{Attribute, AttributeValue, Event, Trace};

    /// One trace per `(case id, [(activity, minutes after 0)])`. A `None` time leaves the event untimed.
    #[allow(clippy::type_complexity)]
    fn log(cases: &[(&str, &[(&str, Option<i64>)])]) -> EventLog {
        let mut log = EventLog::new();
        for (case_id, events) in cases {
            let mut trace = Trace::new();
            trace.attributes.add_attribute(Attribute::new(
                "concept:name".to_string(),
                AttributeValue::String(case_id.to_string()),
            ));
            for (activity, minutes) in events.iter() {
                let mut event = Event::new(activity.to_string());
                if let Some(m) = minutes {
                    let ts = DateTime::from_timestamp_millis(m * 60_000).unwrap();
                    event.attributes.add_attribute(Attribute::new(
                        "time:timestamp".to_string(),
                        AttributeValue::Date(ts.fixed_offset()),
                    ));
                }
                trace.events.push(event);
            }
            log.traces.push(trace);
        }
        log
    }

    #[test]
    fn elapsed_starts_at_the_earliest_event() {
        let l = log(&[("c", &[("a", Some(10)), ("b", Some(5)), ("c", Some(20))])]);
        let minute = 60_000;
        assert_eq!(
            elapsed_of(&l.traces[0]),
            Some(vec![5 * minute, 0, 15 * minute])
        );
    }

    const MIN: f64 = 60_000.0;

    fn sample() -> EventLog {
        log(&[
            (
                "c1",
                &[("a", Some(100)), ("b", Some(110)), ("c", Some(130))],
            ),
            ("c2", &[("a", Some(0)), ("b", Some(30)), ("c", Some(40))]),
            ("c3", &[("a", Some(5)), ("c", Some(6))]),
            ("c4", &[("a", Some(0)), ("b", None)]),
        ])
    }

    fn strs(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn page_lists_variants_by_frequency() {
        let p = get_variant_timing_page(&sample(), String::new(), VariantSort::Frequency, 0, 10);
        assert_eq!(
            (
                p.total,
                p.num_variants,
                p.num_timed_cases,
                p.num_untimed_cases
            ),
            (2, 2, 3, 1)
        );
        assert_eq!(p.rows[0].activities, strs(&["a", "b", "c"]));
        assert_eq!(p.rows[0].median_total_ms, 35.0 * MIN);
        assert_eq!(p.rows[1].rank, 1);
    }

    #[test]
    fn page_sorts_pages_and_searches() {
        let s = sample();
        let fastest = get_variant_timing_page(&s, String::new(), VariantSort::FastestFirst, 0, 1);
        assert_eq!((fastest.total, fastest.rows.len()), (2, 1));
        assert_eq!(fastest.rows[0].activities, strs(&["a", "c"]));
        let second = get_variant_timing_page(&s, String::new(), VariantSort::FastestFirst, 1, 1);
        assert_eq!(second.rows[0].activities, strs(&["a", "b", "c"]));

        let hit = get_variant_timing_page(&s, "a b".into(), VariantSort::Frequency, 0, 10);
        assert_eq!(hit.total, 1);
        assert_eq!(hit.rows[0].matched, vec![0, 1]);
        assert_eq!(
            get_variant_timing_page(&s, "c a".into(), VariantSort::Frequency, 0, 10).total,
            0
        );
        let by_rank = get_variant_timing_page(&s, "#2".into(), VariantSort::Frequency, 0, 10);
        assert_eq!(by_rank.rows[0].rank, 1);
    }

    #[test]
    fn profile_aggregates_and_pages_cases() {
        let s = sample();
        let p = get_variant_time_profile(
            &s,
            strs(&["a", "b", "c"]),
            VariantSort::Frequency,
            String::new(),
            CaseSort::SlowestFirst,
            0,
            1,
            None,
        )
        .unwrap();
        assert_eq!((p.rank, p.num_cases, p.cases_total), (0, 2, 2));
        assert_eq!(p.steps[1].mean_ms, 20.0 * MIN);
        assert_eq!(p.steps[2].median_ms, 35.0 * MIN);
        assert_eq!(p.cases[0].case_id, "c2");
        assert_eq!(p.cases[0].elapsed_ms, vec![0.0, 30.0 * MIN, 40.0 * MIN]);

        let filtered = get_variant_time_profile(
            &s,
            strs(&["a", "b", "c"]),
            VariantSort::Frequency,
            "C1".into(),
            CaseSort::LogOrder,
            0,
            10,
            None,
        )
        .unwrap();
        assert_eq!(filtered.cases_total, 1);
        assert!(get_variant_time_profile(
            &s,
            strs(&["x"]),
            VariantSort::Frequency,
            String::new(),
            CaseSort::LogOrder,
            0,
            10,
            None
        )
        .is_none());
    }

    // Same cases as `matchVariant` in the components' variant-time-profile.test.ts.
    #[test]
    fn match_variant_is_ordered_and_scored() {
        let lower = |v: &[&str]| v.iter().map(|s| s.to_lowercase()).collect::<Vec<_>>();
        let v6 = lower(&[
            "Create Fine",
            "Send Fine",
            "Insert Fine Notification",
            "Payment",
            "Add penalty",
            "Payment",
        ]);
        let v4 = lower(&[
            "Create Fine",
            "Send Fine",
            "Insert Fine Notification",
            "Add penalty",
            "Payment",
        ]);
        let q = tokens("create send paym add penalty pay");
        assert_eq!(match_variant(&v6, &q).unwrap().1, vec![0, 1, 3, 4, 5]);
        assert!(match_variant(&v4, &q).is_none());
        assert!(
            match_variant(&lower(&["Payment", "Create Fine"]), &tokens("create pay")).is_none()
        );
        let short = match_variant(&lower(&["Create Fine", "Payment"]), &tokens("create pay"))
            .unwrap()
            .0;
        let long = match_variant(&v6, &tokens("create pay")).unwrap().0;
        assert!(short > long);
        let start = match_variant(&lower(&["Send Fine"]), &tokens("fine"))
            .unwrap()
            .0;
        let mid = match_variant(&lower(&["Refined"]), &tokens("fine"))
            .unwrap()
            .0;
        assert!(start > mid);
    }

    #[test]
    fn cache_keeps_logs_apart() {
        let a = sample();
        let b = log(&[("x", &[("z", Some(0)), ("y", Some(1))])]);
        for _ in 0..2 {
            let pa = get_variant_timing_page(&a, String::new(), VariantSort::Frequency, 0, 10);
            let pb = get_variant_timing_page(&b, String::new(), VariantSort::Frequency, 0, 10);
            assert_eq!(pa.num_variants, 2);
            assert_eq!(pb.rows[0].activities, strs(&["z", "y"]));
        }
    }

    #[test]
    fn token_index_agrees_with_match_variant() {
        let names: Vec<String> = [
            "create fine",
            "send fine",
            "payment",
            "add penalty",
            "refined",
            "aaa",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let seqs: [&[u32]; 5] = [&[0, 1, 2, 3, 2], &[0, 1, 3, 2], &[4, 1], &[2, 0], &[5]];
        for q in [
            "a aa",
            "create send paym add penalty pay",
            "fine",
            "fine fine",
            "pay create",
            "nope",
            "e e e",
        ] {
            let toks = tokens(q);
            let index = TokenIndex::new(&names, &toks);
            for seq in seqs {
                let lower: Vec<&str> = seq.iter().map(|&i| names[i as usize].as_str()).collect();
                assert_eq!(
                    index.match_seq(seq),
                    match_variant(&lower, &toks),
                    "{q} on {seq:?}"
                );
            }
        }
    }

    #[test]
    fn profile_focuses_a_case_and_reports_positions() {
        let s = sample();
        let abc = strs(&["a", "b", "c"]);
        let p = get_variant_time_profile(
            &s,
            abc.clone(),
            VariantSort::FastestFirst,
            String::new(),
            CaseSort::SlowestFirst,
            0,
            10,
            Some("c1".into()),
        )
        .unwrap();
        // Slowest first lists c2 (40 min) before c1 (30 min).
        assert_eq!((p.cases_total, p.focus_index), (1, Some(1)));
        assert_eq!(p.cases[0].case_id, "c1");
        // a>c (1 min) is faster than a>b>c (35 min), so a>b>c is second fastest.
        assert_eq!(p.sort_position, 1);
        let missing = get_variant_time_profile(
            &s,
            abc,
            VariantSort::Frequency,
            String::new(),
            CaseSort::LogOrder,
            0,
            10,
            Some("c3".into()),
        )
        .unwrap();
        assert_eq!((missing.cases_total, missing.focus_index), (0, None));
    }

    #[test]
    fn overlapping_matches_are_found() {
        assert_eq!(overlapping_matches("aaa", "aa"), vec![0, 1]);
        assert_eq!(overlapping_matches("äää", "ää"), vec![0, 2]);
        assert!(overlapping_matches("abc", "x").is_empty());
    }

    #[test]
    fn profile_has_step_histograms_over_a_shared_range() {
        let p = get_variant_time_profile(
            &sample(),
            strs(&["a", "b", "c"]),
            VariantSort::Frequency,
            String::new(),
            CaseSort::LogOrder,
            0,
            0,
            None,
        )
        .unwrap();
        // The sample's times are whole minutes.
        assert_eq!(p.time_resolution_ms, MIN);
        let grid = histogram_grid(&p.steps, p.num_cases, MIN);
        assert_eq!(
            (p.histogram_top_ms, p.histogram_bins),
            (grid.top, grid.bins)
        );
        for d in &p.distributions {
            assert_eq!(d.elapsed.len(), p.histogram_bins);
            let counted: u32 = d.elapsed.iter().sum::<u32>() + d.elapsed_above;
            assert_eq!(counted as usize, p.num_cases);
            // The fine bins split the display bins.
            assert_eq!(d.elapsed_fine.len(), p.histogram_fine_bins);
            let per = p.histogram_fine_bins / p.histogram_bins;
            for (b, &c) in d.elapsed.iter().enumerate() {
                assert_eq!(
                    d.elapsed_fine[b * per..(b + 1) * per].iter().sum::<u32>(),
                    c
                );
            }
        }
        // Both cases start at 0, and the first step has no predecessor.
        assert_eq!(p.distributions[0].elapsed[0], 2);
        assert!(p.distributions[0].gap.is_none());
        // c1: b after 10 min, c after 20 more; c2: b after 30 min, c after 10 more.
        let bin = |ms: f64| grid.bin(ms).unwrap();
        let gap = p.distributions[2].gap.as_ref().unwrap();
        assert_eq!(gap.histogram[bin(10.0 * MIN)], 1);
        assert_eq!(gap.histogram[bin(20.0 * MIN)], 1);
        assert_eq!(gap.median_ms, 15.0 * MIN);
        let expected: f64 = gap.reference.iter().sum::<f64>() + gap.reference_above;
        assert!((expected - 2.0).abs() < 1e-9);
        assert_eq!(gap.out_of_order, 0);
        // Case pages and the focus lookup leave the distributions out, but keep the scale.
        let page = |limit: usize, focus: Option<&str>| {
            get_variant_time_profile(
                &sample(),
                strs(&["a", "b", "c"]),
                VariantSort::Frequency,
                String::new(),
                CaseSort::LogOrder,
                0,
                limit,
                focus.map(str::to_string),
            )
            .unwrap()
        };
        for q in [page(10, None), page(1, Some("c1")), page(0, Some("c1"))] {
            assert!(q.distributions.is_empty());
            assert_eq!(q.histogram_top_ms, p.histogram_top_ms);
            assert!(!q.cases.is_empty());
        }
    }

    #[test]
    fn counts_cases_that_reach_a_step_before_its_predecessor() {
        // u1's b is logged after a but happened 10 minutes before it.
        let unsorted = log(&[
            ("u1", &[("a", Some(10)), ("b", Some(0)), ("c", Some(20))]),
            ("u2", &[("a", Some(0)), ("b", Some(5)), ("c", Some(20))]),
        ]);
        let p = get_variant_time_profile(
            &unsorted,
            strs(&["a", "b", "c"]),
            VariantSort::Frequency,
            String::new(),
            CaseSort::LogOrder,
            0,
            0,
            None,
        )
        .unwrap();
        let out_of_order = |s: usize| p.distributions[s].gap.as_ref().unwrap().out_of_order;
        assert_eq!((out_of_order(1), out_of_order(2)), (1, 0));
        // u1 starts at its earliest event, b: its first step lies 10 minutes after the start.
        assert_eq!(p.steps[0].max_ms, 10.0 * MIN);
    }

    #[test]
    fn convolve_places_pairs_at_the_sum_of_bin_means() {
        let grid = |bins| Grid {
            bins,
            top: 4.0,
            step: 0.0,
        };
        let binned = |values: &[f64], g: &Grid| bin_means(values.iter().copied(), g).0;
        // A predecessor at 0 leaves the durations as they are, also in a bin's last stretch.
        let g4 = grid(4);
        let zero = binned(&[0.0; 4], &g4);
        let durations = binned(&[0.2, 1.9, 1.95, 3.99], &g4);
        assert_eq!(
            convolve(&zero, &durations, 4.0, &g4),
            vec![1.0, 2.0, 0.0, 1.0]
        );
        // Whole numbers, one per bin: sums are exact. 1 + 2 = 3, 1 + 3 = 4 (the top, last bin).
        let g8 = grid(8);
        let a = binned(&[1.0, 1.0], &g8);
        let b = binned(&[2.0, 3.0], &g8);
        assert_eq!(
            convolve(&a, &b, 2.0, &g8),
            vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0]
        );
        // Mass beyond the bins is dropped.
        let g3 = grid(3);
        let far = binned(&[3.0], &g3);
        assert_eq!(convolve(&far, &far, 1.0, &g3), vec![0.0, 0.0, 0.0]);
    }

    #[test]
    fn reference_equals_the_actual_times_after_a_start_at_0() {
        // Every case's first step at 0: the time since case start at step 2 is the duration.
        let curves: Vec<Vec<f64>> = (0..60)
            .map(|k| vec![0.0, (k * k % 37) as f64 * 86_400_000.0])
            .collect();
        let refs: Vec<&[f64]> = curves.iter().map(|c| c.as_slice()).collect();
        let stats: Vec<StepTimeStats> = (0..2)
            .map(|s| step_time_stats(&mut curves.iter().map(|c| c[s]).collect::<Vec<_>>()))
            .collect();
        let grid = histogram_grid(&stats, 60, 86_400_000.0);
        let d = step_distribution(&refs, 1, &stats[1], &grid, 86_400_000.0);
        let gap = d.gap.unwrap();
        let actual: Vec<f64> = d.elapsed.iter().map(|&c| c as f64).collect();
        assert_eq!(gap.reference, actual);
        assert_eq!(gap.reference_above, d.elapsed_above as f64);
    }

    #[test]
    fn sum_quantile_is_exact_over_all_pairs() {
        // Sums of {0, 10} + {0, 1}: 0, 1, 10, 11.
        let q = |p| sum_quantile(&[0.0, 10.0], &[0.0, 1.0], p);
        assert!((q(0.5) - 1.0).abs() < 1e-3);
        assert!((q(0.75) - 10.0).abs() < 1e-3);
        assert!((q(1.0) - 11.0).abs() < 1e-3);
    }

    #[test]
    fn spearman_uses_ranks_with_ties() {
        let x = [1.0, 2.0, 3.0, 4.0];
        assert_eq!(spearman(&x, &[10.0, 20.0, 400.0, 401.0]), Some(1.0));
        assert_eq!(spearman(&x, &[4.0, 3.0, 2.0, 1.0]), Some(-1.0));
        assert_eq!(ranks(&[5.0, 1.0, 5.0]), vec![2.5, 1.0, 2.5]);
        assert_eq!(spearman(&x, &[1.0, 1.0, 1.0, 1.0]), None);
        assert_eq!(spearman(&[1.0, 2.0], &[1.0, 2.0]), None);
    }

    /// 100 cases: the predecessor at `k` minutes, then a step taking `duration(k)` minutes.
    fn gap_of(duration: impl Fn(f64) -> f64) -> GapDistribution {
        let curves: Vec<Vec<f64>> = (0..100)
            .map(|k| {
                let before = k as f64 * MIN;
                vec![0.0, before, before + duration(k as f64) * MIN]
            })
            .collect();
        let refs: Vec<&[f64]> = curves.iter().map(Vec::as_slice).collect();
        let stats: Vec<StepTimeStats> = (0..3)
            .map(|s| step_time_stats(&mut curves.iter().map(|e| e[s]).collect::<Vec<_>>()))
            .collect();
        let grid = histogram_grid(&stats, 100, MIN);
        step_distribution(&refs, 2, &stats[2], &grid, MIN)
            .gap
            .unwrap()
    }

    #[test]
    fn reference_shows_dependence_on_the_time_before() {
        // Late cases also take longer: the actual spread exceeds the independent one.
        let growing = gap_of(|k| k);
        assert_eq!(growing.spearman, Some(1.0));
        assert!(growing.iqr_ratio.unwrap() > 1.2, "{:?}", growing.iqr_ratio);
        // Late cases catch up: everyone finishes at 99 minutes.
        let catching_up = gap_of(|k| 99.0 - k);
        assert_eq!(catching_up.spearman, Some(-1.0));
        assert!(
            catching_up.iqr_ratio.unwrap() < 0.2,
            "{:?}",
            catching_up.iqr_ratio
        );
        // Every case takes the same: actual and reference agree.
        let fixed = gap_of(|_| 30.0);
        assert_eq!(fixed.spearman, None);
        let ratio = fixed.iqr_ratio.unwrap();
        assert!((ratio - 1.0).abs() < 0.1, "{ratio}");
    }

    #[test]
    fn time_resolution_finds_rounded_timestamps() {
        const DAY: f64 = 86_400_000.0;
        const HOUR: f64 = 3_600_000.0;
        // Whole days, some shifted by an hour of daylight saving time.
        let days = (0..200).map(|k| k as f64 * DAY + if k % 7 == 0 { HOUR } else { 0.0 });
        assert_eq!(time_resolution_ms(days), DAY);
        assert_eq!(time_resolution_ms((0..200).map(|k| k as f64 * HOUR)), HOUR);
        assert_eq!(
            time_resolution_ms((0..200).map(|k| k as f64 * 1234.567)),
            1.0
        );
        assert_eq!(time_resolution_ms([0.0, 0.0]), 1.0);
    }

    #[test]
    fn grid_bins_hold_whole_resolution_steps() {
        const DAY: f64 = 86_400_000.0;
        const HOUR: f64 = 3_600_000.0;
        let step = |ms: f64| StepTimeStats {
            min_ms: 0.0,
            p10_ms: 0.0,
            p25_ms: 0.0,
            median_ms: 0.0,
            p75_ms: 0.0,
            p90_ms: ms,
            max_ms: ms,
            mean_ms: 0.0,
        };
        // Rice gives 1000 cases 20 bins over 50 · 1.08 = 54 days, 2.7 days each: rounded to 3.
        let steps = [step(50.0 * DAY)];
        let grid = histogram_grid(&steps, 1000, DAY);
        assert_eq!(grid.top / grid.bins as f64, 3.0 * DAY);
        assert!(grid.top >= histogram_top_ms(&steps));
        assert!(grid.top < histogram_top_ms(&steps) + 3.0 * DAY);
        // Every bin holds three days, whatever daylight saving does to them.
        let days =
            (0..grid.bins * 3).map(|d| d as f64 * DAY + if d % 2 == 0 { HOUR } else { -HOUR });
        let (counts, above) = bin_counts(days, &grid);
        assert_eq!((counts, above), (vec![3; grid.bins], 0));
        // Below the resolution, a bin is one day: fewer bins than Rice.
        let short = histogram_grid(&[step(5.0 * DAY)], 1000, DAY);
        assert_eq!((short.bins, short.top), (6, 6.0 * DAY));
        // Not rounded: as before.
        let plain = histogram_grid(&steps, 1000, 1.0);
        assert_eq!((plain.bins, plain.top), (20, histogram_top_ms(&steps)));
        // At most 60 bins.
        let many = histogram_grid(&[step(200.0 * DAY)], 1_000_000, DAY);
        assert!(many.bins <= 60, "{}", many.bins);
    }

    #[test]
    fn singles_are_the_values_of_sparse_bins() {
        const DAY: f64 = 86_400_000.0;
        let grid = Grid {
            bins: 2,
            top: 100.0 * DAY,
            step: DAY,
        };
        // As many cases in the first bin as SINGLES_BELOW, two in the second, one above the top.
        let values: Vec<f64> = (0..SINGLES_BELOW)
            .map(|d| d as f64 % 40.0)
            .chain([70.0, 55.0, 500.0])
            .map(|d| d * DAY)
            .collect();
        let (counts, _) = bin_counts(values.iter().copied(), &grid);
        assert_eq!(
            singles(values.iter().copied(), &counts, &grid),
            vec![55.0 * DAY, 70.0 * DAY]
        );
    }

    #[test]
    fn units_are_the_resolution_up_to_a_thousand() {
        const DAY: f64 = 86_400_000.0;
        const HOUR: f64 = 3_600_000.0;
        // Days over 540 days: a day. Hours over 540 days would be 12,960 units: the smallest ladder
        // unit of at least 12.96 h is a day. Hours over 30 days: 720, so an hour.
        assert_eq!(case_unit_ms(540.0 * DAY, DAY), DAY);
        assert_eq!(case_unit_ms(540.0 * DAY, HOUR), DAY);
        assert_eq!(case_unit_ms(30.0 * DAY, HOUR), HOUR);
        // Unrounded times over 10 hours: 36 s wanted, so a minute.
        assert_eq!(case_unit_ms(10.0 * HOUR, 1.0), 60_000.0);
        // Unrounded short times stay at 1 ms.
        assert_eq!(case_unit_ms(500.0, 1.0), 1.0);
    }

    #[test]
    fn unit_counts_snap_to_the_nearest_unit_within_the_range() {
        const DAY: f64 = 86_400_000.0;
        // 23 h (a daylight saving day) is a day; 100 days lie above the top.
        let values = [
            0.0,
            23.0 * DAY / 24.0,
            DAY,
            12.0 * DAY,
            12.0 * DAY,
            100.0 * DAY,
        ];
        let u = unit_counts(values, DAY, 50.0 * DAY);
        assert_eq!(u.at_ms, vec![0.0, DAY, 12.0 * DAY]);
        assert_eq!(u.counts, vec![1, 2, 2]);
    }

    #[test]
    fn unit_reference_is_the_convolution_of_the_unit_counts() {
        const DAY: f64 = 86_400_000.0;
        let a = unit_counts([DAY, DAY, 3.0 * DAY, 3.0 * DAY], DAY, 50.0 * DAY);
        let b = unit_counts([0.0, 2.0 * DAY, 2.0 * DAY, 49.0 * DAY], DAY, 50.0 * DAY);
        let r = convolve_units(&a, &b, 4.0, DAY, 50.0 * DAY);
        // Sums 1, 3 (from 1 + 2 and 3 + 0), 5, 50; 52 lies above the top.
        assert_eq!(r.at_ms, vec![DAY, 3.0 * DAY, 5.0 * DAY, 50.0 * DAY]);
        // Two cases each at 1 and 3 days; one at 0, two at 2, one at 49 days; per pair ca·cb/n.
        assert_eq!(r.expected, vec![0.5, 1.5, 1.0, 0.5]);
        // A predecessor with every case at 0: the reference is the actual distribution.
        let zero = unit_counts([0.0; 4], DAY, 50.0 * DAY);
        let same = convolve_units(&zero, &b, 4.0, DAY, 50.0 * DAY);
        assert_eq!(same.at_ms, b.at_ms);
        assert_eq!(same.expected, vec![1.0, 2.0, 1.0]);
    }

    #[test]
    fn histogram_bins_follow_the_rice_rule() {
        assert_eq!(histogram_bins(1), 10);
        assert_eq!(histogram_bins(1000), 20);
        assert_eq!(histogram_bins(1_000_000), 60);
    }

    #[test]
    fn median_handles_even_and_odd() {
        assert_eq!(median(&[3.0, 1.0, 2.0]), 2.0);
        assert_eq!(median(&[4.0, 1.0, 3.0, 2.0]), 2.5);
    }

    /// `cargo test --release -p app-bindings bench_many_variants -- --ignored --nocapture`
    /// `BENCH_CASES` sets the number of cases (default 300k). Nearly every case is its own variant.
    #[test]
    #[ignore]
    fn bench_many_variants() {
        let n: usize = std::env::var("BENCH_CASES")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(300_000);
        let names: Vec<String> = (0..25).map(|i| format!("Activity {i}")).collect();
        let mut state: u64 = 42;
        let mut next = |m: u64| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (state >> 33) % m
        };
        let mut log = EventLog::new();
        for c in 0..n {
            let mut trace = Trace::new();
            trace.attributes.add_attribute(Attribute::new(
                "concept:name".to_string(),
                AttributeValue::String(format!("case-{c}")),
            ));
            let len = 3 + next(12) as i64;
            let mut t = 0i64;
            for _ in 0..len {
                let mut event = Event::new(names[next(25) as usize].clone());
                t += 1 + next(1_000) as i64;
                let ts = DateTime::from_timestamp_millis(t * 60_000).unwrap();
                event.attributes.add_attribute(Attribute::new(
                    "time:timestamp".to_string(),
                    AttributeValue::Date(ts.fixed_offset()),
                ));
                trace.events.push(event);
            }
            log.traces.push(trace);
        }
        let events: usize = log.traces.iter().map(|t| t.events.len()).sum();
        let time = |label: &str, f: &dyn Fn()| {
            let start = std::time::Instant::now();
            f();
            println!("{label}: {:?}", start.elapsed());
        };
        time("cold: first page (scans the log)", &|| {
            get_variant_timing_page(&log, String::new(), VariantSort::Frequency, 0, 100);
        });
        let page = get_variant_timing_page(&log, String::new(), VariantSort::Frequency, 0, 100);
        println!("{n} cases, {events} events, {} variants", page.num_variants);
        time("page, frequency", &|| {
            get_variant_timing_page(&log, String::new(), VariantSort::Frequency, 0, 100);
        });
        time("page, slowest first", &|| {
            get_variant_timing_page(&log, String::new(), VariantSort::SlowestFirst, 0, 100);
        });
        time("page, search 'activity 1 activity 2'", &|| {
            get_variant_timing_page(
                &log,
                "activity 1 activity 2".into(),
                VariantSort::Frequency,
                0,
                100,
            );
        });
        let top = page.rows[0].activities.clone();
        time("profile of top variant", &|| {
            get_variant_time_profile(
                &log,
                top.clone(),
                VariantSort::Frequency,
                String::new(),
                CaseSort::SlowestFirst,
                0,
                100,
                None,
            );
        });
    }
}
