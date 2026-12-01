# Variant timing: distributions on the step axes

Design for the distributions in the variant timing (Schwanen-Küsters) plot. Each step of a variant has
a vertical axis at its x position. The distributions stand on that axis.

## Sides of an axis

The space between two neighboring axes shows how one step leads to the next: the transition right
of the first, where it arrives left of the second.

- **Left: time since case start.** Distribution of the elapsed time at this step, on the plot's
  y-scale, in the median line's indigo, lightened (a 30% fill, a 70% outline). Not at the first
  step, where every case is at 0, unless events are out of time order (a case's first event after
  a later one). The first step is then drawn on the shared width scale without setting it, so its
  bin at 0, which holds nearly every case, is cut off at the full width.
- **Right: transition time to the next step.** Distribution of the time from this step to its
  successor, in the color of the activity it leads to (teal for hosts without activity colors).
  The last step has none. An anchor toggle places it:
  - **Zero** (default): the histogram starts at 0, so durations read directly off the y-axis.
  - **Step median**: the histogram starts at the height of this step's median elapsed time, marked
    by a short dotted line. It shows where the next step would land if every case reached this one
    at its median, so it points across to the next step's left side.
- **Independence reference, left side.** The convolution of the predecessor's actual elapsed-time
  distribution with the transition into this step: what the left side would look like if the
  transition did not depend on how long the case already took. Drawn as a gray dashed outline over
  the actual distribution. It uses the predecessor's actual distribution, not its reference, so it
  tests one step at a time. A fully independent chain (all durations convolved from case start) can
  be a later option.

The x-axis is labeled by the variant itself: one chevron per step below the plot, centered on its
axis, in exactly the variant picker's chip colors (its fill and text `color-mix` with the theme's
`Canvas` and `CanvasText`, resolved in the plot's element), "n. activity" truncated
to the space per step (the full name on hover). They are Plotly shapes and annotations sized in px,
so they follow resizing and are part of an image export.

(First version: time since case start right, the time since the predecessor left of the same step.
The first step's right side then only ever showed a spike at 0.)

Reading the reference: means always agree (E[a+b] = E[a]+E[b]), and
Var(actual) = Var(reference) + 2·Cov(elapsed before, duration). Actual wider than the reference:
late cases also take longer here. Narrower: late cases catch up. Matching: independent.

## Shapes

One setting for all sides:

- **Bars**: a histogram leaning on the axis. The reference is a stepped outline.
- **Curve**: a Gaussian kernel density estimate, filled, drawn with straight segments through its
  samples (no spline, which would overshoot and turn a narrow peak into a drop).
  - Input: the fine histograms (8 bins per display bin), each count at its fine bin's midpoint,
    sampled at the same midpoints. The reference exists only binned anyway. Coarse display bins
    as input smoothed twice (binning, then kernel) and lost peaks.
  - Bandwidth: Improved Sheather-Jones (Botev, Grotowski & Kroese 2010), a plug-in selector that
    does not assume a normal shape, per series; at least one fine bin width. Silverman's rule
    (`0.9·min(sd, IQR/1.34)·n^(-1/5)`) only where ISJ has no root, e.g. all values in one place. On
    test data with two peaks Silverman's bandwidth is ~11 times ISJ's and merges them; on
    lognormal samples ISJ lands near the AMISE-optimal bandwidth, Silverman at 2–4 times it.
  - Rounded timestamps: logs often carry whole days (Road Traffic Fine Management) or hours. Every
    time is then a multiple of that unit, and the fine bins resolve each multiple as a peak of its
    own: ISJ then picks far less than the unit (~35 min on simulated daily data) and the curve
    becomes a comb. The engine therefore detects the variant's `time_resolution_ms`: the largest of
    day, hour, minute, second that 98% of the non-zero times are non-zero multiples of, within a
    twentieth of it (so a daylight saving shift of an hour still counts as whole days). When it is
    coarser than the fine bins, the bandwidth is selected on one bin per multiple and is at least
    the resolution. On simulated daily data this gives 1 day, against 0.97 days for the same data
    unrounded.
  - At least half a bar: ISJ estimates the true shape, and with many cases it resolves wiggles the
    bars average away. On Road Traffic Fine's "Create Fine, Send Fine" (20,385 cases in whole
    days, bars of 3 days) it picks 0.84 days; at 1 day the curve has 72 local extrema, mostly
    sampling noise of ~140 cases a day, against the bars' 24. Half a bar (1.5 days) gives 28, so a
    curve shows about as much detail as the bars beside it. Above that, ISJ decides.
  - The kernel is reflected at 0, as no duration is negative.
  - Scaled to cases per display bin width, so bars and curves read the same. Curves have their own
    global maximum, as a narrow peak can exceed its bar.
  - The reference is a dashed curve.
- **Strip**: narrow density strips beside the axis, color intensity by count. The reference is a
  third strip left of the actual one, further from the axis.
- **Cases**: no bins. Every case at its time unit (`case_unit_ms`): bars one unit tall, centered
  on the multiple of the unit the time is snapped to (a day for Road Traffic Fine), as long as
  that unit's cases. The single-case strokes taken to their end: with whole days, a day bar of 3
  cases is a stroke of 3 cases. Without bins there is no minimum per bin, so the slider is hidden.
  The unit is the time resolution, coarser where `[0, top]` would hold more than 1000 of them
  (hourly times over 540 days: a day), from a ladder of round units (1, 2, 5, 10, 15, 30 s and
  min; 1, 2, 3, 6, 12 h; 1, 2, 7, 14, 30, 60, 90 d); unrounded times also take a unit from it.
  The scale is cases per unit, so it is much smaller than per bin; a series with all its cases
  in one unit is drawn at its own peak, as with bins. The reference is computed from the unit
  counts too (`reference_units`): the predecessor's elapsed time per unit convolved with the
  transition per unit, a pair of units counting at the sum of their multiples, in expected cases
  per unit; exact for times on the unit's lattice. It does not fall back to the binned reference:
  hosts without it draw none. Its expected cases show in the unit hover. The overlaid case is the
  bar of its unit in its orange, lightened like the other fills (30% fill, 90% outline), and the
  triangles as well, as a unit's bar can be small.

## Scale and range

- Widths are scaled globally: one maximum count over all steps, both sides and the reference, so
  widths compare across steps and sides. That maximum is at least 10 cases (`MIN_WIDTH_SCALE`), so
  in a variant with few cases one case is a tenth of the full width, not half or all of it. The
  maximum also counts the single-case strokes, so none is cut off at the full width. It does not
  depend on the minimum per bin directly: coupling it (at least that minimum) made every width
  change as the slider passed 10. Now the scale only grows when a stroke of more than 10 cases
  would otherwise stick out: when every bin of the variant is below the minimum, or for curves,
  whose smoothed peaks can be lower than a stroke.
- A bin can be required to hold a minimum of cases to be drawn as part of a distribution. With few
  cases the Rice rule's 10 bins are wide (54 days for a single Road Traffic Fine case over 540
  days), and a bar would place a case somewhere in 54 days. The cases of sparser bins are drawn
  one by one instead: a short stroke beside the axis at each time, as long as that many cases make
  a bar (cases at the same rounded time together), with its own hover. The engine lists them per
  distribution (`elapsed_singles`, `singles`). The rule holds for every shape: sparse bins are
  emptied in the display and fine counts, so bars, strips and the curve's kernel estimate leave
  them out alike. The reference leaves out bins with fewer expected cases than the minimum; it has
  no single cases to draw. (A first attempt narrowed each bar to the times its bin holds; the
  minimum replaces it.)
- The minimum is set with a slider ("Single cases below", 1 to 20, stored as a view setting). It
  is 1 until moved (`min_bin_cases`): every bin is drawn and no case on its own. So it needs no
  new request, the engine lists the values of every bin with fewer than 20 cases
  (`singles_below`), and the plot keeps those below the chosen minimum. The slider applies on
  release, as every distribution is redrawn.
- Distributions that fall in one bin entirely (a transition that always takes the same time) are
  left out of that maximum and drawn at the full width at their own peak (at least 10 cases, and
  at least their longest stroke), so they do not flatten everything else. A distribution with
  every bin below the minimum is not one of them: its strokes share the global scale.
- All distributions share one bin width over `[0, top]`, with `top` = the largest p90 or mean over
  the steps, plus 8% (the y-range). Values above `top` are counted and shown in the hover. A log
  scale is a later option.
- The number of bins adapts to the variant's case count: Rice rule `2·n^(1/3)`, clamped to 10..60.
- For times rounded to a unit (`time_resolution_ms`, see Curve), the bin width is then rounded to
  a whole number of units (at least one; more if it would take over 60 bins), and `top` is raised
  to a whole number of bins. Otherwise bins of 1.5 days hold one or two days by turns, and the
  bars zigzag. Values are snapped to the nearest multiple before binning, with integer arithmetic,
  so no day lands on a bin edge and a daylight saving hour does not push it into the neighbor.
  Short ranges get fewer bins than Rice's minimum of 10: one per unit.
- Per-bin hover with rounded times names the values the bin holds: "3 d - 5 d" for a bin of three
  days, a single value for a bin of one.
- The percentile bands are dropped where the host sends distributions. Median and mean lines stay.
  Hosts without distributions (and in-memory variants without cases) keep the bands and their
  toggle, and none of the distributions' controls.

## Hover

- Per step (on the median marker), in the order drawn around the axis: median, mean, quartiles of
  the elapsed time, cases above the axis, then the comparison with the independent reference
  (none of these at the first step, unless it is drawn); the cases that reach the step before its
  predecessor (events out of time order); then median and p25-p75 of the transition to the next
  step, and its cases beyond the axis (none at the last step).
- The comparison spells out what each number means, under "vs. independent" ("(dashed)" when the
  reference is drawn, "few cases" under 20):
  - The spread in time, not only as a ratio: "spread 12 d instead of 8 d (150%)", the reference's
    IQR being the actual one over `iqr_ratio`. Then its reading: under 90% "narrower: late cases
    catch up", over 110% "wider: late cases fall further behind", else "about as if independent".
  - The Spearman rank correlation with its strength (under 0.1 none, 0.3 weak, 0.5 moderate, else
    strong) and a sentence naming the predecessor: "the later a case reaches 2. Create Fine, the
    longer (negative: faster) it takes to get here".
  - Each measure is read on its own, with no overall verdict: the correlation is about order, the
    ratio about width, and they can disagree (a few late outliers widen the spread with little
    correlation). The thresholds are conventions, not derived.
- Per bin: its time range and case count (reference: expected count); a transition bin names the
  step it leads to.

## Overlaid case

Marked by orange triangles beside the axes, pointing at them: left of a step at its elapsed time,
right of its predecessor at its transition time (offset by the anchor).

## Settings

Toggles for each side ("Since case start", "Transition time"), "Independence reference" (only
with the left side), the anchor ("From 0", the default, then "From step median"), the shape (Bars
by default, Curve, Strip, Cases; Cases only from hosts with unit counts), and the minimum cases per
bin (1 by default). All stored as view settings; the stored keys stay as they were, so a value
stored before the defaults changed is kept.

## Engine

`get_variant_time_profile` returns `histogram_top_ms`, `histogram_bins`, `histogram_fine_bins`
(8 × `histogram_bins`), `time_resolution_ms`, `min_bin_cases` (the default minimum, 1),
`singles_below`, `case_unit_ms` and one `StepDistribution` per step:

- `elapsed`, `elapsed_above`: histogram of the time since case start; `elapsed_fine` for curves;
  `elapsed_singles`, the values in bins with fewer than `singles_below` cases; `elapsed_units`,
  cases per unit (`at_ms`, `counts`: only units holding cases, up to `top`).
- `gap` (none for the first step): `histogram`, `above`, `histogram_fine`, `singles`, `units`,
  `p25_ms`, `median_ms`, `p75_ms` of the duration since the predecessor; `reference`,
  `reference_above`, `reference_fine` (expected counts); `reference_units` (expected cases per
  unit); `spearman`; `iqr_ratio`; `out_of_order`, the cases that reach this step before their
  predecessor. Their duration counts as 0, so the reference and both measures place them later.

The distributions come only with the plot's request (`case_limit` 0, no `focus_case`). Case pages
and the overlaid case's request leave them out (an empty list) rather than resend them each time.

Hosts without the fine histograms get curves over the display bins.

The reference is convolved on a grid 8 times finer than the display bins, then summed into display
bins. Each pair of fine bins counts at the sum of their mean values, in the bin that sum falls in.
This is exact when one side is a single value (a predecessor with every case at 0: the reference is
then the actual distribution) or every fine bin holds one value (times rounded to whole days), and
otherwise off by at most a fine bin per pair, with no drift. A first version used the bin midpoints:
that shifted every sum by a fine bin and split it across two, moving half of each display bin's last
fine bin into the next display bin, so the reference differed from the actual times even where it
must match them.
Truncating at `top` is exact for the visible range because all times are non-negative: mass above
`top` in either input only lands above `top`. The reference quartiles for the IQR ratio are exact
instead, not limited to `[0, top]`: bisection on the distribution of all pairwise sums, counted in
O(n) per probe with two pointers over the sorted inputs. A grid would miss them exactly when late
cases catch up and the reference reaches far above the actual times.

The in-memory loaders in `variant-time-profile-data.ts` compute the same, for stories and hosts
without an engine. Their cases may be a sample of those behind `steps`, so the comparison with the
reference stays within the sample: `iqr_ratio` divides the sample's own spread, sent along as
`actual_iqr_ms`, which the hover shows instead of the steps' p25-p75; "few cases" counts the cases
in the histograms.
